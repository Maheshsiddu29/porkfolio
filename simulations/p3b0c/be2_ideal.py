"""B-E version 2 on exact rationals, computed eagerly LP by LP: the independent reference for be2_lazy.py
(P3B0C_SPEC_V2.md). Derived from the P3B-0b reference (be_ideal.py) with the v2 rules: capacity-sensitive detach on
exact values (a member stays unless a USDC exit leaves its exact formula below its exact remaining epoch capacity),
one-call leaver release of every filled stake, the 32 live-lot cap with pruning, the input bounds, (0, 0) deposits as
no-ops, and refusal of a quote larger than the members' base sum. Stakes stay explicit per quote (no ranges, no
prefix sums, no bounds): that independence is what the comparison tests.

v1 docstring follows.
B-E on exact rationals, computed eagerly LP by LP: the independent reference for be_lazy.py.

Written from docs/engineering/P3B0B_EPOCH_SPEC.md, not from be_lazy.py. It has no fixed point, no cohort vectors, no
bounds and no lazy realization. Every member's capacity and every quote stake is stored explicitly:
  - at each boundary, every rolling LP's base = F* (its exact formula, pending deposits activated by that boundary);
  - a quote of q is split over the members in proportion to their bases (sigma = q / sum of bases); admission
    requires sigma <= the members' common capacity per unit of base;
  - a settlement pays each stake holder pool x stake / (remaining stakes); a member of the funding epoch also gets
    the capacity credit at once, every other holder at its next base computation;
  - exits, locks, completions, releases and claims pay whole raw units, as in the specification.
Conservation is exact here (dust is always zero): it is the yardstick for the indexed model's rounding.
"""
from __future__ import annotations

from fractions import Fraction as Fr

PPM = 1_000_000
U = 900_000
DELAY = 12
TENURE = 86_400
EXIT_MATURITY = 3_600
RELEASE_AFTER = 3_600
PX = (10**18, 3 * 10**9)
RAW_MAX = 2**96
LOT_CAP = 32


class Refused(Exception):
    pass


class Bad(Exception):
    pass


def V(a):
    return a[0] * PX[0] + a[1] * PX[1]


def ceil_div(a, b):
    return -((-a) // b)


class LPI:
    def __init__(self):
        self.free = [Fr(0), Fr(0)]   # raw units, exact
        self.lock = [0, 0]
        self.pend = []               # [act, raw]
        self.lots = []
        self.stakes = {}             # quote -> stake (raw USDC, exact)
        self.status = "idle"
        self.base = Fr(0)
        self.cap = Fr(0)             # remaining capacity this epoch (members only)
        self.join_at = None
        self.left_at = None
        self.paid = [0, 0]


class QI:
    def __init__(self, e, q, stakes):
        self.e, self.q = e, q
        self.stakes = dict(stakes)   # holder -> stake
        self.pool = [Fr(q), Fr(0)]
        self.state = "res"


class BEIdeal:
    def __init__(self, epoch_s):
        self.E = epoch_s
        self.cur = 0
        self.lps = {}
        self.quotes = {}
        self.holdings = [0, 0]
        self.reqs = {}
        self.next_rid = 1

    def epoch(self, t):
        return t // self.E

    def act(self, t):
        return ceil_div(t + DELAY, self.E)

    def lp(self, o):
        return self.lps.setdefault(o, LPI())

    def E_of(self, x):
        return sum((s for k, s in x.stakes.items() if self.quotes[k].state != "done"), Fr(0))

    def Fstar(self, x, at):
        un = x.free[0] - x.lock[0] - sum(r for a, r in x.pend if a > at)
        return (U * un - (PPM - U) * self.E_of(x)) / PPM

    def roll(self, t):
        en = self.epoch(t)
        if en <= self.cur:
            return
        self.cur = en
        for x in self.lps.values():
            x.pend = [p for p in x.pend if p[0] > en]
            if x.status == "joining" and x.join_at <= en:
                x.status = "detached"
            if x.status in ("member", "detached"):
                b = max(Fr(0), self.Fstar(x, en))
                x.base = b
                x.cap = b
                x.status = "member"
                x.join_at = None

    def members(self):
        return {o: x for o, x in self.lps.items() if x.status == "member"}

    def fund(self, t, k, q):
        if not 0 < q < RAW_MAX:
            raise Bad("amount bound")
        self.roll(t)
        if k in self.quotes:
            raise Bad("quote exists")
        m = self.members()
        B = sum((x.base for x in m.values()), Fr(0))
        if B <= 0:
            raise Refused("no capacity")
        sigma = Fr(q) / B
        if sigma > 1:
            raise Refused("quote above the members' base sum")
        for x in m.values():
            if x.base and x.base * sigma > x.cap:
                raise Refused("capacity")
        st = {}
        for o, x in m.items():
            if x.base:
                s = x.base * sigma
                x.free[0] -= s
                x.cap -= s
                x.stakes[k] = s
                st[o] = s
        self.quotes[k] = QI(self.cur, q, st)
        return st

    def fill(self, t, k, a):
        if not 0 <= a < RAW_MAX:
            raise Bad("amount bound")
        self.roll(t)
        qt = self.quotes.get(k)
        if qt is None or qt.state != "res":
            raise Bad("fill")
        self.holdings[0] -= qt.q
        self.holdings[1] += a
        qt.pool = [Fr(0), Fr(a)]
        qt.state = "fill"

    def settle(self, t, k, kind, back=None):
        if kind == "recycle" and not 0 <= back < RAW_MAX:
            raise Bad("amount bound")
        self.roll(t)
        qt = self.quotes.get(k)
        if qt is None or qt.state == "done":
            raise Bad("settled twice")
        if (kind == "lapse") != (qt.state == "res"):
            raise Bad("lapse needs a reserved quote; recycle and recovery need a filled one")
        if kind == "recycle":
            self.holdings[1] -= qt.pool[1]
            self.holdings[0] += back
            qt.pool = [Fr(back), Fr(0)]
        S = sum(qt.stakes.values(), Fr(0))
        for o, s in qt.stakes.items():
            x = self.lps[o]
            part = [qt.pool[i] * s / S for i in (0, 1)] if S else [Fr(0), Fr(0)]
            x.free[0] += part[0]
            x.free[1] += part[1]
            if x.status == "member" and qt.e == self.cur and o in self.members():
                x.cap += (U * part[0] + (PPM - U) * s) / PPM
            del x.stakes[k]
        qt.state = "done"
        qt.pool = [Fr(0), Fr(0)]

    def deposit(self, t, o, amts):
        if not (0 <= amts[0] < RAW_MAX and 0 <= amts[1] < RAW_MAX):
            raise Bad("amount bound")
        self.roll(t)
        if not any(amts):
            return None
        x = self.lp(o)
        x.lots = [l for l in x.lots if l[0] > t]
        if len(x.lots) >= LOT_CAP:
            raise Refused("live-lot cap")
        self.holdings[0] += amts[0]
        self.holdings[1] += amts[1]
        x.free[0] += amts[0]
        x.free[1] += amts[1]
        if any(amts):
            x.lots.append([t + TENURE, V(amts)])
        a = self.act(t)
        if amts[0]:
            x.pend.append([a, amts[0]])
        if x.status in ("member", "detached", "joining"):
            return
        if x.status == "leaver":
            x.status = "clipped"
            x.left_at = None
        credit_state = any(self.quotes[k].state != "done" for k in x.stakes)
        if not credit_state:
            if x.pend:
                x.status = "joining"
                x.join_at = min(p[0] for p in x.pend)
            return
        self._rejoin(t, x)

    def _rejoin(self, t, x):
        if t > (self.cur + 1) * self.E - DELAY:
            return False
        if self.Fstar(x, self.cur + 1) <= 0:
            return False
        x.status = "detached"
        return True

    def poke(self, t, o):
        self.roll(t)
        x = self.lp(o)
        if x.status != "clipped":
            return False
        return self._rejoin(t, x)

    def _unlocked(self, x):
        return [x.free[0].numerator // x.free[0].denominator - x.lock[0],
                x.free[1].numerator // x.free[1].denominator - x.lock[1]]

    def _withdraw(self, t, o, ppm, lock):
        self.roll(t)
        x = self.lp(o)
        un = self._unlocked(x)
        want = un if ppm >= PPM else [v * ppm // PPM for v in un]
        x.lots = [l for l in x.lots if l[0] > t]
        floor_v = sum(l[1] for l in x.lots if l[0] > t)
        Ev = self.E_of(x)
        h = V(un) + (Ev.numerator // Ev.denominator) * PX[0] - floor_v
        need = V(want)
        pay = list(want) if need <= h else ([0, 0] if h <= 0 else [want[i] * h // need for i in (0, 1)])
        if not any(pay):
            return pay, None
        rid = None
        if lock:
            x.lock[0] += pay[0]
            x.lock[1] += pay[1]
            rid = self.next_rid
            self.next_rid += 1
            self.reqs[rid] = [o, list(pay), t + EXIT_MATURITY]
        else:
            x.free[0] -= pay[0]
            x.free[1] -= pay[1]
            self.holdings[0] -= pay[0]
            self.holdings[1] -= pay[1]
            x.paid[0] += pay[0]
            x.paid[1] += pay[1]
        keep = un[0] - pay[0]
        pend_before = sum(p[1] for p in x.pend)
        over = sum(p[1] for p in x.pend) - max(0, keep)
        while over > 0 and x.pend:
            tk = min(over, x.pend[-1][1])
            x.pend[-1][1] -= tk
            over -= tk
            if x.pend[-1][1] == 0:
                x.pend.pop()
        prev = x.status
        s_p = pend_before - sum(p[1] for p in x.pend)
        if prev == "member" and not (ppm >= PPM and floor_v == 0):
            # v2 s.2 on exact values: stay unless a USDC exit leaves the exact formula below the remaining capacity
            if pay[0] - s_p == 0 or self.Fstar(x, self.cur) >= x.cap:
                return pay, rid
        if ppm >= PPM and floor_v == 0:
            x.status = "leaver"
            x.left_at = t
            x.base = x.cap = Fr(0)
        elif prev in ("member", "detached"):
            x.status = "clipped" if self.Fstar(x, self.cur + 1) <= 0 else "detached"     # spec amendment 1
            x.base = x.cap = Fr(0)
        elif prev == "joining":
            if x.pend:
                x.join_at = min(p[0] for p in x.pend)
            else:
                x.status = "idle"
        return pay, rid

    def exit(self, t, o, ppm):
        return self._withdraw(t, o, ppm, False)[0]

    def request(self, t, o, ppm):
        return self._withdraw(t, o, ppm, True)

    def complete(self, t, rid):
        r = self.reqs.get(rid)
        if r is None:
            raise Bad("complete")
        o, amts, mat = r
        if t < mat:
            raise Bad("not matured")
        del self.reqs[rid]
        x = self.lps[o]
        x.lock[0] -= amts[0]
        x.lock[1] -= amts[1]
        x.free[0] -= amts[0]
        x.free[1] -= amts[1]
        self.holdings[0] -= amts[0]
        self.holdings[1] -= amts[1]
        x.paid[0] += amts[0]
        x.paid[1] += amts[1]
        return amts

    def release(self, t, o):
        """v2 s.3: every filled stake of a leaver at once; rejected while any of its stakes is still reserved."""
        self.roll(t)
        x = self.lps.get(o)
        if x is None or x.status != "leaver" or t < x.left_at + RELEASE_AFTER:
            raise Bad("release")
        open_k = [k for k in x.stakes if self.quotes[k].state != "done"]
        if not open_k or any(self.quotes[k].state == "res" for k in open_k):
            raise Bad("release")
        share = Fr(0)
        for k in open_k:
            qt = self.quotes[k]
            s = x.stakes.pop(k)
            S = sum(qt.stakes.values(), Fr(0))
            part = qt.pool[1] * s / S
            del qt.stakes[o]
            qt.pool = [qt.pool[0], qt.pool[1] - part]
            share += part
        paid = share.numerator // share.denominator
        x.free[1] += share - paid               # the fraction below one raw unit stays the leaver's
        self.holdings[1] -= paid
        x.paid[1] += paid
        return [0, paid]

    def claim(self, t, o):
        self.roll(t)
        x = self.lps[o]
        if x.status != "leaver":
            raise Bad("claim")
        un = self._unlocked(x)
        x.free[0] -= un[0]
        x.free[1] -= un[1]
        self.holdings[0] -= un[0]
        self.holdings[1] -= un[1]
        x.paid[0] += un[0]
        x.paid[1] += un[1]
        return un

    def dust(self):
        pools = [sum((q.pool[i] for q in self.quotes.values() if q.state != "done"), Fr(0)) for i in (0, 1)]
        return [self.holdings[i] - pools[i] - sum((x.free[i] for x in self.lps.values()), Fr(0)) for i in (0, 1)]

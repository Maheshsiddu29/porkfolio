"""B-E on exact rationals, computed eagerly LP by LP: the independent reference for be_lazy.py.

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
        self.roll(t)
        if k in self.quotes:
            raise Bad("quote exists")
        m = self.members()
        B = sum((x.base for x in m.values()), Fr(0))
        if B <= 0:
            raise Refused("no capacity")
        sigma = Fr(q) / B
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
        self.roll(t)
        qt = self.quotes.get(k)
        if qt is None or qt.state != "res":
            raise Bad("fill")
        self.holdings[0] -= qt.q
        self.holdings[1] += a
        qt.pool = [Fr(0), Fr(a)]
        qt.state = "fill"

    def settle(self, t, k, kind, back=None):
        self.roll(t)
        qt = self.quotes.get(k)
        if qt is None or qt.state == "done":
            raise Bad("settled twice")
        if (kind == "lapse") != (qt.state == "res"):
            raise Bad("lapse needs a reserved quote; recycle and recovery need a filled one")
        if kind == "recycle":
            self.holdings[1] -= int(qt.pool[1])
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
        self.roll(t)
        x = self.lp(o)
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
        over = sum(p[1] for p in x.pend) - max(0, keep)
        while over > 0 and x.pend:
            tk = min(over, x.pend[-1][1])
            x.pend[-1][1] -= tk
            over -= tk
            if x.pend[-1][1] == 0:
                x.pend.pop()
        prev = x.status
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

    def release(self, t, k, o):
        x = self.lps.get(o)
        qt = self.quotes.get(k)
        if x is None or qt is None or x.status != "leaver" or k not in x.stakes or qt.state != "fill" \
                or t < x.left_at + RELEASE_AFTER:
            raise Bad("release")
        s = x.stakes.pop(k)
        S = sum(qt.stakes.values(), Fr(0))
        part = [int(qt.pool[i] * s / S) for i in (0, 1)]          # floor of a nonnegative rational
        del qt.stakes[o]
        qt.pool = [qt.pool[i] - part[i] for i in (0, 1)]
        self.holdings[0] -= part[0]
        self.holdings[1] -= part[1]
        x.paid[0] += part[0]
        x.paid[1] += part[1]
        return part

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

"""B-E version 2, indexed model of docs/engineering/P3B0C_SPEC_V2.md (on top of P3B0B_EPOCH_SPEC.md v1 + amendment 1).

This module defines the canonical integer values. Prefix sums over a cohort's funding order are computed here by
direct summation (clear, O(m)); the Solidity prototype computes the same values with indexed structures in O(log m).
Funding, fills and settlement never read an LP record. Section numbers refer to the v2 specification ("v2 s.") or to
v1 ("v1 s.").

v2 changes against be_lazy.py (P3B-0b): P = 1e27 and enforced input bounds (v2 s.1); capacity-sensitive detach
(v2 s.2); ranges instead of per-quote explicit stakes, one-call leaver release, released base per quote (v2 s.3); lot
pruning and a 32-lot cap (v2 s.5); (0, 0) deposits are no-ops.
"""
from __future__ import annotations

from fractions import Fraction as Fr

PPM = 1_000_000
U = 900_000
T = 10**18
P = 10**27
DELAY = 12
TENURE = 86_400
EXIT_MATURITY = 3_600
RELEASE_AFTER = 3_600
PX = (10**18, 3 * 10**9)
JUNIT = U * T // PPM
RAW_MAX = 2**96            # v2 s.1 A1 (exclusive)
I_MAX = 2**40 * P          # v2 s.1 A3
QUOTES_MAX = 2**32         # v2 s.1 A4
LOT_CAP = 32               # v2 s.5 (provisional)
RHO_MAX = 2**200           # v2 amendment 2


class Refused(Exception):
    pass


class Bad(Exception):
    pass


def fdiv(a, b):
    return a // b


def cdiv(a, b):
    return -((-a) // b)


def V(a):
    return a[0] * PX[0] + a[1] * PX[1]


class Cohort:
    __slots__ = ("e", "Blo", "Bhi", "n", "dU", "dW", "Eg", "Rlo", "Rhi", "open", "quotes", "ended", "matured_ep",
                 "next", "C", "rangesD")

    def __init__(self, e, Blo, Bhi, n, C):
        self.e, self.Blo, self.Bhi, self.n, self.C = e, Blo, Bhi, n, C
        self.dU = self.dW = self.Eg = 0
        self.Rlo = self.Rhi = 0
        self.open = []
        self.quotes = []            # every quote funded in the cohort, funding order (index = position)
        self.ended = False
        self.matured_ep = None
        self.next = None
        self.rangesD = {}           # o -> (b, j) for rolling range holders (capacity credits)


class Quote:
    __slots__ = ("k", "g", "idx", "sigma", "q", "Bhi", "pool", "state", "rel", "rho", "settled_ep", "v", "a")

    def __init__(self, k, g, idx, sigma, q, Bhi):
        self.k, self.g, self.idx, self.sigma, self.q, self.Bhi = k, g, idx, sigma, q, Bhi
        self.pool = [q, 0]
        self.state = "res"
        self.rel = 0
        self.rho = None
        self.settled_ep = None
        self.v = 0
        self.a = 0


class LP:
    def __init__(self, o, ckpt):
        self.o = o
        self.own = [0, 0]
        self.lock = [0, 0]
        self.pend = []
        self.lots = []
        self.pos = {}               # g -> [b, dU, dW, Eg] (cohort vector as of the boundary of ckpt)
        self.rng = {}               # g -> [b, j]
        self.status = "idle"
        self.base = 0
        self.join_at = None
        self.pr = None
        self.jmap = {}
        self.ckpt = ckpt
        self.left_at = None
        self.paid = [0, 0]
        self.credx = (None, 0)
        self.exitadj = (None, 0)    # (epoch, sum of Delta this member removed from the next-boundary aggregates)


class BE2:
    def __init__(self, epoch_s):
        self.E = epoch_s
        self.cur = 0
        self.ep = {0: Cohort(0, 0, 0, 0, 1)}
        self.dV = {}
        self.NLo = self.NHi = self.PRlo = self.PRhi = 0
        self.nDet = 0
        self.J = {}
        self.quotes = {}
        self.openCohorts = set()
        self.holdings = [0, 0]
        self.lps = {}
        self.reqs = {}
        self.next_rid = 1
        self.stats = {"f2_stay": 0, "f2_detach": 0, "f2_counter_only": 0}

    # ------------------------------------------------------------------ time and rollover (v1 s.9.1)
    def epoch(self, t):
        return t // self.E

    def act(self, t):
        return cdiv(t + DELAY, self.E)

    def roll(self, t):
        en = self.epoch(t)
        if en <= self.cur:
            return
        c = self.ep[self.cur]
        C_new = 4 * len(self.openCohorts) + 5
        num = U * c.dU - (PPM - U) * c.Eg
        Ilo, Ihi = P + fdiv(num, PPM), P + cdiv(num, PPM)
        jlo = jhi = jc = 0
        for a in sorted(self.J):
            if a <= en:
                jlo += self.J[a][0]
                jhi += self.J[a][1]
                jc += self.J[a][2]
                del self.J[a]
        Slo = fdiv(c.Blo * Ilo, P) + self.NLo + self.PRlo + jlo
        Shi = cdiv(c.Bhi * Ihi, P) + c.n * c.C + self.NHi + self.PRhi + jhi
        n_new = c.n + self.nDet + jc
        nc = Cohort(en, Slo - n_new * C_new, Shi, n_new, C_new)
        c.ended = True
        c.Rlo, c.Rhi = c.Blo, c.Bhi
        if not c.open:
            c.matured_ep = self.cur
        c.next = en
        self.ep[en] = nc
        self.cur = en
        self.NLo = self.NHi = self.PRlo = self.PRhi = 0
        self.nDet = 0

    def dv(self, g, e):
        return self.dV.setdefault((g, e), [0, 0, 0])

    # ------------------------------------------------------------------ hot path
    def fund(self, t, k, q):
        if not 0 < q < RAW_MAX:
            raise Bad("amount bound")
        self.roll(t)
        if k in self.quotes:
            raise Bad("quote exists")
        c = self.ep[self.cur]
        if c.n == 0 or c.Blo <= 0 or len(c.quotes) >= QUOTES_MAX:
            raise Refused("no capacity")
        sigma = cdiv(q * T * P, c.Blo)
        Ilo = P + fdiv(U * c.dU - (PPM - U) * c.Eg, PPM)
        if sigma > P or Ilo > I_MAX or sigma > Ilo:
            raise Refused("capacity")
        c.dU -= sigma
        c.Eg += sigma
        d = self.dv(self.cur, self.cur)
        d[0] -= sigma
        d[2] += sigma
        self.quotes[k] = Quote(k, self.cur, len(c.quotes), sigma, q, c.Bhi)
        c.quotes.append(k)
        c.open.append(k)
        self.openCohorts.add(self.cur)
        return sigma

    def fill(self, t, k, a):
        if not 0 <= a < RAW_MAX:
            raise Bad("amount bound")
        self.roll(t)
        qt = self.quotes.get(k)
        if qt is None or qt.state != "res":
            raise Bad("fill of a quote not reserved")
        self.holdings[0] -= qt.q
        self.holdings[1] += a
        qt.pool = [0, a]
        qt.a = a
        qt.v = fdiv(a * T * P, qt.Bhi)
        qt.state = "fill"

    def settle(self, t, k, kind, back=None):
        if kind == "recycle" and not 0 <= back < RAW_MAX:
            raise Bad("amount bound")
        self.roll(t)
        qt = self.quotes.get(k)
        if qt is None or qt.state == "done":
            raise Bad("settled twice or unknown")
        if (kind == "lapse") != (qt.state == "res"):
            raise Bad("lapse needs a reserved quote; recycle and recovery a filled one")
        if kind != "lapse":
            a_rem = qt.a - cdiv(qt.rel * qt.v, T * P)       # v2 s.3: what released leavers did not take
            if kind == "recycle":
                qt.pool = [back, 0]
            else:
                qt.pool = [0, a_rem]
        Bk = qt.Bhi - qt.rel
        rho = [fdiv(qt.pool[i] * T * P, Bk) if Bk > 0 else 0 for i in (0, 1)]
        if kind == "recycle":
            if rho[0] >= RHO_MAX:
                qt.pool = [0, qt.a]
                raise Bad("recycle result above the per-unit bound: recover in kind instead")
            self.holdings[1] -= a_rem
            self.holdings[0] += back
        g = qt.g
        cg = self.ep[g]
        cg.dU += rho[0]
        cg.dW += rho[1]
        cg.Eg -= qt.sigma
        d = self.dv(g, self.cur)
        d[0] += rho[0]
        d[1] += rho[1]
        d[2] -= qt.sigma
        num = U * rho[0] + (PPM - U) * qt.sigma
        if g < self.cur:
            self.NLo += fdiv(cg.Rlo * num, PPM * P)
            self.NHi += cdiv(cg.Rhi * num, PPM * P)
        D = sum(b for b, j in cg.rangesD.values() if j > qt.idx)       # suffix sum (v2 s.3)
        if D:
            self.NLo += fdiv(D * num, PPM * P)
            self.NHi += cdiv(D * num, PPM * P)
        qt.rho = rho
        qt.state = "done"
        qt.settled_ep = self.cur
        qt.pool = [0, 0]
        cg.open.remove(k)
        if not cg.open:
            self.openCohorts.discard(g)
            if cg.ended:
                cg.matured_ep = self.cur
        return rho

    # ------------------------------------------------------------------ valuation
    def _vec_now(self, lp, g):
        b, dU, dW, Eg = lp.pos[g]
        d = self.dV.get((g, self.cur), (0, 0, 0)) if lp.ckpt == self.cur else (0, 0, 0)
        return b, dU + d[0], dW + d[1], Eg + d[2]

    def range_vec(self, g, j, bnd_ep=None):
        """Per-unit (usdc, weth, E) of the first j quotes of cohort g, at the current time or at boundary bnd_ep
        (settled = settled in an epoch before it)."""
        sig = r0 = r1 = ss = 0
        for k in self.ep[g].quotes[:j]:
            q = self.quotes[k]
            sig += q.sigma
            if q.state == "done" and (bnd_ep is None or q.settled_ep < bnd_ep):
                r0 += q.rho[0]
                r1 += q.rho[1]
                ss += q.sigma
        return r0 - sig, r1, sig - ss

    def value(self, lp, exact=False, bnd=False):
        assert bnd or lp.ckpt == self.cur
        u, w = (Fr(lp.own[0]), Fr(lp.own[1])) if exact else (lp.own[0], lp.own[1])
        Ev = Fr(0) if exact else 0
        terms = []
        for g in lp.pos:
            b, dU, dW, Eg = lp.pos[g] if bnd else self._vec_now(lp, g)
            terms.append((b, dU, dW, Eg))
        for g, (b, j) in lp.rng.items():
            terms.append((b,) + self.range_vec(g, j, lp.ckpt if bnd else None))
        for b, dU, dW, Eg in terms:
            if exact:
                u += Fr(b * dU, P)
                w += Fr(b * dW, P)
                Ev += Fr(b * Eg, P)
            else:
                u += fdiv(b * dU, P)
                w += fdiv(b * dW, P)
                Ev += cdiv(b * Eg, P)
        return u, w, Ev, 2 * len(terms) + 1

    def pending_after(self, lp, e):
        return sum(x[1] for x in lp.pend if x[0] > e)

    def F(self, lp, exact=False, at=None, bnd=False):
        u, w, Ev, c = self.value(lp, exact, bnd)
        e = self.cur if at is None else at
        un = u - lp.lock[0] * T - self.pending_after(lp, e) * T
        if exact:
            return (U * un - (PPM - U) * Ev) / PPM, c
        return fdiv(U * un - (PPM - U) * Ev, PPM), c

    # ------------------------------------------------------------------ realization
    def lp(self, o):
        if o not in self.lps:
            self.lps[o] = LP(o, self.cur)
        return self.lps[o]

    def realize(self, o, max_steps=None):
        lp = self.lp(o)
        steps = 0
        while lp.ckpt != self.cur:
            if max_steps is not None and steps >= max_steps:
                return False
            ep_ = lp.ckpt
            en = self.ep[ep_].next
            for g, pv in lp.pos.items():
                d = self.dV.get((g, ep_), (0, 0, 0))
                pv[1] += d[0]
                pv[2] += d[1]
                pv[3] += d[2]
            for g in list(lp.pos):
                cg = self.ep[g]
                if cg.matured_ep is not None and cg.matured_ep <= ep_:
                    b, dU, dW, Eg = lp.pos.pop(g)
                    lp.own[0] += fdiv(b * dU, P)
                    lp.own[1] += fdiv(b * dW, P)
            for g in list(lp.rng):
                cg = self.ep[g]
                if cg.matured_ep is not None and cg.matured_ep <= ep_:
                    b, j = lp.rng.pop(g)
                    vU, vW, vE = self.range_vec(g, j)
                    lp.own[0] += fdiv(b * vU, P)
                    lp.own[1] += fdiv(b * vW, P)
                    cg.rangesD.pop(lp.o, None)
            lp.ckpt = en
            lp.pend = [x for x in lp.pend if x[0] > en]
            lp.jmap = {a: v for a, v in lp.jmap.items() if a > en}
            if lp.status in ("member", "detached") or (lp.status == "joining" and lp.join_at <= en):
                Fv, _ = self.F(lp, at=en, bnd=True)
                b = max(0, Fv)
                lp.base = b
                lp.status = "member"
                lp.pr = None
                lp.join_at = None
                if b > 0:
                    lp.pos[en] = [b, 0, 0, 0]
            steps += 1
        return True

    # ------------------------------------------------------------------ next-boundary contributions (v1 s.9.3)
    def _credits_this_epoch(self, lp):
        x = Fr(0)
        if lp.status in ("member", "detached"):
            for g, pv in lp.pos.items():
                if g < self.cur:
                    d = self.dV.get((g, self.cur), (0, 0, 0))
                    x += Fr(pv[0] * (U * d[0] - (PPM - U) * d[2]), PPM * P)
            for g, (b, j) in lp.rng.items():
                for k in self.ep[g].quotes[:j]:
                    q = self.quotes[k]
                    if q.state == "done" and q.settled_ep == self.cur:
                        x += Fr(b * (U * q.rho[0] + (PPM - U) * q.sigma), PPM * P)
        return x

    def _remove(self, lp):
        st = lp.status
        c = self.ep[self.cur]
        if st == "member":
            c.Blo -= lp.base
            c.Bhi -= lp.base
            c.n -= 1
            if lp.exitadj[0] == self.cur:              # v2 amendment 1: its exits are inside whatever replaces it
                self.NLo += lp.exitadj[1]
                self.NHi += lp.exitadj[1]
            lp.exitadj = (None, 0)
        if st in ("member", "detached"):
            tot = self._credits_this_epoch(lp)
            x = tot - (lp.credx[1] if lp.credx[0] == self.cur else 0)
            self.NLo -= -((-x.numerator) // x.denominator)
            self.NHi -= x.numerator // x.denominator
            lp.credx = (self.cur, tot)
        if st == "detached":
            self.PRlo -= lp.pr[0]
            self.PRhi -= lp.pr[1]
            self.nDet -= 1
            lp.pr = None
        self._drop_j(lp)
        return st

    def _drop_j(self, lp):
        for a, (lo, hi, cnt) in lp.jmap.items():
            self.J[a][0] -= lo
            self.J[a][1] -= hi
            self.J[a][2] -= cnt
        lp.jmap = {}

    def _set_rolling_links(self, lp, on):
        sgn = 1 if on else -1
        for g, pv in lp.pos.items():
            if g < self.cur and self.ep[g].ended:
                self.ep[g].Rlo += sgn * pv[0]
                self.ep[g].Rhi += sgn * pv[0]
        for g, (b, j) in lp.rng.items():
            if on:
                self.ep[g].rangesD[lp.o] = (b, j)
            else:
                self.ep[g].rangesD.pop(lp.o, None)

    def _to_range(self, lp, g, rolling):
        """Position (g, b) -> range (g, b, j = quotes funded in g so far): the same value, no rounding."""
        b = lp.pos.pop(g)[0]
        assert g not in lp.rng
        lp.rng[g] = [b, len(self.ep[g].quotes)]
        if rolling:
            self.ep[g].rangesD[lp.o] = (b, lp.rng[g][1])

    def _convert_current(self, lp, rolling):
        if self.cur in lp.pos:
            self._to_range(lp, self.cur, rolling)

    def _add_j(self, lp, a, lo, hi, count):
        j = self.J.setdefault(a, [0, 0, 0])
        j[0] += lo
        j[1] += hi
        j[2] += count
        m = lp.jmap.get(a, (0, 0, 0))
        lp.jmap[a] = (m[0] + lo, m[1] + hi, m[2] + count)

    def _readd_pending(self, lp):
        for a, raw in lp.pend:
            self._add_j(lp, a, raw * JUNIT, raw * JUNIT, 0)

    def _join_entries(self, lp):
        lp.join_at = min(x[0] for x in lp.pend)
        Fv, _ = self.F(lp)
        self._add_j(lp, lp.join_at, Fv, Fv + 1, 1)
        self._readd_pending(lp)

    def _detach_pr(self, lp):
        Fv, c = self.F(lp)
        lp.pr = (Fv, Fv + c)
        self.PRlo += lp.pr[0]
        self.PRhi += lp.pr[1]
        self.nDet += 1

    def _has_credit_state(self, lp):
        """Anything that can still change o's capacity: a position in a cohort with open quotes, or a range with an
        open quote among its first j (a range's cohort may have later open quotes that are not o's)."""
        return any(self.ep[g].open for g in lp.pos) or any(
            self.quotes[k].state != "done" for g, (b, j) in lp.rng.items() for k in self.ep[g].quotes[:j])

    def _prune_lots(self, lp, t):
        lp.lots = [x for x in lp.lots if x[0] > t]

    # ------------------------------------------------------------------ LP events
    def deposit(self, t, o, amts):
        if not (0 <= amts[0] < RAW_MAX and 0 <= amts[1] < RAW_MAX):
            raise Bad("amount bound")
        self.roll(t)
        if not any(amts):
            return None                                     # v2 s.5: no-op
        lp = self.lp(o)
        self.realize(o)
        self._prune_lots(lp, t)
        if len(lp.lots) >= LOT_CAP:
            raise Refused("live-lot cap")
        self.holdings[0] += amts[0]
        self.holdings[1] += amts[1]
        lp.own[0] += amts[0] * T
        lp.own[1] += amts[1] * T
        lp.lots.append([t + TENURE, V(amts)])
        a = self.act(t)
        if lp.status in ("member", "detached", "joining"):
            if amts[0]:
                lp.pend.append([a, amts[0]])
                self._add_j(lp, a, amts[0] * JUNIT, amts[0] * JUNIT, 0)
            return None
        if lp.status == "leaver":
            lp.status = "clipped"
            lp.left_at = None
        if amts[0]:
            lp.pend.append([a, amts[0]])
        if not self._has_credit_state(lp):
            if lp.pend:
                self._remove(lp)
                lp.status = "joining"
                lp.pr = None
                self._join_entries(lp)
            return None
        self._try_rejoin(t, lp)
        return None

    def _try_rejoin(self, t, lp):
        if t > (self.cur + 1) * self.E - DELAY:
            return False
        Fv, _ = self.F(lp, at=self.cur + 1)
        if Fv <= 0:
            return False
        self._remove(lp)
        lp.status = "detached"
        self._set_rolling_links(lp, True)
        lp.credx = (self.cur, self._credits_this_epoch(lp))
        self._detach_pr(lp)
        self._readd_pending(lp)
        return True

    def poke(self, t, o):
        self.roll(t)
        lp = self.lp(o)
        self.realize(o)
        if lp.status != "clipped":
            return False
        return self._try_rejoin(t, lp)

    def prune(self, t, o):
        lp = self.lps.get(o)
        if lp is None:
            raise Bad("unknown LP")
        n = len(lp.lots)
        self._prune_lots(lp, t)
        return n - len(lp.lots)

    def _unlocked_raw(self, lp):
        u, w, _, _ = self.value(lp)
        return [fdiv(u, T) - lp.lock[0], fdiv(w, T) - lp.lock[1]]

    def _shrink_pending(self, lp, keep_raw):
        over = sum(x[1] for x in lp.pend) - max(0, keep_raw)
        while over > 0 and lp.pend:
            take = min(over, lp.pend[-1][1])
            lp.pend[-1][1] -= take
            over -= take
            if lp.pend[-1][1] == 0:
                lp.pend.pop()

    def _withdraw(self, t, o, ppm, lock):
        self.roll(t)
        lp = self.lp(o)
        self.realize(o)
        self._prune_lots(lp, t)
        un = self._unlocked_raw(lp)
        want = un if ppm >= PPM else [x * ppm // PPM for x in un]
        _, _, E_fp, _ = self.value(lp)
        need = V(want)
        floor_v = sum(x[1] for x in lp.lots if x[0] > t)
        h = V(un) + fdiv(E_fp, T) * PX[0] - floor_v
        pay = list(want) if need <= h else ([0, 0] if h <= 0 else [want[i] * h // need for i in (0, 1)])
        if not any(pay):
            return pay, None
        prev = lp.status
        F_pre = self.F(lp)[0] if prev == "member" else None
        pend_before = sum(x[1] for x in lp.pend)
        rid = None
        if lock:
            lp.lock[0] += pay[0]
            lp.lock[1] += pay[1]
            rid = self.next_rid
            self.next_rid += 1
            self.reqs[rid] = [o, list(pay), t + EXIT_MATURITY]
        else:
            lp.own[0] -= pay[0] * T
            lp.own[1] -= pay[1] * T
            self.holdings[0] -= pay[0]
            self.holdings[1] -= pay[1]
            lp.paid[0] += pay[0]
            lp.paid[1] += pay[1]
        self._shrink_pending(lp, un[0] - pay[0])
        s_p = pend_before - sum(x[1] for x in lp.pend)
        leaving = ppm >= PPM and floor_v == 0
        if prev == "member" and not leaving:
            # v2 s.2: capacity-sensitive detach
            delta = U * (pay[0] - s_p) * T // PPM
            c = self.ep[self.cur]
            I_hi = P + cdiv(U * c.dU - (PPM - U) * c.Eg, PPM)
            cap = cdiv(lp.base * I_hi, P)
            assert self.F(lp)[0] == F_pre - delta
            if delta == 0 or F_pre - delta >= cap:
                self.stats["f2_stay"] += 1
                if delta == 0:
                    self.stats["f2_counter_only"] += 1
                self.NLo -= delta
                self.NHi -= delta
                prior = lp.exitadj[1] if lp.exitadj[0] == self.cur else 0
                lp.exitadj = (self.cur, prior + delta)
                self._drop_j(lp)
                self._readd_pending(lp)
                return pay, rid
            self.stats["f2_detach"] += 1
        # every other case: v1 paths (the member's old J entries are removed by _remove)
        self._remove_after_payment(lp, prev)
        was_rolling = prev in ("member", "detached", "joining")
        if leaving:
            if was_rolling:
                self._set_rolling_links(lp, False)
            self._convert_current(lp, rolling=False)
            for g in list(lp.pos):
                self._to_range(lp, g, rolling=False)
            lp.status = "leaver"
            lp.left_at = t
        elif prev in ("member", "detached"):
            Fv, _ = self.F(lp, at=self.cur + 1)              # v1 amendment 1
            if Fv <= 0:
                self._set_rolling_links(lp, False)
                self._convert_current(lp, rolling=False)
                lp.status = "clipped"
            else:
                self._convert_current(lp, rolling=True)
                lp.status = "detached"
                # v2 amendment 1: credits its new range received earlier this epoch reached it through I, not N
                lp.credx = (self.cur, self._credits_this_epoch(lp))
                self._detach_pr(lp)
                self._readd_pending(lp)
        elif prev == "joining":
            if lp.pend:
                self._join_entries(lp)
            else:
                lp.status = "idle"
                lp.join_at = None
        return pay, rid

    def _remove_after_payment(self, lp, prev):
        """_remove with the status the LP had before the payment (its base, credits, PR and J entries)."""
        lp.status = prev
        self._remove(lp)

    def exit(self, t, o, ppm):
        return self._withdraw(t, o, ppm, lock=False)[0]

    def request(self, t, o, ppm):
        return self._withdraw(t, o, ppm, lock=True)

    def complete(self, t, rid):
        r = self.reqs.get(rid)
        if r is None:
            raise Bad("unknown or completed request")
        o, amts, mat = r
        if t < mat:
            raise Bad("not matured")
        del self.reqs[rid]
        lp = self.lps[o]
        lp.lock[0] -= amts[0]
        lp.lock[1] -= amts[1]
        lp.own[0] -= amts[0] * T
        lp.own[1] -= amts[1] * T
        self.holdings[0] -= amts[0]
        self.holdings[1] -= amts[1]
        lp.paid[0] += amts[0]
        lp.paid[1] += amts[1]
        return amts

    def release(self, t, o):
        """v2 s.3: releases every range of a leaver in one call."""
        self.roll(t)
        lp = self.lps.get(o)
        if lp is None:
            raise Bad("release not allowed")
        self.realize(o)                         # canonical state first (I-7): matured ranges are already own funds
        has_open = any(self.quotes[k].state == "fill" for g, (b, j) in lp.rng.items()
                       for k in self.ep[g].quotes[:j])
        if lp.status != "leaver" or not has_open or t < lp.left_at + RELEASE_AFTER:
            raise Bad("release not allowed")
        for g, (b, j) in lp.rng.items():
            for k in self.ep[g].quotes[:j]:
                if self.quotes[k].state == "res":
                    raise Bad("a reservation in the range is still open")
        paid1 = 0
        for g, (b, j) in list(lp.rng.items()):
            vo = sum(self.quotes[k].v for k in self.ep[g].quotes[:j] if self.quotes[k].state == "fill")
            paid1 += fdiv(b * vo, P * T)
            vU, vW, _ = self.range_vec(g, j)
            lp.own[0] += fdiv(b * vU, P)
            lp.own[1] += fdiv(b * vW, P)
            for k in self.ep[g].quotes[:j]:
                if self.quotes[k].state == "fill":
                    self.quotes[k].rel += b
            del lp.rng[g]
        self.holdings[1] -= paid1
        lp.paid[1] += paid1
        return [0, paid1]

    def claim(self, t, o):
        self.roll(t)
        lp = self.lps.get(o)
        if lp is None:
            raise Bad("unknown LP")
        self.realize(o)
        if lp.status != "leaver":
            raise Bad("claim is for leavers")
        un = self._unlocked_raw(lp)
        lp.own[0] -= un[0] * T
        lp.own[1] -= un[1] * T
        self.holdings[0] -= un[0]
        self.holdings[1] -= un[1]
        lp.paid[0] += un[0]
        lp.paid[1] += un[1]
        return un

    # ------------------------------------------------------------------ checks
    def pools(self):
        tot = [0, 0]
        for qt in self.quotes.values():
            if qt.state == "res":
                tot[0] += qt.q
            elif qt.state == "fill":
                tot[1] += qt.a - cdiv(qt.rel * qt.v, T * P)
        return tot

    def dust(self):
        pl = self.pools()
        out = []
        for i in (0, 1):
            s = sum(self.value(lp)[i] for lp in self.lps.values())
            out.append(self.holdings[i] * T - pl[i] * T - s)
        return out

    def members_base_sum(self):
        return sum(lp.base for lp in self.lps.values() if lp.status == "member" and lp.ckpt == self.cur)

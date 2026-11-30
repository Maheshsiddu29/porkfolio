"""B-E (epoch-batched compounding), indexed implementation of docs/engineering/P3B0B_EPOCH_SPEC.md version 1.

Integer arithmetic exactly as the specification states it: entitlement balances in fp (1 raw = T fp), per-unit
cohort vectors P-scaled, every rounding LP-disadvantaging, the base sum of each cohort carried as proven bounds
[Blo, Bhi]. Funding, fills and settlement read and write only global, cohort and quote records (`hot_lp_visits`
stays 0); LP work happens in realization and in the LP's own events. This module is the design under test and the
source of the Solidity prototype's expected outputs; `be_ideal.py` is the independent reference.

Section numbers in comments refer to the specification.
"""
from __future__ import annotations

from fractions import Fraction as Fr

PPM = 1_000_000
U = 900_000
T = 10**18
P = 10**36
DELAY = 12
TENURE = 86_400
EXIT_MATURITY = 3_600
RELEASE_AFTER = 3_600
PX = (10**18, 3 * 10**9)
JUNIT = U * T // PPM            # exact fp capacity per raw USDC activated (T / PPM is an integer)


class Refused(Exception):
    pass


class Bad(Exception):
    """A rejected call (double settlement, release by a non-leaver, ...)."""


def fdiv(a, b):
    return a // b


def cdiv(a, b):
    return -((-a) // b)


def V(a):
    return a[0] * PX[0] + a[1] * PX[1]


class Cohort:
    __slots__ = ("e", "Blo", "Bhi", "n", "dU", "dW", "Eg", "Rlo", "Rhi", "open", "ended", "matured_ep", "next", "C")

    def __init__(self, e, Blo, Bhi, n, C):
        self.e, self.Blo, self.Bhi, self.n, self.C = e, Blo, Bhi, n, C
        self.dU = self.dW = self.Eg = 0
        self.Rlo = self.Rhi = 0
        self.open = []              # open quote ids, funding order
        self.ended = False
        self.matured_ep = None      # active epoch in which its last open quote settled after it ended
        self.next = None


class Quote:
    __slots__ = ("k", "g", "sigma", "q", "Bhi", "pool", "state", "D", "rel", "rho", "settled_ep")

    def __init__(self, k, g, sigma, q, Bhi):
        self.k, self.g, self.sigma, self.q, self.Bhi = k, g, sigma, q, Bhi
        self.pool = [q, 0]
        self.state = "res"
        self.D = 0                  # bases of rolling explicit holders
        self.rel = 0                # released base
        self.rho = None
        self.settled_ep = None


class LP:
    def __init__(self, o, ckpt):
        self.o = o
        self.own = [0, 0]           # fp, signed
        self.lock = [0, 0]          # raw
        self.pend = []              # [act epoch, raw USDC] not yet activated
        self.lots = []              # [expiry, value]
        self.pos = {}               # g -> [b, dU, dW, Eg] (vector as of the boundary of ckpt)
        self.expl = {}              # k -> b
        self.status = "idle"        # member | detached | joining | clipped | leaver | idle
        self.base = 0               # base in the current epoch when member
        self.join_at = None
        self.pr = None              # (lo, hi) PR entry for the next boundary
        self.jmap = {}              # activation epoch -> (fp, count) this LP put into J
        self.ckpt = ckpt
        self.left_at = None
        self.paid = [0, 0]          # raw paid out (exits, completions, releases, claims)
        self.credx = (None, 0)      # (epoch, credits this epoch already removed from or never added to N)


class BE:
    def __init__(self, epoch_s):
        self.E = epoch_s
        self.cur = 0
        self.ep = {0: Cohort(0, 0, 0, 0, 1)}
        self.dV = {}
        self.NLo = self.NHi = self.PRlo = self.PRhi = 0
        self.nDet = 0
        self.J = {}                 # activation epoch -> [lo fp, hi fp, count]
        self.quotes = {}
        self.openCohorts = set()
        self.openQuotes = 0
        self.holdings = [0, 0]
        self.lps = {}
        self.reqs = {}
        self.next_rid = 1
        self.hot_lp_visits = 0
        self.log = []

    # ------------------------------------------------------------------ time
    def epoch(self, t):
        return t // self.E

    def act(self, t):
        return cdiv(t + DELAY, self.E)

    def roll(self, t):
        """Section 9.1."""
        en = self.epoch(t)
        if en <= self.cur:
            return
        c = self.ep[self.cur]
        C_new = 2 * (len(self.openCohorts) + 1) + self.openQuotes + 1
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
        self.log.append(("roll", en, nc.Blo, nc.Bhi, nc.n))

    def dv(self, g, e):
        return self.dV.setdefault((g, e), [0, 0, 0])

    # ------------------------------------------------------------------ hot path (section 6, 7)
    def fund(self, t, k, q):
        self.roll(t)
        if k in self.quotes:
            raise Bad("quote exists")
        c = self.ep[self.cur]
        if c.n == 0 or c.Blo <= 0:
            raise Refused("no capacity")
        sigma = cdiv(q * T * P, c.Blo)
        if sigma > P + fdiv(U * c.dU - (PPM - U) * c.Eg, PPM):
            raise Refused("capacity")
        c.dU -= sigma
        c.Eg += sigma
        d = self.dv(self.cur, self.cur)
        d[0] -= sigma
        d[2] += sigma
        self.quotes[k] = Quote(k, self.cur, sigma, q, c.Bhi)
        c.open.append(k)
        self.openQuotes += 1
        self.openCohorts.add(self.cur)
        return sigma

    def fill(self, t, k, a):
        self.roll(t)
        qt = self.quotes.get(k)
        if qt is None or qt.state != "res":
            raise Bad("fill of a quote not reserved")
        self.holdings[0] -= qt.q
        self.holdings[1] += a
        qt.pool = [0, a]
        qt.state = "fill"

    def settle(self, t, k, kind, back=None):
        self.roll(t)
        qt = self.quotes.get(k)
        if qt is None or qt.state == "done":
            raise Bad("settled twice or unknown")
        if kind == "recycle":
            if qt.state != "fill":
                raise Bad("recycle of an unfilled quote")
            self.holdings[1] -= qt.pool[1]
            self.holdings[0] += back
            qt.pool = [back, 0]
        elif kind == "lapse":
            if qt.state != "res":
                raise Bad("lapse of a filled quote")
        elif kind == "recover":
            if qt.state != "fill":
                raise Bad("recovery of an unfilled quote")
        Bk = qt.Bhi - qt.rel
        rho = [fdiv(qt.pool[i] * T * P, Bk) if Bk > 0 else 0 for i in (0, 1)]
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
        if qt.D:
            self.NLo += fdiv(qt.D * num, PPM * P)
            self.NHi += cdiv(qt.D * num, PPM * P)
        qt.rho = rho
        qt.state = "done"
        qt.settled_ep = self.cur
        qt.pool = [0, 0]
        cg.open.remove(k)
        self.openQuotes -= 1
        if not cg.open:
            self.openCohorts.discard(g)
            if cg.ended:
                cg.matured_ep = self.cur
        return rho

    # ------------------------------------------------------------------ valuation (section 5)
    def _vec_now(self, lp, g):
        b, dU, dW, Eg = lp.pos[g]
        d = self.dV.get((g, self.cur), (0, 0, 0)) if lp.ckpt == self.cur else (0, 0, 0)
        return b, dU + d[0], dW + d[1], Eg + d[2]

    def value(self, lp, exact=False, bnd=False):
        """(usdc fp, weth fp, E fp, terms). Default: at the current time (the LP must be realized). bnd=True: at the
        boundary of the LP's checkpoint epoch (positions at their stored boundary vectors; explicit stakes settled
        in or after that epoch still open). exact=True returns Fractions (F*), no rounding."""
        assert bnd or lp.ckpt == self.cur
        u, w = Fr(lp.own[0]) if exact else lp.own[0], Fr(lp.own[1]) if exact else lp.own[1]
        Ev = Fr(0) if exact else 0
        for g in lp.pos:
            b, dU, dW, Eg = lp.pos[g] if bnd else self._vec_now(lp, g)
            if exact:
                u += Fr(b * dU, P)
                w += Fr(b * dW, P)
                Ev += Fr(b * Eg, P)
            else:
                u += fdiv(b * dU, P)
                w += fdiv(b * dW, P)
                Ev += cdiv(b * Eg, P)
        nopen = 0
        for k, b in lp.expl.items():
            qt = self.quotes[k]
            if qt.state == "done" and not (bnd and qt.settled_ep >= lp.ckpt):
                if exact:
                    u += Fr(b * qt.rho[0], P)
                    w += Fr(b * qt.rho[1], P)
                else:
                    u += fdiv(b * qt.rho[0], P)
                    w += fdiv(b * qt.rho[1], P)
            else:
                nopen += 1
                Ev += Fr(b * qt.sigma, P) if exact else cdiv(b * qt.sigma, P)
        return u, w, Ev, 2 * len(lp.pos) + nopen + 1

    def pending_after(self, lp, e):
        """Raw USDC of deposits not activated by boundary e."""
        return sum(x[1] for x in lp.pend if x[0] > e)

    def F(self, lp, exact=False, at=None, bnd=False):
        """Accounted capacity F (or exact F*) at the current time (bnd=True: at the boundary of the LP's checkpoint
        epoch); pending = not activated by epoch `at` (default: the current epoch, i.e. still pending now)."""
        u, w, Ev, c = self.value(lp, exact, bnd)
        e = self.cur if at is None else at
        un = u - lp.lock[0] * T - self.pending_after(lp, e) * T
        if exact:
            return (U * un - (PPM - U) * Ev) / PPM, c
        return fdiv(U * un - (PPM - U) * Ev, PPM), c

    # ------------------------------------------------------------------ realization (section 9.2)
    def lp(self, o):
        if o not in self.lps:
            self.lps[o] = LP(o, self.cur)
        return self.lps[o]

    def rolling(self, lp):
        return lp.status in ("member", "detached") or (lp.status == "joining")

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
            for k in list(lp.expl):
                qt = self.quotes[k]
                if qt.state == "done" and qt.settled_ep <= ep_:
                    b = lp.expl.pop(k)
                    lp.own[0] += fdiv(b * qt.rho[0], P)
                    lp.own[1] += fdiv(b * qt.rho[1], P)
            for g in list(lp.pos):
                cg = self.ep[g]
                if cg.matured_ep is not None and cg.matured_ep <= ep_:
                    b, dU, dW, Eg = lp.pos.pop(g)
                    assert Eg == 0
                    lp.own[0] += fdiv(b * dU, P)
                    lp.own[1] += fdiv(b * dW, P)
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

    # ------------------------------------------------------------------ contributions to the next boundary (9.3)
    def _credits_this_epoch(self, lp):
        """Exact capacity credits o received this epoch through R (older positions) and D (explicit), as Fraction."""
        x = Fr(0)
        if lp.status in ("member", "detached"):
            for g, pv in lp.pos.items():
                if g < self.cur:
                    d = self.dV.get((g, self.cur), (0, 0, 0))
                    x += Fr(pv[0] * (U * d[0] - (PPM - U) * d[2]), PPM * P)
            for k, b in lp.expl.items():
                qt = self.quotes[k]
                if qt.state == "done" and qt.settled_ep == self.cur:
                    x += Fr(b * (U * qt.rho[0] + (PPM - U) * qt.sigma), PPM * P)
        return x

    def _remove(self, lp):
        """Removes all of lp's contributions to the next boundary's aggregates; returns its previous status."""
        st = lp.status
        c = self.ep[self.cur]
        if st == "member":
            c.Blo -= lp.base
            c.Bhi -= lp.base
            c.n -= 1
        if st in ("member", "detached"):
            tot = self._credits_this_epoch(lp)
            x = tot - (lp.credx[1] if lp.credx[0] == self.cur else 0)
            self.NLo -= -((-x.numerator) // x.denominator)       # ceil
            self.NHi -= x.numerator // x.denominator              # floor
            lp.credx = (self.cur, tot)
        if st == "detached" or (st == "joining" and lp.pr is not None):
            self.PRlo -= lp.pr[0]
            self.PRhi -= lp.pr[1]
            self.nDet -= 1
            lp.pr = None
        for a, (lo, hi, cnt) in lp.jmap.items():
            self.J[a][0] -= lo
            self.J[a][1] -= hi
            self.J[a][2] -= cnt
        lp.jmap = {}
        return st

    def _set_rolling_links(self, lp, on):
        """R_g for older positions and D_k for open explicit stakes follow whether lp is rolling."""
        sgn = 1 if on else -1
        for g, pv in lp.pos.items():
            if g < self.cur and self.ep[g].ended:
                self.ep[g].Rlo += sgn * pv[0]
                self.ep[g].Rhi += sgn * pv[0]
        for k, b in lp.expl.items():
            if self.quotes[k].state != "done":
                self.quotes[k].D += sgn * b

    def _convert_current(self, lp, rolling):
        """A member leaving membership mid-epoch: its current-epoch position becomes own balances plus explicit
        stakes in the cohort's open quotes."""
        if self.cur not in lp.pos:
            return
        b, dU, dW, Eg = self._vec_now(lp, self.cur)
        del lp.pos[self.cur]
        lp.own[0] += fdiv(b * dU, P)          # contributions so far (open stakes are inside dU) and settled results
        lp.own[1] += fdiv(b * dW, P)
        for k in self.ep[self.cur].open:
            lp.expl[k] = b
            if rolling:
                self.quotes[k].D += b
        # the open stakes were inside dU as -sigma: own already reflects the USDC that left; E comes from expl

    def _convert_all_positions(self, lp):
        """A leaver: every position with open quotes becomes own balances plus explicit stakes (so that release
        works on explicit stakes only)."""
        for g in list(lp.pos):
            b, dU, dW, Eg = self._vec_now(lp, g)
            del lp.pos[g]
            lp.own[0] += fdiv(b * dU, P)
            lp.own[1] += fdiv(b * dW, P)
            for k in self.ep[g].open:
                lp.expl[k] = b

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
        """An LP with no credit-bearing state joins at its first activation: its current capacity F (constant until
        then: nothing it holds can change) and each pending deposit, counted once."""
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
        """Anything that can still change o's capacity: a position in a cohort with open quotes, or an open
        explicit stake."""
        return any(self.ep[g].open for g in lp.pos) or any(self.quotes[k].state != "done" for k in lp.expl)

    # ------------------------------------------------------------------ LP events (sections 4.1, 10)
    def deposit(self, t, o, amts):
        self.roll(t)
        lp = self.lp(o)
        self.realize(o)
        self.holdings[0] += amts[0]
        self.holdings[1] += amts[1]
        lp.own[0] += amts[0] * T
        lp.own[1] += amts[1] * T
        if any(amts):
            lp.lots.append([t + TENURE, V(amts)])
        a = self.act(t)
        if lp.status in ("member", "detached"):
            if amts[0]:
                lp.pend.append([a, amts[0]])
                self._add_j(lp, a, amts[0] * JUNIT, amts[0] * JUNIT, 0)
            return
        if lp.status == "joining":
            if amts[0]:
                lp.pend.append([a, amts[0]])
                self._add_j(lp, a, amts[0] * JUNIT, amts[0] * JUNIT, 0)
            return
        # idle, clipped or leaver
        if lp.status == "leaver":
            lp.status = "clipped"
            lp.left_at = None
        if amts[0]:
            lp.pend.append([a, amts[0]])
        if not self._has_credit_state(lp) and lp.status != "member":
            # idle: joins at its activation epoch, counted in J
            if lp.pend:
                self._remove(lp)
                lp.status = "joining"
                lp.pr = None
                self._join_entries(lp)
            return
        self._try_rejoin(t, lp)

    def _try_rejoin(self, t, lp):
        """Rejoin request of a clipped LP (with any pending deposits counted as activated by cur + 1)."""
        if t > (self.cur + 1) * self.E - DELAY:
            return False
        Fv, _ = self.F(lp, at=self.cur + 1)
        if Fv <= 0:
            return False
        self._remove(lp)
        lp.status = "detached"                 # rolling, member from cur + 1
        self._set_rolling_links(lp, True)
        lp.credx = (self.cur, self._credits_this_epoch(lp))   # credits so far are inside F, not in N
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

    def _limit(self, lp, want, t, E_fp):
        need = V(want)
        floor_v = sum(x[1] for x in lp.lots if x[0] > t)
        h = V(self._unlocked_raw(lp)) + fdiv(E_fp, T) * PX[0] - floor_v
        if need <= h:
            return list(want), floor_v
        if h <= 0:
            return [0, 0], floor_v
        return [want[i] * h // need for i in (0, 1)], floor_v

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
        un = self._unlocked_raw(lp)
        want = un if ppm >= PPM else [x * ppm // PPM for x in un]
        _, _, E_fp, _ = self.value(lp)
        pay, floor_v = self._limit(lp, want, t, E_fp)
        if not any(pay):
            return pay, None
        prev = self._remove(lp)
        was_rolling = prev in ("member", "detached", "joining")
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
        leaving = ppm >= PPM and floor_v == 0
        if leaving:
            if was_rolling:
                self._set_rolling_links(lp, False)
            self._convert_current(lp, rolling=False)
            self._convert_all_positions(lp)
            lp.status = "leaver"
            lp.left_at = t
        elif prev in ("member", "detached"):
            Fv, _ = self.F(lp, at=self.cur + 1)       # spec amendment 1
            if Fv <= 0:
                self._set_rolling_links(lp, False)
                self._convert_current(lp, rolling=False)
                lp.status = "clipped"
            else:
                self._convert_current(lp, rolling=True)
                lp.status = "detached"
                self._detach_pr(lp)
                self._readd_pending(lp)
        elif prev == "joining":
            if lp.pend:
                self._join_entries(lp)
            else:
                lp.status = "idle"
                lp.join_at = None
        # clipped / idle / leaver stay as they are
        return pay, rid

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

    def release(self, t, k, o):
        lp = self.lps.get(o)
        qt = self.quotes.get(k)
        if lp is None or qt is None or lp.status != "leaver" or k not in lp.expl or qt.state != "fill" \
                or t < lp.left_at + RELEASE_AFTER:
            raise Bad("release not allowed")
        b = lp.expl.pop(k)
        Bk = qt.Bhi - qt.rel
        part = [fdiv(qt.pool[i] * b, Bk) for i in (0, 1)]
        qt.pool = [qt.pool[i] - part[i] for i in (0, 1)]
        qt.rel += b
        self.holdings[0] -= part[0]
        self.holdings[1] -= part[1]
        lp.paid[0] += part[0]
        lp.paid[1] += part[1]
        # the leaver keeps its contribution (inside own) and drops k's commitment and result
        return part

    def claim(self, t, o):
        self.roll(t)
        lp = self.lps[o]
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

    # ------------------------------------------------------------------ checks (section 12)
    def pools(self):
        tot = [0, 0]
        for qt in self.quotes.values():
            if qt.state != "done":
                tot[0] += qt.pool[0]
                tot[1] += qt.pool[1]
        return tot

    def dust(self):
        """I-1 rearranged: holdings x T - open pools x T - sum of LP fp balances (all LPs must be realized)."""
        pl = self.pools()
        out = []
        for i in (0, 1):
            s = sum(self.value(lp)[i] for lp in self.lps.values())
            out.append(self.holdings[i] * T - pl[i] * T - s)
        return out

    def members_base_sum(self):
        return sum(lp.base for lp in self.lps.values() if lp.status == "member" and lp.ckpt == self.cur)

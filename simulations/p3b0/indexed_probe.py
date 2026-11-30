"""P3B-0 probe: can rule X be computed with global indexes and lazy per-owner checkpoints?

Runs small adversarial traces (2-5 LPs) through four books and reports every funding split, settlement, exit and
final account:

  RX    the frozen rule-X book itself (`simulations/v4sim/p2/claims.py` at the P2-5B freeze 2778d87, extracted with
        `git show` and checked against its git blob id; proportional funding, u = 0.9, 12 s activation delay,
        86,400 s deposit lots). Integer arithmetic, floor plus largest remainder. This is the specification.
  RXR   the same rule on exact rationals (no rounding at all). It is the best any index could do numerically: the
        difference RX - RXR is pure rounding.
  IN    a direct transplant of Liquity's stability-pool index: capacity is a running product P (exact for funding,
        because funding f = alpha a lowers every capacity by the same factor), and a quote's result is credited at
        settlement through a sum S to the capacity present at settlement. O(1) per quote, no per-LP work.
  IF    the funding-indexed refinement: each quote stores its normalized stake sigma_k = alpha_k P(before k); an LP's
        stake in quote k is (its checkpoint capacity / P at its checkpoint) * sigma_k, only for quotes funded after
        its checkpoint, so per-quote ownership is exact in rationals. Settled proceeds do not compound into the LP's
        capacity until the LP's own next event (realization). O(1) global work per quote; O(open quotes) per LP
        realization.
  IO    rule X on rationals computed with global linear maps for "attached" LPs and explicit work only for clipped,
        activation-window and leaving LPs (class `Operators`). Asserted equal to RXR, LP by LP and quote by quote.

Every trace's frozen-book log is also written to test/fixtures/p3b0/<trace>.bin in the P3A fixture format, for
`test/model/P3B0Counterexamples.t.sol` to replay against ClaimsBookModel.

Then it computes three standalone counterexamples (largest remainder, zero-clip crossing, activation window) and a
rank probe for compounding with overlapping quotes. Output: docs/engineering/data/P3B0_PROBE.json and a printed
summary. Nothing in the research worktree is written.

    python3 -I -B simulations/p3b0/indexed_probe.py <v4sim worktree>
"""
from __future__ import annotations

import hashlib
import importlib
import json
import os
import random
import subprocess
import sys
import tempfile
from fractions import Fraction as F

FREEZE = "2778d87"
BLOBS = {"core.py": "ecca6f1b69cc35f8cb91acebf905b79404be9129", "claims.py": "d896e29132ac8017a033796cc29ae09db65da98f"}
PPM = 1_000_000
U = 900_000
DELAY = 12
TENURE = 86_400
PX = (10**18, 3 * 10**9)
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "..", "docs", "engineering", "data", "P3B0_PROBE.json")
FIXTURES = os.path.join(HERE, "..", "..", "test", "fixtures", "p3b0")


def V(a):
    return a[0] * PX[0] + a[1] * PX[1]


# ---------------------------------------------------------------------------------------------- frozen rule X (RX)
def load_frozen(v4sim):
    tmp = tempfile.mkdtemp(prefix="p3b0-frozen-")
    pkg = os.path.join(tmp, "frozen_p2")
    os.mkdir(pkg)
    open(os.path.join(pkg, "__init__.py"), "w").close()
    for f, blob in BLOBS.items():
        data = subprocess.run(["git", "-C", v4sim, "show", f"{FREEZE}:simulations/v4sim/p2/{f}"], check=True,
                              capture_output=True).stdout
        got = hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
        if got != blob:
            raise SystemExit(f"{f}: blob {got} is not the frozen {blob}")
        with open(os.path.join(pkg, f), "wb") as fh:
            fh.write(data)
    sys.path.insert(0, tmp)
    return importlib.import_module("frozen_p2.claims")


class StubLedger:
    """Only what ClaimsBook reads or writes: backing, reservations, flows, and a frozen share placeholder."""

    def __init__(self):
        self.B, self.R, self.deposited, self.withdrawn = [0, 0], [0, 0], [0, 0], [0, 0]
        self.S, self.shares_of, self.requests, self.now, self.w_fixed = 1, {"__book__": 1}, {}, 0, None

    def deposit_amounts(self, a):
        for i in (0, 1):
            self.B[i] += a[i]
            self.deposited[i] += a[i]

    def withdraw_amounts(self, a):
        for i in (0, 1):
            self.B[i] -= a[i]
            self.withdrawn[i] += a[i]


class RX:
    """Adapter around the frozen ClaimsBook; the driver's ledger moves mirror the engine's."""
    name = "RX"

    def __init__(self, C):
        self.L = StubLedger()
        self.b = C.ClaimsBook(self.L, U, DELAY, log=True, funding="proportional", tenure_s=TENURE)
        self.b.val = V

    def dep(self, t, o, a):
        self.b.deposit(o, list(a), t)

    def exit(self, t, o, ppm):
        return self.b.redeem(o, ppm, t) or [0, 0]

    def fund(self, t, k, q):
        if q > self.b.fundable(t):
            self.b.refused(q, t)
            return None
        self.L.R[0] += q
        return dict(self.b.fund(k, None, q, t).fund)

    def fill(self, t, k, a):
        q = self.b.com[k].q
        self.L.R[0] -= q
        self.L.B[0] -= q
        self.L.B[1] += a
        self.b.fill(k, a, t)

    def recycle(self, t, k, back):
        c = self.b.com[k]
        self.L.B[1] -= c.pool[1]
        self.L.B[0] += back
        return self.b.recycle(k, c.pool[1], back, t)

    def lapse(self, t, k):
        self.L.R[0] -= self.b.com[k].q
        return self.b.lapse(k, t)

    def recover(self, t, k):
        return self.b.recover(k, t)

    def release(self, t, k, o):
        got = self.b.release(k, o, t)
        return got[0] if got else None

    def fundable(self, t):
        return self.b.fundable(t)

    def accounts(self, t):
        out = {}
        for o, f in self.b.free.items():
            if o is None:
                continue
            stakes = {k: c.fund[o] for k, c in self.b.com.items() if o in c.fund}
            out[o] = {"free": list(f), "stakes": stakes, "cap": self.b.caps(t).get(o, (0, 0))[0]}
        return out

    def check(self):
        self.b.check()


# ------------------------------------------------------------------------------------- rule X on rationals (RXR)
class RXR:
    """Rule X with every division exact. Same state and order of operations as the frozen book."""
    name = "RXR"

    def __init__(self):
        self.free, self.E, self.com, self.tr, self.lots, self.leaving = {}, {}, {}, {}, {}, set()
        self.paid = {}

    def _pending(self, o, t):
        tr = [x for x in self.tr.get(o, []) if x[0] + DELAY > t]
        self.tr[o] = tr
        return sum((x[1] for x in tr), F(0))

    def caps(self, o, t):
        un = self.free[o][0]
        if un <= 0:
            return F(0), F(0)
        a = (U * un - (PPM - U) * self.E.get(o, 0)) / PPM
        if a <= 0:
            return F(0), F(0)
        pend = min(self._pending(o, t), un)
        ac = min(a, un - pend)
        return ac, min(a - ac, pend)

    def fundable(self, t):
        return sum((self.caps(o, t)[0] for o in self.free), F(0))

    def dep(self, t, o, a):
        f = self.free.setdefault(o, [F(0), F(0)])
        f[0] += a[0]
        f[1] += a[1]
        if a[0]:
            self.tr.setdefault(o, []).append([t, F(a[0])])
        self.lots.setdefault(o, []).append([t + TENURE, V(a)])
        self.leaving.discard(o)

    def floor_value(self, o, t):
        return sum((x[1] for x in self.lots.get(o, []) if x[0] > t), 0)

    def exit(self, t, o, ppm):
        un = list(self.free[o])
        want = un if ppm >= PPM else [x * ppm / PPM for x in un]
        need = V(want)
        h = V(un) + self.E.get(o, 0) * PX[0] - self.floor_value(o, t)
        amts = want if need <= h else ([F(0), F(0)] if h <= 0 else [x * h / need for x in want])
        if not any(amts):
            return [F(0), F(0)]
        for i in (0, 1):
            self.free[o][i] -= amts[i]
        self._shrink(o, self.free[o][0], t)
        if ppm >= PPM and self.floor_value(o, t) == 0:
            self.leaving.add(o)
        self._pay(o, amts)
        return amts

    def _shrink(self, o, keep, t):
        self._pending(o, t)
        tr = self.tr.get(o, [])
        over = sum((x[1] for x in tr), F(0)) - max(F(0), keep)
        while over > 0 and tr:
            take = min(over, tr[-1][1])
            tr[-1][1] -= take
            over -= take
            if tr[-1][1] == 0:
                tr.pop()

    def _pay(self, o, a):
        p = self.paid.setdefault(o, [F(0), F(0)])
        p[0] += a[0]
        p[1] += a[1]

    def fund(self, t, k, q):
        caps = {o: self.caps(o, t)[0] for o in self.free}
        A = sum(caps.values(), F(0))
        if q <= 0 or q > A:
            return None
        fund = {o: q * c / A for o, c in caps.items() if c > 0}
        for o, x in fund.items():
            self.free[o][0] -= x
            self.E[o] = self.E.get(o, 0) + x
        self.com[k] = {"q": F(q), "pool": [F(q), F(0)], "fund": fund}
        return dict(fund)

    def fill(self, t, k, a):
        self.com[k]["pool"] = [F(0), F(a)]

    def recycle(self, t, k, back):
        self.com[k]["pool"] = [F(back), F(0)]
        return self._settle(k)

    def lapse(self, t, k):
        return self._settle(k)

    def recover(self, t, k):
        return self._settle(k)

    def _settle(self, k):
        c = self.com.pop(k)
        parts = {}
        for o, f in c["fund"].items():
            p = [c["pool"][i] * f / c["q"] for i in (0, 1)]
            parts[o] = p
            self.E[o] -= f
            if o in self.leaving:
                self._pay(o, p)
            else:
                self.free[o][0] += p[0]
                self.free[o][1] += p[1]
        return parts

    def release(self, t, k, o):
        c = self.com[k]
        f = c["fund"].pop(o)
        part = [c["pool"][i] * f / c["q"] for i in (0, 1)]
        c["pool"] = [c["pool"][i] - part[i] for i in (0, 1)]
        c["q"] -= f
        self.E[o] -= f
        self._pay(o, part)
        return part

    def accounts(self, t):
        return {o: {"free": list(f), "stakes": {k: c["fund"][o] for k, c in self.com.items() if o in c["fund"]},
                    "cap": self.caps(o, t)[0]} for o, f in self.free.items()}

    def check(self):
        pass


# -------------------------------------------------------------------------- indexed candidates (IN, IF), rationals
class Indexed:
    """Global running product P over funding (capacity a -> a (1 - alpha) for every active LP), lazy per-LP
    checkpoints, deferred compounding (settled proceeds become capacity only at the LP's own next event).

    mode "IN": a quote's result is credited at settlement to the capacity present at settlement (Liquity's S).
    mode "IF": a quote's result is credited to the capacity that funded it: sigma_k = alpha_k P(before k) is stored at
               funding, and an LP's stake in k is base * sigma_k for every quote funded after the LP's checkpoint.

    Per LP: base = checkpoint active capacity / P at the checkpoint; optional pending part (activates DELAY s after
    the deposit; merged into the product at the first funding after that, which records P, the sums and the open
    quotes at the merge, exactly like a checkpoint); explicit stakes in the quotes that were open at the checkpoint.
    Global: P, A (sum of active capacity), Sfund = sum of sigma over funded quotes, S[2] = sum of sigma * result per
    unit over settled quotes (IF) or sum of P * pool / A at settlement (IN). All updates are O(1) per quote except
    the realization of one LP (O(open quotes))."""

    def __init__(self, mode):
        assert mode in ("IN", "IF")
        self.name = mode
        self.mode = mode
        self.P = F(1)
        self.A = F(0)
        self.Sfund = F(0)
        self.S = [F(0), F(0)]
        self.q = {}            # k -> dict(q, pool, sigma, open, r) ; r = result per unit stake after settlement
        self.acct = {}         # o -> realized state and checkpoint
        self.cohorts = []      # pending parts waiting to be merged: [act_t, o]
        self.paid = {}
        self.leaving = set()
        self.lots, self.tr = {}, {}

    # --- LP-side helpers (Rule X capacity formula on the realized state)
    def _pending(self, o, t):
        tr = [x for x in self.tr.get(o, []) if x[0] + DELAY > t]
        self.tr[o] = tr
        return sum((x[1] for x in tr), F(0))

    def _caps_of_state(self, o, t, un, E):
        if un <= 0:
            return F(0), F(0), None
        a = (U * un - (PPM - U) * E) / PPM
        if a <= 0:
            return F(0), F(0), None
        pend = min(self._pending(o, t), un)
        ac = min(a, un - pend)
        pc = min(a - ac, pend)
        act = min(x[0] for x in self.tr[o]) + DELAY if pc > 0 else None
        return ac, pc, act

    def _bases(self, s):
        """(base, P0, Sfund0, S0, open set at start) for each normalized-capacity part of an LP."""
        out = [(s["c0"] / s["P0"], s["Sfund0"], s["S0"], s["open0"])] if s["c0"] else []
        if s["pm"] is not None:
            pm = s["pm"]
            out.append((s["pc0"] / pm["P"], pm["Sfund"], pm["S"], pm["open"]))
        return out

    def _realize(self, o, t):
        """Brings o's realized state up to date. Returns its current capacity before the new checkpoint."""
        s = self.acct[o]
        free, stakes = s["free"], s["stakes"]
        cur = F(0)
        for base, Sf0, S0, open0 in self._bases(s):
            # stakes funded since the part started
            free[0] -= base * (self.Sfund - Sf0)
            for k, d in self.q.items():
                if d["fund_seq"] > (S0[2]) and d["open"]:
                    stakes[k] = stakes.get(k, F(0)) + base * d["sigma"]
            # proceeds of settled quotes funded since the part started
            gain = [self.S[i] - S0[i] for i in (0, 1)]
            if self.mode == "IF":
                for k in open0:
                    d = self.q[k]
                    if not d["open"]:
                        gain = [gain[i] - d["sigma"] * d["r"][i] for i in (0, 1)]
            for i in (0, 1):
                self._credit(o, free, i, base * gain[i])
            cur += base * self.P
        # explicit stakes of quotes that have settled (IF: own result; IN: the explicit stake's result is in S)
        for k in list(stakes):
            d = self.q[k]
            if not d["open"]:
                if self.mode == "IF" and k in s["explicit"]:
                    for i in (0, 1):
                        self._credit(o, free, i, stakes[k] * d["r"][i])
                del stakes[k]
        s["E"] = sum(stakes.values(), F(0))
        s["explicit"] = set(stakes)
        return cur

    def _credit(self, o, free, i, x):
        if o in self.leaving:
            self.paid.setdefault(o, [F(0), F(0)])[i] += x
        else:
            free[i] += x

    def _checkpoint(self, o, t):
        s = self.acct[o]
        if s["pm"] is None and s["pc0"]:
            self.cohorts = [c for c in self.cohorts if c[1] != o]       # unmerged pending part leaves with the LP
        ac, pc, act = self._caps_of_state(o, t, s["free"][0], s["E"])
        s.update(c0=ac, P0=self.P, Sfund0=self.Sfund, S0=[self.S[0], self.S[1], self.seq],
                 open0=[k for k, d in self.q.items() if d["open"]], pc0=pc, pm=None)
        self.A += ac
        if pc:
            self.cohorts.append([act, o])

    def _touch(self, o, t):
        if o not in self.acct:
            self.acct[o] = {"free": [F(0), F(0)], "stakes": {}, "explicit": set(), "E": F(0), "c0": F(0),
                            "P0": F(1), "Sfund0": F(0), "S0": [F(0), F(0), 0], "open0": [], "pc0": F(0), "pm": None}
            return
        cur = self._realize(o, t)
        self.A -= cur

    seq = 0

    def _merge(self, t):
        keep = []
        for act, o in self.cohorts:
            if act <= t:
                s = self.acct[o]
                s["pm"] = {"P": self.P, "Sfund": self.Sfund, "S": [self.S[0], self.S[1], self.seq],
                           "open": [k for k, d in self.q.items() if d["open"]]}
                self.A += s["pc0"]
            else:
                keep.append([act, o])
        self.cohorts = keep

    # --- operations
    def dep(self, t, o, a):
        self._touch(o, t)
        s = self.acct[o]
        s["free"][0] += a[0]
        s["free"][1] += a[1]
        if a[0]:
            self.tr.setdefault(o, []).append([t, F(a[0])])
        self.lots.setdefault(o, []).append([t + TENURE, V(a)])
        self.leaving.discard(o)
        self._checkpoint(o, t)

    def exit(self, t, o, ppm):
        self._touch(o, t)
        s = self.acct[o]
        un = list(s["free"])
        want = un if ppm >= PPM else [x * ppm / PPM for x in un]
        need = V(want)
        floor = sum((x[1] for x in self.lots.get(o, []) if x[0] > t), 0)
        h = V(un) + s["E"] * PX[0] - floor
        amts = want if need <= h else ([F(0), F(0)] if h <= 0 else [x * h / need for x in want])
        for i in (0, 1):
            s["free"][i] -= amts[i]
        RXR._shrink(self, o, s["free"][0], t)
        if ppm >= PPM and floor == 0:
            self.leaving.add(o)
        p = self.paid.setdefault(o, [F(0), F(0)])
        p[0] += amts[0]
        p[1] += amts[1]
        self._checkpoint(o, t)
        return amts

    def fundable(self, t):
        self._merge(t)
        return self.A

    def fund(self, t, k, q):
        self._merge(t)
        if q <= 0 or q > self.A:
            return None
        alpha = F(q) / self.A
        assert alpha < 1, "alpha = 1 needs an epoch reset (Liquity) - not exercised by these traces"
        self.seq += 1
        sigma = alpha * self.P
        self.q[k] = {"q": F(q), "pool": [F(q), F(0)], "sigma": sigma, "open": True, "r": None, "fund_seq": self.seq}
        self.Sfund += sigma
        self.P *= (1 - alpha)
        self.A -= q
        # the split is implicit; report it by evaluating every LP's stake (measurement only, not part of the index)
        return {o: v for o, v in self._stakes_in(k).items() if v}

    def _stakes_in(self, k):
        out = {}
        d = self.q[k]
        for o, s in self.acct.items():
            v = s["stakes"].get(k, F(0)) if k in s["explicit"] else F(0)
            for base, Sf0, S0, open0 in self._bases(s):
                if d["fund_seq"] > S0[2]:
                    v += base * d["sigma"]
            out[o] = v
        return out

    def fill(self, t, k, a):
        self.q[k]["pool"] = [F(0), F(a)]

    def recycle(self, t, k, back):
        self.q[k]["pool"] = [F(back), F(0)]
        return self._settle(t, k)

    def lapse(self, t, k):
        return self._settle(t, k)

    def recover(self, t, k):
        return self._settle(t, k)

    def _settle(self, t, k):
        self._merge(t)
        d = self.q[k]
        parts = {o: [v * d["pool"][i] / d["q"] for i in (0, 1)] for o, v in self._stakes_in(k).items() if v}
        d["r"] = [d["pool"][i] / d["q"] for i in (0, 1)]
        if self.mode == "IF":
            for i in (0, 1):
                self.S[i] += d["sigma"] * d["r"][i]
        else:
            # Liquity: the result goes to the capacity present now, pro rata (S per unit of normalized capacity)
            assert self.A > 0
            for i in (0, 1):
                self.S[i] += self.P * d["pool"][i] / self.A
            parts = None
        d["open"] = False
        return parts

    def release(self, t, k, o):
        self._touch(o, t)
        s = self.acct[o]
        d = self.q[k]
        f = s["stakes"].pop(k)
        s["explicit"].discard(k)
        part = [d["pool"][i] * f / d["q"] for i in (0, 1)]
        d["pool"] = [d["pool"][i] - part[i] for i in (0, 1)]
        d["q"] -= f
        p = self.paid.setdefault(o, [F(0), F(0)])
        p[0] += part[0]
        p[1] += part[1]
        self._checkpoint(o, t)
        return part

    def accounts(self, t):
        """Realizes every LP (measurement only) and returns its state."""
        out = {}
        for o in list(self.acct):
            self._touch(o, t)
            s = self.acct[o]
            self._checkpoint(o, t)
            out[o] = {"free": list(s["free"]), "stakes": dict(s["stakes"]), "cap": s["c0"]}
        return out

    def check(self):
        pass


# ------------------------------------------------------------- exact rational construction with global operators (IO)
class Operators:
    """Rule X on rationals with no per-LP work for passive LPs.

    An attached LP is one whose capacity is positive, with no pending deposit and not leaving. Between its own
    events, its state x = (free USDC un, free WETH w, stake s_k in every open quote k) evolves by global linear maps
    that are the same for every attached LP:
        fund k  (alpha = q / A):  f = alpha * (u un - (1 - u) sum_k s_k) / 1e6;  un -= f;  s_k = f
        settle k (r = pool / q):  un += r_0 s_k;  w += r_1 s_k;  s_k = 0
    Capacity stays positive under both maps, so an attached LP stays attached until its own next event. The global
    log of maps is all an attached LP needs: its state now is the composition of the maps since its checkpoint
    applied to its checkpoint state. This class composes them by replay (O(maps since the checkpoint)); a segment
    tree over the log gives the same result in O((2 + m)^2 log Q) for m open quotes and Q maps (P3B0 proof, section 5).

    Detached LPs leave the linear regime and are handled one by one, which is the only per-LP work:
      clipped  (capacity <= 0 after its own exit, lock or transfer): does not fund; each settlement of a quote it
               holds credits it explicitly and re-attaches it when its capacity turns positive
      window   (pending deposit, 12 s): funds with min(a, un - pending), explicitly, at every funding in the window;
               attached at the first event after its activation
      leaver   (left entirely): settlement parts paid out; release pays its part early
    Global aggregates: A_att (attached capacity), att[k] (attached stake in k), det[k] (detached stakes in k).
    """
    name = "IO"

    def __init__(self):
        self.log = []                      # global maps
        self.A = F(0)                      # attached capacity
        self.q = {}                        # k -> {q, pool, att, det: {o: stake}, open}
        self.acct = {}                     # o -> {un, w, s: {k: stake}, n0, mode}
        self.window = set()
        self.leaving, self.paid, self.lots, self.tr = set(), {}, {}, {}
        self.work = {"replayed_maps": 0, "max_backlog": 0, "detached_settle_visits": 0, "window_fund_visits": 0}

    _pending = Indexed._pending

    def _a(self, x):
        return (U * x["un"] - (PPM - U) * sum(x["s"].values(), F(0))) / PPM

    def _caps(self, o, t):
        x = self.acct[o]
        if x["un"] <= 0 or o in self.leaving:
            return F(0), F(0)
        a = self._a(x)
        if a <= 0:
            return F(0), F(0)
        pend = min(self._pending(o, t), x["un"])
        ac = min(a, x["un"] - pend)
        return ac, min(a - ac, pend)

    def _replay(self, x):
        back = len(self.log) - x["n0"]
        self.work["replayed_maps"] += back
        self.work["max_backlog"] = max(self.work["max_backlog"], back)
        for op in self.log[x["n0"]:]:
            if op[0] == "fund":
                f = op[2] * self._a(x)
                x["un"] -= f
                x["s"][op[1]] = f
            elif op[1] in x["s"]:
                s = x["s"].pop(op[1])
                x["un"] += op[2] * s
                x["w"] += op[3] * s
        x["n0"] = len(self.log)

    def _detach(self, o, t):
        """Removes o from the aggregates (bringing it up to date first)."""
        x = self.acct.setdefault(o, {"un": F(0), "w": F(0), "s": {}, "n0": len(self.log), "mode": "new"})
        if x["mode"] == "att":
            self._replay(x)
            self.A -= self._a(x)
            for k, s in x["s"].items():
                self.q[k]["att"] -= s
        else:
            for k, s in x["s"].items():
                self.q[k]["det"].pop(o, None)
        self.window.discard(o)
        x["mode"] = "out"
        return x

    def _classify(self, o, t):
        x = self.acct[o]
        x["n0"] = len(self.log)
        if o in self.leaving:
            mode = "leaver"
        elif self._pending(o, t) > 0 and x["un"] > 0:
            mode = "window"
        elif x["un"] > 0 and self._a(x) > 0:
            mode = "att"
        else:
            mode = "clipped"
        x["mode"] = mode
        if mode == "att":
            self.A += self._a(x)
            for k, s in x["s"].items():
                self.q[k]["att"] += s
        else:
            for k, s in x["s"].items():
                self.q[k]["det"][o] = s
            if mode == "window":
                self.window.add(o)

    def _mature(self, t):
        for o in sorted(self.window):
            if self._pending(o, t) == 0:
                self._detach(o, t)
                self._classify(o, t)

    def fundable(self, t):
        self._mature(t)
        return self.A + sum((self._caps(o, t)[0] for o in self.window), F(0))

    def dep(self, t, o, a):
        x = self._detach(o, t)
        x["un"] += a[0]
        x["w"] += a[1]
        if a[0]:
            self.tr.setdefault(o, []).append([t, F(a[0])])
        self.lots.setdefault(o, []).append([t + TENURE, V(a)])
        self.leaving.discard(o)
        self._classify(o, t)

    def exit(self, t, o, ppm):
        x = self._detach(o, t)
        un = [x["un"], x["w"]]
        want = un if ppm >= PPM else [v * ppm / PPM for v in un]
        need = V(want)
        floor = sum((y[1] for y in self.lots.get(o, []) if y[0] > t), 0)
        h = V(un) + sum(x["s"].values(), F(0)) * PX[0] - floor
        amts = want if need <= h else ([F(0), F(0)] if h <= 0 else [v * h / need for v in want])
        x["un"] -= amts[0]
        x["w"] -= amts[1]
        RXR._shrink(self, o, x["un"], t)
        if ppm >= PPM and floor == 0:
            self.leaving.add(o)
        p = self.paid.setdefault(o, [F(0), F(0)])
        p[0] += amts[0]
        p[1] += amts[1]
        self._classify(o, t)
        return amts

    def fund(self, t, k, q):
        A = self.fundable(t)
        if q <= 0 or q > A:
            return None
        alpha = F(q) / A
        split = {}
        win = {o: self._caps(o, t)[0] for o in sorted(self.window)}
        self.q[k] = {"q": F(q), "pool": [F(q), F(0)], "att": alpha * self.A, "det": {}, "open": True}
        self.log.append(("fund", k, alpha))
        self.A -= alpha * self.A
        for o, ac in win.items():                         # explicit: the activation window is not linear
            self.work["window_fund_visits"] += 1
            if ac > 0:
                x = self.acct[o]
                f = alpha * ac
                x["un"] -= f
                x["s"][k] = f
                self.q[k]["det"][o] = f
                split[o] = f
        # report the attached split by evaluating each attached LP (measurement only)
        for o, x in self.acct.items():
            if x["mode"] == "att":
                y = {"un": x["un"], "w": x["w"], "s": dict(x["s"]), "n0": x["n0"]}
                self._replay(y)
                self.work["replayed_maps"] -= len(self.log) - x["n0"]
                if y["s"].get(k):
                    split[o] = y["s"][k]
        return split

    def fill(self, t, k, a):
        self.q[k]["pool"] = [F(0), F(a)]

    def recycle(self, t, k, back):
        self.q[k]["pool"] = [F(back), F(0)]
        return self._settle(t, k)

    def lapse(self, t, k):
        return self._settle(t, k)

    def recover(self, t, k):
        return self._settle(t, k)

    def _settle(self, t, k):
        self._mature(t)
        d = self.q[k]
        r = [d["pool"][i] / d["q"] for i in (0, 1)]
        self.log.append(("settle", k, r[0], r[1]))
        self.A += d["att"] * (U * r[0] + (PPM - U)) / PPM
        d["open"] = False
        for o, s in sorted(d["det"].items()):              # detached funders, one by one
            self.work["detached_settle_visits"] += 1
            x = self.acct[o]
            x["s"].pop(k)
            part = [r[0] * s, r[1] * s]
            if o in self.leaving:
                p = self.paid.setdefault(o, [F(0), F(0)])
                p[0] += part[0]
                p[1] += part[1]
            else:
                x["un"] += part[0]
                x["w"] += part[1]
                if x["mode"] == "clipped" and self._a(x) > 0:
                    self._detach(o, t)
                    self._classify(o, t)
        d["det"] = {}
        return None

    def release(self, t, k, o):
        x = self.acct[o]
        d = self.q[k]
        s = d["det"].pop(o)
        x["s"].pop(k)
        part = [d["pool"][i] * s / d["q"] for i in (0, 1)]
        d["pool"] = [d["pool"][i] - part[i] for i in (0, 1)]
        d["q"] -= s
        p = self.paid.setdefault(o, [F(0), F(0)])
        p[0] += part[0]
        p[1] += part[1]
        return part

    def accounts(self, t):
        out = {}
        tot = F(0)
        for o in list(self.acct):
            x = self.acct[o]
            if x["mode"] == "att":
                self._replay(x)
                tot += self._a(x)
            out[o] = {"free": [x["un"], x["w"]], "stakes": dict(x["s"]), "cap": self._caps(o, t)[0]}
        assert tot == self.A, ("attached capacity aggregate", tot, self.A)
        return out

    def check(self):
        pass


# --------------------------------------------------------------------------------------------------- traces
M = 10**6          # one USDC in raw units
ETH = 10**18
T0 = 100_000       # after the seed lots have expired (86,400 s)


def tr(*ops):
    return list(ops)


TRACES = {
    "T1_join_after_funding": {
        "what": "A and B fund quote 1; C deposits; quote 1 settles at a 10% gain; quote 2 is funded and settles "
                "at a 15% gain.",
        "ops": tr(("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [3000 * M, 0]),
                  ("fund", T0, 1, 1000 * M), ("fill", T0 + 1, 1, ETH // 3),
                  ("dep", T0 + 2, 3, [2000 * M, 0]),
                  ("recycle", T0 + 40, 1, 1100 * M),
                  ("fund", T0 + 60, 2, 2000 * M), ("fill", T0 + 61, 2, 2 * ETH // 3),
                  ("recycle", T0 + 90, 2, 2300 * M)),
    },
    "T2_overlapping_out_of_order": {
        "what": "A, B and C join between overlapping quotes; quotes settle out of order with different results.",
        "ops": tr(("dep", 0, 1, [1000 * M, 0]),
                  ("fund", T0, 1, 500 * M), ("fill", T0 + 1, 1, ETH // 6),
                  ("dep", T0 + 2, 2, [1000 * M, 0]),
                  ("fund", T0 + 20, 2, 600 * M), ("fill", T0 + 21, 2, ETH // 5),
                  ("dep", T0 + 22, 3, [1000 * M, 0]),
                  ("fund", T0 + 40, 3, 900 * M), ("fill", T0 + 41, 3, 3 * ETH // 10),
                  ("recycle", T0 + 50, 2, 660 * M),
                  ("recycle", T0 + 60, 3, 810 * M),
                  ("fund", T0 + 70, 4, 800 * M),
                  ("recycle", T0 + 80, 1, 550 * M),
                  ("fund", T0 + 90, 5, 800 * M), ("fill", T0 + 91, 4, 4 * ETH // 15),
                  ("fill", T0 + 92, 5, 4 * ETH // 15), ("recycle", T0 + 95, 5, 640 * M),
                  ("recycle", T0 + 96, 4, 960 * M)),
    },
    "T3_withdraw_while_open": {
        "what": "B withdraws 95% of its free capital while quote 1 is open (its capacity clips to zero); quote 1 "
                "settles; quote 2 is funded. Then B leaves entirely while quote 3 is filled and is released.",
        "ops": tr(("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
                  ("fund", T0, 1, 1600 * M), ("fill", T0 + 1, 1, 8 * ETH // 15),
                  ("exit", T0 + 2, 2, 950_000),
                  ("recycle", T0 + 40, 1, 1700 * M),
                  ("fund", T0 + 60, 2, 400 * M), ("fill", T0 + 61, 2, 2 * ETH // 15),
                  ("exit", T0 + 62, 2, 1_000_000),
                  ("release", T0 + 3700, 2, 2),
                  ("recycle", T0 + 3800, 2, 380 * M)),
    },
    "T4_loss_before_next_commitment": {
        "what": "A and B fund quote 1, which settles at a 30% loss; B deposits; quote 2 is funded and settles at "
                "a 15% gain.",
        "ops": tr(("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [500 * M, 0]),
                  ("fund", T0, 1, 1200 * M), ("fill", T0 + 1, 1, 2 * ETH // 5),
                  ("recycle", T0 + 30, 1, 840 * M),
                  ("dep", T0 + 31, 2, [100 * M, 0]),
                  ("fund", T0 + 60, 2, 600 * M), ("fill", T0 + 61, 2, ETH // 5),
                  ("recycle", T0 + 70, 2, 690 * M)),
    },
    "T5_tenure_boundary": {
        "what": "A deposits twice and makes partial exits across its 86,400 s lot boundaries while it has an open "
                "stake; B funds alongside.",
        "ops": tr(("dep", 0, 1, [1000 * M, ETH // 3]), ("dep", 0, 2, [1000 * M, 0]),
                  ("dep", 50_000, 1, [500 * M, 0]),
                  ("fund", 60_000, 1, 1000 * M), ("fill", 60_001, 1, ETH // 3),
                  ("exit", 86_399, 1, 500_000),
                  ("exit", 86_400, 1, 500_000),
                  ("recycle", 90_000, 1, 1050 * M),
                  ("exit", 136_399, 1, 1_000_000),
                  ("exit", 136_400, 1, 1_000_000)),
    },
    "T6_one_unit_remainder": {
        "what": "Three LPs with capacities 4, 3, 3 raw units fund a 1-unit quote (one unit to place); the quote "
                "lapses.",
        "ops": tr(("dep", 0, 1, [5, 0]), ("dep", 0, 2, [4, 0]), ("dep", 0, 3, [4, 0]),
                  ("fund", T0, 1, 1), ("lapse", T0 + 5, 1)),
    },
    "T8_activation_window": {
        "what": "A holds a stake and deposits 1,000 USDC; inside the 12 s activation window A's quote settles at a "
                "20% gain and quote 2 is funded; quote 2 settles after the window at a 10% gain.",
        "ops": tr(("dep", 0, 1, [100 * M, 0]), ("dep", 0, 2, [100 * M, 0]),
                  ("fund", T0, 1, 100 * M), ("fill", T0 + 1, 1, ETH // 30),
                  ("dep", T0 + 2, 1, [1000 * M, 0]),
                  ("recycle", T0 + 4, 1, 120 * M),
                  ("fund", T0 + 6, 2, 150 * M), ("fill", T0 + 7, 2, ETH // 20),
                  ("recycle", T0 + 30, 2, 165 * M)),
    },
    "T7_two_hooks_one_reserve": {
        "what": "Hooks H1 (quotes 11, 13) and H2 (quotes 21, 22) draw on one reserve; quotes overlap, C joins "
                "between them, results differ and settle out of order, one is recovered in kind.",
        "ops": tr(("dep", 0, 1, [2000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
                  ("fund", T0, 11, 900 * M), ("fill", T0 + 1, 11, 3 * ETH // 10),
                  ("fund", T0 + 1, 21, 600 * M), ("fill", T0 + 2, 21, ETH // 5),
                  ("dep", T0 + 3, 3, [1500 * M, 0]),
                  ("fund", T0 + 20, 13, 700 * M), ("fill", T0 + 21, 13, 7 * ETH // 30),
                  ("recycle", T0 + 30, 21, 690 * M),
                  ("fund", T0 + 31, 22, 1000 * M),
                  ("recover", T0 + 40, 11),
                  ("fill", T0 + 41, 22, ETH // 3), ("recycle", T0 + 45, 22, 850 * M),
                  ("recycle", T0 + 50, 13, 630 * M)),
    },
}


def run(book, ops):
    rec = []
    refused = set()
    for op in ops:
        kind, t = op[0], op[1]
        if kind in ("fill", "recycle", "lapse", "recover", "release") and op[2] in refused:
            rec.append("refused quote")       # this book did not fund the quote: its later events do not exist
            continue
        if kind == "dep":
            book.dep(t, op[2], op[3])
            out = None
        elif kind == "exit":
            out = book.exit(t, op[2], op[3])
        elif kind == "fund":
            A = book.fundable(t)
            out = {"A": A, "split": book.fund(t, op[2], op[3])}
            if out["split"] is None:
                refused.add(op[2])
        elif kind == "fill":
            out = book.fill(t, op[2], op[3])
        elif kind == "recycle":
            out = book.recycle(t, op[2], op[3])
        elif kind in ("lapse", "recover"):
            out = getattr(book, kind)(t, op[2])
        elif kind == "release":
            out = book.release(t, op[2], op[3])
        else:
            raise ValueError(kind)
        book.check()
        rec.append(out)
    t_end = ops[-1][1] + 1
    return rec, book.accounts(t_end), getattr(book, "paid", None)


def fx(x):
    """Rationals as exact strings plus a float, for the JSON."""
    if isinstance(x, F):
        return str(x) if x.denominator == 1 else {"exact": str(x), "approx": float(x)}
    if isinstance(x, dict):
        return {str(k): fx(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [fx(v) for v in x]
    return x


def paid_of(book, o):
    if isinstance(book, RX):
        return list(book.b.wd.get(o, [0, 0]))
    return book.paid.get(o, [F(0), F(0)])


def final_value(book, accts, o):
    """Value at the reference prices of everything o holds or has been paid: free, open stakes at cost, payouts."""
    a = accts.get(o, {"free": [0, 0], "stakes": {}})
    paid = paid_of(book, o)
    return V([F(a["free"][0]) + F(paid[0]), F(a["free"][1]) + F(paid[1])]) + sum(
        (F(v) for v in a["stakes"].values()), F(0)) * PX[0]


CANDIDATES = ("RXR", "IN", "IF", "IO")


def compare_trace(C, name, spec):
    books = [RX(C), RXR(), Indexed("IN"), Indexed("IF"), Operators()]
    res = {}
    for b in books:
        recs, accts, _ = run(b, spec["ops"])
        res[b.name] = {"records": recs, "accounts": accts, "book": b}
    owners = sorted({o for r in res.values() for o in r["accounts"]})
    summary = {"what": spec["what"], "ops": [list(map(str, op)) for op in spec["ops"]], "books": {}}
    funds = [i for i, op in enumerate(spec["ops"]) if op[0] == "fund"]
    for nm, r in res.items():
        vals = {o: final_value(r["book"], r["accounts"], o) for o in owners}
        summary["books"][nm] = {
            "fund": [fx(r["records"][i]) for i in funds],
            "exits": [fx(x) for x, op in zip(r["records"], spec["ops"]) if op[0] in ("exit", "release")],
            "accounts": fx(r["accounts"]),
            "value_usd": {str(o): float(v) / 1e24 for o, v in vals.items()},
            "total_value_usd": float(sum(vals.values())) / 1e24,
            "_vals": vals,
        }
        if nm == "IO":
            summary["books"][nm]["work"] = r["book"].work
    # deviation of each candidate from the specification, per LP, in USD at the reference prices, and per quote: the
    # largest difference of any LP's stake from its rule-X stake (raw USDC) and the quotes the candidate refused
    rx = summary["books"]["RX"]
    summary["deviation_usd_vs_RX"] = {}
    summary["stake_deviation_raw_vs_RX"] = {}
    summary["refused_vs_RX"] = {}
    for nm in CANDIDATES:
        b = summary["books"][nm]
        summary["deviation_usd_vs_RX"][nm] = {str(o): float(b["_vals"][o] - rx["_vals"][o]) / 1e24 for o in owners}
        dev, ref = [], []
        for i in funds:
            k = spec["ops"][i][2]
            want = res["RX"]["records"][i]["split"]
            got = res[nm]["records"][i]["split"]
            if (want is None) != (got is None):
                ref.append({"quote": k, "RX_funded": want is not None, nm + "_funded": got is not None})
                continue
            if want is None:
                continue
            d = max((abs(F(got.get(o, 0)) - F(want.get(o, 0))) for o in set(want) | set(got)), default=F(0))
            dev.append({"quote": k, "max_abs_stake_diff_raw": float(d)})
        summary["stake_deviation_raw_vs_RX"][nm] = dev
        summary["refused_vs_RX"][nm] = ref
    # the frozen book's log, encoded with the P3A fixture format, for the Solidity model to replay
    sys.path.insert(0, os.path.join(HERE, "..", "p3a"))
    import export_claims_fixture as X
    log = [("seed", {}, {})] + res["RX"]["book"].b.log
    data, order, _ = X.encode(log, len(log) - 1)
    os.makedirs(FIXTURES, exist_ok=True)
    with open(os.path.join(FIXTURES, name + ".bin"), "wb") as fh:
        fh.write(data)
    summary["fixture"] = {"file": f"test/fixtures/p3b0/{name}.bin", "records": len(data) // 128,
                          "sha256": hashlib.sha256(data).hexdigest(), "owners": order}
    # the operator construction is rule X on rationals: it must equal RXR exactly, LP by LP and quote by quote
    io, rr = res["IO"], res["RXR"]
    for i in funds:
        a, b = io["records"][i]["split"], rr["records"][i]["split"]
        assert (a is None) == (b is None), (name, i)
        if a is not None:
            assert {o: v for o, v in a.items() if v} == {o: v for o, v in b.items() if v}, (name, i, a, b)
    for o in owners:
        assert summary["books"]["IO"]["_vals"][o] == summary["books"]["RXR"]["_vals"][o], (name, o)
        assert io["accounts"][o]["free"] == rr["accounts"][o]["free"], (name, o)
    for b in summary["books"].values():
        del b["_vals"]
    return summary


# ------------------------------------------------------------------------------------- standalone counterexamples
def largest_remainder_worlds(C):
    """Two worlds with the same quote, the same LP count, the same total free USDC and the same total capacity, and
    the same state for LP 1; the frozen book gives LP 1 the unit in one world and LP 2 in the other."""
    out = {}
    for nm, deps in (("world_a", {1: 5, 2: 4, 3: 4}), ("world_b", {1: 5, 2: 6, 3: 2})):
        b = RX(C)
        for o, x in deps.items():
            b.dep(0, o, [x, 0])
        caps = {o: b.b.caps(T0)[o][0] for o in deps}
        split = b.fund(T0, 1, 1)
        out[nm] = {"free_usdc": deps, "capacity": caps, "sum_free": sum(deps.values()),
                   "sum_capacity": sum(caps.values()), "split_q1": split}
    return out


def floor_path(C):
    """Integer capacity is path dependent: two LPs, two quotes. The frozen book's integer stakes against the rational
    ones (which a product index reproduces)."""
    out = {}
    for nm, b in (("RX", RX(C)), ("RXR", RXR())):
        b.dep(0, 1, [8, 0])      # capacity floor(0.9 * 8) = 7
        b.dep(0, 2, [4, 0])      # capacity floor(0.9 * 4) = 3
        s1 = b.fund(T0, 1, 5)
        s2 = b.fund(T0 + 1, 2, 2)
        out[nm] = {"q1": fx(s1), "q2": fx(s2)}
    return out


def clip_crossing(C):
    """Two worlds that agree on every quote-level aggregate (quote size, pool, result, total active capacity before
    and after the funding, the clipped LP's stake) but differ in how deep LP 2's own exit clipped its capacity. After
    the same settlement, the fundable capacity differs: settlement must read the clipped funder's own state."""
    out = {}
    for nm, ppm in (("shallow_exit", 600_000), ("deep_exit", 950_000)):
        b = RX(C)
        b.dep(0, 1, [1000 * M, 0])
        b.dep(0, 2, [1000 * M, 0])
        b.fund(T0, 1, 1600 * M)
        b.fill(T0 + 1, 1, 8 * ETH // 15)
        A_before_exit = b.fundable(T0 + 2)
        paid = b.exit(T0 + 2, 2, ppm)
        cap2 = b.b.caps(T0 + 3).get(2, (0, 0))[0]
        un2 = b.b.free[2][0]
        num2 = U * un2 - (PPM - U) * b.b.E[2]
        A_mid = b.fundable(T0 + 3)
        b.recycle(T0 + 40, 1, 1700 * M)
        A_after = b.fundable(T0 + 41)
        out[nm] = {"exit_ppm": ppm, "paid": paid, "lp2_free_usdc_after_exit": un2, "lp2_num_after_exit": num2,
                   "lp2_cap_after_exit": cap2, "A_before_exit": A_before_exit, "A_after_exit": A_mid,
                   "A_after_settlement": A_after,
                   "lp2_cap_after_settlement": b.b.caps(T0 + 41).get(2, (0, 0))[0],
                   "lp1_cap_after_settlement": b.b.caps(T0 + 41).get(1, (0, 0))[0]}
    return out


def activation_window(C):
    """An LP with an open stake deposits; its quote settles inside the 12 s activation window. While the deposit is
    pending, active capacity is min(a, unlocked - pending): the settlement's USDC raises it one for one, not by u."""
    b = RX(C)
    b.dep(0, 1, [100 * M, 0])
    b.dep(0, 2, [100 * M, 0])
    b.fund(T0, 1, 100 * M)
    b.fill(T0 + 1, 1, ETH // 30)
    b.dep(T0 + 2, 1, [1000 * M, 0])
    cap_pending = b.b.caps(T0 + 3)[1]
    b.recycle(T0 + 4, 1, 120 * M)
    cap_after = b.b.caps(T0 + 5)[1]
    cap_matured = b.b.caps(T0 + 14)[1]
    return {"lp1_caps_before_settlement": cap_pending, "lp1_caps_after_settlement": cap_after,
            "lp1_caps_after_activation": cap_matured,
            "linear_index_prediction_active_increase": "u * 60e6 + (1 - u) * 50e6 = 59e6 raw (the stake's credit)",
            "rule_x_active_increase": cap_after[0] - cap_pending[0]}


# ------------------------------------------------------------------------------------------------- rank probe
def rank(rows):
    """Exact rank of a matrix of Fractions (Gaussian elimination)."""
    m = [list(r) for r in rows]
    rk, col = 0, 0
    ncol = len(m[0]) if m else 0
    while rk < len(m) and col < ncol:
        piv = next((i for i in range(rk, len(m)) if m[i][col] != 0), None)
        if piv is None:
            col += 1
            continue
        m[rk], m[piv] = m[piv], m[rk]
        for i in range(len(m)):
            if i != rk and m[i][col] != 0:
                f = m[i][col] / m[rk][col]
                m[i] = [a - f * b for a, b in zip(m[i], m[rk])]
        rk += 1
        col += 1
    return rk


def class_responses(n_classes, lag, horizon, seed):
    """Test-particle responses of rule X on rationals. One quote is funded per epoch (alpha in [1%, 20%]); the quote
    funded at epoch i settles at epoch i + lag with a USDC result per unit in [0.7, 1.3] (lag 0: before the next
    epoch begins). A passive unit of capacity joins at each of the first n_classes epochs, just before that epoch's
    funding. Each particle evolves as an LP with no events of its own: funding takes alpha of its capacity, the
    settlement credits gamma times its stake (gamma = (u * result + (1 - u)), the capacity of the returned USDC
    plus the released exposure). Particles are infinitesimal: they do not change alpha.
    Returns the matrix capacity[class][time] over the times after the last class joined."""
    rnd = random.Random(seed)
    alpha = [F(rnd.randint(1, 20), 100) for _ in range(horizon)]
    res = [F(rnd.randint(70, 130), 100) for _ in range(horizon)]
    gamma = [(U * r + (PPM - U)) / PPM for r in res]
    cap = {c: None for c in range(n_classes)}
    stakes = {c: {} for c in range(n_classes)}
    cols = []
    for i in range(horizon):
        if i < n_classes:
            cap[i] = F(1)
        for c in range(n_classes):
            if cap[c] is None:
                continue
            f = alpha[i] * cap[c]
            cap[c] -= f
            stakes[c][i] = f
        settle = [j for j in range(i + 1) if j + lag == i]
        for j in settle:
            for c in range(n_classes):
                if cap[c] is not None and j in stakes[c]:
                    cap[c] += gamma[j] * stakes[c].pop(j)
        if i >= n_classes:
            cols.append([cap[c] for c in range(n_classes)])
    return [[col[c] for col in cols] for c in range(n_classes)]


def rank_probe():
    out = []
    for lag in (0, 1, 2, 4):
        for n in (3, 6, 12, 24):
            m = class_responses(n, lag, horizon=3 * n + 8, seed=7 + n + lag)
            out.append({"overlap_lag_epochs": lag, "classes": n, "rank": rank(m)})
    return out


# ---------------------------------------------------------------------------------------------------------- main
def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    C = load_frozen(sys.argv[1])
    out = {"freeze": FREEZE, "blobs": BLOBS, "params": {"u_ppm": U, "act_delay_s": DELAY, "tenure_s": TENURE,
                                                         "px": PX}}
    out["traces"] = {nm: compare_trace(C, nm, spec) for nm, spec in TRACES.items()}
    out["largest_remainder"] = fx(largest_remainder_worlds(C))
    out["floor_path"] = floor_path(C)
    out["clip_crossing"] = fx(clip_crossing(C))
    out["activation_window"] = fx(activation_window(C))
    out["rank_probe"] = rank_probe()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as fh:
        json.dump(out, fh, indent=1, sort_keys=True, default=str)
    for nm, s in out["traces"].items():
        print(f"\n== {nm}: {s['what']}")
        for b in ("RX",) + CANDIDATES:
            v = s["books"][b]["value_usd"]
            print(f"  {b:4s} total ${s['books'][b]['total_value_usd']:.6f} " +
                  " ".join(f"LP{o}=${x:.6f}" for o, x in v.items()))
        for b in CANDIDATES:
            d = s["deviation_usd_vs_RX"][b]
            mx = max((x["max_abs_stake_diff_raw"] for x in s["stake_deviation_raw_vs_RX"][b]), default=0)
            print(f"  {b}-RX " + " ".join(f"LP{o}={x:+.6f}" for o, x in d.items()) +
                  f"  max stake diff {mx:.3f} raw  refused-diff {s['refused_vs_RX'][b]}")
        print("  IO work:", s["books"]["IO"]["work"])
    print("\nlargest remainder:", json.dumps(out["largest_remainder"]))
    print("floor path:", json.dumps(out["floor_path"], default=str))
    print("clip crossing:", json.dumps(out["clip_crossing"], default=str))
    print("activation window:", json.dumps(out["activation_window"], default=str))
    print("rank probe:", out["rank_probe"])


if __name__ == "__main__":
    main()

"""P3A measurement for decision AD-5: how a price-free per-asset holding-period floor would differ from the evaluated
value floor (D2-45) on inspected research worlds. Measurement only; nothing here changes the evaluated rule.

For every instant exit and queued-exit lock in a book log, the walker reconstructs the payer's state just before the
operation (free tokens, locks, committed USDC at cost, deposit lots with their token amounts) and computes what the
per-asset rule would pay for the same request:
    pay_i = min(want_i, max(0, unlocked_i + committed_i - unexpired lot amounts_i)),  committed counts in asset 0;
then compares it with what the evaluated rule paid (the logged amounts), in value at the research reference mid.

Worlds: P2-5B val3 (inspected development data), one per cell (seed = cell index mod 4), frozen D3 of the group, rule
X, 86,400 s holding period, the 25 cohorts; runs CT (no attacker) and M30 informed. The frozen simulator is read with
`git archive 2778d87` into a scratch directory and its code hash is checked, as in export_claims_fixture.py.

    <v4sim venv>/bin/python -I simulations/p3a/perasset_floor.py <v4sim worktree> [workers]
Writes docs/engineering/data/P3A_PERASSET_FLOOR.json.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from multiprocessing import get_context

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import export_claims_fixture as X  # noqa: E402

PX = (10**18, 3 * 10**9)
OUT = os.path.join(HERE, "..", "..", "docs", "engineering", "data", "P3A_PERASSET_FLOOR.json")
_ROOT = {}


def V(a):
    return a[0] * PX[0] + a[1] * PX[1]


def walk(log, tenure=86_400):
    """Per-exit comparison over one vault log. Returns counts and value totals (value units)."""
    free, lock, E, lots, pools, locks = {}, {}, {}, {}, {}, {}
    for o, a in log[0][1].items():
        free[o] = list(a)
    res = {"ops": 0, "short": 0, "paid_v": 0, "short_v": 0, "by_owner_class": {}}

    def check(o, frac, paid, t):
        f, lk = free.get(o, [0, 0]), lock.get(o, [0, 0])
        un = [f[0] - lk[0], f[1] - lk[1]]
        want = un if frac >= 10**6 else [un[0] * frac // 10**6, un[1] * frac // 10**6]
        lot = [0, 0]
        for exp, a in lots.get(o, ()):
            if exp > t:
                lot[0] += a[0]
                lot[1] += a[1]
        alt = [min(want[0], max(0, un[0] + E.get(o, 0) - lot[0])), min(want[1], max(0, un[1] - lot[1]))]
        res["ops"] += 1
        res["paid_v"] += V(paid)
        cls = "jit" if o == "jit" else ("cohort" if o.startswith("N") else "tape")
        c = res["by_owner_class"].setdefault(cls, {"ops": 0, "short": 0, "short_v": 0})
        c["ops"] += 1
        if V(alt) < V(paid):
            res["short"] += 1
            res["short_v"] += V(paid) - V(alt)
            c["short"] += 1
            c["short_v"] += V(paid) - V(alt)

    for e in log[1:]:
        k = e[0]
        if k == "dep":
            o, a = e[2], e[4]
            free.setdefault(o, [0, 0])
            free[o] = [free[o][0] + a[0], free[o][1] + a[1]]
            lots.setdefault(o, []).append((e[5] if len(e) > 5 else e[1] + tenure, list(a)))
        elif k == "exit":
            o, a = e[2], e[4]
            check(o, e[3], a, e[1])
            free[o] = [free[o][0] - a[0], free[o][1] - a[1]]
        elif k == "lock":
            rid, o, a = e[2], e[3], e[5]
            check(o, e[4], a, e[1])
            lock.setdefault(o, [0, 0])
            lock[o] = [lock[o][0] + a[0], lock[o][1] + a[1]]
            locks[rid] = (o, a)
        elif k == "complete":
            o, a = locks.pop(e[2])
            lock[o] = [lock[o][0] - a[0], lock[o][1] - a[1]]
            free[o] = [free[o][0] - a[0], free[o][1] - a[1]]
        elif k == "xfer":
            o, o2, a = e[2], e[3], e[5]
            free[o] = [free[o][0] - a[0], free[o][1] - a[1]]
            free.setdefault(o2, [0, 0])
            free[o2] = [free[o2][0] + a[0], free[o2][1] + a[1]]
            lots.setdefault(o2, []).append((e[1] + tenure, list(a)))
        elif k == "fund":
            pools[e[2]] = dict(e[4])
            for o, x in e[4].items():
                free[o][0] -= x
                E[o] = E.get(o, 0) + x
        elif k == "settle":
            fund = pools.pop(e[2])
            paid = set(e[4])
            for o, f in fund.items():
                E[o] -= f
                p = e[3].get(o, [0, 0])
                if o not in paid:
                    free[o] = [free[o][0] + p[0], free[o][1] + p[1]]
        elif k == "release":
            f = pools[e[2]].pop(e[3])
            E[e[3]] -= f
    return res


def job(args):
    from simulations.v4sim.p2 import calibrate as CAL
    from simulations.v4sim.p2 import engine as E
    from simulations.v4sim.p2 import p5b as P5
    from simulations.v4sim.p2.tools import p5b_report as PR
    cell, seed, d3, arm = args
    tp = P5.world_tape("val3", cell, seed)
    kw = dict(PR.JIT, jit_budget_ppm=PR.BUDGETS["M30"], **PR.M30) if arm == "M30" else {}
    cfg = P5.candidate_cfg(d3, cell, tp, log_claims=True, **kw)
    r = E.run_world(tp, cfg)
    out = walk(r["claims_log"]["shared"])
    out.update({"cell": list(cell), "seed": seed, "arm": arm})
    return out


def _init(root):
    sys.path.insert(0, root)


def main():
    wt = os.path.abspath(sys.argv[1])
    workers = int(sys.argv[2]) if len(sys.argv) > 2 else 4
    with tempfile.TemporaryDirectory() as d:
        X.extract(wt, d)
        sys.path.insert(0, d)
        from simulations.v4sim import phase2_design as D
        from simulations.v4sim.p2 import calibrate as CAL
        from simulations.v4sim.p2 import run_phase2 as RP
        assert RP.code_hash() == X.CODE_HASH
        fz = json.load(open(os.path.join(d, "docs/research/v4sim/phase2/p2-5b/calibration/selected_config.json")))
        jobs = [(c, i % 4, fz["frozen"][CAL.group_of(c)]["D3"], arm) for i, c in enumerate(D.cells())
                for arm in ("CT", "M30")]
        with get_context("spawn").Pool(workers, initializer=_init, initargs=(d,)) as pool:
            res = pool.map(job, jobs)
    tot = {k: sum(r[k] for r in res) for k in ("ops", "short", "paid_v", "short_v")}
    cls = {}
    for r in res:
        for c, v in r["by_owner_class"].items():
            x = cls.setdefault(c, {"ops": 0, "short": 0, "short_v": 0})
            for k in x:
                x[k] += v[k]
    body = {"evidence": "inspected P2-5B val3 worlds (one per cell), frozen 2778d87; measurement for P3A AD-5",
            "runs": len(res), "exits_and_locks": tot["ops"], "per_asset_pays_less": tot["short"],
            "paid_usd": tot["paid_v"] / 1e24, "per_asset_withholds_usd": tot["short_v"] / 1e24,
            "by_owner_class": {c: {**v, "short_v": v["short_v"] / 1e24} for c, v in cls.items()},
            "worlds_with_difference": [{"cell": r["cell"], "seed": r["seed"], "arm": r["arm"], "short": r["short"],
                                        "short_usd": r["short_v"] / 1e24} for r in res if r["short"]]}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(body, f, indent=1)
    print(json.dumps({k: v for k, v in body.items() if k != "worlds_with_difference"}, indent=1),
          len(body["worlds_with_difference"]), "worlds with a difference")


if __name__ == "__main__":
    main()

"""P3B-V1 closeout of P3B-0c: which of the 12 B-E sequences that diverge from the exact reference (> $0.001) are
harness artifacts, and which are real economic divergences.

The P3B-0c randomized harness (simulations/p3b0c/be2_check.py, random_ops) numbers requests by counting lock operations
(`locks.append(len(locks) + 1)`). A book that locks nothing returns no request id and does not advance its counter, so
after a lock that pays in one book only, every later ("complete", rid) names a different request in each book.

This script replays each divergent seed twice with the frozen P3B-0c models, unchanged:
  harness  - exactly as P3B-0c did;
  aligned  - each ("complete", j) is translated, per book, to the request that book created for the j-th lock op, and
             skipped in a book that created none.
If the aligned difference collapses, the P3B-0c dollar figure was the harness artifact. If it does not, the remainder
is a real outcome difference between the indexed book and the exact reference, caused by the first discrete
divergence (a payout threshold), and is reported as such with its size.

Writes docs/engineering/data/P3BV1_BE_DIVERGENCE_CLOSEOUT.json. Run: python3 -I -B simulations/p3bv1/closeout_be_divergences.py
"""
from __future__ import annotations

import json
import os
import sys
from fractions import Fraction as Fr

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "p3b0c"))

import be2_check as C  # noqa: E402
import be2_ideal as BI  # noqa: E402
import be2_lazy as BL  # noqa: E402


def replay(ops, aligned):
    L, I = BL.BE2(C.E), BI.BEIdeal(C.E)
    rid = {"L": {}, "I": {}}
    lock_no = 0
    first_status = None
    for i, op in enumerate(ops):
        if op[0] == "lock":
            lock_no += 1
            for tag, book in (("L", L), ("I", I)):
                r = C.outcome(book, op)
                if r[0] == "ok" and r[1][1] is not None:
                    rid[tag][lock_no] = r[1][1]
            continue
        if op[0] == "complete" and aligned:
            for tag, book in (("L", L), ("I", I)):
                own = rid[tag].get(op[2])
                if own is not None:
                    C.outcome(book, ("complete", op[1], own))
            continue
        C.outcome(L, op)
        C.outcome(I, op)
        if first_status is None:
            ls, ids = C.lazy_state(L), C.ideal_state(I)
            mis = [o for o in ls if o in ids and ls[o]["status"] != ids[o]["status"]]
            if mis:
                first_status = (i, op[0], mis)
    worst, st_mis = C.compare(C.lazy_state(L), C.ideal_state(I), Fr(1, 10**6))
    # largest single-LP difference and where it sits
    ls, ids = C.lazy_state(L), C.ideal_state(I)
    per = {}
    for o in ls:
        a, b = ls[o], ids[o]
        per[o] = float(abs(a["usdc"] - b["usdc"]) / 10**6 + abs(a["weth"] - b["weth"]) * 3000 / 10**18
                       + abs(a["E"] - b["E"]) / 10**6
                       + Fr(abs(a["paid"][0] - b["paid"][0]), 10**6) + Fr(abs(a["paid"][1] - b["paid"][1]) * 3000, 10**18))
    return float(worst), st_mis, per, first_status


def main():
    data = json.load(open(os.path.join(HERE, "..", "..", "docs", "engineering", "data", "P3B0C_CHECK.json")))
    out = []
    for ex in data["random"]["examples"]:
        s = ex["seed"]
        ops = C.random_ops(s)
        h_worst, h_st, _, _ = replay(ops, aligned=False)
        a_worst, a_st, a_per, a_first = replay(ops, aligned=True)
        if a_worst <= 0.01:
            cls = "harness artifact (verified): request ids misaligned after a one-book lock"
        elif a_worst < h_worst * 0.5:
            cls = "partly harness artifact; real divergence remains"
        else:
            cls = "real economic divergence (payout threshold), not a harness artifact"
        if h_worst <= 0.01:
            cls = "continuous rounding"
        if ex["first_divergence"] is None:
            cls = "continuous rounding (no discrete divergence)"
        row = {"seed": s, "p3b0c_diff_usd": ex["diff_usd"], "first_divergence": ex["first_divergence"],
               "harness_replay_diff_usd": h_worst, "aligned_replay_diff_usd": a_worst,
               "aligned_status_mismatch": [list(map(str, x)) for x in a_st],
               "aligned_worst_lp": max(a_per.items(), key=lambda kv: kv[1]) if a_per else None,
               "class": cls}
        out.append(row)
        print(f"seed {s:5d} p3b0c ${ex['diff_usd']:.6g} harness ${h_worst:.6g} aligned ${a_worst:.6g} "
              f"status-mismatch {len(a_st)} -> {cls}")
    path = os.path.join(HERE, "..", "..", "docs", "engineering", "data", "P3BV1_BE_DIVERGENCE_CLOSEOUT.json")
    with open(path, "w") as f:
        json.dump({"source": "P3B0C_CHECK.json random.examples (2,000 seeds)", "rows": out}, f, indent=1)
    print("wrote", os.path.relpath(path))


if __name__ == "__main__":
    main()

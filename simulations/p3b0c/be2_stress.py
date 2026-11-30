"""P3B-0c rounding and sybil stress for B-E v2 (P3B-0b stress on the v2 model). Lazy model plus the exact reference only (no per-operation
harness). Measures, per configuration: proven-bound width and over-contribution relative to the true base sum, dust,
the honest LP's deviation from the exact reference, refusals, and the largest admissible quote against the exact one.

    python3 -I -B simulations/p3b0b/be_stress.py
Writes docs/engineering/data/P3B0C_STRESS.json.
"""
from __future__ import annotations

import json
import os
import sys
from fractions import Fraction as Fr

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import be2_check as C  # noqa: E402
import be2_ideal as BI  # noqa: E402
import be2_lazy as BL  # noqa: E402

M = 10**6
ETH = 10**18
T0 = 86_400


def qmax(L):
    """Largest q (raw) the indexed model admits now, and the exact capacity (sum of bases x per-unit capacity)."""
    c = L.ep[L.cur]
    Ilo = BL.P + BL.fdiv(BL.U * c.dU - (BL.PPM - BL.U) * c.Eg, BL.PPM)
    lo, hi = 0, 10**18
    while lo < hi:                                   # admitted iff ceil(q T P / Blo) <= Ilo
        mid = (lo + hi + 1) // 2
        if c.Blo > 0 and BL.cdiv(mid * BL.T * BL.P, c.Blo) <= Ilo:
            lo = mid
        else:
            hi = mid - 1
    C.realize_all(L)
    s = L.members_base_sum()
    exact = Fr(s * (BL.P + Fr(BL.U * c.dU - (BL.PPM - BL.U) * c.Eg, BL.PPM)), BL.T * BL.P)
    return lo, exact


def sybil(n, honest_raw=10**9, sybil_raw=2, epochs=20):
    L, I = BL.BE2(C.E), BI.BEIdeal(C.E)
    ops = [("dep", 0, 1, [honest_raw, 0])] + [("dep", 0, 100 + i, [sybil_raw, 0]) for i in range(n)]
    t = T0 + 10
    k = 0
    for e in range(epochs):
        k += 1
        ops += [("fund", t, k, honest_raw // 5), ("fill", t + 1, k, ETH // 10)]
        ops += [("recycle", t + C.E + 5, k, honest_raw // 5 + (honest_raw // 50 if e % 2 else -(honest_raw // 50)))]
        k += 1
        ops += [("fund", t + 2, k, 1), ("lapse", t + 3, k)]           # one-unit quotes
        t += C.E
    refused = 0
    for op in ops:
        r1, ri = C.outcome(L, op), C.outcome(I, op)
        refused += r1[0] == "refused"
        assert r1[0] == ri[0], (op, r1, ri)
    C.realize_all(L)
    c = L.ep[L.cur]
    s = L.members_base_sum()
    ls, ids = C.lazy_state(L), C.ideal_state(I)
    honest = ls[1]["usdc"] + ls[1]["E"]
    honest_i = ids[1]["usdc"] + ids[1]["E"]
    qm, qe = qmax(L)
    d = L.dust()
    return {"sybils": n, "lps": n + 1, "epochs": epochs, "refused": refused,
            "rel_width": float(Fr(c.Bhi - c.Blo, s)), "overcontribution": float(Fr(s, c.Blo) - 1),
            "slack_fp": c.Bhi - c.Blo, "dust_fp": d, "dust_raw_usdc": float(Fr(d[0], BL.T)),
            "honest_minus_exact_raw": float(honest - honest_i),
            "max_quote_raw": qm, "exact_capacity_raw": float(qe), "quote_size_loss_raw": float(qe - qm)}


def main():
    out = {"sybil": [sybil(n) for n in (0, 10, 200, 2000, 10000)]}
    # tiny cohort: only one-unit LPs
    out["tiny_only"] = [sybil(n, honest_raw=2) for n in (10, 1000)]
    path = os.path.join(HERE, "..", "..", "docs", "engineering", "data", "P3B0C_STRESS.json")
    with open(path, "w") as fh:
        json.dump(out, fh, indent=1)
    for r in out["sybil"] + out["tiny_only"]:
        print(r)


if __name__ == "__main__":
    main()

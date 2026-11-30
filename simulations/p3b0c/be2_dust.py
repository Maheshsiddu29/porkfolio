"""P3B-0c dust-ownership counterexample (P3B0C_SPEC_V2.md section 7).

Claim tested: some rule could assign every unit of the unattributed residual (holdings - open pools - LP balances) to
LPs without visiting every LP.

Construction (white box, on the indexed model be2_lazy.BE2): two worlds A and B, each with ten members of the
current cohort. Everything the vault stores globally is identical between the worlds:
  - the cohort bounds Blo and Bhi, member count, per-unit vector, accumulators, holdings;
  - the total of the members' exact formulas (so every aggregate a rollover could have produced).
Only the members' own fp balances differ, by a few fp each, with the same total. They are chosen so that the
floored bases (b = floor(0.9 x balance)) sum to 9 fp less in world B than in world A. That difference is exactly
what the bounds [Blo, Bhi] exist to absorb.

Such residues arise in normal operation: every position term floors b x dU / P to an fp integer, so members' fp
balances carry arbitrary residues.

The same quote is then funded in both worlds. The members' total contribution is sigma x sum(b) / P, so the residual
(the funded amount above q) differs between A and B while every global field is equal. A rule computed from global
state cannot tell how much residual exists. Each LP alone cannot either: its share depends on the other members'
bases. Assigning it exactly therefore requires reading every member: O(N).

    python3 -I -B simulations/p3b0c/be2_dust.py
"""
from __future__ import annotations

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import be2_lazy as BL  # noqa: E402

T, P, U, PPM = BL.T, BL.P, BL.U, BL.PPM


def world(residues):
    """Ten members with own fp balances 1,000 USDC + residue_i (fp), no positions; cohort 0 holds them."""
    b = BL.BE2(100)
    base_fp = 1000 * 10**6 * T
    total = 0
    for i, r in enumerate(residues):
        lp = b.lp(i + 1)
        lp.own[0] = base_fp + r
        lp.status = "member"
        F = (U * lp.own[0]) // PPM
        lp.base = F
        lp.pos[0] = [F, 0, 0, 0]
        total += lp.own[0]
    b.holdings[0] = total // T + 1          # whole raw units held (one extra raw unit of physical backing)
    c = b.ep[0]
    exact_sum = U * total // PPM             # sum of exact formulas, floored: identical in both worlds
    c.n = len(residues)
    c.C = 5
    c.Bhi = exact_sum + c.n                  # identical bounds: [sum - n C, sum + n]
    c.Blo = exact_sum - c.n * c.C
    return b


def residual_after_quote(b, q):
    b.fund(1, 1, q)
    sumb = sum(lp.base for lp in b.lps.values())
    d = b.dust()
    return sumb, d[0], b.quotes[1].sigma


def main():
    # world A: residues 0 (mod 10): 0.9 x balance has no fractional part, floors lose nothing
    A = [0] * 10
    # world B: residues 1 (mod 10) for every member, same total (the tenth absorbs -9): each floor loses 0.9 fp
    B = [1] * 9 + [-9]
    q = 8_999 * 10**6                        # just under the members' capacity (9,000 USDC)
    wa, wb = world(A), world(B)
    ga = (wa.ep[0].Blo, wa.ep[0].Bhi, wa.ep[0].n, wa.holdings, sum(lp.own[0] for lp in wa.lps.values()))
    gb = (wb.ep[0].Blo, wb.ep[0].Bhi, wb.ep[0].n, wb.holdings, sum(lp.own[0] for lp in wb.lps.values()))
    assert ga == gb, (ga, gb)
    sa, da, siga = residual_after_quote(wa, q)
    sb, db, sigb = residual_after_quote(wb, q)
    assert siga == sigb
    out = {"global_state_identical": ga == gb, "sigma": siga, "sum_bases_A_fp": sa, "sum_bases_B_fp": sb,
           "sum_bases_difference_fp": sa - sb, "residual_A_fp": da, "residual_B_fp": db,
           "residual_difference_fp": da - db,
           "known_part_fp": (siga * wa.ep[0].Blo - q * T * P) // P,
           "conclusion": "identical global state and quote, different unattributed residual"}
    path = os.path.join(HERE, "..", "..", "docs", "engineering", "data", "P3B0C_DUST_COUNTEREXAMPLE.json")
    with open(path, "w") as fh:
        json.dump(out, fh, indent=1)
    print(json.dumps(out, indent=1))
    assert da != db


if __name__ == "__main__":
    main()

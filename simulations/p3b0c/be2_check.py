"""P3B-0c checks for B-E version 2 (docs/engineering/P3B0C_SPEC_V2.md), derived from the P3B-0b checker.

Every scenario (and every randomized sequence) runs through three books:
  L1  be_lazy.BE, LPs realized only by their own events (the design as it would run on-chain);
  L2  be_lazy.BE, every LP realized after every operation (a harness choice, not part of the design);
  ID  be_ideal.BEIdeal, exact rationals, eager, independent code.
After every operation, L2 is checked against the specification's invariants:
  I-2 dust >= 0 per asset (I-1 is the definition of dust: holdings - open pools - sum of LP balances);
  I-3 Blo <= sum of the current members' bases <= Bhi;
  I-4 every member's exact formula F* >= 0 (the 90% limit, with pending deposits not counted);
  I-6 every rejected call (double settlement, release by a non-leaver, early completion, ...) is rejected;
  I-8 fund, fill and settle never read an LP record (the LP table is swapped for a guard during those calls).
At the end: I-7 L1 equals L2 LP by LP after L1 is realized; and L2 is compared with ID LP by LP (balances, stakes,
statuses, payouts, refusals), which tests I-5 (attribution) against an implementation with explicit per-quote stakes.

    python3 -I -B simulations/p3b0b/be_check.py [random_seeds]
Writes docs/engineering/data/P3B0B_CHECK.json and test/fixtures/p3b0b/*.bin (Solidity differential fixtures).
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import random
import sys
from fractions import Fraction as Fr

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import be2_ideal as BI  # noqa: E402
import be2_lazy as BL  # noqa: E402

OUT = os.path.join(HERE, "..", "..", "docs", "engineering", "data", "P3B0C_CHECK.json")
FIX = os.path.join(HERE, "..", "..", "test", "fixtures", "p3b0c")
M = 10**6
ETH = 10**18
E = 100                       # epoch length used by the checks (seconds)


class Guard:
    def __getattr__(self, name):
        raise AssertionError("hot path touched the LP table")

    def __getitem__(self, k):
        raise AssertionError("hot path touched the LP table")

    def __contains__(self, k):
        raise AssertionError("hot path touched the LP table")

    def get(self, *a):
        raise AssertionError("hot path touched the LP table")


def apply(book, op, guard=False):
    kind, t = op[0], op[1]
    lazy = isinstance(book, BL.BE2)
    if guard and lazy and kind in ("fund", "fill", "recycle", "lapse", "recover"):
        saved, book.lps = book.lps, Guard()
    try:
        if kind == "dep":
            return book.deposit(t, op[2], op[3])
        if kind == "exit":
            return book.exit(t, op[2], op[3])
        if kind == "lock":
            return book.request(t, op[2], op[3])
        if kind == "complete":
            return book.complete(t, op[2])
        if kind == "fund":
            return book.fund(t, op[2], op[3])
        if kind == "fill":
            return book.fill(t, op[2], op[3])
        if kind == "recycle":
            return book.settle(t, op[2], "recycle", op[3])
        if kind in ("lapse", "recover"):
            return book.settle(t, op[2], kind)
        if kind == "release":
            return book.release(t, op[2])
        if kind == "prune":
            return book.prune(t, op[2]) if lazy else None
        if kind == "claim":
            return book.claim(t, op[2])
        if kind == "poke":
            return book.poke(t, op[2])
        if kind == "tick":
            return book.roll(t)
        raise ValueError(kind)
    finally:
        if guard and lazy and kind in ("fund", "fill", "recycle", "lapse", "recover"):
            book.lps = saved


def outcome(book, op, guard=False):
    try:
        return ("ok", apply(book, op, guard))
    except (BL.Refused, BI.Refused):
        return ("refused", None)
    except (BL.Bad, BI.Bad):
        return ("bad", None)


def realize_all(b):
    for o in list(b.lps):
        b.realize(o)


def lazy_state(b):
    realize_all(b)
    out = {}
    for o, lp in sorted(b.lps.items()):
        u, w, Ev, _ = b.value(lp)
        out[o] = {"usdc": Fr(u, BL.T), "weth": Fr(w, BL.T), "E": Fr(Ev, BL.T), "status": lp.status,
                  "paid": list(lp.paid), "base": Fr(lp.base, BL.T) if lp.status == "member" else Fr(0)}
    return out


def ideal_state(b):
    out = {}
    for o, x in sorted(b.lps.items()):
        out[o] = {"usdc": x.free[0], "weth": x.free[1], "E": b.E_of(x), "status": x.status, "paid": list(x.paid),
                  "base": x.base if x.status == "member" else Fr(0)}
    return out


def check_invariants(b, stats):
    realize_all(b)
    d = b.dust()
    stats["min_dust_fp"] = min(stats.get("min_dust_fp", d[0]), d[0], d[1])
    assert d[0] >= 0 and d[1] >= 0, ("I-2 dust negative", d)
    assert b.holdings[0] >= 0 and b.holdings[1] >= 0, "holdings"
    c = b.ep[b.cur]
    s = b.members_base_sum()
    assert c.Blo <= s <= c.Bhi, ("I-3 bounds", c.Blo, s, c.Bhi)
    if s > 0:
        stats["max_rel_width"] = max(stats.get("max_rel_width", 0.0), float(Fr(c.Bhi - c.Blo, s)))
        if c.Blo > 0:
            stats["max_overcontribution"] = max(stats.get("max_overcontribution", 0.0), float(Fr(s, c.Blo) - 1))
    for lp in b.lps.values():
        if lp.status == "member":
            Fs, _ = b.F(lp, exact=True)
            assert Fs >= 0, ("I-4 member exact formula negative", lp.o, Fs)
        u, w = b._unlocked_raw(lp)
        assert u >= 0 and w >= 0, ("negative unlocked", lp.o, u, w)
        # section 11: what an LP is credited never exceeds its exact B-E entitlement (balances floor, E ceils)
        ua, wa, Ea, _ = b.value(lp)
        ue, we, Ee, _ = b.value(lp, exact=True)
        assert ua <= ue and wa <= we and Ea >= Ee, ("LP credited above its exact entitlement", lp.o)


def compare(ls, ids, tol_raw):
    worst = Fr(0)
    st_mis = []
    for o in sorted(set(ls) | set(ids)):
        a, b = ls.get(o), ids.get(o)
        if a is None or b is None:
            st_mis.append((o, "missing"))
            continue
        if a["status"] != b["status"]:
            st_mis.append((o, a["status"], b["status"]))
        # value in USD at the reference prices ($1 per 1e6 raw USDC, $3,000 per 1e18 raw counter asset)
        dv = abs(a["usdc"] - b["usdc"]) / 10**6 + abs(a["weth"] - b["weth"]) * 3000 / 10**18 \
            + abs(a["E"] - b["E"]) / 10**6 \
            + Fr(abs(a["paid"][0] - b["paid"][0]), 10**6) + Fr(abs(a["paid"][1] - b["paid"][1]) * 3000, 10**18)
        worst = max(worst, dv)
    return worst, st_mis


def run(name, ops, tol_raw=Fr(1, 10**6), export=True):
    L1, L2, ID = BL.BE2(E), BL.BE2(E), BI.BEIdeal(E)
    stats = {"ops": len(ops)}
    outs = []
    mism = []
    stats["refused"] = stats["bad"] = 0
    for i, op in enumerate(ops):
        r1 = outcome(L1, op, guard=True)
        stats["refused"] += r1[0] == "refused"
        stats["bad"] += r1[0] == "bad"
        r2 = outcome(L2, op)
        ri = outcome(ID, op)
        assert r1[0] == r2[0], (name, i, op, r1, r2)
        if r1[0] != ri[0]:
            mism.append((i, op[0], r1[0], ri[0]))
        outs.append((op, r1))
        check_invariants(L2, stats)
    s1, s2 = lazy_state(L1), lazy_state(L2)
    assert s1 == s2, (name, "I-7 realization frequency changed an entitlement")
    assert [L1.ep[L1.cur].Blo, L1.ep[L1.cur].Bhi] == [L2.ep[L2.cur].Blo, L2.ep[L2.cur].Bhi]
    worst, st_mis = compare(s2, ideal_state(ID), tol_raw)
    di = ID.dust()
    assert di == [0, 0], ("ideal conservation", di)
    stats["f2"] = dict(L1.stats)
    stats.update({"outcome_mismatch_vs_ideal": mism, "status_mismatch_vs_ideal": st_mis,
                  "max_abs_diff_vs_ideal_usd": float(worst), "dust_fp_end": L2.dust(),
                  "epochs": len([e for e in L2.ep]), "final": {str(o): {k: (float(v) if isinstance(v, Fr) else v)
                                                                         for k, v in x.items()}
                                                                for o, x in s2.items()}})
    if export:
        export_fixture(name, ops, outs, L1)
    return stats, L1, ID


# ---------------------------------------------------------------------------------------------------- fixtures
OPS = {"dep": 1, "exit": 2, "lock": 3, "complete": 4, "fund": 5, "fill": 6, "recycle": 7, "lapse": 8, "recover": 9,
       "release": 10, "claim": 11, "poke": 12, "tick": 13, "prune": 14}
RES = {"ok": 0, "refused": 1, "bad": 2}
STATUS = {"idle": 0, "member": 1, "detached": 2, "joining": 3, "clipped": 4, "leaver": 5}


def w(x):
    x = int(x)
    if x < 0:
        x += 1 << 256
    return x.to_bytes(32, "big")


def export_fixture(name, ops, outs, L1):
    """Record = 8 words: op, t, a, b, c, result kind, r0, r1. Then per LP (after realizing all): op 255, o, status,
    base, own0, own1 (signed), paid0, paid1. Then op 254: Blo, Bhi, n, holdings0, holdings1, dust0, dust1."""
    buf = bytearray()
    for op, (kind, r) in outs:
        a = op[2] if len(op) > 2 else 0
        b = op[3] if len(op) > 3 else 0
        c = 0
        if op[0] == "dep":
            b, c = op[3][0], op[3][1]
        r0 = r1 = 0
        if kind == "ok":
            if op[0] in ("exit", "complete", "release", "claim"):
                r0, r1 = r
            elif op[0] == "prune":
                r0 = r
            elif op[0] == "lock":
                r0, r1 = r[0][0], r[0][1]
                c = r[1] or 0
            elif op[0] == "fund":
                r0 = r
            elif op[0] in ("recycle", "lapse", "recover"):
                r0, r1 = r
            elif op[0] == "poke":
                r0 = 1 if r else 0
        for x in (OPS[op[0]], op[1], a, b, c, RES[kind], r0, r1):
            buf += w(x)
    realize_all(L1)
    for o, lp in sorted(L1.lps.items()):
        for x in (255, o, STATUS[lp.status], lp.base if lp.status == "member" else 0, lp.own[0], lp.own[1],
                  lp.paid[0], lp.paid[1]):
            buf += w(x)
    c = L1.ep[L1.cur]
    d = L1.dust()
    for x in (254, c.Blo, c.Bhi, c.n, L1.holdings[0], L1.holdings[1], d[0], d[1]):
        buf += w(x)
    os.makedirs(FIX, exist_ok=True)
    with open(os.path.join(FIX, name + ".bin"), "wb") as fh:
        fh.write(bytes(buf))


# --------------------------------------------------------------------------------------------------- scenarios
def sh(ops, by=86_400):
    """Moves every operation after t = 0 past the 86,400 s lot expiry of the initial deposits (epoch-aligned)."""
    return [(op[0], op[1] + by if op[1] > 0 else 0) + tuple(op[2:]) for op in ops]


def S1_late_entry(result_back):
    return sh([("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [3000 * M, 0]),
            ("fund", 110, 1, 1000 * M), ("fill", 111, 1, ETH // 3),
            ("dep", 112, 3, [2000 * M, 0]),
            ("recycle", 250, 1, result_back),
            ("fund", 260, 2, 2000 * M), ("lapse", 270, 2),
            ("exit", 300, 3, 1_000_000)])


SCEN = {
    "S2_overlapping_any_order": None,   # built in main (several orders)
    "S3_exits_across_boundaries": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
        ("fund", 110, 1, 800 * M), ("fill", 111, 1, 4 * ETH // 15),
        ("exit", 150, 1, 300_000),                           # A detaches mid-epoch with an open stake
        ("fund", 160, 2, 300 * M), ("lapse", 170, 2),          # only B funds quote 2
        ("lock", 198, 2, 200_000),                           # B locks just before the boundary
        ("recycle", 230, 1, 900 * M),                          # cross-epoch settlement: deferred capacity
        ("fund", 240, 3, 500 * M), ("lapse", 250, 3),
        ("complete", 3_800, 1),
        ("exit", 3_900, 1, 1_000_000), ("exit", 3_901, 2, 1_000_000)]),
    "S4_loss_then_deposit": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [500 * M, 0]),
        ("fund", 110, 1, 1200 * M), ("fill", 111, 1, 2 * ETH // 5),
        ("recycle", 150, 1, 600 * M),                          # -50%, same epoch: capacity falls at once
        ("dep", 151, 2, [700 * M, 0]),                         # activates at the next boundary
        ("fund", 160, 2, 100 * M), ("lapse", 161, 2),
        ("fund", 210, 3, 900 * M), ("fill", 211, 3, 3 * ETH // 10), ("recycle", 260, 3, 990 * M)]),
    "S5_risk_cap_exhaustion": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
        ("fund", 110, 1, 1000 * M), ("fund", 111, 2, 799 * M), ("fund", 112, 3, 2 * M),   # 1,800 cap: 3rd refused
        ("fund", 113, 4, 1 * M), ("fund", 114, 5, 1),
        ("lapse", 120, 2), ("fund", 121, 6, 799 * M),
        ("exit", 122, 1, 1_000_000), ("exit", 123, 2, 500_000)]),
    "S7_one_unit_precision": sh([
        ("dep", 0, 1, [5, 0]), ("dep", 0, 2, [4, 0]), ("dep", 0, 3, [4, 0]),
        ("fund", 110, 1, 1), ("fund", 111, 2, 1), ("fill", 112, 2, 1), ("lapse", 113, 1),
        ("recycle", 114, 2, 2), ("fund", 115, 3, 9), ("fund", 116, 4, 1),
        ("exit", 120, 1, 1_000_000), ("exit", 121, 2, 1_000_000), ("exit", 122, 3, 1_000_000)]),
    "S8_rollover_pending_commitments": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
        ("fund", 110, 1, 500 * M), ("fill", 111, 1, ETH // 6),
        ("fund", 120, 2, 400 * M), ("fill", 121, 2, 2 * ETH // 15),
        ("dep", 150, 3, [500 * M, 0]),
        ("fund", 210, 3, 600 * M), ("fill", 211, 3, ETH // 5),
        ("recycle", 260, 2, 480 * M),                          # quote of epoch 1 settles in epoch 2
        ("fund", 310, 4, 700 * M),                             # epoch 3 sees the deferred credit
        ("recover", 320, 1),                                   # epoch-1 quote recovered in kind in epoch 3
        ("recycle", 330, 3, 540 * M), ("lapse", 340, 4),
        ("fund", 410, 5, 900 * M), ("lapse", 420, 5)]),
    "S9_withdrawal_maturity_during_settlement": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
        ("fund", 110, 1, 1000 * M), ("fill", 111, 1, ETH // 3),
        ("lock", 120, 1, 500_000),
        ("recycle", 3_720, 1, 1200 * M), ("complete", 3_720, 1),
        ("lock", 3_730, 2, 1_000_000), ("fund", 3_731, 2, 100 * M),
        ("complete", 7_330, 2), ("lapse", 7_331, 2)]),
    "S10_double_use_attempts": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
        ("fund", 110, 1, 500 * M), ("fund", 111, 1, 500 * M),          # duplicate key
        ("fill", 112, 1, ETH // 6), ("fill", 113, 1, ETH // 6),        # double fill
        ("lapse", 114, 1),                                             # lapse after fill
        ("release", 115, 1),                                           # release by a non-leaver
        ("exit", 116, 2, 1_000_000),                                   # 2 leaves (lots expired? no: t < 86,400)
        ("lock", 117, 1, 100_000), ("complete", 118, 1),               # early completion
        ("recycle", 200, 1, 550 * M), ("recycle", 201, 1, 550 * M),    # double settlement
        ("complete", 3_717, 1), ("complete", 3_718, 1)]),               # double completion
    "S11_leaver_release_and_rejoin": [
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
        ("fund", 86_410, 1, 1600 * M), ("fill", 86_411, 1, 8 * ETH // 15),
        ("exit", 86_420, 2, 950_000),                                  # clipped (stake 800 vs 10 free)
        ("recycle", 86_520, 1, 1700 * M),                              # crosses back: rule X would refund at once
        ("fund", 86_530, 2, 400 * M), ("lapse", 86_531, 2),             # B does not fund (change 4)
        ("poke", 86_540, 2),                                           # permissionless rejoin from next boundary
        ("fund", 86_610, 3, 400 * M), ("fill", 86_611, 3, 2 * ETH // 15),
        ("exit", 86_620, 2, 1_000_000),                                # B leaves with an open stake
        ("release", 90_220, 2), ("release", 90_221, 2),                 # second release rejected
        ("recycle", 90_300, 3, 380 * M), ("claim", 90_301, 2)],
    "S12_activation_window": sh([
        ("dep", 0, 1, [1000 * M, 0]),
        ("dep", 189, 2, [1000 * M, 0]),                                # 11 s before the boundary: activates at 300
        ("dep", 188, 3, [1000 * M, 0]),                                # 12 s before: activates at 200
        ("fund", 210, 1, 1500 * M), ("lapse", 211, 1),
        ("fund", 310, 2, 2500 * M), ("lapse", 311, 2)]),
}


SCEN_V2 = {
    # F-2: counter-asset-only exit never detaches; a USDC exit detaches unless covered by slack earned this epoch
    "C1_counter_asset_exit": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 3, [500, ETH]),
        ("fund", 110, 1, 400 * M),
        ("exit", 120, 3, 1_000),            # floor(500 x 1e-3) = 0 USDC, 1e15 wei: counter asset only -> stays
        ("lock", 121, 3, 1_000),            # the same as a lock -> stays
        ("fund", 130, 2, 100 * M), ("lapse", 131, 1), ("lapse", 132, 2)]),
    "C2_exit_within_slack": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
        ("fund", 110, 1, 1000 * M), ("fill", 111, 1, ETH // 3),
        ("recycle", 250, 1, 1500 * M),       # cross-epoch: the stake and its gain return as next-boundary slack
        ("fund", 251, 2, 100 * M),
        ("exit", 252, 1, 10_000),            # small: inside the slack, stays a member
        ("fund", 253, 3, 100 * M),
        ("exit", 254, 1, 900_000),           # large: beyond the slack, detaches
        ("fund", 255, 4, 100 * M), ("lapse", 256, 2), ("lapse", 257, 3), ("lapse", 258, 4)]),
    "C3_exits_without_slack": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
        ("fund", 110, 1, 500 * M),
        ("exit", 120, 1, 1),                 # 1 ppm of USDC at zero slack: detaches (capacity would be overstated)
        ("exit", 121, 2, 1),
        ("fund", 130, 2, 10 * M), ("lapse", 131, 1), ("lapse", 132, 2), ("fund", 210, 3, 10 * M),
        ("lapse", 211, 3)]),
    # amendment 1 at the boundary (t = 200 after the shift): deposits 13, 12 and 11 s before it, then 10% exits
    # that test the clip condition. The deposits of LPs 1 and 2 are active by the next boundary and count; LP 3's
    # is not, so LP 3 alone clips.
    "A1_amendment_boundary": sh([
        ("dep", 0, 1, [100 * M, 0]), ("dep", 0, 2, [100 * M, 0]), ("dep", 0, 3, [100 * M, 0]),
        ("fund", 110, 1, 260 * M), ("fill", 111, 1, ETH // 10),
        ("dep", 187, 1, [50 * M, 0]), ("dep", 188, 2, [50 * M, 0]), ("dep", 189, 3, [50 * M, 0]),
        ("exit", 190, 1, 100_000), ("exit", 190, 2, 100_000), ("exit", 190, 3, 100_000),
        ("fund", 210, 2, 10 * M), ("lapse", 211, 2),
        ("fund", 310, 3, 10 * M), ("lapse", 311, 3), ("recycle", 320, 1, 260 * M)]),
    # F-5: the 32-lot cap and pruning
    "L1_lot_cap": sh([("dep", 0, 2, [1000 * M, 0])] + [("dep", 100 + i, 1, [M, 0]) for i in range(40)] +
                     [("fund", 210, 1, 100 * M), ("exit", 220, 1, 100_000), ("prune", 230, 1)]) +
    [("prune", 2 * 86_400 + 200, 1), ("dep", 2 * 86_400 + 201, 1, [M, 0]), ("exit", 2 * 86_400 + 300, 1, 1_000_000)],
    # v2 s.8: smallest deposits
    "Z1_small_deposits": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1, 0]), ("dep", 0, 3, [0, 1]), ("dep", 0, 4, [0, 0]),
        ("fund", 110, 1, 900 * M), ("fill", 111, 1, 3 * ETH // 10),
        ("exit", 120, 1, 990_000),                                  # LP 1 clips (stake 900 vs 1 free)
        ("dep", 130, 1, [1, 0]),                                    # a 1-raw top-up: formula still <= 0
        ("fund", 210, 2, 1), ("recycle", 220, 1, 900 * M), ("poke", 230, 1)]),
    # v2 s.1: input bounds and the quote-size rule
    "B1_bounds": sh([
        ("dep", 0, 1, [2**96 - 1, 0]), ("dep", 0, 2, [2**96, 0]), ("dep", 0, 3, [10**9, 2**96 - 1]),
        ("fund", 110, 1, 2**95), ("fill", 111, 1, 2**96 - 1), ("recycle", 150, 1, 2**96 - 1),
        ("fund", 160, 2, 2**96), ("exit", 200, 1, 1_000_000), ("exit", 201, 3, 1_000_000)]),
    # v2 s.3: one-call leaver release; rejected while a reservation in its range is open
    "R1_release_with_reservation": sh([
        ("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [1000 * M, 0]),
        ("fund", 110, 1, 400 * M), ("fill", 111, 1, 2 * ETH // 15), ("fund", 112, 2, 100 * M),
        ("exit", 113, 2, 1_000_000),
        ("release", 3_714, 2),                                      # quote 2 still reserved: rejected
        ("lapse", 3_715, 2), ("release", 3_716, 2), ("release", 3_717, 2),
        ("recycle", 3_800, 1, 380 * M), ("claim", 3_801, 2)]),
}


def M1_many_quotes(m, seed=5):
    """m quotes in one epoch, a member detaching midway (range with j = m / 2), settlement in random order across
    later epochs (lapses, recycles, recoveries), then a leaver release and exits."""
    rnd = random.Random(seed)
    ops = [("dep", 0, 1, [10**12, 0]), ("dep", 0, 2, [10**12, 0]), ("dep", 0, 3, [10**12, 0])]
    t = 110
    for k in range(1, m + 1):
        ops.append(("fund", t, k, 10**6))
        if k % 3:
            ops.append(("fill", t, k, 10**12))
        if k == m // 2:
            ops.append(("exit", t, 2, 400_000))              # detaches: range over the first m/2 quotes
    order = list(range(1, m + 1))
    rnd.shuffle(order)
    t = 210
    for i, k in enumerate(order):
        if i % (m // 4 or 1) == 0:
            t += 100                                       # spread across boundaries
        if k % 3 == 0:
            ops.append(("lapse", t, k))
        elif k % 5 == 0:
            ops.append(("recover", t, k))
        else:
            ops.append(("recycle", t, k, 10**6 + rnd.randint(-10**5, 10**5)))
        if i == m // 2:
            ops.append(("exit", t, 3, 1_000_000))          # 3 leaves mid-way (its lots expired)
        if i == m // 2 + 1:
            ops.append(("release", t + 3_600, 3))
    ops += [("exit", t + 7_300, 1, 1_000_000), ("exit", t + 7_301, 2, 1_000_000), ("claim", t + 7_302, 3)]
    return sh(ops)


def S2_orders():
    base = [("dep", 0, 1, [1000 * M, 0]), ("dep", 0, 2, [2000 * M, 0])]
    fund = [("fund", 110, 1, 500 * M), ("fill", 111, 1, ETH // 6), ("fund", 120, 2, 400 * M),
            ("fill", 121, 2, 2 * ETH // 15), ("dep", 130, 3, [1500 * M, 0]),
            ("fund", 210, 3, 900 * M), ("fill", 211, 3, 3 * ETH // 10), ("fund", 220, 4, 300 * M),
            ("fill", 221, 4, ETH // 10), ("fund", 230, 5, 200 * M)]
    res = {1: ("recycle", 1, 600 * M), 2: ("recycle", 2, 300 * M), 3: ("recycle", 3, 990 * M),
           4: ("recover", 4), 5: ("lapse", 5)}
    out = {}
    rnd = random.Random(11)
    orders = [[1, 2, 3, 4, 5], [5, 4, 3, 2, 1], [3, 1, 5, 2, 4]] + [rnd.sample(range(1, 6), 5) for _ in range(3)]
    for j, order in enumerate(orders):
        ops = list(base) + list(fund)
        t = 240
        for k in order:
            r = res[k]
            ops.append((r[0], t, r[1]) + ((r[2],) if len(r) > 2 else ()))
            t += 37            # crosses boundaries at 300, 400
        ops += [("fund", t + 5, 6, 100 * M), ("exit", t + 6, 1, 1_000_000), ("exit", t + 7, 3, 500_000)]
        out[f"S2_order_{j}_{''.join(map(str, order))}"] = sh(ops)
    return out


def S6_sybil(n_sybils):
    ops = [("dep", 0, 1, [10**9, 0])]
    for i in range(n_sybils):
        ops.append(("dep", 0, 100 + i, [2, 0]))
    ops += [("fund", 110, 1, 300 * M), ("fill", 111, 1, ETH // 10), ("fund", 112, 2, 1), ("fund", 113, 3, 7),
            ("recycle", 150, 1, 330 * M), ("lapse", 151, 2), ("lapse", 152, 3),
            ("fund", 210, 4, 400 * M), ("lapse", 220, 4), ("exit", 230, 1, 1_000_000)]
    return sh(ops)


def random_ops(seed, n_ops=120):
    rnd = random.Random(seed)
    ops = []
    t = 0
    lps = list(range(1, rnd.randint(3, 6) + 1))
    for o in lps:
        ops.append(("dep", 0, o, [rnd.choice([1, 5, 10**3, 10**6, 10**9, 3 * 10**9]),
                                  rnd.choice([0, 0, 10**15, ETH])]))
    k = 0
    open_res, open_fill, locks, leavers = [], [], [], []
    for _ in range(n_ops):
        t += rnd.choice([1, 3, 7, 13, 40, 90])
        r = rnd.random()
        if r < 0.25:
            k += 1
            ops.append(("fund", t, k, rnd.choice([1, 2, 10**3, 10**6, 10**8, 5 * 10**8, 2 * 10**9])))
            open_res.append(k)
        elif r < 0.35 and open_res:
            q = open_res.pop(rnd.randrange(len(open_res)))
            ops.append(("fill", t, q, rnd.choice([1, 10**12, 10**17])))
            open_fill.append(q)
        elif r < 0.5 and (open_res or open_fill):
            if open_fill and (not open_res or rnd.random() < 0.6):
                q = open_fill.pop(rnd.randrange(len(open_fill)))
                if rnd.random() < 0.2:
                    ops.append(("recover", t, q))
                else:
                    ops.append(("recycle", t, q, rnd.choice([0, 1, 10**5, 10**7, 10**8, 9 * 10**8, 3 * 10**9])))
            else:
                q = open_res.pop(rnd.randrange(len(open_res)))
                ops.append(("lapse", t, q))
        elif r < 0.6:
            ops.append(("dep", t, rnd.choice(lps + [len(lps) + 1]), [rnd.choice([1, 2, 10**4, 10**8, 10**9]),
                                                                       rnd.choice([0, 10**16])]))
        elif r < 0.7:
            ops.append(("exit", t, rnd.choice(lps), rnd.choice([1, 100_000, 500_000, 950_000, 1_000_000])))
        elif r < 0.75:
            ops.append(("lock", t, rnd.choice(lps), rnd.choice([100_000, 1_000_000])))
            locks.append(len(locks) + 1)
        elif r < 0.8 and locks:
            ops.append(("complete", t, rnd.choice(locks)))
        elif r < 0.85:
            ops.append(("poke", t, rnd.choice(lps)))
        elif r < 0.9:
            ops.append(("release", t, rnd.choice(lps)) if rnd.random() < 0.8 else ("prune", t, rnd.choice(lps)))
        elif r < 0.95:
            ops.append(("claim", t, rnd.choice(lps)))
        else:
            t += rnd.choice([3_600, 86_400])
            ops.append(("tick", t))
    return ops


def first_divergence(ops):
    """First operation after which the indexed model and the exact reference differ in a discrete outcome (result
    kind, or an LP's status), and its class:
      payout-threshold: an exit or lock paid nothing in one book and something in the other (the balances differ
                        by rounding, so the zero-payment threshold falls on different sides);
      capacity-edge:    a funding refused by the indexed model's conservative rounding although the exact
                        reference admits it (q within one raw unit of capacity);
      other:            anything else (would need investigation)."""
    L, I = BL.BE2(E), BI.BEIdeal(E)
    for i, op in enumerate(ops):
        r1, ri = outcome(L, op), outcome(I, op)
        ls, ids = lazy_state(L), ideal_state(I)
        st = [o for o in ls if o in ids and ls[o]["status"] != ids[o]["status"]]
        if r1[0] != ri[0] or st or (op[0] in ("exit", "lock") and r1[0] == "ok" and
                                    (any(r1[1] if op[0] == "exit" else r1[1][0]) !=
                                     any(ri[1] if op[0] == "exit" else ri[1][0]))):
            if op[0] in ("exit", "lock"):
                cls = "payout-threshold"
            elif op[0] == "fund" and r1[0] == "refused" and ri[0] == "ok":
                cls = "capacity-edge"
            else:
                cls = "other"
            return {"index": i, "op": op[0], "lazy": r1[0], "ideal": ri[0], "class": cls}
    return None


def main():
    seeds = int(sys.argv[1]) if len(sys.argv) > 1 else 300
    res = {"spec_sha256": hashlib.sha256(open(os.path.join(HERE, "..", "..", "docs", "engineering",
                                                            "P3B0C_SPEC_V2.md"), "rb").read()).hexdigest(),
           "epoch_s": E, "scenarios": {}}
    # S1: the late LP's entitlement does not depend on the result of a quote funded before it joined
    a, La, _ = run("S1_late_entry_gain", S1_late_entry(1200 * M))
    b, Lb, _ = run("S1_late_entry_loss", S1_late_entry(800 * M))
    # C joined after quote 1 was funded: identical outcome whether quote 1 gained 20% or lost 20% (its lot still
    # blocks its exit at the end, so its whole deposit is still in its free balance)
    assert a["final"]["3"] == b["final"]["3"] and a["final"]["3"]["usdc"] == 2000 * M, (a["final"]["3"], b["final"]["3"])
    assert a["final"]["1"]["usdc"] != b["final"]["1"]["usdc"]
    res["scenarios"]["S1_late_entry_gain"] = a
    res["scenarios"]["S1_late_entry_loss"] = b
    for nm, ops in S2_orders().items():
        res["scenarios"][nm] = run(nm, ops)[0]
    for nm, ops in SCEN.items():
        if ops:
            res["scenarios"][nm] = run(nm, ops)[0]
    for n in (10, 200):
        res["scenarios"][f"S6_sybil_{n}"] = run(f"S6_sybil_{n}", S6_sybil(n))[0]
    for nm, ops in SCEN_V2.items():
        res["scenarios"][nm] = run(nm, ops)[0]
    for m in (10, 100, 400):
        res["scenarios"][f"M1_many_quotes_{m}"] = run(f"M1_many_quotes_{m}", M1_many_quotes(m))[0]
    rnd_summary = {"seeds": seeds, "ops": 0, "refused": 0, "bad": 0, "outcome_mismatch": 0, "status_mismatch": 0,
                   "max_abs_diff_vs_ideal_usd": 0.0, "max_rel_width": 0.0, "max_overcontribution": 0.0}
    for s in range(seeds):
        ops = random_ops(s)
        st, L1, _ = run(f"R{s}", ops, export=s < 8)
        rnd_summary["ops"] += len(ops)
        rnd_summary["refused"] += st["refused"]
        rnd_summary["bad"] += st["bad"]
        rnd_summary["outcome_mismatch"] += len(st["outcome_mismatch_vs_ideal"])
        rnd_summary["status_mismatch"] += len(st["status_mismatch_vs_ideal"])
        rnd_summary["max_abs_diff_vs_ideal_usd"] = max(rnd_summary["max_abs_diff_vs_ideal_usd"],
                                                       st["max_abs_diff_vs_ideal_usd"])
        rnd_summary["max_rel_width"] = max(rnd_summary["max_rel_width"], st.get("max_rel_width", 0.0))
        rnd_summary["max_overcontribution"] = max(rnd_summary["max_overcontribution"],
                                                  st.get("max_overcontribution", 0.0))
        if st["outcome_mismatch_vs_ideal"] or st["status_mismatch_vs_ideal"] or st["max_abs_diff_vs_ideal_usd"] > 1e-3:
            fd = first_divergence(ops)
            rnd_summary.setdefault("examples", []).append({"seed": s, "outcome": st["outcome_mismatch_vs_ideal"][:3],
                                                           "status": st["status_mismatch_vs_ideal"][:3],
                                                           "diff_usd": st["max_abs_diff_vs_ideal_usd"],
                                                           "first_divergence": fd})
            cls = fd["class"] if fd else "continuous"
            rnd_summary.setdefault("divergence_classes", {})
            rnd_summary["divergence_classes"][cls] = rnd_summary["divergence_classes"].get(cls, 0) + 1
        else:
            rnd_summary["max_abs_diff_no_discrete_divergence_usd"] = max(
                rnd_summary.get("max_abs_diff_no_discrete_divergence_usd", 0.0), st["max_abs_diff_vs_ideal_usd"])
    res["random"] = rnd_summary
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as fh:
        json.dump(res, fh, indent=1, sort_keys=True, default=str)
    for nm, st in res["scenarios"].items():
        print(f"{nm:40s} ops={st['ops']:3d} diff_vs_ideal=${st['max_abs_diff_vs_ideal_usd']:.3g} "
              f"overcontrib={st.get('max_overcontribution', 0):.3g} width={st.get('max_rel_width', 0):.3g} "
              f"mism={st['outcome_mismatch_vs_ideal']} status={st['status_mismatch_vs_ideal']} "
              f"dust={st['dust_fp_end']} f2={st.get('f2')}")
    print("random:", json.dumps({k: v for k, v in rnd_summary.items() if k != "examples"}))
    for ex in rnd_summary.get("examples", [])[:10]:
        print("  example", ex)


if __name__ == "__main__":
    main()

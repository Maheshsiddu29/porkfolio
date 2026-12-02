// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ClaimsBookModel} from "../model/ClaimsBookModel.sol";
import {RcLedgerHarness} from "../rc/RcLedgerHarness.sol";
import {RuleXLedger} from "../../src/rc/RuleXLedger.sol";
import {PbProbe} from "./Gas01Ledger.t.sol";

/// @notice GAS-01 boundary review of the packed ledger against the frozen model: ring-cursor rollover (positions are
///         kept mod 64), the three funder-entry packings at their thresholds, parts-slot reuse over many cycles, the
///         255-account and 2^40-deadline limits, and two storage properties that no model output can observe (the
///         tranche cursor of a non-funder is persisted; a fully released commitment keeps no parts slot).
contract Gas01BoundaryTest is Test {
    RcLedgerHarness internal h;
    ClaimsBookModel internal m;
    uint32[] internal owners;

    function _pair(uint256 cap) internal {
        h = new RcLedgerHarness(cap, 2);
        m = new ClaimsBookModel(900_000, 12, 86_400);
        delete owners;
    }

    function _dep(uint32 o, uint256 a0, uint256 a1, uint256 t) internal {
        h.deposit(o, a0, a1, t);
        m.deposit(o, [a0, a1], t, 0);
        for (uint256 i; i < owners.length; ++i) {
            if (owners[i] == o) return;
        }
        owners.push(o);
    }

    /// Every account, capacity, lot floor, sum and pool total equals the model's.
    function _same(uint256 t) internal view {
        for (uint256 i; i < owners.length; ++i) {
            uint32 o = owners[i];
            (uint256 f0, uint256 f1, uint256 l0, uint256 l1, uint256 e,) = h.lp(o);
            uint256[2] memory mf = m.freeOf(o);
            uint256[2] memory mu = m.unlocked(o);
            assertEq(f0, mf[0], "free0");
            assertEq(f1, mf[1], "free1");
            assertEq(l0, mf[0] - mu[0], "lock0");
            assertEq(l1, mf[1] - mu[1], "lock1");
            assertEq(e, m.E(o), "E");
            assertEq(h.floorValue(o, t), m.floorValue(o, t), "floor");
            (uint256 ac, uint256 pc) = h.caps(o, t);
            (uint256 mac, uint256 mpc) = m.caps(o, t);
            assertEq(ac, mac, "active cap");
            assertEq(pc, mpc, "pending cap");
        }
        (uint256 cm, uint256 cr) = h.capSums();
        assertEq(cm, cr, "capSum");
        assertEq(cm, m.fundable(t + 12), "capSum vs model");
        (uint256[2] memory b, uint256[2] memory ps, uint256 open) = h.totals();
        assertEq(b[0], m.backing(0));
        assertEq(b[1], m.backing(1));
        assertEq(ps[0], m.poolSum(0));
        assertEq(ps[1], m.poolSum(1));
        assertEq(open, m.openCommitments());
    }

    /// Rollover: one account makes 200 deposits 3,000 s apart (28 or 29 unexpired lots at a time, each tranche
    /// activated before the next), so both 6-bit ring positions wrap more than three times; between deposits it funds,
    /// recycles, exits and requests. State equals the model after every step.
    function test_ringCursorRollover() public {
        _pair(4);
        uint256 t = 1_000_000;
        _dep(2, 50_000e6, 0, t);
        for (uint256 i; i < 200; ++i) {
            t += 3000;
            _dep(1, 1000e6 + i, i % 3 == 0 ? 1e15 : 0, t);
            if (i % 2 == 0) {
                uint256 A = m.fundable(t + 13);
                uint256 k = 10 + i;
                h.fund(k, A / 3, t + 13);
                m.fund(k, A / 3, t + 13);
                h.fill(k, 1e18);
                m.fill(k, 1e18);
                h.recycle(k, A / 3 + i);
                m.recycle(k, A / 3 + i);
            }
            if (i % 7 == 3) {
                (bool ok, bytes memory r) = address(h).call(abi.encodeCall(h.redeem, (1, 100_000, t + 14)));
                (bool okM, bytes memory rm) = address(m).call(abi.encodeCall(m.redeem, (1, 100_000, t + 14)));
                assertEq(ok, okM);
                if (ok) {
                    (uint256 p0, uint256 p1) = abi.decode(r, (uint256, uint256));
                    uint256[2] memory pm = abi.decode(rm, (uint256[2]));
                    assertEq(p0, pm[0]);
                    assertEq(p1, pm[1]);
                }
            }
            _same(t + 14);
        }
        uint256 a = h.acctWord(1);
        // positions are mod 64; 200 tranches were appended
        assertEq((a >> 246) & 63, 200 % 64, "tranche ring length position wrapped");
    }

    /// Funding at the packing thresholds: q = 2^56 - 1 (4 per word), 2^56 and 2^77 - 1 (3 per word), 2^77 (2 per word),
    /// with 9 funders so that every packing fills more than one word and leaves a partial word. Parts, settlement and
    /// leaver release equal the model's.
    function test_packingThresholds() public {
        uint256[4] memory qs = [uint256((1 << 56) - 1), 1 << 56, (1 << 77) - 1, 1 << 77];
        uint256[4] memory pk = [uint256(2), 1, 1, 0];
        for (uint256 c; c < 4; ++c) {
            _pair(16);
            uint256 t = 1_000_000;
            for (uint32 o = 1; o <= 9; ++o) {
                _dep(o, (1 << 80) + uint256(o) * 7919, 0, t);
            }
            t += 86_401;
            h.fund(1, qs[c], t);
            m.fund(1, qs[c], t);
            assertEq((h.comWord(1) >> 2) & 3, pk[c], "packing mode");
            for (uint32 o = 1; o <= 9; ++o) {
                assertEq(h.fundOf(1, o), m.fundOf(1, o), "part");
            }
            h.fill(1, 123_456_789);
            m.fill(1, 123_456_789);
            // LP 4 leaves entirely and releases its part of the filled pool
            uint256[2] memory w = m.redeem(4, 1_000_000, t);
            (uint256 w0, uint256 w1) = h.redeem(4, 1_000_000, t);
            assertEq(w0, w[0]);
            assertEq(w1, w[1]);
            (uint256 r0, uint256 r1) = h.release(1, 4);
            uint256[2] memory rm = m.release(1, 4);
            assertEq(r0, rm[0]);
            assertEq(r1, rm[1]);
            for (uint32 o = 1; o <= 9; ++o) {
                assertEq(h.fundOf(1, o), m.fundOf(1, o), "part after release");
            }
            h.recover(1);
            m.recover(1);
            _same(t);
        }
    }

    /// Parts-slot reuse over 300 commitments of changing width (1 to 12 funders, so a reused slot often holds a longer
    /// stale entry list than the new commitment), settled in a different order than funded (lapse, recover, recycle).
    function test_slotReuseManyCycles() public {
        _pair(16);
        uint256 t = 1_000_000;
        for (uint32 o = 1; o <= 12; ++o) {
            _dep(o, 1e12 + uint256(o) * 1e9, 0, t);
        }
        t += 13;
        uint256[] memory open = new uint256[](0);
        for (uint256 k = 1; k <= 300; ++k) {
            uint256 A = m.fundable(t);
            uint256 q = (k % 12 == 0) ? 1 + (k % 5) : A / (8 + (k % 9));
            if (q == 0 || q > A) continue;
            h.fund(k, q, t);
            m.fund(k, q, t);
            uint256[] memory n = new uint256[](open.length + 1);
            for (uint256 i; i < open.length; ++i) {
                n[i] = open[i];
            }
            n[open.length] = k;
            open = n;
            if (open.length >= 3) {
                uint256 j = k % open.length;
                uint256 kk = open[j];
                if (kk % 3 == 0) {
                    h.lapse(kk);
                    m.lapse(kk);
                } else {
                    h.fill(kk, 1e18 + kk);
                    m.fill(kk, 1e18 + kk);
                    if (kk % 3 == 1) {
                        h.recover(kk);
                        m.recover(kk);
                    } else {
                        (uint256[2] memory pl,,) = m.poolOf(kk);
                        uint256 back = pl[1] / 1e6 + kk;
                        h.recycle(kk, back);
                        m.recycle(kk, back);
                    }
                }
                open[j] = open[open.length - 1];
                assembly ("memory-safe") {
                    mstore(open, sub(mload(open), 1))
                }
            }
            for (uint256 i; i < open.length; ++i) {
                for (uint256 o = 1; o <= 12; ++o) {
                    assertEq(h.fundOf(open[i], uint32(o)), m.fundOf(open[i], uint32(o)), "open part");
                }
            }
            _same(t);
            t += 1;
        }
    }

    /// A slow-path account that ends up funding nothing (its largest-remainder part is 0) still has its advanced
    /// tranche cursor written, so later fundings do not re-read the activated tranche.
    function test_nonFunderCursorPersisted() public {
        _pair(4);
        uint256 t = 1_000_000;
        _dep(1, 1e12, 0, t);
        _dep(2, 1e6, 0, t);
        _dep(2, 1e6, 0, t + 5);
        t += 13; // LP 2's first tranche is active, its second still pending: the slow path runs and drops the first
        uint256 before = h.acctWord(2);
        h.fund(1, 1, t); // one unit: it goes to LP 1 (larger remainder), LP 2's part is 0
        m.fund(1, 1, t);
        assertEq(h.fundOf(1, 2), 0, "LP 2 funds nothing");
        uint256 aft = h.acctWord(2);
        assertEq((before >> 240) & 63, 0, "head before");
        assertEq((aft >> 240) & 63, 1, "head persisted");
        _same(t);
    }

    /// A commitment fully released by its leavers is state 0 with its deadline kept (as in RC2), and keeps no parts
    /// slot (its slot is on the free list and may already belong to another commitment).
    function test_fullReleaseClearsSlot() public {
        _pair(4);
        uint256 t = 1_000_000;
        _dep(1, 1e12, 0, t);
        t += 86_401;
        h.fund(1, 1e9, t);
        m.fund(1, 1e9, t);
        h.fill(1, 1e18);
        m.fill(1, 1e18);
        h.redeem(1, 1_000_000, t);
        m.redeem(1, 1_000_000, t);
        h.release(1, 1);
        m.release(1, 1);
        uint256 c = h.comWord(1);
        assertEq(c & 3, 0, "state 0");
        assertEq(c >> 244, 0, "no parts slot");
        assertEq((c >> 12) & ((1 << 40) - 1), t + 600, "deadline kept");
        assertEq((c >> 4) & 255, 0, "no entries");
        _same(t);
    }

    /// The 2^40 deadline bound (the shard admits at most block.timestamp + 1 day) and the 255-account bound (the shard
    /// admits at most 32).
    function test_deadlineAndAccountBounds() public {
        _pair(300);
        uint256 t = 1_000_000;
        _dep(1, 1e12, 0, t);
        t += 13;
        h.fundWithDeadline(1, 1e6, t, (1 << 40) - 1);
        vm.expectRevert(RuleXLedger.TooLarge.selector);
        h.fundWithDeadline(2, 1e6, t, 1 << 40);
        for (uint32 o = 2; o <= 255; ++o) {
            h.deposit(o, 1e9, 0, t);
        }
        vm.expectRevert(RuleXLedger.ShardFull.selector);
        h.deposit(256, 1e9, 0, t);
    }

    function _pbOf(uint32 o) internal view returns (uint256) {
        uint256 p = (h.acctWord(o) >> 224) & 0xffff;
        return (p & 511) << (p >> 9);
    }

    /// The stored ring bound pb after the operations that maintain it. A looser bound never changes an output (it
    /// only sends later fundings down the exact path), so these tests pin the gas behaviour, not the accounting:
    /// - a deposit lowers the stored bound by exactly the USDC of the tranches it drops (keeping at most the float's
    ///   rounding slack), then adds the new tranche;
    /// - the exact path of a funding stores the exact remaining ring USDC.
    function test_boundAfterPruneAndSlowPath() public {
        PbProbe pr = new PbProbe();
        _pair(4);
        uint256 t = 1_000_000;
        _dep(2, 1e12, 0, t);
        _dep(1, 1001, 0, t);
        _dep(1, 301, 0, t + 5);
        uint256 b0 = pr.dec(pr.enc(1302)); // 1,304: rounding slack of 2
        assertEq(_pbOf(1), b0);
        // t + 13: the 1,001 tranche has activated and is dropped; 701 is added
        uint256 b1 = pr.dec(pr.enc(b0 - 1001 + 701));
        _dep(1, 701, 0, t + 13);
        assertEq(_pbOf(1), b1, "prune lowered the bound by exactly the dropped USDC");
        // t + 20: un = 2,003, cap = 1,802 > un - pb, so LP 1 takes the exact path: the 301 tranche (active since
        // t + 17) is dropped and pb becomes the exact remaining ring USDC, 701 (702 after rounding), not the pruned
        // bound b1 - 301 (704)
        h.fund(1, 5, t + 20);
        m.fund(1, 5, t + 20);
        assertEq(_pbOf(1), pr.dec(pr.enc(701)), "exact path stored the remaining ring");
        assertLt(pr.dec(pr.enc(701)), pr.dec(pr.enc(b1 - 301)), "and is tighter than the pruned bound");
        _same(t + 20);
    }

    /// An exit that trims pending tranches stores the exact remaining ring USDC: LP 1 has 10,000 matured USDC, 4,000 of
    /// it committed, then deposits 5,000 and 3,000 (pending, 8,000 of unexpired lots). A full exit pays the headroom
    /// (10,000) and leaves 4,000 unlocked, so the pending tranches are trimmed newest first from 8,000 to 4,000.
    function test_boundAfterShrink() public {
        PbProbe pr = new PbProbe();
        _pair(4);
        uint256 t = 1_000_000;
        _dep(1, 10_000, 0, t);
        t += 86_401;
        h.fund(1, 4000, t);
        m.fund(1, 4000, t);
        _dep(1, 5000, 0, t);
        _dep(1, 3000, 0, t + 1);
        (uint256 p0,) = h.redeem(1, 1_000_000, t + 1);
        uint256[2] memory pm = m.redeem(1, 1_000_000, t + 1);
        assertEq(p0, pm[0], "exit");
        assertEq(p0, 10_000);
        assertEq(_pbOf(1), pr.dec(pr.enc(4000)), "shrink stored the remaining ring");
        _same(t + 1);
    }

    /// Every parts slot freed by a settlement is reused before a new one is allocated (the free list keeps all of
    /// them): settle five commitments, then fund five more and compare their slot ids.
    function test_freedSlotsAllReused() public {
        _pair(4);
        uint256 t = 1_000_000;
        _dep(1, 1e12, 0, t);
        t += 13;
        uint256[5] memory sids;
        for (uint256 k = 1; k <= 5; ++k) {
            h.fund(k, 1e6, t);
            sids[k - 1] = h.comWord(k) >> 244;
        }
        for (uint256 k = 1; k <= 5; ++k) {
            h.lapse(k);
        }
        uint256 seen;
        for (uint256 k = 6; k <= 10; ++k) {
            h.fund(k, 1e6, t);
            uint256 sid = h.comWord(k) >> 244;
            for (uint256 i; i < 5; ++i) {
                if (sids[i] == sid) seen |= 1 << i;
            }
        }
        assertEq(seen, 31, "all five freed slots reused");
        h.fund(11, 1e6, t);
        assertEq(h.comWord(11) >> 244, 6, "then a new slot");
    }

    /// Lending credit ends leaver status, as a deposit does (RC1 lending rules), so the account's later settlements
    /// return to its free balance: LP 1 funds a filled quote, lends idle USDC, exits fully (becoming a leaver), is
    /// credited its recalled USDC, and then the quote is recovered in kind. Not in the model (no lending); the expected
    /// values follow from the rules. This also holds in RC2; no RC2 test covered it.
    function test_lendCreditEndsLeaverStatus() public {
        _pair(4);
        uint256 t = 1_000_000;
        h.deposit(1, 10_000e6, 0, t);
        h.deposit(2, 10_000e6, 0, t);
        t += 86_401;
        h.fund(1, 2000e6, t);
        h.fill(1, 1e18);
        h.lendDebit(4000e6, t);
        h.redeem(1, 1_000_000, t);
        (,,,,, bool lv) = h.lp(1);
        assertTrue(lv, "leaver after a full exit");
        h.lendCredit(1, 2000e6, false, t);
        (,,,,, lv) = h.lp(1);
        assertFalse(lv, "credit ends leaver status");
        h.recover(1);
        RcLedgerHarness.Part[] memory ps = h.settledParts();
        bool found;
        for (uint256 i; i < ps.length; ++i) {
            if (ps[i].id == 1) {
                found = true;
                assertFalse(ps[i].paid, "settled to the free balance, not paid out");
                assertGt(ps[i].p1, 0);
            }
        }
        assertTrue(found);
        (, uint256 f1,,,,) = h.lp(1);
        assertGt(f1, 0, "counter asset credited to LP 1");
    }
}

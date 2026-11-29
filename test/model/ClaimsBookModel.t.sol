// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {ClaimsBookModel} from "./ClaimsBookModel.sol";

/// @notice Scenario tests of the evaluated LP entitlement (rule X + 86,400 s deposit lots) on its Solidity model.
/// @dev Each scenario pins one requirement of P3A section 4 on the model that the differential test ties to the research
///      code. They describe the rule production must reproduce; they do not test production code (none implements it).
///      Owner 1 is seeded (mature, no lot) like the research's tape LPs; the others deposit inside the test.
contract ClaimsBookModelTest is Test {
    uint256 internal constant DAY = 86_400;
    uint256 internal constant PPM = 1_000_000;
    uint32 internal constant SEEDED = 1;
    uint32 internal constant ALICE = 2;
    uint32 internal constant BOB = 3;
    uint32 internal constant CAROL = 4;

    ClaimsBookModel internal m;

    function setUp() public {
        m = new ClaimsBookModel(900_000, 12, DAY);
        m.seed(SEEDED, [uint256(5_000_000e6), 1666e18]);
    }

    function _amts(uint256 a, uint256 b) internal pure returns (uint256[2] memory) {
        return [a, b];
    }

    /// @dev After every payment the payer must still hold the value of its unexpired lots (D2-45).
    function _assertFloor(uint32 o, uint256 t) internal view {
        assertGe(m.headroom(o, t), 0, "below the holding-period floor");
        m.check();
    }

    /// @dev A payment (exit, transfer out) may only come out of headroom: if anything was paid, the payer is still at or
    ///      above its floor afterwards. An owner already below its floor (a realised loss on committed capital) is not
    ///      a violation; the rule then pays nothing, which this also covers since nothing was paid.
    function _paidAboveFloor(uint32 o, uint256 t, uint256[2] memory paid) internal view {
        if (paid[0] != 0 || paid[1] != 0) assertGe(m.headroom(o, t), 0, "payment through the holding-period floor");
        m.check();
    }

    // ------------------------------------------------------------------ deposit lots
    /// A new lot cannot leave by instant exit, queued exit or transfer before expiry; at expiry it leaves in full and
    /// only then does the owner become a leaver.
    function test_lotCreationAndMaturity() public {
        m.deposit(ALICE, _amts(100_000e6, 10e18), 100, 0);
        assertEq(m.lotCount(ALICE), 1);
        uint256[2] memory got = m.redeem(ALICE, PPM, 100 + DAY - 1);
        assertEq(got[0] + got[1], 0, "paid before maturity");
        (uint256 rid,) = m.request(ALICE, PPM, 100 + DAY - 1);
        assertEq(rid, 0, "locked before maturity");
        got = m.transfer(ALICE, BOB, PPM, 100 + DAY - 1);
        assertEq(got[0] + got[1], 0, "transferred before maturity");
        assertFalse(m.leaving(ALICE));
        got = m.redeem(ALICE, PPM, 100 + DAY);
        assertEq(got[0], 100_000e6);
        assertEq(got[1], 10e18);
        assertTrue(m.leaving(ALICE));
        m.check();
    }

    /// Partial exits before maturity only ever pay the value above the floor (here: none of a fresh lot, and only the
    /// mature part of an owner that adds a lot); a hundred small exits cannot add up past it.
    function test_partialExitsBeforeAndAfterMaturity() public {
        m.deposit(SEEDED, _amts(200_000e6, 0), 50, 0);
        uint256 lotValue = m.V(_amts(200_000e6, 0));
        for (uint256 i; i < 100; ++i) {
            m.redeem(SEEDED, 50_000, 60 + i);
            _assertFloor(SEEDED, 60 + i);
        }
        uint256 held = m.V(m.unlocked(SEEDED));
        assertGe(held, lotValue, "mature capital paid past the new lot");
        assertLt(held - lotValue, m.V(_amts(1, 0)) * 3 + 3e9 * 2, "headroom not used (rounding only)");
        assertFalse(m.leaving(SEEDED), "a full exit with a live lot must not make a leaver");
        // after maturity the rest leaves in partial steps
        uint256[2] memory got = m.redeem(SEEDED, 500_000, 50 + DAY);
        assertGt(got[0], 0);
        _assertFloor(SEEDED, 50 + DAY);
    }

    /// Three lots 8 h apart: each full-exit request after one expiry pays exactly the value above the lots still live.
    function test_multipleOverlappingLots() public {
        uint256 t0 = 1000;
        for (uint256 i; i < 3; ++i) {
            m.deposit(ALICE, _amts(1_000_000e6, 0), t0 + i * 8 hours, 0);
        }
        assertEq(m.lotCount(ALICE), 3);
        assertEq(m.redeem(ALICE, PPM, t0 + DAY - 1)[0], 0);
        assertEq(m.redeem(ALICE, PPM, t0 + DAY)[0], 1_000_000e6, "first expiry pays one lot");
        assertFalse(m.leaving(ALICE));
        assertEq(m.redeem(ALICE, PPM, t0 + DAY + 8 hours)[0], 1_000_000e6, "second expiry pays one lot");
        assertEq(m.redeem(ALICE, PPM, t0 + DAY + 16 hours - 1)[0], 0, "third lot still live");
        assertEq(m.redeem(ALICE, PPM, t0 + DAY + 16 hours)[0], 1_000_000e6);
        assertTrue(m.leaving(ALICE));
        m.check();
    }

    // ------------------------------------------------------------------ transfers
    /// A transfer is limited like an exit and the receiver holds a fresh 24 h lot: ownership changes cannot shorten
    /// the holding period (no tenure bypass through transfer chains).
    function test_transfersAndOwnershipChanges() public {
        m.deposit(ALICE, _amts(100_000e6, 0), 0, 0);
        assertEq(m.transfer(ALICE, BOB, PPM, DAY - 1)[0], 0, "transfer of an unexpired lot");
        assertEq(m.transfer(ALICE, BOB, PPM, DAY)[0], 100_000e6);
        assertEq(m.redeem(BOB, PPM, DAY + 10)[0], 0, "receiver holds a new lot");
        // a chain BOB -> CAROL is blocked for the same reason
        assertEq(m.transfer(BOB, CAROL, PPM, DAY + 10)[0], 0);
        assertEq(m.redeem(BOB, PPM, 2 * DAY)[0], 100_000e6);
        m.check();
    }

    // ------------------------------------------------------------------ commitments
    /// Committed capital counts toward the floor at cost, stays in its pool across lot maturity, and returns to the
    /// funder at settlement; exits never touch pools.
    function test_openCommitmentCrossesLotMaturity() public {
        m.deposit(ALICE, _amts(1_000_000e6, 0), 0, 0);
        // only ALICE and SEEDED have capacity; a 2M quote is funded by both in proportion to capacity
        m.fund(1, 2_000_000e6, 100);
        uint256 fA = m.fundOf(1, ALICE);
        assertGt(fA, 0);
        assertEq(m.redeem(ALICE, PPM, 200)[0], 0, "free above the lot is zero before maturity");
        m.fill(1, 700e18);
        // lot matures while the quote is filled: only free tokens are paid; the stake stays in the pool
        uint256[2] memory got = m.redeem(ALICE, PPM, DAY + 1);
        assertEq(got[0], 1_000_000e6 - fA, "exit took committed capital");
        assertTrue(m.leaving(ALICE), "floor is zero at maturity, so the full exit makes a leaver");
        assertEq(m.E(ALICE), fA, "stake still committed");
        _assertFloor(ALICE, DAY + 1);
        // settlement pays the leaver its part out instead of crediting it
        (uint32[] memory os, uint256[2][] memory p, bool[] memory paid) = m.recycle(1, 2_002_000e6);
        for (uint256 i; i < os.length; ++i) {
            if (os[i] == ALICE) assertTrue(paid[i] && p[i][0] > 0);
            if (os[i] == SEEDED) assertFalse(paid[i]);
        }
        assertEq(m.E(ALICE), 0);
        assertEq(m.openCommitments(), 0);
        m.check();
    }

    /// Leaver release pays only an owner that left with a zero floor, floor(pool f / q) in kind; terminal recovery
    /// settles the rest in kind to the remaining funders. An owner with a live lot cannot become a leaver, so its stake
    /// cannot be released early.
    function test_leaverReleaseAndRecovery() public {
        m.deposit(ALICE, _amts(1_000_000e6, 0), 0, 0);
        m.fund(7, 1_500_000e6, 100);
        m.fill(7, 500e18 + 1);
        // ALICE asks to leave before maturity: not a leaver, release refused
        m.redeem(ALICE, PPM, 200);
        assertFalse(m.leaving(ALICE));
        vm.expectRevert(ClaimsBookModel.BadState.selector);
        m.release(7, ALICE);
        // SEEDED (mature) leaves entirely and is released 1 h later
        m.redeem(SEEDED, PPM, 300);
        assertTrue(m.leaving(SEEDED));
        uint256 fS = m.fundOf(7, SEEDED);
        (uint256[2] memory pool, uint256 q,) = m.poolOf(7);
        uint256[2] memory part = m.release(7, SEEDED);
        assertEq(part[1], pool[1] * fS / q, "release is floor(pool * f / q)");
        vm.expectRevert(ClaimsBookModel.BadState.selector);
        m.release(7, SEEDED); // no duplicate claim
        // terminal recovery: the rest of the pool to ALICE in kind, credited (ALICE is not a leaver)
        (uint32[] memory os, uint256[2][] memory p,) = m.recover(7);
        assertEq(os.length, 1);
        assertEq(os[0], ALICE);
        assertEq(p[0][1], pool[1] - part[1], "remainder stays with the other funders");
        vm.expectRevert(ClaimsBookModel.BadState.selector);
        m.recover(7);
        m.check();
    }

    /// Settled, lapsed or released commitments cannot be claimed again, and every split is exact.
    function test_noDuplicateClaimsOrPrematureRelease() public {
        m.deposit(ALICE, _amts(500_000e6, 0), 0, 0);
        m.deposit(BOB, _amts(300_000e6, 0), 0, 0);
        m.fund(1, 333_333_337, 20);
        (uint32[] memory os, uint256[2][] memory p,) = m.lapse(1);
        uint256 sum;
        for (uint256 i; i < os.length; ++i) {
            sum += p[i][0];
        }
        assertEq(sum, 333_333_337, "lapse returns exactly the pool");
        vm.expectRevert(ClaimsBookModel.BadState.selector);
        m.lapse(1);
        vm.expectRevert(ClaimsBookModel.BadState.selector);
        m.recycle(1, 1);
        vm.expectRevert(ClaimsBookModel.BadState.selector);
        m.fill(1, 1);
        m.check();
    }

    // ------------------------------------------------------------------ funding and limits
    /// Two independent consumers (hooks A and B, quotes 1 and 2) fund from the same owners at once. Every unit of both
    /// pools is backed exactly once (conservation), each owner stays within u (un + E), and a quote above the remaining
    /// active capacity is refused instead of over-committing.
    function test_twoIndependentHooksShareBackedReserve() public {
        m.deposit(ALICE, _amts(2_000_000e6, 0), 0, 0);
        uint256 A0 = m.fundable(100);
        m.fund(1, A0 / 2, 100); // hook A
        m.fund(2, A0 / 4, 101); // hook B
        m.check();
        uint32[2] memory os = [SEEDED, ALICE];
        for (uint256 i; i < 2; ++i) {
            uint256 un = m.unlocked(os[i])[0];
            assertLe((m.E(os[i])) * PPM, 900_000 * (un + m.E(os[i])), "individual limit");
        }
        uint256 A1 = m.fundable(102);
        vm.expectRevert(ClaimsBookModel.Infeasible.selector);
        m.fund(3, A1 + 1, 102);
        m.fund(3, A1, 102);
        m.check();
        (uint256[2] memory p1,,) = m.poolOf(1);
        (uint256[2] memory p2,,) = m.poolOf(2);
        (uint256[2] memory p3,,) = m.poolOf(3);
        assertEq(m.poolSum(0), p1[0] + p2[0] + p3[0]);
        assertEq(m.fundable(103), 0, "every unit of active capacity is committed once");
    }

    /// Capital deposited less than `actDelay` before a decision funds nothing (the research ordering rule, here 12 s;
    /// production must choose its own rule: see the P3A plan).
    function test_activationDelay() public {
        m.deposit(ALICE, _amts(1_000_000e6, 0), 1000, 0);
        (uint256 ac, uint256 pc) = m.caps(ALICE, 1011);
        assertEq(ac, 0);
        assertGt(pc, 0);
        (ac,) = m.caps(ALICE, 1012);
        assertEq(ac, 900_000e6);
    }

    /// Profits credited above the lots are withdrawable before maturity, and a loss that leaves holdings below the
    /// lots blocks every exit until expiry: the floor is on value at cost, not on token counts (D2-45).
    function test_floorIsOnValue_profitsOutLossesBlock() public {
        m.deposit(ALICE, _amts(1_000_000e6, 0), 0, 0);
        m.fund(1, 1_000_000e6, 20);
        uint256 fA = m.fundOf(1, ALICE);
        m.fill(1, 400e18);
        m.recycle(1, 1_100_000e6); // +10% to the funders
        uint256[2] memory got = m.redeem(ALICE, PPM, 1000);
        assertApproxEqAbs(got[0], fA / 10, 2, "gain above the lot is withdrawable");
        _assertFloor(ALICE, 1000);
        m.fund(2, 1_000_000e6, 1100);
        m.fill(2, 300e18);
        m.recycle(2, 800_000e6); // -20%
        assertEq(m.redeem(ALICE, PPM, 2000)[0], 0, "holdings below the lot: nothing leaves");
        assertGt(m.redeem(ALICE, PPM, DAY)[0], 0);
        m.check();
    }

    // ------------------------------------------------------------------ fuzz
    /// Random sequences of deposits, exits, transfers, fundings, fills, recycles, lapses and recoveries across three
    /// owners: the conservation identity always holds and no payment ever takes its payer below its unexpired lots.
    /// (An owner can be below them after a realised loss; it then can pay nothing until they expire.)
    function testFuzz_floorAndConservation(uint256 seed) public {
        uint32[3] memory os = [ALICE, BOB, CAROL];
        uint256 t = 1;
        uint256 nextKey = 1;
        uint256[] memory open = new uint256[](64);
        uint256 nOpen;
        for (uint256 step; step < 40; ++step) {
            seed = uint256(keccak256(abi.encode(seed, step)));
            t += seed % 30_000;
            uint32 o = os[(seed >> 8) % 3];
            uint256 op = (seed >> 16) % 7;
            if (op == 0) {
                m.deposit(o, _amts(1 + (seed >> 24) % 1_000_000e6, (seed >> 64) % 300e18), t, 0);
            } else if (op == 1) {
                _paidAboveFloor(o, t, m.redeem(o, 1 + (seed >> 24) % PPM, t));
            } else if (op == 2) {
                uint32 o2 = os[((seed >> 8) + 1) % 3];
                _paidAboveFloor(o, t, m.transfer(o, o2, 1 + (seed >> 24) % PPM, t));
            } else if (op == 3 && nOpen < 64) {
                uint256 A = m.fundable(t);
                if (A > 0) {
                    m.fund(nextKey, 1 + (seed >> 24) % A, t);
                    open[nOpen++] = nextKey++;
                }
            } else if (op >= 4 && nOpen > 0) {
                uint256 i = (seed >> 24) % nOpen;
                uint256 k = open[i];
                (, uint256 q, uint8 st) = m.poolOf(k);
                if (st == 1 && op == 4) {
                    m.fill(k, q * 1e12 / 3000 + (seed >> 96) % 1e15);
                    continue;
                }
                if (st == 1) m.lapse(k);
                else if (op == 5) m.recycle(k, q + (seed >> 96) % (q / 10 + 1) - q / 20);
                else m.recover(k);
                open[i] = open[--nOpen];
            }
            m.check();
        }
    }

    // ------------------------------------------------------------------ gas growth (measurements, no assertion)
    /// The model's costs grow with the number of lots per owner (floor) and of eligible owners (funding). Logged for the
    /// P3A plan; production cannot keep unbounded loops (see Architecture decisions AD-3 and AD-4).
    function test_gasGrowth_lotsAndOwners() public {
        uint256[4] memory sizes = [uint256(1), 10, 100, 400];
        for (uint256 s; s < 4; ++s) {
            ClaimsBookModel g = new ClaimsBookModel(900_000, 12, DAY);
            for (uint256 i; i < sizes[s]; ++i) {
                g.deposit(ALICE, _amts(1e6, 0), i, 0);
            }
            uint256 g0 = gasleft();
            g.redeem(ALICE, PPM, DAY / 2);
            console2.log("lots per owner", sizes[s], "exit gas (model)", g0 - gasleft());
        }
        for (uint256 s; s < 4; ++s) {
            ClaimsBookModel g = new ClaimsBookModel(900_000, 12, DAY);
            for (uint256 i; i < sizes[s]; ++i) {
                g.seed(uint32(10 + i), _amts(1000e6, 0));
            }
            uint256 g0 = gasleft();
            g.fund(1, sizes[s] * 500e6, 100);
            console2.log("eligible owners", sizes[s], "fund gas (model)", g0 - gasleft());
            g0 = gasleft();
            g.lapse(1);
            console2.log("eligible owners", sizes[s], "settle gas (model)", g0 - gasleft());
        }
    }
}

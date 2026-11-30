// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ClaimsBookModel} from "./ClaimsBookModel.sol";
import {ClaimsBookDifferentialTest} from "./ClaimsBookDifferential.t.sol";

/// @notice P3B-0 counterexamples against indexed (global accumulator plus lazy checkpoint) forms of rule X.
/// @dev Two kinds of test.
///
/// 1. Trace replays. `simulations/p3b0/indexed_probe.py` runs eight adversarial traces (two to three LPs: joins after
///    funding, overlapping quotes settling out of order, withdrawal while committed, a loss before the next quote,
///    lot-boundary exits, a one-unit remainder, an activation-window settlement, two hooks on one reserve) through
///    the frozen research book (`claims.py` at 2778d87, checked by git blob id) and writes each book log in the P3A
///    fixture format. Each test replays one log against `ClaimsBookModel` with the P3A differential replayer, which
///    recomputes every exit, funding split and settlement from the inputs and requires them equal to the log. This
///    extends the P3A evidence (model == frozen book) to the traces the P3B-0 documents cite. The indexed candidates
///    are compared with these logs in the Python probe; they are not Solidity code.
///
/// 2. Minimal counterexamples, executed directly on the model. Each shows a rule-X output that depends on state an
///    O(1) global index cannot hold, so the documents can cite an executable instance rather than an argument:
///    - largest remainder: who receives a remainder unit depends on every other LP's capacity;
///    - floor path: integer capacities after two quotes differ from any product of rational factors;
///    - clip crossing: after the same settlement, fundable capacity depends on a funder's private exit depth;
///    - activation window: a settlement inside a pending deposit's window raises active capacity one for one,
///      not by the linear credit an index would apply.
contract P3B0CounterexamplesTest is Test {
    uint256 internal constant M = 1e6;
    uint256 internal constant ETH = 1e18;
    uint256 internal constant T0 = 100_000;

    ClaimsBookDifferentialTest internal replayer;

    function setUp() public {
        replayer = new ClaimsBookDifferentialTest();
    }

    // ------------------------------------------------------------------ 1. trace replays (model == frozen book)
    function _replay(string memory name, bytes32 sha, uint256 records) internal {
        bytes memory data = vm.readFileBinary(string.concat("test/fixtures/p3b0/", name, ".bin"));
        assertEq(sha256(data), sha, "fixture differs from the probe's recorded sha256");
        ClaimsBookDifferentialTest.Tally memory s = replayer.replayWith(data, 12, 86_400);
        assertEq(s.records, records);
    }

    function test_T1_joinAfterFunding() public {
        _replay("T1_join_after_funding", 0x8b8b023ac84b16307482b97858b8321bb6bf0474811aadc76a5431c0345d3155, 11);
    }

    function test_T2_overlappingOutOfOrder() public {
        _replay("T2_overlapping_out_of_order", 0x7d9e85e0c0817dee2daf6c092d00da79b57ea6bb224bc33cd5e89a020641361a, 23);
    }

    function test_T3_withdrawWhileOpen() public {
        _replay("T3_withdraw_while_open", 0xb54581b3550560b9bcadcb85d1c6eebfc2e4d49f359416a5c013f9d5059c49be, 13);
    }

    function test_T4_lossBeforeNextCommitment() public {
        _replay(
            "T4_loss_before_next_commitment", 0xfd2ac2342de16276aed858b77588f724742b4e4ff7b7cb85ea7e332ed7cf136b, 11
        );
    }

    function test_T5_tenureBoundary() public {
        _replay("T5_tenure_boundary", 0x187ae03dac1419da0a219f93b22107c62c0d741f2b300281c8bc44df5701757e, 10);
    }

    function test_T6_oneUnitRemainder() public {
        _replay("T6_one_unit_remainder", 0xf2100277cfb802c01a1d6c2e436fe8a67abee20a5a6f3d189a42046a0f50dd56, 6);
    }

    function test_T7_twoHooksOneReserve() public {
        _replay("T7_two_hooks_one_reserve", 0xc045f4ee79186d290a62a774cf2a2f69e130807eaa1ab8a21e5126675fb87db2, 19);
    }

    function test_T8_activationWindow() public {
        _replay("T8_activation_window", 0x8435f904be636fca8f507fdf73b3bc62e07250f3b26afccdac132d6bcf0a14a9, 11);
    }

    // ------------------------------------------------------------------ 2. minimal counterexamples
    function _model() internal returns (ClaimsBookModel) {
        return new ClaimsBookModel(900_000, 12, 86_400);
    }

    /// Largest remainder (B1). Two worlds agree on the quote (1 raw unit), the number of LPs (3), the total free USDC
    /// (13), the total capacity (10) and LP 1's entire state (5 free, capacity 4). In world A the other capacities are
    /// 3 and 3, so LP 1 has the largest remainder and receives the unit; in world B they are 5 and 1, so LP 2 does.
    /// LP 1's entitlement therefore depends on the other LPs' individual capacities, not on any aggregate. Matching
    /// more aggregates (sum of squares, ...) only needs more LPs; the decision is a maximum over all remainders.
    function test_B1_largestRemainderDependsOnEveryOtherOwner() public {
        ClaimsBookModel a = _model();
        ClaimsBookModel b = _model();
        a.deposit(1, [uint256(5), 0], 0, 0);
        a.deposit(2, [uint256(4), 0], 0, 0);
        a.deposit(3, [uint256(4), 0], 0, 0);
        b.deposit(1, [uint256(5), 0], 0, 0);
        b.deposit(2, [uint256(6), 0], 0, 0);
        b.deposit(3, [uint256(2), 0], 0, 0);
        assertEq(a.fundable(T0), 10);
        assertEq(b.fundable(T0), 10);
        (uint256 ac1a,) = a.caps(1, T0);
        (uint256 ac1b,) = b.caps(1, T0);
        assertEq(ac1a, 4);
        assertEq(ac1b, 4);
        a.fund(1, 1, T0);
        b.fund(1, 1, T0);
        assertEq(a.fundOf(1, 1), 1, "world A: LP 1 has remainder 4/10, the largest");
        assertEq(b.fundOf(1, 1), 0, "world B: LP 2 has remainder 5/10");
        assertEq(b.fundOf(1, 2), 1);
    }

    /// Floor path (B2). Capacities 7 and 3; quote 5 then quote 2. Rule X gives integer stakes (4, 1) then (1, 1): LP 2
    /// carries half of quote 2 although its rational share is 1/3 (2/3 of 2 units). A running product reproduces the
    /// rational stakes (10/3, 5/3) and (4/3, 2/3) only; the integer path depends on each step's floors and largest
    /// remainders, which are per-LP and per-quote. The difference is below one raw unit per stake per quote (the
    /// research reference `claimref.py` asserts that bound), but it is not zero, so exact equality is lost.
    function test_B2_integerPathIsNotAProductOfFactors() public {
        ClaimsBookModel m = _model();
        m.deposit(1, [uint256(8), 0], 0, 0);
        m.deposit(2, [uint256(4), 0], 0, 0);
        m.fund(1, 5, T0);
        assertEq(m.fundOf(1, 1), 4);
        assertEq(m.fundOf(1, 2), 1);
        m.fund(2, 2, T0 + 1);
        assertEq(m.fundOf(2, 1), 1);
        assertEq(m.fundOf(2, 2), 1);
    }

    /// Zero-clip crossing (B4). LPs 1 and 2 (1,000 USDC each) fund a 1,600 USDC quote; LP 2 then exits part of its
    /// free USDC, which drives its capacity below zero (it holds 800 committed against 80 or 10 free), so it stops
    /// funding. Every aggregate a global index could hold is the same in both worlds (quote, pool, result, LP 2's
    /// stake, fundable capacity before and after the exit: 100 USDC). After the identical settlement, fundable
    /// capacity is 1,782 USDC in one world and 1,719 in the other, because LP 2's new capacity depends on its own
    /// exit depth. Settlement must therefore read each clipped funder's state: per-funder work.
    function test_B4_clipCrossingDependsOnFunderState() public {
        uint256[2] memory after_;
        uint256[2] memory mid;
        uint256[2] memory ppm = [uint256(600_000), 950_000];
        for (uint256 w; w < 2; ++w) {
            ClaimsBookModel m = _model();
            m.deposit(1, [1000 * M, 0], 0, 0);
            m.deposit(2, [1000 * M, 0], 0, 0);
            m.fund(1, 1600 * M, T0);
            m.fill(1, 8 * ETH / 15);
            m.redeem(2, ppm[w], T0 + 2);
            (uint256 ac2,) = m.caps(2, T0 + 3);
            assertEq(ac2, 0, "LP 2 clipped");
            mid[w] = m.fundable(T0 + 3);
            m.recycle(1, 1700 * M);
            after_[w] = m.fundable(T0 + 41);
        }
        assertEq(mid[0], 100 * M);
        assertEq(mid[1], 100 * M);
        assertEq(after_[0], 1782 * M);
        assertEq(after_[1], 1719 * M);
    }

    /// Activation window (B5). LP 1 holds a 50 USDC stake and deposits 1,000 USDC; while the deposit is pending its
    /// active capacity is min(a, unlocked - pending) = 50 USDC (inventory-bound). The stake settles at +20% inside
    /// the window: rule X raises active capacity by the 60 USDC returned, one for one. A linear index credits the
    /// stake's capacity value, u * 60 + (1 - u) * 50 = 59 USDC. Settlements inside the window are not linear.
    function test_B5_activationWindowSettlementIsNotLinear() public {
        ClaimsBookModel m = _model();
        m.deposit(1, [100 * M, 0], 0, 0);
        m.deposit(2, [100 * M, 0], 0, 0);
        m.fund(1, 100 * M, T0);
        m.fill(1, ETH / 30);
        m.deposit(1, [1000 * M, 0], T0 + 2, 0);
        (uint256 ac0, uint256 pc0) = m.caps(1, T0 + 3);
        assertEq(ac0, 50 * M);
        assertEq(pc0, 890 * M);
        m.recycle(1, 120 * M);
        (uint256 ac1, uint256 pc1) = m.caps(1, T0 + 5);
        assertEq(ac1 - ac0, 60 * M, "one for one");
        assertEq(pc1, 889 * M);
        (uint256 ac2, uint256 pc2) = m.caps(1, T0 + 14);
        assertEq(ac2, 999 * M);
        assertEq(pc2, 0);
    }
}

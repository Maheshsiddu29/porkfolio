// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {P3B0cEpochLedger} from "./P3B0cEpochLedger.sol";

/// @notice Differential test of the test-only B-E v2 prototype against the Python v2 indexed model
///         (`simulations/p3b0c/be2_lazy.py`), which `be2_check.py` checks against the independent exact reference
///         (`be2_ideal.py`) and the invariants after every operation. Same record format as the P3B-0b test; op 10
///         (release) takes the leaver in a, op 14 is prune.
/// @dev Fixtures (`test/fixtures/p3b0c/*.bin`, written by `be_check.py`): 8-word records. Operation records:
///      op, t, a, b, c, expected result kind (0 ok, 1 refused, 2 rejected), r0, r1. Then one record per LP
///      (op 255: id, status, base, own0, own1, paid0, paid1) and one global record (op 254: Blo, Bhi, n, holdings0,
///      holdings1, dust0, dust1). The replay compares the result kind and every output of every operation, then
///      realizes every LP and compares each LP's status, base, fp balances and payouts, the current cohort's bounds
///      and member count, the holdings and the dust, all exactly.
///
///      Like the Python model, every operation except completion and release first rolls the epoch; the harness does
///      that roll as a separate call so that an operation the prototype rejects (which reverts) leaves the same epoch
///      state as the model (which raises after rolling).
contract P3B0cEpochLedgerTest is Test {
    uint256 internal constant EPOCH = 100;

    function _w(bytes memory data, uint256 i) internal pure returns (uint256 v) {
        assembly ("memory-safe") {
            v := mload(add(add(data, 32), mul(i, 32)))
        }
    }

    function _kind(bool ok, bytes memory err) internal pure returns (uint256) {
        if (ok) return 0;
        bytes4 s = bytes4(err);
        if (s == P3B0cEpochLedger.Refused.selector) return 1;
        if (s == P3B0cEpochLedger.Bad.selector) return 2;
        revert("unexpected revert");
    }

    function _replay(string memory name) internal returns (uint256 ops) {
        return _replayData(name, vm.readFileBinary(string.concat("test/fixtures/p3b0c/", name, ".bin")));
    }

    /// @dev External entry for the negative control (expectRevert needs an external call).
    function replayData(string memory name, bytes memory data) external returns (uint256) {
        return _replayData(name, data);
    }

    function _replayData(string memory name, bytes memory data) internal returns (uint256 ops) {
        require(data.length % 256 == 0, "record size");
        P3B0cEpochLedger L = new P3B0cEpochLedger(EPOCH);
        uint256 n = data.length / 256;
        for (uint256 i; i < n; ++i) {
            uint256 b0 = i * 8;
            uint256 op = _w(data, b0);
            if (op == 255) {
                uint32 o = uint32(_w(data, b0 + 1));
                L.realize(o, type(uint256).max);
                (uint8 st, int256 base, int256 own0, int256 own1, uint256 p0, uint256 p1,) = L.lpView(o);
                assertEq(st, _w(data, b0 + 2), string.concat(name, ": status of LP ", vm.toString(o)));
                assertEq(base, int256(_w(data, b0 + 3)), "base");
                assertEq(own0, int256(_w(data, b0 + 4)), "own0");
                assertEq(own1, int256(_w(data, b0 + 5)), "own1");
                assertEq(p0, _w(data, b0 + 6), "paid0");
                assertEq(p1, _w(data, b0 + 7), "paid1");
                continue;
            }
            if (op == 254) {
                for (uint256 j; j < L.lpCount(); ++j) {
                    L.realize(L.lpIds(j), type(uint256).max);
                }
                (int256 Blo, int256 Bhi, uint256 nn,) = L.cohort(L.cur());
                assertEq(Blo, int256(_w(data, b0 + 1)), "Blo");
                assertEq(Bhi, int256(_w(data, b0 + 2)), "Bhi");
                assertEq(nn, _w(data, b0 + 3), "n");
                assertEq(L.holdings(0), _w(data, b0 + 4), "holdings0");
                assertEq(L.holdings(1), _w(data, b0 + 5), "holdings1");
                int256[2] memory d = L.dust();
                assertEq(d[0], int256(_w(data, b0 + 6)), "dust0");
                assertEq(d[1], int256(_w(data, b0 + 7)), "dust1");
                assertGe(d[0], 0);
                assertGe(d[1], 0);
                continue;
            }
            ++ops;
            _op(L, data, b0, op, name, i);
        }
    }

    function _op(P3B0cEpochLedger L, bytes memory data, uint256 b0, uint256 op, string memory name, uint256 i)
        internal
    {
        uint256 t = _w(data, b0 + 1);
        uint256 a = _w(data, b0 + 2);
        uint256 b = _w(data, b0 + 3);
        uint256 c = _w(data, b0 + 4);
        uint256 kind = _w(data, b0 + 5);
        uint256 r0 = _w(data, b0 + 6);
        uint256 r1 = _w(data, b0 + 7);
        if (op != 4 && op != 14) L.roll(t);
        bool ok;
        bytes memory ret;
        if (op == 1) (ok, ret) = address(L).call(abi.encodeCall(L.deposit, (t, uint32(a), b, c)));
        else if (op == 2) (ok, ret) = address(L).call(abi.encodeCall(L.exit, (t, uint32(a), b)));
        else if (op == 3) (ok, ret) = address(L).call(abi.encodeCall(L.request, (t, uint32(a), b)));
        else if (op == 4) (ok, ret) = address(L).call(abi.encodeCall(L.complete, (t, a)));
        else if (op == 5) (ok, ret) = address(L).call(abi.encodeCall(L.fund, (t, a, b)));
        else if (op == 6) (ok, ret) = address(L).call(abi.encodeCall(L.fill, (t, a, b)));
        else if (op == 7) (ok, ret) = address(L).call(abi.encodeCall(L.settle, (t, a, 0, b)));
        else if (op == 8) (ok, ret) = address(L).call(abi.encodeCall(L.settle, (t, a, 1, 0)));
        else if (op == 9) (ok, ret) = address(L).call(abi.encodeCall(L.settle, (t, a, 2, 0)));
        else if (op == 10) (ok, ret) = address(L).call(abi.encodeCall(L.release, (t, uint32(a))));
        else if (op == 11) (ok, ret) = address(L).call(abi.encodeCall(L.claim, (t, uint32(a))));
        else if (op == 12) (ok, ret) = address(L).call(abi.encodeCall(L.poke, (t, uint32(a))));
        else if (op == 13) (ok, ret) = address(L).call(abi.encodeCall(L.roll, (t)));
        else if (op == 14) (ok, ret) = address(L).call(abi.encodeCall(L.prune, (t, uint32(a))));
        else revert("unknown op");
        string memory where = string.concat(name, " record ", vm.toString(i));
        assertEq(_kind(ok, ret), kind, string.concat(where, ": result kind"));
        if (!ok) return;
        if (op == 2 || op == 4 || op == 10 || op == 11) {
            uint256[2] memory got = abi.decode(ret, (uint256[2]));
            assertEq(got[0], r0, where);
            assertEq(got[1], r1, where);
        } else if (op == 3) {
            (uint256[2] memory got, uint256 rid) = abi.decode(ret, (uint256[2], uint256));
            assertEq(got[0], r0, where);
            assertEq(got[1], r1, where);
            assertEq(rid, c, where);
        } else if (op == 5) {
            assertEq(abi.decode(ret, (int256)), int256(r0), where);
        } else if (op >= 7 && op <= 9) {
            int256[2] memory rho = abi.decode(ret, (int256[2]));
            assertEq(rho[0], int256(r0), where);
            assertEq(rho[1], int256(r1), where);
        } else if (op == 12) {
            assertEq(abi.decode(ret, (bool)) ? 1 : 0, r0, where);
        } else if (op == 14) {
            assertEq(abi.decode(ret, (uint256)), r0, where);
        }
    }

    /// Negative control: one fp unit added to one LP's expected final balance, or one raw unit to a recorded exit,
    /// makes the replay fail; the comparison is exact.
    function test_replayDetectsOneUnitChanges() public {
        bytes memory data = vm.readFileBinary("test/fixtures/p3b0c/S3_exits_across_boundaries.bin");
        bytes memory bad = bytes.concat(data);
        uint256 n = bad.length / 256;
        uint256 lpRec = type(uint256).max;
        uint256 exitRec = type(uint256).max;
        for (uint256 i; i < n; ++i) {
            uint256 op = _w(bad, i * 8);
            if (op == 255 && lpRec == type(uint256).max) lpRec = i;
            if (op == 2 && _w(bad, i * 8 + 6) > 0 && exitRec == type(uint256).max) exitRec = i;
        }
        assertLt(lpRec, n);
        assertLt(exitRec, n);
        assembly {
            let p := add(add(bad, 32), add(mul(lpRec, 256), 128)) // word 4: own0
            mstore(p, add(mload(p), 1))
        }
        vm.expectRevert();
        this.replayData("tampered balance", bad);
        bad = bytes.concat(data);
        assembly {
            let p := add(add(bad, 32), add(mul(exitRec, 256), 192)) // word 6: paid asset 0
            mstore(p, add(mload(p), 1))
        }
        vm.expectRevert();
        this.replayData("tampered exit", bad);
        this.replayData("untampered", data);
    }

    function test_S1_lateEntry() public {
        _replay("S1_late_entry_gain");
        _replay("S1_late_entry_loss");
    }

    function test_S2_overlappingQuotesInAnyOrder() public {
        _replay("S2_order_0_12345");
        _replay("S2_order_1_54321");
        _replay("S2_order_2_31524");
        _replay("S2_order_3_45213");
        _replay("S2_order_4_54312");
        _replay("S2_order_5_43152");
    }

    function test_S3_exitsAcrossBoundaries() public {
        _replay("S3_exits_across_boundaries");
    }

    function test_S4_lossThenDeposit() public {
        _replay("S4_loss_then_deposit");
    }

    function test_S5_riskCapExhaustion() public {
        _replay("S5_risk_cap_exhaustion");
    }

    function test_S6_sybilFragmentation() public {
        _replay("S6_sybil_10");
        _replay("S6_sybil_200");
    }

    function test_S7_oneUnitPrecision() public {
        _replay("S7_one_unit_precision");
    }

    function test_S8_rolloverWithPendingCommitments() public {
        _replay("S8_rollover_pending_commitments");
    }

    function test_S9_withdrawalMaturityDuringSettlement() public {
        _replay("S9_withdrawal_maturity_during_settlement");
    }

    function test_S10_doubleUseAttemptsRejected() public {
        _replay("S10_double_use_attempts");
    }

    function test_S11_leaverReleaseAndRejoin() public {
        _replay("S11_leaver_release_and_rejoin");
    }

    function test_S12_activationWindow() public {
        _replay("S12_activation_window");
    }

    function test_C_capacitySensitiveDetach() public {
        _replay("C1_counter_asset_exit");
        _replay("C2_exit_within_slack");
        _replay("C3_exits_without_slack");
    }

    function test_A1_amendmentBoundary() public {
        _replay("A1_amendment_boundary");
    }

    function test_L1_lotCapAndPruning() public {
        _replay("L1_lot_cap");
    }

    function test_Z1_smallDeposits() public {
        _replay("Z1_small_deposits");
    }

    function test_B1_bounds() public {
        _replay("B1_bounds");
    }

    function test_R1_releaseWithReservation() public {
        _replay("R1_release_with_reservation");
    }

    function test_M1_manyOpenQuotes() public {
        _replay("M1_many_quotes_10");
        _replay("M1_many_quotes_100");
        _replay("M1_many_quotes_400");
    }

    function test_randomSequences() public {
        uint256 ops;
        for (uint256 s; s < 8; ++s) {
            ops += _replay(string.concat("R", vm.toString(s)));
        }
        assertGt(ops, 900);
    }
}

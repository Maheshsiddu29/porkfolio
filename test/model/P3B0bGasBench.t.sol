// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {P3B0bEpochLedger} from "./P3B0bEpochLedger.sol";

/// @notice P3B-0b benchmark of the test-only B-E prototype (docs/engineering/P3B0B_GAS_BENCHMARK.md). Run with
///         `--isolate` so that every measured call is its own transaction (cold storage, 21,000 intrinsic gas
///         included). Gas is gasleft() around one external call; storage reads and writes are vm.accesses counts on
///         the ledger (repeated accesses included). The epoch length is 3,600 s.
contract P3B0bGasBenchTest is Test {
    uint256 internal constant M = 1e6;
    uint256 internal constant H = 3600;
    uint256 internal constant T0 = 90_000; // epoch 25: the initial lots (86,400 s) have expired

    struct G {
        uint256 gas;
        uint256 reads;
        uint256 writes;
    }

    function _m(address target, bytes memory call) internal returns (G memory g) {
        vm.record();
        uint256 before = gasleft();
        (bool ok, bytes memory ret) = target.call(call);
        g.gas = before - gasleft();
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        (bytes32[] memory r, bytes32[] memory w) = vm.accesses(target);
        g.reads = r.length;
        g.writes = w.length;
    }

    function _row(string memory what, uint256 n, G memory g) internal pure {
        console2.log(string.concat(what, " | ", vm.toString(n)), g.gas, g.reads, g.writes);
    }

    function _setup(uint256 n, uint256 each) internal returns (P3B0bEpochLedger L) {
        vm.pauseGasMetering();
        L = new P3B0bEpochLedger(H);
        for (uint256 i = 1; i <= n; ++i) {
            L.deposit(0, uint32(i), each, 0);
        }
        vm.resumeGasMetering();
    }

    /// Hot path and LP operations at 1 .. 1,000 LPs (1,000 USDC each).
    function test_lpCountScaling() public {
        uint256[5] memory sizes = [uint256(1), 10, 100, 400, 1000];
        console2.log("operation | LPs, gas, storage reads, storage writes");
        for (uint256 z; z < sizes.length; ++z) {
            uint256 n = sizes[z];
            P3B0bEpochLedger L = _setup(n, 1000 * M);
            _row("rollover: LPs join", n, _m(address(L), abi.encodeCall(L.roll, (T0))));
            _row("fund", n, _m(address(L), abi.encodeCall(L.fund, (T0 + 1, 1, n * 100 * M))));
            _row("fill", n, _m(address(L), abi.encodeCall(L.fill, (T0 + 2, 1, n * 1e15))));
            _row(
                "settle same-epoch (recycle)", n, _m(address(L), abi.encodeCall(L.settle, (T0 + 3, 1, 0, n * 110 * M)))
            );
            vm.pauseGasMetering();
            L.fund(T0 + 4, 2, n * 100 * M);
            vm.resumeGasMetering();
            _row("rollover: members roll", n, _m(address(L), abi.encodeCall(L.roll, (T0 + H))));
            _row("settle cross-epoch (lapse)", n, _m(address(L), abi.encodeCall(L.settle, (T0 + H + 1, 2, 1, 0))));
            _row("realize one LP (1 boundary)", n, _m(address(L), abi.encodeCall(L.realize, (1, type(uint256).max))));
            _row("exit 50% (member detaches)", n, _m(address(L), abi.encodeCall(L.exit, (T0 + H + 2, 1, 500_000))));
            if (n >= 3) {
                _row("lock 50%", n, _m(address(L), abi.encodeCall(L.request, (T0 + H + 3, 2, 500_000))));
                _row("complete", n, _m(address(L), abi.encodeCall(L.complete, (T0 + 2 * H + 3, 1))));
                _row("exit 100% (leaver)", n, _m(address(L), abi.encodeCall(L.exit, (T0 + H + 4, 3, 1_000_000))));
                _row("claim (leaver)", n, _m(address(L), abi.encodeCall(L.claim, (T0 + H + 5, 3))));
                _row("deposit (member tops up)", n, _m(address(L), abi.encodeCall(L.deposit, (T0 + H + 6, 4, M, 0))));
            }
            _row("deposit (new LP)", n, _m(address(L), abi.encodeCall(L.deposit, (T0 + H + 7, uint32(n + 1), M, 0))));
            if (n == 1) console2.log("prototype runtime bytes", address(L).code.length);
        }
    }

    /// Open quotes in the current cohort: funding, settlement (the cohort's open list is scanned to remove the quote)
    /// and a member's detach (its current position becomes one explicit stake per open quote).
    function test_openQuotes() public {
        uint256[4] memory ms = [uint256(1), 10, 50, 100];
        for (uint256 z; z < ms.length; ++z) {
            uint256 m = ms[z];
            P3B0bEpochLedger L = _setup(10, 1000 * M);
            vm.pauseGasMetering();
            L.roll(T0);
            for (uint256 k = 1; k < m; ++k) {
                L.fund(T0 + 1, k, M);
            }
            vm.resumeGasMetering();
            _row("fund (open quotes before + 1)", m, _m(address(L), abi.encodeCall(L.fund, (T0 + 1, m, M))));
            // worst case of the open-list scan: the last-funded quote sits at the end of the cohort's open list
            _row("settle last-funded quote (full scan)", m, _m(address(L), abi.encodeCall(L.settle, (T0 + 2, m, 1, 0))));
            if (m > 1) {
                _row("settle first-funded quote", m, _m(address(L), abi.encodeCall(L.settle, (T0 + 2, 1, 1, 0))));
            }
            _row("member exit: detach conversion", m, _m(address(L), abi.encodeCall(L.exit, (T0 + 3, 1, 500_000))));
        }
    }

    /// LP inactivity: one quote funded and settled per epoch for K epochs while LP 3 does nothing; then LP 3's
    /// realization (all at once, and in chunks of 10 boundaries).
    function test_inactivityRealization() public {
        uint256[4] memory ks = [uint256(1), 10, 100, 1000];
        for (uint256 z; z < ks.length; ++z) {
            uint256 K = ks[z];
            P3B0bEpochLedger L = _setup(3, 1000 * M);
            vm.pauseGasMetering();
            uint256 t = T0;
            for (uint256 e; e < K; ++e) {
                L.fund(t, e + 1, 10 * M);
                L.settle(t + 1, e + 1, 1, 0);
                t += H;
            }
            L.roll(t);
            vm.resumeGasMetering();
            _row("realize 10 boundaries (chunk)", K, _m(address(L), abi.encodeCall(L.realize, (3, 10))));
            _row("realize the rest", K, _m(address(L), abi.encodeCall(L.realize, (3, type(uint256).max))));
            _row("exit after realization", K, _m(address(L), abi.encodeCall(L.exit, (t + 1, 3, 500_000))));
        }
    }

    /// Long-lived quotes: each epoch funds a quote that stays open for W epochs, so an inactive LP holds up to W + 1
    /// positions; 100 epochs of inactivity.
    function test_positionsWindow() public {
        uint256[3] memory ws = [uint256(1), 5, 20];
        for (uint256 z; z < ws.length; ++z) {
            uint256 W = ws[z];
            P3B0bEpochLedger L = _setup(3, 1000 * M);
            vm.pauseGasMetering();
            uint256 t = T0;
            for (uint256 e; e < 100; ++e) {
                L.fund(t, e + 1, 1 * M);
                if (e >= W) L.settle(t + 1, e + 1 - W, 1, 0);
                t += H;
            }
            L.roll(t);
            vm.resumeGasMetering();
            _row(
                "realize 100 boundaries, quotes open for W epochs",
                W,
                _m(address(L), abi.encodeCall(L.realize, (3, type(uint256).max)))
            );
            (uint256 pos,,,) = L.lpSizes(3);
            console2.log("positions held after realization", pos);
            _row("exit with W open cohorts", W, _m(address(L), abi.encodeCall(L.exit, (t + 1, 3, 500_000))));
        }
    }

    /// Deposit-lot count of one LP: its exit reads every lot (the value floor), as in rule X.
    function test_lotCount() public {
        uint256[4] memory ls = [uint256(1), 10, 100, 400];
        for (uint256 z; z < ls.length; ++z) {
            uint256 nl = ls[z];
            vm.pauseGasMetering();
            P3B0bEpochLedger L = new P3B0bEpochLedger(H);
            L.deposit(0, 2, 1000 * M, 0);
            for (uint256 i; i < nl; ++i) {
                L.deposit(i, 1, M, 0);
            }
            L.roll(T0);
            L.realize(1, type(uint256).max);
            vm.resumeGasMetering();
            _row("exit 50% with lots", nl, _m(address(L), abi.encodeCall(L.exit, (T0 + 1, 1, 500_000))));
            _row("deposit with lots", nl, _m(address(L), abi.encodeCall(L.deposit, (T0 + 2, 1, M, 0))));
        }
    }

    /// Adversarially fragmented deposits: one honest LP (1,000 USDC) and S sybils of 2 raw USDC each.
    function test_fragmentedDeposits() public {
        uint256[3] memory ss = [uint256(0), 100, 1000];
        for (uint256 z; z < ss.length; ++z) {
            uint256 S = ss[z];
            vm.pauseGasMetering();
            P3B0bEpochLedger L = new P3B0bEpochLedger(H);
            L.deposit(0, 1, 1000 * M, 0);
            for (uint256 i; i < S; ++i) {
                L.deposit(0, uint32(100 + i), 2, 0);
            }
            vm.resumeGasMetering();
            _row("rollover with sybils joining", S, _m(address(L), abi.encodeCall(L.roll, (T0))));
            _row("fund", S, _m(address(L), abi.encodeCall(L.fund, (T0 + 1, 1, 100 * M))));
            _row("settle", S, _m(address(L), abi.encodeCall(L.settle, (T0 + 2, 1, 1, 0))));
            if (S > 0) _row("sybil exit", S, _m(address(L), abi.encodeCall(L.exit, (T0 + 3, 100, 1_000_000))));
            (int256 Blo, int256 Bhi,,) = L.cohort(L.cur());
            console2.log("cohort bound width (fp)", uint256(Bhi - Blo));
        }
    }
}

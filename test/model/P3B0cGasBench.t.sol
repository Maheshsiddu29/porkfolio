// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {P3B0cEpochLedger} from "./P3B0cEpochLedger.sol";

/// @notice P3B-0c benchmark of the test-only B-E v2 prototype (docs/engineering/P3B0C_GAS_BENCHMARK.md). Run with
///         `--isolate` (each measured call is its own transaction: cold storage, 21,000 intrinsic gas included) and a
///         raised test gas limit for the dormant matrix:
///         P3B0C_DORMANT_FULL=true FOUNDRY_GAS_LIMIT=9223372036854775807 cache/p3b0/mt.sh --match-contract P3B0cGasBench
///         --isolate -vv
contract P3B0cGasBenchTest is Test {
    uint256 internal constant M = 1e6;
    uint256 internal constant T0 = 90_000;
    uint256 internal constant CALL_CAP = 15_000_000; // spec v2 section 6 criterion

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

    // ------------------------------------------------------------------ 1. LP count
    function test_lpCountScaling() public {
        uint256[5] memory sizes = [uint256(1), 10, 100, 400, 1000];
        uint256 H = 3600;
        for (uint256 z; z < sizes.length; ++z) {
            uint256 n = sizes[z];
            vm.pauseGasMetering();
            P3B0cEpochLedger L = new P3B0cEpochLedger(H);
            for (uint256 i = 1; i <= n; ++i) {
                L.deposit(0, uint32(i), 1000 * M, 0);
            }
            vm.resumeGasMetering();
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
            _row(
                "exit 50% (member, no slack: detaches)",
                n,
                _m(address(L), abi.encodeCall(L.exit, (T0 + H + 2, 1, 500_000)))
            );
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

    // ------------------------------------------------------------------ 2. open quotes
    /// m quotes open in one epoch (two of three filled); member LP 1 detaches midway (its range covers the first m/2);
    /// then funding, fills and settlements in the now ranged cohort, the detached LP's realization and exit, and a
    /// leaver's one-call release after the cohort's quotes are filled.
    function test_openQuotes() public {
        uint256[6] memory ms = [uint256(1), 10, 49, 100, 400, 1000];
        uint256 H = 3600;
        for (uint256 z; z < ms.length; ++z) {
            uint256 m = ms[z];
            vm.pauseGasMetering();
            P3B0cEpochLedger L = new P3B0cEpochLedger(H);
            for (uint256 i = 1; i <= 10; ++i) {
                L.deposit(0, uint32(i), 1_000_000 * M, 0);
            }
            L.roll(T0);
            uint256 half = m / 2;
            for (uint256 k = 1; k <= half; ++k) {
                L.fund(T0 + 1, k, M);
                if (k % 3 != 0) L.fill(T0 + 1, k, 1e12);
            }
            vm.resumeGasMetering();
            _row(
                "member exit: detach (range creation)", m, _m(address(L), abi.encodeCall(L.exit, (T0 + 2, 1, 500_000)))
            );
            vm.pauseGasMetering();
            for (uint256 k = half + 1; k < m; ++k) {
                L.fund(T0 + 3, k, M);
                if (k % 3 != 0) L.fill(T0 + 3, k, 1e12);
            }
            vm.resumeGasMetering();
            _row(
                "fund in a ranged cohort (open quotes before + 1)",
                m,
                _m(address(L), abi.encodeCall(L.fund, (T0 + 4, m, M)))
            );
            _row("fill in a ranged cohort", m, _m(address(L), abi.encodeCall(L.fill, (T0 + 4, m, 1e12))));
            _row("settle last-funded (ranged)", m, _m(address(L), abi.encodeCall(L.settle, (T0 + 5, m, 0, M))));
            if (m > 1) {
                _row("settle first-funded (ranged)", m, _m(address(L), abi.encodeCall(L.settle, (T0 + 5, 1, 0, M))));
            }
            _row("rollover", m, _m(address(L), abi.encodeCall(L.roll, (T0 + H))));
            _row("realize detached LP (range)", m, _m(address(L), abi.encodeCall(L.realize, (1, type(uint256).max))));
            _row(
                "detached-then-member LP exit (range valuation)",
                m,
                _m(address(L), abi.encodeCall(L.exit, (T0 + H + 1, 1, 100_000)))
            );
            _row(
                "member leaves (all positions to ranges)",
                m,
                _m(address(L), abi.encodeCall(L.exit, (T0 + H + 2, 5, 1_000_000)))
            );
            vm.pauseGasMetering();
            for (uint256 k = 3; k < m; k += 3) {
                L.settle(T0 + H + 3, k, 1, 0); // lapse every still-reserved quote so that release is allowed
            }
            vm.resumeGasMetering();
            if (m > 2) {
                _row("leaver release-all", m, _m(address(L), abi.encodeCall(L.release, (T0 + 2 * H + 10, 5))));
            }
        }
    }

    // ------------------------------------------------------------------ 3. lots
    /// h historical lots for LP 1 (at most 32 live at any time; older ones expire and are pruned).
    function test_lots() public {
        uint256[4] memory hs = [uint256(1), 32, 100, 400];
        uint256 H = 3600;
        for (uint256 z; z < hs.length; ++z) {
            uint256 h = hs[z];
            vm.pauseGasMetering();
            P3B0cEpochLedger L = new P3B0cEpochLedger(H);
            L.deposit(0, 2, 1000 * M, 0);
            uint256 t = 0;
            uint256 made;
            while (made < h) {
                for (uint256 i; i < 32 && made < h; ++i) {
                    L.deposit(t + i, 1, M, 0);
                    ++made;
                }
                if (made < h) t += 86_401; // the batch expires before the next one
            }
            uint256 tEnd = t + 86_500;
            L.roll(tEnd);
            L.realize(1, type(uint256).max);
            vm.resumeGasMetering();
            _row(
                "exit 50% (prunes expired lots first)",
                h,
                _m(address(L), abi.encodeCall(L.exit, (tEnd + 1, 1, 500_000)))
            );
            _row("exit 50% again (nothing to prune)", h, _m(address(L), abi.encodeCall(L.exit, (tEnd + 2, 1, 500_000))));
            _row("deposit", h, _m(address(L), abi.encodeCall(L.deposit, (tEnd + 3, 1, M, 0))));
        }
        // the cap: 32 live lots, a 33rd deposit is refused while withdrawals and pruning still work
        P3B0cEpochLedger C = new P3B0cEpochLedger(H);
        for (uint256 i; i < 32; ++i) {
            C.deposit(i, 1, M, 0);
        }
        (bool ok, bytes memory ret) = address(C).call(abi.encodeCall(C.deposit, (40, 1, M, 0)));
        assertFalse(ok);
        assertEq(bytes4(ret), P3B0cEpochLedger.Refused.selector);
        C.exit(90_000, 1, 1_000_000);
        console2.log("33rd live lot refused; exit at the cap succeeded");
    }

    // ------------------------------------------------------------------ 4. dormant LP matrix
    /// One dormant LP (1,000 USDC) and one active LP (10,000 USDC). Every epoch is active: a 50 USDC quote is funded
    /// each epoch and the quote funded two epochs earlier lapses, so quotes are open across epochs and a member holds
    /// up to three positions. After `days` of inactivity, anyone realizes the dormant LP in calls of at most 15M gas
    /// (the batch size adapts to the measured cost per boundary), then the LP exits.
    function _dormant(uint256 dayCount, uint256 E) internal {
        vm.pauseGasMetering();
        P3B0cEpochLedger L = new P3B0cEpochLedger(E);
        L.deposit(0, 1, 1000 * M, 0);
        L.deposit(0, 2, 10_000 * M, 0);
        uint256 K = dayCount * 86_400 / E;
        uint256 t0 = 86_400 + E;
        L.roll(t0);
        L.realize(1, type(uint256).max);
        vm.resumeGasMetering();
        G memory fundFirst = _m(address(L), abi.encodeCall(L.fund, (t0 + 1, 1, 50 * M)));
        vm.pauseGasMetering();
        for (uint256 i = 1; i < K; ++i) {
            uint256 t = t0 + i * E + 1;
            L.fund(t, i + 1, 50 * M);
            if (i >= 2) L.settle(t + 1, i - 1, 1, 0);
        }
        uint256 tEnd = t0 + K * E + 1;
        vm.resumeGasMetering();
        G memory fundLast = _m(address(L), abi.encodeCall(L.fund, (tEnd, K + 1, 50 * M)));
        uint256 calls;
        uint256 total;
        uint256 maxCall;
        uint256 S = 64;
        bool done;
        while (!done) {
            G memory g = _m(address(L), abi.encodeCall(L.realize, (1, S)));
            (,,,,,, uint256 ck) = L.lpView(1);
            done = ck == L.cur();
            ++calls;
            total += g.gas;
            if (g.gas > maxCall) maxCall = g.gas;
            uint256 per = g.gas / S;
            uint256 next = (CALL_CAP - 1_500_000) / (per == 0 ? 1 : per);
            S = next > 8192 ? 8192 : (next == 0 ? 1 : next);
        }
        G memory ex = _m(address(L), abi.encodeCall(L.exit, (tEnd + 2, 1, 1_000_000)));
        console2.log(string.concat("dormant days=", vm.toString(dayCount), " E=", vm.toString(E), " boundaries"), K);
        console2.log("  realization calls, total gas, max call gas", calls, total, maxCall);
        console2.log("  exit after realization gas; fund gas first / last epoch", ex.gas, fundFirst.gas, fundLast.gas);
        assertLe(maxCall, CALL_CAP);
    }

    /// @dev The two longest cases need more than the default 2^30 test gas limit for their setup (one funding and one
    ///      settlement per epoch for 17,280 or 51,840 epochs). They run only with P3B0C_DORMANT_FULL=true and a raised
    ///      FOUNDRY_GAS_LIMIT; otherwise they are reported as skipped, not passed.
    function _requireFullDormant() internal {
        if (!vm.envOr("P3B0C_DORMANT_FULL", false)) vm.skip(true);
    }

    function test_dormant_1d_300() public {
        _dormant(1, 300);
    }

    function test_dormant_1d_900() public {
        _dormant(1, 900);
    }

    function test_dormant_1d_3600() public {
        _dormant(1, 3600);
    }

    function test_dormant_7d_300() public {
        _dormant(7, 300);
    }

    function test_dormant_7d_900() public {
        _dormant(7, 900);
    }

    function test_dormant_7d_3600() public {
        _dormant(7, 3600);
    }

    function test_dormant_30d_300() public {
        _dormant(30, 300);
    }

    function test_dormant_30d_900() public {
        _dormant(30, 900);
    }

    function test_dormant_30d_3600() public {
        _dormant(30, 3600);
    }

    function test_dormant_180d_300() public {
        _requireFullDormant();
        _dormant(180, 300);
    }

    function test_dormant_180d_900() public {
        _requireFullDormant();
        _dormant(180, 900);
    }

    function test_dormant_180d_3600() public {
        _dormant(180, 3600);
    }
}

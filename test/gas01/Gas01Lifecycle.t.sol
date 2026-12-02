// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Rc2GasBenchTest} from "../rc2/Rc2GasBench.t.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";

/// @notice GAS-01 whole-lifecycle gas benchmark. Opt-in (GAS01_BENCH=true). The same file runs unchanged on the RC2
///         baseline (5cadd8a) and on the GAS-01 ledger, with the same fixtures and compiler settings:
///           GAS01_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 forge test --match-path test/gas01/Gas01Lifecycle.t.sol --isolate -vv
///         With `--isolate` every measured call is its own transaction (cold storage); without it every call runs inside
///         the test transaction after its setup (warm). Rows: `GAS01|section|label|P|legs|gas` (call-frame gas, as the
///         RC2 bench: intrinsic gas, calldata and refunds excluded).
///         Fixtures:
///         - W1 cell (`_cellW1`, RC2's): P LPs with 31 unexpired lots and 2 pending tranches each, 63 router fillers,
///           G04 adapter on mock feeds; first quote on the shard.
///         - Plain shard (`_plain`): P LPs with one 10,000 USDC deposit each, matured 2 days (lots expired, no pending
///           tranche); the shard is the router's only member. Used for repeated quotes, settlement, exits, recovery and
///           release, where a W1 cell's 31 unexpired lots would forbid exits.
///         - Direct hook: the test contract is registered as a hook and calls the shard itself (reserveUpTo, fill,
///           cancel/lapse/recover), isolating the ledger from the router and the price adapter.
contract Gas01LifecycleTest is Rc2GasBenchTest {
    uint256 internal constant PLAIN = 10_000e6;

    function _bench() internal {
        if (!vm.envOr("GAS01_BENCH", false)) vm.skip(true);
    }

    function _r(string memory section, string memory label, uint256 p, uint256 l, uint256 gas) internal pure {
        _row(section, label, p, l, gas);
    }

    function _plain(uint256 p) internal returns (RuleXShard s, address[] memory lps) {
        _setUpRc2();
        _addFairHook(8, 12, padapter, 0);
        s = _shard(32);
        lps = new address[](p);
        for (uint256 i; i < p; ++i) {
            lps[i] = _addLp(s, PLAIN, 0);
        }
        vm.warp(vm.getBlockTimestamp() + 2 days);
        _setFeeds(3000e8);
        frouter.join(address(s));
    }

    function _sell(uint256 q) internal returns (uint256 k, uint256 gas) {
        (uint256 aIn,) = _aInFor(0, q);
        k = fhooks[0].nonce() + 1;
        gas = _m(address(swapRouter), _fairSellCall(0, aIn));
    }

    function _buyBack(RuleXShard s, uint256 k) internal returns (uint256 gas) {
        address[] memory a = new address[](1);
        a[0] = address(s);
        gas = _m(address(swapRouter), _fairRecycleCall(0, k, a, _aOutOf(0, k, a)));
    }

    // ------------------------------------------------------------------ routed sells (full PoolManager swaps)
    /// @notice W1 cells, 1 leg, P = 1, 4, 8, 16, 32 (P = 16 is W1).
    function test_sellW1Sweep() public {
        _bench();
        uint256[5] memory ps = [uint256(1), 4, 8, 16, 32];
        for (uint256 i; i < 5; ++i) {
            _setUpRc2();
            _addFairHook(8, 12, padapter, 0);
            (, uint256 q) = _cellW1(ps[i], 1, 0);
            (, uint256 g) = _sell(q);
            _r("sell", "W1 cell, first quote", ps[i], 1, g);
        }
    }

    /// @notice Multi-leg W1 cells: P = 16 and 32, legs 2, 4, 8 (RC2's E2 cells).
    function test_sellMultiLeg() public {
        _bench();
        uint256[2] memory ps = [uint256(16), 32];
        uint256[3] memory ls = [uint256(2), 4, 8];
        for (uint256 a; a < 2; ++a) {
            for (uint256 b; b < 3; ++b) {
                _setUpRc2();
                _addFairHook(8, 12, padapter, 0);
                (, uint256 q) = _cellW1(ps[a], ls[b], 0);
                (, uint256 g) = _sell(q);
                _r("sell multi-leg", "W1 cells, first quote", ps[a], ls[b], g);
            }
        }
    }

    /// @notice The hook's maximum width: 16 legs of P = 32 W1 shards (512 funding accounts), hook (16 legs, 16 visits).
    function test_sell16Legs() public {
        _bench();
        _setUpRc2();
        _addFairHook(16, 16, padapter, 0);
        (RuleXShard[] memory sh, uint256 q) = _cellW1(32, 16, 0);
        (uint256 k, uint256 g) = _sell(q);
        uint256 used;
        for (uint256 i; i < sh.length; ++i) {
            (, uint256 f,,,,) = sh[i].commitmentOf(address(fhooks[0]), k);
            if (f != 0) ++used;
        }
        require(used == 16, "legs");
        _r("sell multi-leg", "W1 cells, first quote, hook 16 legs", 32, 16, g);
    }

    /// @notice Repeated quotes on one plain shard: first quote, its buy-back (settlement to every funder), a second quote
    ///         after settlement (parts slot reused), a third quote while the second is open (fresh slot), and a quote
    ///         using half of the capacity.
    function test_repeatedQuotes() public {
        _bench();
        uint256[5] memory ps = [uint256(1), 4, 8, 16, 32];
        for (uint256 i; i < 5; ++i) {
            (RuleXShard s,) = _plain(ps[i]);
            uint256 A = s.fundable();
            (uint256 k1, uint256 g1) = _sell(A / 2);
            _r("repeat", "1st quote (half capacity)", ps[i], 1, g1);
            vm.warp(vm.getBlockTimestamp() + 13);
            _setFeeds(3000e8);
            uint256 gb = _buyBack(s, k1);
            _r("repeat", "buy-back of 1st (settles all funders)", ps[i], 1, gb);
            vm.warp(vm.getBlockTimestamp() + 13);
            _setFeeds(3000e8);
            (, uint256 g2) = _sell(s.fundable() / 2);
            _r("repeat", "2nd quote after settlement", ps[i], 1, g2);
            (, uint256 g3) = _sell(s.fundable() / 2);
            _r("repeat", "3rd quote, 2nd still open", ps[i], 1, g3);
        }
    }

    /// @notice Buy-back of an 8-leg quote over P = 16 W1 shards (RC2's recycle cell).
    function test_buyBack8Legs() public {
        _bench();
        _setUpRc2();
        _addFairHook(8, 12, padapter, 0);
        (RuleXShard[] memory sh, uint256 q) = _cellW1(16, 8, 0);
        (uint256 aIn,) = _aInFor(0, q);
        uint256 k = fhooks[0].nonce() + 1;
        _mustCall(_fairSellCall(0, aIn));
        address[] memory a = new address[](8);
        for (uint256 i; i < 8; ++i) {
            a[i] = address(sh[i]);
        }
        uint256 g = _m(address(swapRouter), _fairRecycleCall(0, k, a, _aOutOf(0, k, a)));
        _r("buy-back", "8-leg W1 quote", 16, 8, g);
    }

    // ------------------------------------------------------------------ direct hook: the ledger alone
    /// @notice reserveUpTo (the funding loop alone, no router or price), fillReserved, recover after the deadline,
    ///         and reserve + lapse, on plain shards; then the second funding on the same shard after settlement.
    function test_directLedger() public {
        _bench();
        uint256[5] memory ps = [uint256(1), 4, 8, 16, 32];
        for (uint256 i; i < 5; ++i) {
            (RuleXShard s,) = _plain(ps[i]);
            factory.registerHook(address(this));
            uint256 A = s.fundable();
            uint256 dl = vm.getBlockTimestamp() + 600;
            uint256 g = _m(address(s), abi.encodeCall(RuleXShard.reserveUpTo, (1, A / 2, dl)));
            _r("direct", "reserveUpTo (first)", ps[i], 1, g);
            manager.transfer(address(s), idW, 1e18);
            g = _m(address(s), abi.encodeCall(RuleXShard.fillReserved, (1, 1e18)));
            _r("direct", "fillReserved", ps[i], 1, g);
            g = _m(address(s), abi.encodeCall(RuleXShard.reserveUpTo, (2, A / 4, dl)));
            _r("direct", "reserveUpTo (second open)", ps[i], 1, g);
            vm.warp(dl + 1);
            g = _m(address(s), abi.encodeCall(RuleXShard.recover, (address(this), 1)));
            _r("direct", "recover after deadline (in kind)", ps[i], 1, g);
            g = _m(address(s), abi.encodeCall(RuleXShard.lapse, (address(this), 2)));
            _r("direct", "lapse after deadline", ps[i], 1, g);
            dl = vm.getBlockTimestamp() + 600;
            g = _m(address(s), abi.encodeCall(RuleXShard.reserveUpTo, (3, s.fundable() / 2, dl)));
            _r("direct", "reserveUpTo (after settlement)", ps[i], 1, g);
            g = _m(address(s), abi.encodeCall(RuleXShard.cancel, (3)));
            _r("direct", "cancel (lapse by hook)", ps[i], 1, g);
        }
    }

    /// @notice Leaver release: one LP of a filled quote exits fully (becoming a leaver), then its part is released.
    function test_release() public {
        _bench();
        uint256[3] memory ps = [uint256(4), 16, 32];
        for (uint256 i; i < 3; ++i) {
            (RuleXShard s, address[] memory lps) = _plain(ps[i]);
            factory.registerHook(address(this));
            uint256 dl = vm.getBlockTimestamp() + 600;
            s.reserveUpTo(1, s.fundable() / 2, dl);
            manager.transfer(address(s), idW, 1e18);
            s.fillReserved(1, 1e18);
            vm.prank(lps[0]);
            uint256 g = _m(address(s), abi.encodeCall(RuleXShard.redeem, (1_000_000)));
            _r("exit", "redeem 100% of unlocked (becomes leaver)", ps[i], 1, g);
            g = _m(address(s), abi.encodeCall(RuleXShard.release, (address(this), 1, lps[0])));
            _r("exit", "release leaver's part of a filled pool", ps[i], 1, g);
            vm.prank(lps[0]);
            g = _m(address(s), abi.encodeCall(RuleXShard.claimOwed, ()));
            _r("exit", "claimOwed", ps[i], 1, g);
        }
    }

    // ------------------------------------------------------------------ LP flows
    /// @notice Deposits and exits on a W1 shard (31 unexpired lots, 2 pending tranches per LP) and on a plain one.
    function test_lpFlows() public {
        _bench();
        _setUpRc2();
        _addFairHook(8, 12, padapter, 0);
        RuleXShard w = _w1Shard(16);
        address lp = _newLp();
        manager.transfer(lp, idU, 3 * PLAIN);
        vm.prank(lp);
        manager.approve(address(w), idU, 3 * PLAIN);
        vm.prank(lp);
        uint256 g = _m(address(w), abi.encodeCall(RuleXShard.deposit, (PLAIN, 0)));
        _r("lp", "deposit, new LP (W1 shard)", 16, 1, g);
        vm.warp(vm.getBlockTimestamp() + 13);
        vm.prank(lp);
        g = _m(address(w), abi.encodeCall(RuleXShard.deposit, (PLAIN, 0)));
        _r("lp", "deposit, top-up 13 s later", 16, 1, g);
        vm.prank(lp);
        g = _m(address(w), abi.encodeCall(RuleXShard.deposit, (PLAIN, 0)));
        _r("lp", "deposit, top-up same second (merges)", 16, 1, g);

        (RuleXShard s, address[] memory lps) = _plain(16);
        vm.prank(lps[1]);
        g = _m(address(s), abi.encodeCall(RuleXShard.redeem, (100_000)));
        _r("lp", "redeem 10% (plain, lots expired)", 16, 1, g);
        vm.prank(lps[2]);
        g = _m(address(s), abi.encodeCall(RuleXShard.request, (500_000)));
        _r("lp", "request 50%", 16, 1, g);
        vm.warp(vm.getBlockTimestamp() + 3600);
        g = _m(address(s), abi.encodeCall(RuleXShard.complete, (1)));
        _r("lp", "complete", 16, 1, g);
        vm.prank(lps[3]);
        g = _m(address(s), abi.encodeCall(RuleXShard.redeem, (1_000_000)));
        _r("lp", "redeem 100%", 16, 1, g);
        g = _m(address(s), abi.encodeCall(RuleXShard.vacate, (lps[3])));
        _r("lp", "vacate", 16, 1, g);
    }
}

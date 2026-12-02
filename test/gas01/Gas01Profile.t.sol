// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Rc2GasBenchTest} from "../rc2/Rc2GasBench.t.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";

/// @notice GAS-01 opcode profiling harness (opt-in, GAS01_PROFILE=true). setUp builds the RC2 W1 state (P = 16, one
///         leg, 63 fillers, G04 adapter on mock feeds) exactly as `Rc2GasBench.test_rc2Cells`; the test performs only the
///         measured routed sell, so `forge test --isolate --debug --dump` records the opcodes of that one transaction.
contract Gas01ProfileTest is Rc2GasBenchTest {
    RuleXShard[] internal sh;
    uint256 internal aIn;
    uint256 internal k;

    function setUp() public {
        if (!vm.envOr("GAS01_PROFILE", false)) return;
        uint256 p = vm.envOr("GAS01_P", uint256(16));
        uint256 l = vm.envOr("GAS01_LEGS", uint256(1));
        _setUpRc2();
        _addFairHook(8, 12, padapter, 0);
        uint256 q;
        (sh, q) = _cellW1(p, l, 0);
        (aIn,) = _aInFor(0, q);
        k = fhooks[0].nonce() + 1;
    }

    function test_profileSell() public {
        if (!vm.envOr("GAS01_PROFILE", false)) vm.skip(true);
        uint256 g = _m(address(swapRouter), _fairSellCall(0, aIn));
        _row("GAS01", "RC2-FP G04 adapter", vm.envOr("GAS01_P", uint256(16)), sh.length, g);
    }
}

/// @notice GAS-01 opcode profiling of a buy-back (settlement of every funder) on a plain shard of P LPs (opt-in,
///         GAS01_PROFILE=true): setUp sells half the capacity and waits 13 s; the test performs only the buy-back.
contract Gas01ProfileBuyBackTest is Rc2GasBenchTest {
    RuleXShard internal s;
    uint256 internal k;

    function setUp() public {
        if (!vm.envOr("GAS01_PROFILE", false)) return;
        uint256 p = vm.envOr("GAS01_P", uint256(16));
        _setUpRc2();
        _addFairHook(8, 12, padapter, 0);
        s = _shard(32);
        for (uint256 i; i < p; ++i) {
            _addLp(s, 10_000e6, 0);
        }
        vm.warp(vm.getBlockTimestamp() + 2 days);
        _setFeeds(3000e8);
        frouter.join(address(s));
        (uint256 aIn,) = _aInFor(0, s.fundable() / 2);
        k = fhooks[0].nonce() + 1;
        _mustCall(_fairSellCall(0, aIn));
        vm.warp(vm.getBlockTimestamp() + 13);
        _setFeeds(3000e8);
    }

    function test_profileBuyBack() public {
        if (!vm.envOr("GAS01_PROFILE", false)) vm.skip(true);
        address[] memory a = new address[](1);
        a[0] = address(s);
        uint256 g = _m(address(swapRouter), _fairRecycleCall(0, k, a, _aOutOf(0, k, a)));
        _row("GAS01", "buy-back", vm.envOr("GAS01_P", uint256(16)), 1, g);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {FairRouter} from "../../src/rc2/FairRouter.sol";
import {Rc2GasBenchTest} from "../rc2/Rc2GasBench.t.sol";
import {LegacyScanBase} from "./LegacyScanRouter.t.sol";

/// @dev Measure with --isolate. Fixture construction is excluded from the gas brackets.
contract LegacyScanComparisonTest is LegacyScanBase, Rc2GasBenchTest {
    function test_capacity32() public {
        _capacity(5);
    }

    function test_capacity64() public {
        _capacity(6);
    }

    function test_capacity128() public {
        _capacity(7);
    }

    function test_capacity256() public {
        _capacity(8);
    }

    function _capacity(uint256 depth) internal {
        if (!vm.envOr("ROUTER01_CAPACITY_GAS", false)) vm.skip(true);
        _setUpRc2();
        _install(depth, padapter);

        // Below-floor members keep both curator flags set, so every cold weight check reads capSum as well.
        for (uint256 i; i < scan.size() - 12; ++i) {
            _member(1500e6);
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        _setFeeds(3000e8);
        (bytes memory warmup,) = _sellData(false, 1e6);
        // Exercise parking when the authoritative leaf pass differs from the retained pass in storage.
        for (uint256 i; i < scan.size() - 12; ++i) {
            _trade(warmup);
        }
        vm.warp(vm.getBlockTimestamp() + 1 days);
        for (uint256 i = 1; i <= scan.size() - 12; ++i) {
            RuleXShard shard = RuleXShard(scan.shardAt(i));
            vm.prank(shard.lpOf(1));
            shard.redeem(500_000);
            assertLt(shard.routerWeight(), MIN_WEIGHT);
            assertGt(shard.routerWeight(), 0);
            assertGt(scan.passOf(address(shard)), 0);
        }

        RuleXShard[12] memory shards;
        address[32][12] memory lps;
        for (uint256 i = 4; i < shards.length; ++i) {
            shards[i] = _shard(32);
            for (uint256 j; j < 32; ++j) {
                lps[i][j] = _addLp(shards[i], 150e6, 0.4e18);
            }
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        // Eight 32-funder shards hold two pending tranches and 4,800 USDC of live fundability apiece.
        for (uint256 i = 4; i < shards.length; ++i) {
            for (uint256 j; j < 32; ++j) {
                _deposit(shards[i], lps[i][j], 150e6, 0.4e18);
            }
        }
        vm.warp(vm.getBlockTimestamp() + 1);
        for (uint256 i; i < 4; ++i) {
            shards[i] = _shard(32);
            for (uint256 j; j < 32; ++j) {
                _addLp(shards[i], 1000e6, 0);
            }
        }
        for (uint256 i = 4; i < shards.length; ++i) {
            for (uint256 j; j < 32; ++j) {
                _deposit(shards[i], lps[i][j], 150e6, 0.4e18);
            }
        }
        for (uint256 i; i < shards.length; ++i) {
            assertEq(shards[i].fundable(), i < 4 ? 0 : 4800e6);
            scan.join(address(shards[i]));
        }
        _setFeeds(3000e8);
        assertEq(scan.members(), scan.size());
        uint256 initial = vm.snapshotState();
        uint256 gasA = _measureCapacity(false, shards);
        assertTrue(vm.revertToState(initial));
        uint256 gasB = _measureCapacity(true, shards);
        assertLt(gasA, 15_000_000, "Hook A scaling gate");
        assertLt(gasB, 15_000_000, "Hook B scaling gate");
    }

    function _measureCapacity(bool exactOutput, RuleXShard[12] memory shards) internal returns (uint256 gasUsed) {
        uint256 beforeBalance = tU.balanceOf(address(this));
        uint256 quote = (exactOutput ? newB.nonce() : newA.nonce()) + 1;
        (bytes memory input,) = _sellData(exactOutput, 8 * 4800e6 - 17);
        vm.recordLogs();
        // Give the 256-position experiment enough gas to report its cost before applying the same ceiling.
        uint256 budget = scan.size() <= 128 ? 15_000_000 : gasleft();
        uint256 start = gasleft();
        (bool ok, bytes memory reason) = address(swapRouter).call{gas: budget}(input);
        gasUsed = start - gasleft();
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(reason, 32), mload(reason))
            }
        }
        _assertCounts(exactOutput, 8, 12);
        address hook = exactOutput ? address(newB) : address(newA);
        uint256 total;
        for (uint256 i; i < shards.length; ++i) {
            (uint8 state, uint256 funded,,,,) = shards[i].commitmentOf(hook, quote);
            assertEq(state, i < 4 ? 0 : 2);
            if (i >= 4 && i < 11) assertEq(funded, 4800e6);
            total += funded;
            _assertBacking(shards[i]);
        }
        assertEq(total, tU.balanceOf(address(this)) - beforeBalance);
        assertFalse(scan.isActive(scan.shardAt(1)));
        _row("capacity-filtered", exactOutput ? "Hook B" : "Hook A", scan.size(), 8, gasUsed);
    }

    function test_singleMemberW1() public {
        if (!vm.envOr("ROUTER01_CAPACITY_GAS", false)) vm.skip(true);
        _setUpRc2();
        _install(7, padapter);
        RuleXShard shard = _w1Shard(16);
        _setFeeds(3000e8);
        scan.join(address(shard));
        (uint256 input,) = _aInFor(0, shard.fundable());
        vm.recordLogs();
        uint256 gasUsed = _m(address(swapRouter), _fairSellCall(0, input));
        _assertCounts(false, 1, 1);
        _row("W1-single-member", "Hook A", 1, 1, gasUsed);
        assertLt(gasUsed, 1_000_000);
    }

    function test_capacity256DenseW1() public {
        if (!vm.envOr("ROUTER01_CAPACITY_GAS", false)) vm.skip(true);
        _setUpRc2();
        _install(8, padapter);
        frouter = FairRouter(address(scan));
        (, uint256 q) = _cellW1(16, 1, 0);
        while (scan.members() < scan.size()) {
            _member(1500e6);
        }
        (uint256 input,) = _aInFor(0, q);
        vm.recordLogs();
        uint256 gasUsed = _m(address(swapRouter), _fairSellCall(0, input));
        _assertCounts(false, 1, 1);
        _row("W1-dense", "Hook A", scan.size(), 1, gasUsed);
        assertLt(gasUsed, 1_000_000);
    }

    function test_matchingGas01LocalCells() public {
        if (!vm.envOr("ROUTER01_CAPACITY_GAS", false)) vm.skip(true);
        _compareGas01(16, 1);
        _compareGas01(32, 8);
        _compareGas01(16, 8);
    }

    function _compareGas01(uint256 p, uint256 count) internal {
        _setUpRc2();
        _install(7, padapter);
        frouter = FairRouter(address(scan));
        (RuleXShard[] memory shards, uint256 q) = _cellW1(p, count, 0);
        (uint256 input, uint256 filled) = _aInFor(0, q);
        vm.recordLogs();
        uint256 gasUsed = _m(address(swapRouter), _fairSellCall(0, input));
        _assertCounts(false, count, count);
        _row("sell", "LegacyScan local G04", p, count, gasUsed);
        if (p == 16 && count == 1) assertLt(gasUsed, 1_000_000);
        address[] memory addresses = new address[](count);
        uint256 total;
        for (uint256 i; i < count; ++i) {
            (uint8 state, uint256 funded,,,,) = shards[i].commitmentOf(address(newA), 1);
            assertEq(state, 2);
            total += funded;
            addresses[i] = address(shards[i]);
        }
        assertEq(total, filled);
        gasUsed = _m(address(swapRouter), _fairRecycleCall(0, 1, addresses, _aOutOf(0, 1, addresses)));
        _row("buy-back", "LegacyScan local G04", p, count, gasUsed);
        for (uint256 i; i < count; ++i) {
            (uint8 state,,,,,) = shards[i].commitmentOf(address(newA), 1);
            assertEq(state, 0);
            _assertBacking(shards[i]);
        }
    }

    function test_lpMaintenanceGas() public {
        if (!vm.envOr("ROUTER01_CAPACITY_GAS", false)) vm.skip(true);
        _setUpRc2();
        _install(8, padapter);
        RuleXShard shard = _shard(16);
        address lp = _addLp(shard, 10_000e6, 0);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        manager.transfer(lp, idU, 10_000e6);
        vm.prank(lp);
        manager.approve(address(shard), idU, 10_000e6);

        uint256 initial = vm.snapshotState();
        (uint256 deposit, uint256 redeem, uint256 request, uint256 complete) = _measureLp(shard, lp);
        assertTrue(vm.revertToState(initial));
        scan.join(address(shard));
        (uint256 joinedDeposit, uint256 joinedRedeem, uint256 joinedRequest, uint256 joinedComplete) =
            _measureLp(shard, lp);
        assertEq(joinedDeposit, deposit);
        assertEq(joinedRedeem, redeem);
        assertEq(joinedRequest, request);
        assertEq(joinedComplete, complete);
        _row("lp", "activated top-up", 1, 0, deposit);
        _row("lp", "redeem 10%", 1, 0, redeem);
        _row("lp", "request 50%", 1, 0, request);
        _row("lp", "complete", 1, 0, complete);
        _assertBacking(shard);
    }

    function _measureLp(RuleXShard shard, address lp)
        internal
        returns (uint256 deposit, uint256 redeem, uint256 request, uint256 complete)
    {
        vm.prank(lp);
        deposit = _m(address(shard), abi.encodeCall(RuleXShard.deposit, (10_000e6, 0)));
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(lp);
        redeem = _m(address(shard), abi.encodeCall(RuleXShard.redeem, (100_000)));
        vm.prank(lp);
        request = _m(address(shard), abi.encodeCall(RuleXShard.request, (500_000)));
        vm.warp(vm.getBlockTimestamp() + 3600);
        vm.prank(lp);
        complete = _m(address(shard), abi.encodeCall(RuleXShard.complete, (1)));
    }
}

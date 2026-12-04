// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {IV4Router} from "@uniswap/v4-periphery/src/interfaces/IV4Router.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {MockV4Router} from "@uniswap/v4-periphery/test/mocks/MockV4Router.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {RuleXLedger} from "../../src/rc/RuleXLedger.sol";
import {ImpactShardHook} from "../../src/rc2/ImpactShardHook.sol";
import {LegacyScanRouter} from "../../src/rc2/LegacyScanRouter.sol";
import {LegacyScanBase} from "./LegacyScanRouter.t.sol";

contract LegacyScanIndependentTest is LegacyScanBase {
    function test_threeConsecutiveRoutesSharePriorityAndClearTransientOverrides() public {
        _setUpRc2();
        _install(7, madapter);
        (RuleXShard stale,) = _member(2000e6);
        (RuleXShard pending, address pendingLp) = _member(2000e6);
        (RuleXShard first, address firstLp) = _member(10_000e6);
        (RuleXShard second, address secondLp) = _member(10_000e6);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        stale.setAcceptance(false, 0);
        vm.prank(pendingLp);
        pending.redeem(1e6);
        _deposit(pending, pendingLp, 2000e6, 0);
        assertEq(pending.routerWeight(), 1800e6);
        assertEq(pending.fundable(), 0);

        v4r = new MockV4Router(manager);
        uint128 aIn = 1 ether;
        uint128 aOut = uint128(newA.sellQuote(aIn));
        uint128 bOut = 1000e6;
        uint128 bIn = uint128(newB.sellQuote(bOut));
        tW.approve(address(v4r), 2 * aIn + bIn);
        bytes memory actions = abi.encodePacked(
            uint8(Actions.SWAP_EXACT_IN_SINGLE),
            uint8(Actions.SWAP_EXACT_OUT_SINGLE),
            uint8(Actions.SWAP_EXACT_IN_SINGLE),
            uint8(Actions.SETTLE_ALL),
            uint8(Actions.TAKE_ALL)
        );
        bytes[] memory inputs = new bytes[](5);
        inputs[0] = abi.encode(IV4Router.ExactInputSingleParams(newKeyA, !uIs0, aIn, aOut, 0, abi.encode(3)));
        inputs[1] = abi.encode(
            IV4Router.ExactOutputSingleParams(
                newKeyB, !uIs0, bOut, bIn, 0, abi.encode(uint256(10), uint256(bIn), vm.getBlockTimestamp())
            )
        );
        inputs[2] = inputs[0];
        inputs[3] = abi.encode(cW, 2 * aIn + bIn);
        inputs[4] = abi.encode(cU, 2 * aOut + bOut);
        uint256 beforeU = tU.balanceOf(address(this));
        uint256 beforeW = tW.balanceOf(address(this));
        v4r.executeActions(abi.encode(actions, inputs));
        assertEq(tU.balanceOf(address(this)) - beforeU, 2 * aOut + bOut);
        assertEq(beforeW - tW.balanceOf(address(this)), 2 * aIn + bIn);

        // One unlock covers A1, B1 and A2. B1 moves the second leaf above zero but below the first leaf's A1 pass.
        uint256 firstPass = _charge(aOut, 9000e6);
        uint256 secondPass = _charge(bOut, 9000e6) + _charge(aOut, 9000e6 - bOut);
        assertLt(_charge(bOut, 9000e6), firstPass);
        assertGt(secondPass, firstPass);
        assertEq(first.partOf(address(newA), 1, firstLp), aOut);
        assertEq(first.partOf(address(newB), 1, firstLp), 0);
        assertEq(first.partOf(address(newA), 2, firstLp), 0);
        assertEq(second.partOf(address(newA), 1, secondLp), 0);
        assertEq(second.partOf(address(newB), 1, secondLp), bOut);
        assertEq(second.partOf(address(newA), 2, secondLp), aOut);
        assertEq(scan.passOf(address(first)), firstPass);
        assertEq(scan.passOf(address(second)), secondPass);
        assertEq(scan.passOf(address(pending)), 1e6);
        assertEq(pending.partOf(address(newA), 1, pendingLp), 0);
        assertEq(scan.passOf(address(stale)), 0);
        assertFalse(scan.isActive(address(stale)));
        assertEq(scan.peek(), address(first));
        assertEq(scan.vFloor(), firstPass);
        _assertBacking(first);
        _assertBacking(second);
    }

    function test_coexistingMarketsPreserveExistingQuoteAndWithdrawalClocks() public {
        _setUpLive();
        RuleXShard shard = _shard(1);
        address lp = _addLp(shard, 40_000e6, 0);
        frouter.join(address(shard));
        uint256 editTime = vm.getBlockTimestamp() + 1 days;
        vm.warp(editTime);
        _setFeeds(3000e8);
        (uint256 oldInput, uint256 oldOutput) = _aInFor(0, 6000e6);
        _trade(_fairSellCall(0, oldInput));
        _deposit(shard, lp, 2000e6, 0);
        vm.prank(lp);
        (uint256 request, uint256 locked,) = shard.request(250_000);
        assertGt(locked, 0);
        uint256 position = shard.idxOfLp(lp);
        uint256 lotFloor = shard.lotFloor(lp);
        assertGt(lotFloor, 0);
        bytes32 quoteBefore = _viewHash(shard, abi.encodeCall(RuleXShard.commitmentOf, (address(hookA), 1)));
        bytes32 lpBefore = _viewHash(shard, abi.encodeCall(RuleXShard.lpState, (lp)));
        bytes32 totalsBefore = _viewHash(shard, abi.encodeCall(RuleXShard.totals, ()));
        uint256 oldPass = frouter.passOf(address(shard));

        _install(7, padapter);
        assertEq(scan.size(), 128);
        scan.join(address(shard));
        assertEq(_viewHash(shard, abi.encodeCall(RuleXShard.lpState, (lp))), lpBefore);
        assertEq(_viewHash(shard, abi.encodeCall(RuleXShard.totals, ())), totalsBefore);
        assertEq(_viewHash(shard, abi.encodeCall(RuleXShard.commitmentOf, (address(hookA), 1))), quoteBefore);
        assertNotEq(PoolId.unwrap(PoolIdLibrary.toId(newKeyA)), PoolId.unwrap(PoolIdLibrary.toId(keyA)));
        assertNotEq(PoolId.unwrap(PoolIdLibrary.toId(newKeyB)), PoolId.unwrap(PoolIdLibrary.toId(keyB)));

        (bytes memory replacement,) = _sellData(true, 1200e6);
        _trade(replacement);
        assertEq(shard.partOf(address(hookA), 1, lp), oldOutput);
        assertEq(shard.partOf(address(newB), 1, lp), 1200e6);
        assertEq(_viewHash(shard, abi.encodeCall(RuleXShard.commitmentOf, (address(hookA), 1))), quoteBefore);
        assertEq(frouter.passOf(address(shard)), oldPass);
        assertEq(shard.idxOfLp(lp), position);
        (,, uint256 lock0,, uint256 exposed,) = shard.lpState(lp);
        assertEq(lock0, locked);
        assertEq(exposed, oldOutput + 1200e6);
        _assertBacking(shard);

        vm.warp(editTime + 3599);
        vm.expectRevert(RuleXLedger.BadState.selector);
        shard.complete(request);
        vm.warp(editTime + 3600);
        uint256 lpClaims = manager.balanceOf(lp, idU);
        (uint256 paid,) = shard.complete(request);
        assertEq(paid, locked);
        assertEq(manager.balanceOf(lp, idU) - lpClaims, locked);
        assertEq(_viewHash(shard, abi.encodeCall(RuleXShard.commitmentOf, (address(hookA), 1))), quoteBefore);
        vm.warp(editTime + 1 days - 1);
        assertEq(shard.lotFloor(lp), lotFloor);
        vm.warp(editTime + 1 days);
        assertEq(shard.lotFloor(lp), 0);
        _assertBacking(shard);
    }

    function _charge(uint256 amount, uint256 weight) internal pure returns (uint256) {
        return (amount * 1e6 + weight - 1) / weight;
    }

    function _viewHash(RuleXShard shard, bytes memory data) internal view returns (bytes32) {
        (bool ok, bytes memory result) = address(shard).staticcall(data);
        assertTrue(ok);
        return keccak256(result);
    }

    function test_fullCapacityInterleavedAndEmptyGas() public {
        if (!vm.envOr("ROUTER01_REVIEW_GAS", false)) vm.skip(true);
        _setUpRc2();
        _install(7, padapter);
        RuleXShard[8] memory legs;
        address[32][8] memory lps;
        for (uint256 pos = 1; pos <= 128; ++pos) {
            if (pos % 16 == 0) {
                uint256 i = pos / 16 - 1;
                legs[i] = _shard(32);
                for (uint256 j; j < 32; ++j) {
                    lps[i][j] = _addLp(legs[i], 70e6, 0.4 ether);
                }
                assertEq(scan.join(address(legs[i])), pos);
            } else {
                _member(1500e6);
            }
        }
        vm.warp(vm.getBlockTimestamp() + 1 days);
        for (uint256 pos = 1; pos <= 128; ++pos) {
            RuleXShard shard = RuleXShard(scan.shardAt(pos));
            if (pos % 16 == 0) continue;
            if (pos % 3 == 0) {
                shard.setPaused(true);
            } else if (pos % 3 == 1) {
                shard.setAcceptance(false, 0);
            } else {
                vm.prank(shard.lpOf(1));
                shard.redeem(500_000);
            }
            assertLt(shard.routerWeight(), MIN_WEIGHT);
        }
        uint256 epoch = vm.getBlockTimestamp();
        // Alternate locked and unlocked funders, and activate exactly one of the two top-ups before the measured swap.
        for (uint256 i; i < 8; ++i) {
            for (uint256 j; j < 32; ++j) {
                if (j % 2 == 0) {
                    vm.prank(lps[i][j]);
                    legs[i].request(250_000);
                }
                _deposit(legs[i], lps[i][j], 70e6, 0.4 ether);
            }
        }
        vm.warp(epoch + 1);
        for (uint256 i; i < 8; ++i) {
            for (uint256 j; j < 32; ++j) {
                _deposit(legs[i], lps[i][j], 70e6, 0.4 ether);
            }
        }
        vm.warp(epoch + 12);
        _setFeeds(3000e8);
        uint256 total;
        for (uint256 i; i < 8; ++i) {
            assertEq(legs[i].fundable(), 4200e6);
            total += legs[i].fundable();
        }
        assertEq(scan.members(), 128);
        uint256 q = total - 1;
        uint256 snapshot = vm.snapshotState();
        (uint256 aInput, uint256 aOutput) = _aInFor(0, q);
        assertEq(aOutput, q);
        _checkInterleaved(_fairSellCall(0, aInput), false, legs, q);
        assertTrue(vm.revertToState(snapshot));
        (bytes memory bSell,) = _sellData(true, q);
        _checkInterleaved(bSell, true, legs, q);
        assertTrue(vm.revertToState(snapshot));

        for (uint256 i; i < 8; ++i) {
            legs[i].setPaused(true);
        }
        (uint256 gasUsed, bool ok, bytes memory reason) = _bounded(bSell);
        assertFalse(ok);
        assertTrue(_contains(reason, ImpactShardHook.Fragmented.selector));
        emit log_named_uint("128 below floor rejected, Hook B call gas", gasUsed);
        assertLt(gasUsed, 15_000_000);
        assertEq(newB.nonce(), 0);
        assertEq(scan.members(), 128);
        assertEq(scan.vFloor(), 0);
        for (uint256 i = 1; i <= 128; ++i) {
            assertEq(scan.leafKey(i), i);
        }

        RuleXShard entrant = _shard(1);
        address lp = _addLp(entrant, 1_111_111_111, 0);
        assertEq(entrant.routerWeight(), MIN_WEIGHT - 1);
        vm.expectRevert(LegacyScanRouter.BelowMinWeight.selector);
        scan.join(address(entrant));
        _deposit(entrant, lp, 1, 0.4 ether);
        assertEq(entrant.routerWeight(), MIN_WEIGHT);
        vm.expectRevert(LegacyScanRouter.RouterFull.selector);
        scan.join(address(entrant));
        scan.evict(address(legs[7]));
        assertEq(scan.join(address(entrant)), 128);
        assertEq(scan.posOf(address(legs[7])), 0);
        assertEq(scan.shardAt(128), address(entrant));
        assertEq(scan.members(), 128);
    }

    function _checkInterleaved(bytes memory input, bool exactOut, RuleXShard[8] memory legs, uint256 q) internal {
        vm.recordLogs();
        (uint256 gasUsed, bool ok,) = _bounded(input);
        assertTrue(ok);
        _assertCounts(exactOut, 8, 8);
        address hook = exactOut ? address(newB) : address(newA);
        uint256 total;
        for (uint256 i; i < 8; ++i) {
            (uint8 state, uint256 amount,,, uint256 funders,) = legs[i].commitmentOf(hook, 1);
            assertEq(state, 2);
            assertEq(funders, 32);
            assertEq(amount, 4200e6 - (i == 7 ? 1 : 0));
            total += amount;
            _assertBacking(legs[i]);
        }
        assertEq(total, q);
        emit log_named_uint(exactOut ? "128 interleaved Hook B call gas" : "128 interleaved Hook A call gas", gasUsed);
        assertLt(gasUsed, 15_000_000);
    }

    function _bounded(bytes memory input) internal returns (uint256 gasUsed, bool ok, bytes memory result) {
        uint256 start = gasleft();
        (ok, result) = address(swapRouter).call{gas: 15_000_000}(input);
        gasUsed = start - gasleft();
    }
}

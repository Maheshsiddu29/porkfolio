// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {FairRouter, IFairRouterFactory} from "../../src/rc2/FairRouter.sol";
import {ImpactShardHook} from "../../src/rc2/ImpactShardHook.sol";
import {LegacyScanRouter} from "../../src/rc2/LegacyScanRouter.sol";
import {Rc2UnichainForkTest} from "../rc2/fork/Rc2UnichainFork.t.sol";

contract LegacyScanIndependentForkTest is Rc2UnichainForkTest {
    function test_fork_candidateHooksShareCapacityAndSettle() public {
        _skipIfOffline();
        assertEq(block.number, PINNED_BLOCK);
        assertEq(blockhash(PINNED_BLOCK - 1), PINNED_PARENT_HASH);
        LegacyScanRouter scan = LegacyScanRouter(
            deployCode(
                "out/LegacyScanRouter.sol/LegacyScanRouter.json",
                abi.encode(IFairRouterFactory(address(factory)), 7, MIN_WEIGHT)
            )
        );
        frouter = FairRouter(address(scan));
        _addFairHook(8, 12, padapter, 10);
        address b = address(uint160(HOOK_FLAGS) | (uint160(++hookSalt) << 120));
        uint256[3] memory limits = [uint256(8), 12, MAX_U];
        uint256[4] memory edge = [uint256(10), 40, 10_000e6, 200];
        deployCodeTo(
            "src/rc2/ImpactShardHook.sol:ImpactShardHook",
            abi.encode(manager, address(factory), frouter, padapter, limits, edge, cU, cW),
            b
        );
        factory.registerHook(b);
        PoolKey memory bKey = PoolKey(cU, cW, 0, 60, IHooks(b));
        assertTrue(uIs0);
        manager.initialize(bKey, SQRT_PRICE_1_1);
        assertEq(padapter.currentReference().liveSources, 2);

        RuleXShard shard = _shard(2);
        address left = _addLp(shard, 1500e6, 0);
        address right = _addLp(shard, 2500e6, 0);
        vm.warp(vm.getBlockTimestamp() + 12);
        assertEq(scan.join(address(shard)), 1);
        (uint256 aIn, uint256 aFunded) = _aInFor(0, 800e6);
        assertEq(aFunded, 800e6);
        uint256 gasA = _m(address(swapRouter), _fairSellCall(0, aIn));
        address a = address(fhooks[0]);
        assertEq(shard.partOf(a, 1, left), 300e6);
        assertEq(shard.partOf(a, 1, right), 500e6);
        assertEq(shard.fundable(), 2800e6);

        ImpactShardHook hookB = ImpactShardHook(b);
        uint256 bIn = hookB.sellQuote(2800e6);
        uint256 beforeU = tU.balanceOf(address(this));
        uint256 gasB = _swapB(bKey, true, 2800e6, abi.encode(uint256(10), bIn, vm.getBlockTimestamp()));
        assertEq(tU.balanceOf(address(this)) - beforeU, 2800e6);
        assertEq(shard.partOf(b, 1, left), 1050e6);
        assertEq(shard.partOf(b, 1, right), 1750e6);
        assertFalse(scan.isActive(address(shard)));
        _assertExactBacking(shard);

        (uint8 stateB, uint256 qB,, uint256 outputB,,) = shard.commitmentOf(b, 1);
        assertEq(stateB, 2);
        assertEq(outputB, bIn);
        uint256 maxIn = hookB.recycleQuote(outputB, qB);
        address[] memory legs = _list1(address(shard));
        uint256 gasRecycleB =
            _swapB(bKey, false, outputB, abi.encode(uint256(11), uint256(1), legs, maxIn, vm.getBlockTimestamp()));
        assertTrue(scan.isActive(address(shard)));
        (stateB,,,,,) = shard.commitmentOf(b, 1);
        assertEq(stateB, 0);
        assertEq(shard.partOf(a, 1, left), 300e6);
        assertEq(shard.partOf(a, 1, right), 500e6);
        uint256 gasRecycleA = _m(address(swapRouter), _fairRecycleCall(0, 1, legs, _aOutOf(0, 1, legs)));
        (uint8 stateA,,,,,) = shard.commitmentOf(a, 1);
        assertEq(stateA, 0);
        (,,,, uint256 leftExposure,) = shard.lpState(left);
        (,,,, uint256 rightExposure,) = shard.lpState(right);
        assertEq(leftExposure + rightExposure, 0);
        _assertExactBacking(shard);
        _row("fork shared shard", "A exact-input sell", 2, 1, gasA);
        _row("fork shared shard", "B exact-output sell", 2, 1, gasB);
        _row("fork shared shard", "A recycle", 2, 1, gasRecycleA);
        _row("fork shared shard", "B recycle", 2, 1, gasRecycleB);
    }

    function _swapB(PoolKey memory key, bool inputIsW, uint256 output, bytes memory data)
        internal
        returns (uint256 gasUsed)
    {
        return _m(
            address(swapRouter),
            abi.encodeCall(
                PoolSwapTest.swap,
                (key, _swapParams(inputIsW, int256(output)), PoolSwapTest.TestSettings(false, false), data)
            )
        );
    }

    function _assertExactBacking(RuleXShard shard) internal view {
        (uint256[2] memory backing,, uint256[2] memory owed,,) = shard.totals();
        assertEq(manager.balanceOf(address(shard), idU), backing[0] + owed[0]);
        assertEq(manager.balanceOf(address(shard), idW), backing[1] + owed[1]);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {Live01Base} from "../live01/Live01Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {FairRouter, IFairRouterFactory} from "../../src/rc2/FairRouter.sol";
import {FairShardHook} from "../../src/rc2/FairShardHook.sol";
import {ImpactShardHook} from "../../src/rc2/ImpactShardHook.sol";
import {LegacyScanRouter} from "../../src/rc2/LegacyScanRouter.sol";
import {IMarketRiskAdapter} from "../../src/interfaces/IMarketRiskAdapter.sol";

abstract contract LegacyScanBase is Live01Base {
    bytes32 internal constant ROUTED = keccak256("Routed(uint256,uint256,uint256,uint256,uint256)");
    bytes32 internal constant SOLD = keccak256("Sold(uint256,uint256,uint256,uint256,uint256,uint256)");

    LegacyScanRouter internal scan;
    FairShardHook internal newA;
    ImpactShardHook internal newB;
    PoolKey internal newKeyA;
    PoolKey internal newKeyB;

    function _install(uint256 depth, IMarketRiskAdapter adapter) internal {
        scan = LegacyScanRouter(
            deployCode(
                "out/LegacyScanRouter.sol/LegacyScanRouter.json",
                abi.encode(IFairRouterFactory(address(factory)), depth, MIN_WEIGHT)
            )
        );
        // Constructors and hooks use the existing FairRouter ABI. Only the bound address changes.
        FairRouter previous = frouter;
        frouter = FairRouter(address(scan));
        newA = _addFairHook(8, 12, adapter, 0);
        newKeyA = fkeys[fkeys.length - 1];
        (newB, newKeyB) = _addImpactHook(adapter);
        frouter = previous;
    }

    function _member(uint256 amount) internal returns (RuleXShard s, address lp) {
        s = _shard(1);
        lp = _addLp(s, amount, 0);
        scan.join(address(s));
    }

    function _sellData(bool exactOutput, uint256 target) internal view returns (bytes memory data, uint256 q) {
        if (exactOutput) {
            q = target;
            data = abi.encodeCall(
                PoolSwapTest.swap,
                (
                    newKeyB,
                    _swapParams(true, int256(q)),
                    PoolSwapTest.TestSettings(false, false),
                    abi.encode(uint256(10), newB.sellQuote(q), block.timestamp)
                )
            );
        } else {
            uint256 input = _wFor(target);
            q = newA.sellQuote(input);
            data = abi.encodeCall(
                PoolSwapTest.swap,
                (newKeyA, _swapParams(true, -int256(input)), PoolSwapTest.TestSettings(false, false), abi.encode(3))
            );
        }
    }

    function _trade(bytes memory data) internal returns (uint256 gasUsed) {
        uint256 start = gasleft();
        (bool ok, bytes memory result) = _call(data);
        gasUsed = start - gasleft();
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(result, 32), mload(result))
            }
        }
    }

    function _counts(bool exactOutput) internal returns (uint256 fundedLegs, uint256 visits) {
        Vm.Log[] memory entries = vm.getRecordedLogs();
        address h = exactOutput ? address(newB) : address(newA);
        bytes32 signature = exactOutput ? SOLD : ROUTED;
        for (uint256 i; i < entries.length; ++i) {
            if (entries[i].emitter != h || entries[i].topics[0] != signature) continue;
            if (exactOutput) {
                (,, fundedLegs, visits,) = abi.decode(entries[i].data, (uint256, uint256, uint256, uint256, uint256));
            } else {
                (,, fundedLegs, visits) = abi.decode(entries[i].data, (uint256, uint256, uint256, uint256));
            }
            return (fundedLegs, visits);
        }
        revert("sell event missing");
    }

    function _assertCounts(bool exactOutput, uint256 legs, uint256 visits) internal {
        (uint256 actualLegs, uint256 actualVisits) = _counts(exactOutput);
        assertEq(actualLegs, legs);
        assertEq(actualVisits, visits);
    }

    function _assertBacking(RuleXShard s) internal view {
        (uint256[2] memory backing,, uint256[2] memory owed,,) = s.totals();
        assertEq(manager.balanceOf(address(s), idU), backing[0] + owed[0]);
        assertEq(manager.balanceOf(address(s), idW), backing[1] + owed[1]);
    }
}

contract LegacyScanRouterTest is LegacyScanBase {
    function setUp() public {
        _setUpRc2();
        _install(5, madapter);
    }

    function test_constructorAndRouteTrustBoundaries() public {
        vm.expectRevert(LegacyScanRouter.BadConfig.selector);
        new LegacyScanRouter(IFairRouterFactory(address(factory)), 9, MIN_WEIGHT);
        vm.expectRevert(LegacyScanRouter.BadConfig.selector);
        new LegacyScanRouter(IFairRouterFactory(address(factory)), 5, 0);
        vm.expectRevert(LegacyScanRouter.NotHook.selector);
        scan.open(1, 1000e6);
        vm.expectRevert(LegacyScanRouter.NoRoute.selector);
        scan.next();
        vm.expectRevert(LegacyScanRouter.NotShard.selector);
        scan.join(address(0xBEEF));
    }

    /**
     * Tests a sparse set and many relative orderings without prescribing pass order to the router.
     */
    function testFuzz_ineligiblePositionsDoNotConsumeVisits(uint8 mask, bool exactOutput) public {
        mask &= 0x7f;
        RuleXShard[8] memory shards;
        uint256 firstEligible = 7;
        for (uint256 i; i < shards.length; ++i) {
            (shards[i],) = _member(10_000e6);
            if ((mask & (1 << i)) != 0) shards[i].setAcceptance(false, type(uint256).max);
            else if (firstEligible == 7) firstEligible = i;
        }
        vm.warp(block.timestamp + 12);
        (bytes memory data, uint256 q) = _sellData(exactOutput, 1000e6);
        vm.recordLogs();
        _trade(data);
        _assertCounts(exactOutput, 1, 1);
        address h = exactOutput ? address(newB) : address(newA);
        for (uint256 i; i < shards.length; ++i) {
            (uint8 state, uint256 got,,,,) = shards[i].commitmentOf(h, 1);
            assertEq(state, i == firstEligible ? 2 : 0);
            assertEq(got, i == firstEligible ? q : 0);
            assertEq(scan.passOf(address(shards[i])), i == firstEligible ? (q * 1e6 + 9000e6 - 1) / 9000e6 : 0);
        }
    }

    function test_pauseAcceptanceWithdrawalDepositAndQueue() public {
        (RuleXShard paused,) = _member(5000e6);
        (RuleXShard restricted,) = _member(5000e6);
        (RuleXShard redeemed, address redeemer) = _member(5000e6);
        (RuleXShard queued, address requester) = _member(5000e6);
        (RuleXShard ready,) = _member(20_000e6);
        vm.warp(block.timestamp + 86_400);
        paused.setPaused(true);
        restricted.setAcceptance(false, type(uint256).max);
        vm.prank(redeemer);
        redeemed.redeem(1e6);
        vm.prank(requester);
        (uint256 rid,,) = queued.request(1e6);
        (RuleXShard pending,) = _member(2000e6);

        (bytes memory data, uint256 q) = _sellData(true, 7000e6);
        vm.recordLogs();
        _trade(data);
        _assertCounts(true, 1, 1);
        assertFalse(scan.isActive(address(paused)));
        assertFalse(scan.isActive(address(restricted)));
        assertFalse(scan.isActive(address(redeemed)));
        assertFalse(scan.isActive(address(queued)));
        assertEq(scan.passOf(address(redeemed)), 0);
        assertEq(scan.passOf(address(pending)), 0);
        assertEq(pending.routerWeight(), 1800e6);
        assertEq(pending.fundable(), 0);
        (, uint256 got,,,,) = ready.commitmentOf(address(newB), 1);
        assertEq(got, q);
        vm.warp(block.timestamp + 3600);
        (uint256 paid,) = queued.complete(rid);
        assertEq(paid, 5000e6);
        assertEq(queued.routerWeight(), 0);
        _deposit(redeemed, redeemer, 2000e6, 0);
        assertTrue(scan.poke(address(redeemed)));
        assertEq(redeemed.fundable(), 0);
        assertGe(scan.passOf(address(redeemed)), scan.vFloor());
        vm.warp(block.timestamp + 12);
        assertEq(redeemed.fundable(), 1800e6);
        _assertBacking(queued);
        _assertBacking(redeemed);
    }

    function test_saturationPermissionlessEvictionAndReuse() public {
        (RuleXShard first,) = _member(5000e6);
        for (uint256 i = 1; i < scan.size(); ++i) {
            _member(5000e6);
        }
        assertEq(scan.members(), 32);
        RuleXShard extra = _shard(1);
        _addLp(extra, 5000e6, 0);
        vm.warp(block.timestamp + 12);
        (bytes memory data,) = _sellData(false, 1000e6);
        _trade(data);
        uint256 retained = scan.passOf(address(first));

        address anyone = makeAddr("permissionless participant");
        vm.prank(anyone);
        vm.expectRevert(LegacyScanRouter.RouterFull.selector);
        scan.join(address(extra));
        vm.prank(anyone);
        vm.expectRevert(LegacyScanRouter.StillEligible.selector);
        scan.evict(address(first));

        first.setPaused(true);
        vm.prank(anyone);
        scan.evict(address(first));
        assertEq(scan.passOf(address(first)), retained);
        vm.prank(anyone);
        assertEq(scan.join(address(extra)), 1);
        assertEq(scan.shardAt(1), address(extra));
        assertEq(scan.members(), 32);
        // Slots and preserved pass belong to different identities across eviction and rejoin.
        extra.setPaused(true);
        scan.evict(address(extra));
        first.setPaused(false);
        assertEq(scan.join(address(first)), 1);
        assertEq(scan.passOf(address(first)), retained);
    }

    function test_insufficientLiquidityRollsBackBothHooks() public {
        (RuleXShard unavailable,) = _member(5000e6);
        (RuleXShard ready, address lp) = _member(5000e6);
        unavailable.setPaused(true);
        vm.warp(block.timestamp + 12);
        for (uint256 i; i < 2; ++i) {
            bool exactOutput = i == 1;
            (bytes memory data,) = _sellData(exactOutput, 9000e6);
            (bool ok, bytes memory reason) = _call(data);
            assertFalse(ok);
            assertTrue(_contains(reason, FairShardHook.Fragmented.selector));
            assertEq(scan.members(), 2);
            assertTrue(scan.isActive(address(unavailable)));
            assertTrue(scan.isActive(address(ready)));
            assertEq(scan.leafKey(1), 1);
            assertEq(scan.leafKey(2), 2);
            assertEq(scan.vFloor(), 0);
            assertEq(scan.passOf(address(ready)), 0);
            (uint256 free0,,,, uint256 exposure,) = ready.lpState(lp);
            assertEq(free0, 5000e6);
            assertEq(exposure, 0);
            _assertBacking(ready);
        }
        assertEq(newA.nonce(), 0);
        assertEq(newB.nonce(), 0);
        // All transient hides from the failed attempts unwind, so a feasible sell can use the same route.
        (bytes memory feasible,) = _sellData(true, 4500e6);
        _trade(feasible);
        assertFalse(scan.isActive(address(unavailable)));
        assertEq(scan.passOf(address(ready)), 1e6);
    }

    function test_priorityPassAndOriginalFunderConservation() public {
        RuleXShard first = _shard(2);
        address lp1 = _addLp(first, 10_000e6, 0);
        address lp2 = _addLp(first, 20_000e6, 0);
        scan.join(address(first));
        (RuleXShard second, address lp3) = _member(20_000e6);
        (RuleXShard third,) = _member(20_000e6);
        vm.warp(block.timestamp + 12);

        (bytes memory a, uint256 qA) = _sellData(false, 30_000e6);
        vm.recordLogs();
        _trade(a);
        _assertCounts(false, 2, 2);
        assertEq(first.partOf(address(newA), 1, lp1), 9000e6);
        assertEq(first.partOf(address(newA), 1, lp2), 18_000e6);
        assertEq(second.partOf(address(newA), 1, lp3), qA - 27_000e6);
        assertEq(scan.passOf(address(first)), 1e6);
        assertEq(scan.passOf(address(second)), ((qA - 27_000e6) * 1e6 + 18_000e6 - 1) / 18_000e6);
        assertEq(scan.passOf(address(third)), 0);
        assertEq(scan.peek(), address(third));

        (bytes memory b, uint256 qB) = _sellData(true, 5000e6);
        vm.recordLogs();
        _trade(b);
        _assertCounts(true, 1, 1);
        (, uint256 fundedB,,,,) = third.commitmentOf(address(newB), 1);
        assertEq(fundedB, qB);
        assertEq(scan.passOf(address(third)), (qB * 1e6 + 18_000e6 - 1) / 18_000e6);

        (,,, uint256 poolW,, uint256 deadline) = first.commitmentOf(address(newA), 1);
        vm.warp(deadline + 1);
        first.recover(address(newA), 1);
        (, uint256 w1,,, uint256 e1,) = first.lpState(lp1);
        (, uint256 w2,,, uint256 e2,) = first.lpState(lp2);
        assertEq(w1 + w2, poolW);
        assertLe(w1 * 3 > poolW ? w1 * 3 - poolW : poolW - w1 * 3, 2);
        assertEq(e1 + e2, 0);
        _assertBacking(first);
        _assertBacking(second);
        _assertBacking(third);
    }

    function test_pendingOnlyVisitPreservesChargeWithoutCreatingCommitment() public {
        (RuleXShard liquid,) = _member(20_000e6);
        vm.warp(block.timestamp + 12);
        (RuleXShard pending,) = _member(2000e6);
        (bytes memory warmup,) = _sellData(true, 1000e6);
        _trade(warmup);
        assertEq(scan.peek(), address(pending));
        (bytes memory data,) = _sellData(false, 5000e6);
        vm.recordLogs();
        _trade(data);
        _assertCounts(false, 1, 2);
        assertEq(scan.passOf(address(pending)), 1e6);
        (uint8 state,,,,,) = pending.commitmentOf(address(newA), 1);
        assertEq(state, 0);
        (state,,,,,) = liquid.commitmentOf(address(newA), 1);
        assertEq(state, 2);
    }

    function test_sameFactoryAndShardCanServeBothRoutersWithoutMovingLpState() public {
        _setUpLive();
        (RuleXShard shared, address lp) = (_shard(1), _newLp());
        _deposit(shared, lp, 50_000e6, 0);
        frouter.join(address(shared));
        uint256 maturityFloor = shared.lotFloor(lp);
        uint256 positionBefore = shared.idxOfLp(lp);
        vm.warp(block.timestamp + 12);
        uint256 liveTimestamp = block.timestamp;
        (uint256 oldInput, uint256 oldQuote) = _aInFor(0, 6000e6);
        _trade(_fairSellCall(0, oldInput));
        uint256 oldPass = frouter.passOf(address(shared));
        _install(8, padapter);
        vm.prank(makeAddr("public joiner"));
        scan.join(address(shared));
        assertEq(factory.hookIdOf(address(hookA)), 1);
        assertEq(factory.hookIdOf(address(hookB)), 2);
        assertEq(factory.hookIdOf(address(newA)), 3);
        assertEq(factory.hookIdOf(address(newB)), 4);
        assertNotEq(PoolId.unwrap(PoolIdLibrary.toId(keyA)), PoolId.unwrap(PoolIdLibrary.toId(newKeyA)));
        assertNotEq(PoolId.unwrap(PoolIdLibrary.toId(keyB)), PoolId.unwrap(PoolIdLibrary.toId(newKeyB)));
        assertEq(scan.passOf(address(shared)), 0);

        (bytes memory newSell, uint256 newQuote) = _sellData(true, 6000e6);
        _trade(newSell);
        assertEq(frouter.passOf(address(shared)), oldPass);
        assertGt(scan.passOf(address(shared)), 0);
        assertEq(shared.idxOfLp(lp), positionBefore);
        assertEq(shared.lotFloor(lp), maturityFloor);
        assertEq(shared.partOf(address(hookA), 1, lp), oldQuote);
        assertEq(shared.partOf(address(newB), 1, lp), newQuote);
        (,,,, uint256 exposure,) = shared.lpState(lp);
        assertEq(exposure, oldQuote + newQuote);
        _assertBacking(shared);

        // Pausing the shared shard still allows the owning old hook to recycle its existing quote.
        shared.setPaused(true);
        address[] memory shards = new address[](1);
        shards[0] = address(shared);
        uint256 oldPool = _aOutOf(0, 1, shards);
        _trade(_fairRecycleCall(0, 1, shards, oldPool));
        vm.warp(liveTimestamp + newB.TTL() + 1);
        shared.recover(address(newB), 1);
        uint256 stillLockedFloor = shared.lotFloor(lp);
        assertEq(stillLockedFloor, maturityFloor);
        vm.warp(liveTimestamp - 12 + 86_400);
        assertEq(shared.lotFloor(lp), 0);
        vm.prank(lp);
        (uint256 u, uint256 w) = shared.redeem(1e6);
        assertGt(u, 0);
        assertGt(w, 0);
        _assertBacking(shared);
    }
}

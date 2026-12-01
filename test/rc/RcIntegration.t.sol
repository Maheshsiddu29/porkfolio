// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {RcBase} from "./RcBase.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {RuleXLedger} from "../../src/rc/RuleXLedger.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {ShardFactory} from "../../src/rc/ShardFactory.sol";
import {RoutedShardHook} from "../../src/rc/RoutedShardHook.sol";
import {CapitalRouter} from "../../src/rc/CapitalRouter.sol";

/// @notice Multi-hook, multi-shard and adversarial integration on a real PoolManager: competing requests, duplicate
///         quote keys, double settlement, lapse, recovery, leaver release, routed funding across lending shards,
///         cross-shard contention, stale router weights and role boundaries. Every swap is the complete
///         router -> PoolManager -> hook -> shards -> settlement path.
contract RcIntegrationTest is RcBase {
    RuleXShard internal s1;
    LendingSleeve internal l1;
    RuleXShard internal s2;
    LendingSleeve internal l2;

    function setUp() public {
        _setUpNetwork();
        _addHook(1);
        _addHook(1);
        (s1, l1) = _lendingShard(16, 500_000);
        (s2, l2) = _lendingShard(16, 500_000);
        _addLp(s1, 50_000e6, 0);
        _addLp(s1, 30_000e6, 0);
        _addLp(s1, 20_000e6, 0);
        _addLp(s2, 40_000e6, 0);
        _addLp(s2, 20_000e6, 0);
        router.join(address(s1));
        router.join(address(s2));
        vm.warp(vm.getBlockTimestamp() + 13);
    }

    function _q(RuleXShard s, uint256 hookIdx, uint256 k) internal view returns (uint256 q) {
        (, q,,,,) = s.commitmentOf(address(hookList[hookIdx]), k);
    }

    // ------------------------------------------------------------------ two hooks, one reserve
    /// @dev Two independent hooks fund quotes from the same shard; each quote records exact per-LP parts in proportion
    ///      to capacity (5:3:2), and the parts of the two quotes are independent.
    function test_twoHooks_drawFromOneShard_exactParts() public {
        _mustCall(_sellCall(0, _legs1(address(s1), 12_000e6), 12_000e6));
        _mustCall(_sellCall(1, _legs1(address(s1), 9000e6), 9000e6));
        assertEq(s1.partOf(address(hookList[0]), 1, s1.lpOf(1)), 6000e6);
        assertEq(s1.partOf(address(hookList[0]), 1, s1.lpOf(2)), 3600e6);
        assertEq(s1.partOf(address(hookList[1]), 1, s1.lpOf(1)), 4500e6);
        assertEq(s1.partOf(address(hookList[1]), 1, s1.lpOf(3)), 1800e6);
        _assertBacked(s1);
    }

    /// @dev A second hook's request for more than the capacity left after the first is refused atomically: every shard
    ///      and the router are unchanged (no partial reservation survives).
    function test_competingRequest_refusedAtomically() public {
        _mustCall(_sellCall(0, _legs1(address(s1), 60_000e6), 60_000e6));
        bytes32 a = _snap(s1, l1);
        bytes32 b = _snap(s2, l2);
        uint256 total = router.total();
        uint256 left = s1.fundable();
        (bool ok,) = _call(_sellCall(1, _legs1(address(s1), left + 3), left + 3));
        assertFalse(ok);
        (ok,) = _call(_routedCall(1, _list2(address(s1), address(s2)), left + s2.fundable() + 3));
        assertFalse(ok);
        assertEq(_snap(s1, l1), a);
        assertEq(_snap(s2, l2), b);
        assertEq(router.total(), total);
    }

    // ------------------------------------------------------------------ duplicates and double settlement
    /// @dev A registered caller cannot reuse a quote key (no double funding) and cannot fill or recycle a pool twice
    ///      (no double settlement).
    function test_duplicateQuoteAndDoubleSettlement_refused() public {
        factory.registerHook(address(this));
        manager.transfer(address(s1), idW, 1e18); // counter asset for the fill
        s1.reserveUpTo(7, 3000e6, block.timestamp + 600);
        vm.expectRevert(RuleXLedger.BadState.selector);
        s1.reserveUpTo(7, 3000e6, block.timestamp + 600);
        s1.fillReserved(7, 1e18);
        vm.expectRevert(RuleXLedger.BadState.selector);
        s1.fillReserved(7, 1e18);
        manager.transfer(address(s1), idU, 3100e6);
        s1.recycle(7, 3100e6);
        vm.expectRevert(RuleXLedger.BadState.selector);
        s1.recycle(7, 3100e6);
        _assertBacked(s1);
    }

    // ------------------------------------------------------------------ lapse, recovery, leaver release
    function test_lapseReturnsReservationToFunders() public {
        RoutedShardHook.Leg[] memory legs = _legs1(address(s1), 9000e6);
        uint256 k = hookList[0].reserve(legs);
        uint256 cap = s1.fundable();
        vm.expectRevert(RuleXShard.Deadline.selector);
        s1.lapse(address(hookList[0]), k);
        vm.warp(vm.getBlockTimestamp() + 601);
        s1.lapse(address(hookList[0]), k); // anyone
        assertEq(s1.fundable(), cap + 9000e6);
        _assertBacked(s1);
    }

    /// @dev After the deadline anyone settles a filled pool in kind: funders receive the counter asset by part.
    function test_recoverSettlesInKind() public {
        _mustCall(_sellCall(0, _legs1(address(s1), 12_000e6), 12_000e6));
        vm.warp(vm.getBlockTimestamp() + 601);
        s1.recover(address(hookList[0]), 1);
        (, uint256 w1,,,,) = s1.lpState(s1.lpOf(1));
        assertEq(w1, 2e18, "LP 1 holds its 50% of the 4 WETH");
        _assertBacked(s1);
    }

    /// @dev An LP that leaves entirely while its pool is filled can take its part of the pool at once.
    function test_leaverReleasesItsPart() public {
        _mustCall(_sellCall(0, _legs1(address(s1), 12_000e6), 12_000e6));
        vm.warp(vm.getBlockTimestamp() + 1 days);
        address lp3 = s1.lpOf(3);
        vm.prank(lp3);
        s1.redeem(1_000_000);
        (uint256 r0, uint256 r1) = s1.release(address(hookList[0]), 1, lp3);
        assertEq(r0, 0);
        assertEq(r1, 0.8e18, "20% of 4 WETH");
        vm.prank(lp3);
        s1.claimOwed();
        assertEq(manager.balanceOf(lp3, idW), 0.8e18);
        _assertBacked(s1);
    }

    /// @dev Partial instant and queued exits after the lot expires pay exactly the requested fraction.
    function test_partialWithdrawals() public {
        vm.warp(vm.getBlockTimestamp() + 1 days);
        address lp1 = s1.lpOf(1);
        vm.startPrank(lp1);
        (uint256 p0,) = s1.redeem(300_000);
        assertEq(p0, 15_000e6);
        (uint256 rid, uint256 q0,) = s1.request(500_000);
        assertEq(q0, 17_500e6);
        vm.stopPrank();
        vm.warp(vm.getBlockTimestamp() + 3600);
        s1.complete(rid);
        assertEq(manager.balanceOf(lp1, idU), 32_500e6);
        _assertBacked(s1);
    }

    // ------------------------------------------------------------------ multi-shard
    /// @dev A quote larger than any one shard is funded atomically across two lending shards, after each has lent
    ///      part of its idle USDC; lent USDC is never part of any leg.
    function test_multiShard_routedAcrossLendingShards() public {
        vm.startPrank(controller);
        l1.lend(40_000e6, 1);
        l2.lend(20_000e6, 1);
        vm.stopPrank();
        router.sync(address(s1));
        router.sync(address(s2));
        uint256 c1 = s1.fundable();
        uint256 c2 = s2.fundable();
        assertEq(c1, 54_000e6);
        // 20,000 lent from 40,000 / 20,000 splits 13,333.333334 / 6,666.666666; each account's capacity is floored
        assertApproxEqAbs(c2, 36_000e6, 2);
        uint256 q = (c1 + c2) / 3 * 3; // a multiple of 3 raw so that the W input reproduces q exactly
        _mustCall(_routedCall(0, _list2(address(s1), address(s2)), q));
        assertEq(_q(s1, 0, 1) + _q(s2, 0, 1), q);
        assertLe(s1.fundable() + s2.fundable(), 2);
        (bool ok,) = _call(_routedCall(1, _list2(address(s1), address(s2)), 3e6));
        assertFalse(ok, "lent USDC cannot fund a leg");
        _assertBacked(s1);
        _assertBacked(s2);
        _assertSleeve(l1, 0);
        _assertSleeve(l2, 0);
    }

    /// @dev Cross-shard contention: two hooks name the same two shards; the second quote can use only what the first
    ///      left, in either shard, and a request above that remainder is refused without partial state.
    function test_crossShardContention() public {
        _mustCall(_routedCall(0, _list2(address(s2), address(s1)), 120_000e6));
        uint256 rem = s1.fundable() + s2.fundable();
        assertEq(rem, 144_000e6 - 120_000e6);
        bytes32 a = _snap(s1, l1);
        (bool ok,) = _call(_routedCall(1, _list2(address(s1), address(s2)), rem + 3));
        assertFalse(ok);
        assertEq(_snap(s1, l1), a);
        _mustCall(_routedCall(1, _list2(address(s1), address(s2)), rem));
        assertEq(s1.fundable() + s2.fundable(), 0);
        _assertBacked(s1);
        _assertBacked(s2);
    }

    // ------------------------------------------------------------------ stale state
    /// @dev Lending lowers a shard's capacity; the router weight stays stale until someone syncs. A caller-named
    ///      (mode 0) sell now re-syncs the shards it touches.
    function test_staleWeightAfterLend_resyncedBySell() public {
        uint256 w0 = router.weightAt(router.posOf(address(s1)));
        vm.prank(controller);
        l1.lend(40_000e6, 1);
        assertEq(router.weightAt(router.posOf(address(s1))), w0, "stale until synced");
        _mustCall(_sellCall(0, _legs1(address(s1), 3000e6), 3000e6));
        assertEq(router.weightAt(router.posOf(address(s1))), s1.routerWeight(), "re-synced by the sell");
    }

    /// @dev A drawn shard whose weight is stale-high funds only its real capacity; the rest comes from candidates or
    ///      the quote is refused. Never more than the shard's active capacity.
    function test_staleHighWeight_cannotOverfund() public {
        vm.prank(controller);
        l2.lend(30_000e6, 1); // s2 capacity 27,000; router still says 54,000
        uint256 c2 = s2.fundable();
        (bool ok,) = _call(_routedCall(0, _none(), c2 + 3)); // no candidates; draw may hit s2
        if (ok) {
            assertLe(_q(s2, 0, 1), c2);
        }
        _assertBacked(s2);
    }

    // ------------------------------------------------------------------ permissions
    function test_permissionBoundaries() public {
        vm.prank(address(0xBAD));
        vm.expectRevert(RuleXShard.NotCurator.selector);
        s1.setPaused(true);
        vm.prank(address(0xBAD));
        vm.expectRevert(ShardFactory.NotAdmin.selector);
        factory.registerHook(address(0xBAD));
        vm.prank(address(0xBAD));
        vm.expectRevert(CapitalRouter.NotHook.selector);
        router.draw();
        vm.prank(address(0xBAD));
        vm.expectRevert(RuleXShard.HookNotAccepted.selector);
        s1.reserveUpTo(1, 1e6, block.timestamp + 60);
        vm.prank(address(0xBAD));
        vm.expectRevert(RoutedShardHook.NotAdmin.selector);
        hookList[0].setPrice(1, 1);
        // paused shard: no new commitments; exits remain open
        s1.setPaused(true);
        (bool ok,) = _call(_sellCall(0, _legs1(address(s1), 3000e6), 3000e6));
        assertFalse(ok);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        address lp2 = s1.lpOf(2);
        vm.prank(lp2);
        s1.redeem(1_000_000);
        assertEq(manager.balanceOf(lp2, idU), 30_000e6);
        // a hook not accepted by a shard is skipped when routed, refused when named
        s2.setAcceptance(false, 1 << 2); // accepts only hook id 2 (hookList[1])
        (ok,) = _call(_sellCall(0, _legs1(address(s2), 3000e6), 3000e6));
        assertFalse(ok);
        _mustCall(_sellCall(1, _legs1(address(s2), 3000e6), 3000e6));
    }

    /// @dev The hook and shard asset ids are immutable and agree.
    function test_assetIdentityFixed() public view {
        RoutedShardHook h = hookList[0];
        assertEq(h.idU(), idU);
        assertEq(h.idW(), idW);
        assertEq(s1.id0(), idU);
        assertEq(s1.id1(), idW);
    }
}

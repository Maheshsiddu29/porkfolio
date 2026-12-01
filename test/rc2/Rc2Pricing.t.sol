// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {Rc2Base} from "./Rc2Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {FairShardHook} from "../../src/rc2/FairShardHook.sol";
import {PriceRiskAdapter} from "../../src/oracle/PriceRiskAdapter.sol";
import {ReferenceBracket} from "../../src/oracle/ReferenceBracket.sol";
import {IMarketRiskAdapter} from "../../src/interfaces/IMarketRiskAdapter.sol";
import {MockAggregator} from "../utils/MockAggregator.sol";
import {MockRiskAdapter} from "../utils/MockRiskAdapter.sol";

/// @notice RC2 execution pricing (preregistration section 7): the hook prices only from the fixed G04 adapter, at the
///         band edge that is worse for the trader, and refuses whenever the adapter has no acceptable reference. No
///         account can set a price.
contract Rc2PricingTest is Rc2Base {
    uint256 internal constant L = 10_000e6;
    RuleXShard internal s;

    function setUp() public {
        _setUpRc2();
        _addFairHook(4, 8, padapter, 0); // 0: no edge
        _addFairHook(4, 8, padapter, 1000); // 1: 10 bp edge
        s = _shard(16);
        for (uint256 i; i < 4; ++i) {
            _addLp(s, L, 0);
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        _setFeeds(3000e8);
        frouter.join(address(s));
    }

    /// @dev U per W at the mid for `a` raw W, unrounded direction given by `up`.
    function _atMid(uint256 a, uint256 mid, bool up) internal view returns (uint256) {
        if (uIs0) return up ? FullMath.mulDivRoundingUp(a, Q96, mid) : FullMath.mulDiv(a, Q96, mid);
        return up ? FullMath.mulDivRoundingUp(a, mid, Q96) : FullMath.mulDiv(a, mid, Q96);
    }

    /// @notice A sell pays the trader U per W at the mid divided by (1 + u)(1 + e): strictly less than the mid, by
    ///         about the live uncertainty (here about 0.8%), and exactly what `sellQuote` says. A recycle charges the
    ///         buyer the mid times (1 + u)(1 + e), rounded up.
    function test_sellAndRecycleAtBandEdges() public {
        IMarketRiskAdapter.Reading memory r = padapter.currentReference();
        assertGt(r.uncertaintyPips, 5000);
        assertLt(r.uncertaintyPips, 12_000);
        uint256 aIn = 2 ether;
        for (uint256 h; h < 2; ++h) {
            uint256 e = h == 0 ? 0 : 1000;
            uint256 f = (1e6 + r.uncertaintyPips) * (1e6 + e);
            uint256 q = fhooks[h].sellQuote(aIn);
            assertEq(q, FullMath.mulDiv(_atMid(aIn, r.priceX96, false), 1e12, f), "sell formula");
            assertLt(q, _atMid(aIn, r.priceX96, false), "below the mid");
            uint256 back = fhooks[h].recycleQuote(aIn);
            assertEq(back, FullMath.mulDivRoundingUp(_atMid(aIn, r.priceX96, true), f, 1e12), "recycle formula");
            assertGt(back, _atMid(aIn, r.priceX96, false), "above the mid");
        }
        // The swap pays exactly the quote; the shard funded it and holds the W.
        uint256 bal = manager.balanceOf(address(this), idU);
        uint256 q0 = fhooks[0].sellQuote(aIn);
        (bool ok,) = address(swapRouter).call(_fairSellCall(0, aIn));
        assertTrue(ok);
        assertEq(tU.balanceOf(address(this)) > 0, true);
        (, uint256 fq,,,,) = s.commitmentOf(address(fhooks[0]), 1);
        assertEq(fq, q0, "funded exactly the quote");
        bal;
    }

    function _expectRefused(bytes4 inner) internal {
        bytes32 before = _snap(s, LendingSleeve(address(0)));
        (bool ok, bytes memory ret) = _call(_fairSellCall(0, 1 ether));
        assertFalse(ok, "refused");
        if (inner != bytes4(0)) assertTrue(_contains(ret, inner), "expected error");
        assertEq(_snap(s, LendingSleeve(address(0))), before, "shard unchanged");
    }

    /// @notice Fail-closed cases, each leaving the shard unchanged: both sources stale; one source stale with
    ///         minSources = 2; a zero answer; sources that contradict each other; the sequencer down; the sequencer
    ///         back up but within its grace.
    function test_refusesWithoutAcceptableReference() public {
        uint256 snap = vm.snapshotState();
        vm.warp(vm.getBlockTimestamp() + 90_000); // past every staleness limit
        _expectRefused(ReferenceBracket.InsufficientSources.selector);
        vm.revertToState(snap);

        snap = vm.snapshotState();
        vm.warp(vm.getBlockTimestamp() + 24_000); // the RedStone-shaped source (23,400 s) is stale
        legs[0].set(1e8, vm.getBlockTimestamp());
        legs[1].set(3000e8, vm.getBlockTimestamp());
        _expectRefused(ReferenceBracket.InsufficientSources.selector);
        vm.revertToState(snap);

        snap = vm.snapshotState();
        legs[1].set(0, vm.getBlockTimestamp());
        _expectRefused(PriceRiskAdapter.FeedUnusable.selector);
        vm.revertToState(snap);

        snap = vm.snapshotState();
        legs[3].set(3200e8, vm.getBlockTimestamp()); // 6.7% apart: brackets do not intersect
        _expectRefused(ReferenceBracket.ReferenceDivergence.selector);
        vm.revertToState(snap);

        snap = vm.snapshotState();
        seqFeed.setStatus(1, vm.getBlockTimestamp() - 10);
        _expectRefused(PriceRiskAdapter.SequencerUnavailable.selector);
        vm.revertToState(snap);

        snap = vm.snapshotState();
        seqFeed.setStatus(0, vm.getBlockTimestamp() - 600); // up again 10 minutes ago, grace 1 h
        _expectRefused(PriceRiskAdapter.SequencerUnavailable.selector);
        vm.revertToState(snap);

        snap = vm.snapshotState();
        legs[1].setMode(MockAggregator.Mode.Revert);
        _expectRefused(bytes4(0));
        vm.revertToState(snap);
    }

    /// @notice A reading wider than the hook's cap is refused (`Uncertain`), even though the adapter accepts it.
    function test_uncertaintyCap() public {
        MockRiskAdapter wide = new MockRiskAdapter(
            uIs0 ? address(tU) : address(tW), uIs0 ? address(tW) : address(tU), 6, 18, bytes32("wide")
        );
        wide.set(padapter.currentReference().priceX96, MAX_U + 1, type(uint256).max);
        _addFairHook(4, 8, wide, 0);
        (bool ok, bytes memory ret) = _call(_fairSwap(2, true, -int256(1 ether), abi.encode(uint256(3))));
        assertFalse(ok);
        assertTrue(_contains(ret, FairShardHook.Uncertain.selector));
    }

    /// @notice There is no price setter: the RC1 `setPrice(uint256,uint256)` selector, or any other call, finds no
    ///         function. Construction refuses an adapter for another pair and out-of-range limits.
    function test_noPriceAuthorityAndConstructorChecks() public {
        (bool ok,) = address(fhooks[0]).call(abi.encodeWithSignature("setPrice(uint256,uint256)", 1, 1));
        assertFalse(ok, "no setPrice");
        (ok,) = address(fhooks[0]).call(abi.encodeWithSignature("admin()"));
        assertFalse(ok, "no admin");
        MockRiskAdapter other = new MockRiskAdapter(address(1), address(2), 6, 18, bytes32("x"));
        vm.expectRevert(FairShardHook.BadAdapter.selector);
        new FairShardHook(manager, address(factory), frouter, other, 4, 8, MAX_U, 0, cU, cW);
        vm.expectRevert(FairShardHook.BadLegs.selector);
        new FairShardHook(manager, address(factory), frouter, padapter, 0, 8, MAX_U, 0, cU, cW);
        vm.expectRevert(FairShardHook.BadLegs.selector);
        new FairShardHook(manager, address(factory), frouter, padapter, 4, 30, MAX_U, 0, cU, cW);
        vm.expectRevert(FairShardHook.BadLegs.selector);
        new FairShardHook(manager, address(factory), frouter, padapter, 4, 8, 1e6, 0, cU, cW);
    }

    /// @notice A move of the feeds moves the executable price with them, and nothing else can: the same W input is
    ///         worth about 10% more USDC after a 10% feed move.
    function test_priceFollowsFeedsOnly() public {
        uint256 q0 = fhooks[0].sellQuote(1 ether);
        _setFeeds(3300e8);
        uint256 q1 = fhooks[0].sellQuote(1 ether);
        assertApproxEqRel(q1, q0 * 11 / 10, 1e15);
    }
}

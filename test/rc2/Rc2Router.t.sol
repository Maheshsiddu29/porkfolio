// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {Rc2Base} from "./Rc2Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {FairRouter} from "../../src/rc2/FairRouter.sol";
import {FairShardHook} from "../../src/rc2/FairShardHook.sol";

/// @dev A registered "hook" that opens a route and returns without closing it, to show that this changes nothing
///      persistent. Only an admin-registered hook can do this; RC2's own hook always closes (or the whole swap reverts).
contract UnclosingHook {
    function run(FairRouter r) external returns (address s) {
        r.open(1, 1e6);
        s = r.next();
    }
}

/// @notice FairRouter and FairShardHook on a real PoolManager: placement order, charges, exclusions, parks, joins,
///         atomicity, strict hookData, gas-limit independence, recycles, and the routing adversarial cases of the RC2
///         preregistration (section 6.2). Each test states what it proves where that is not obvious.
contract Rc2RouterTest is Rc2Base {
    uint256 internal constant L = 10_000e6;
    uint256 internal constant UNIT = 1e6;

    function setUp() public {
        _setUpRc2();
        _addFairHook(8, 12, madapter, 0); // hook 0: fixed price, 8 legs
        _addFairHook(4, 8, padapter, 0); // hook 1: G04 adapter on mock feeds, 4 legs
    }

    function _mk(uint256 lps, uint256 amt) internal returns (RuleXShard s) {
        s = _shard(16);
        for (uint256 i; i < lps; ++i) {
            _addLp(s, amt, 0);
        }
    }

    function _mature() internal {
        vm.warp(vm.getBlockTimestamp() + 13);
        _setFeeds(3000e8);
    }

    function _sell(uint256 hookIdx, uint256 q) internal returns (uint256 k, uint256 qq) {
        uint256 aIn;
        (aIn, qq) = _aInFor(hookIdx, q);
        k = fhooks[hookIdx].nonce() + 1;
        _mustCall(_fairSellCall(hookIdx, aIn));
    }

    /// @dev Shards that funded quote k of hook h (from their commitments), in `cands` order.
    function _legsOf(uint256 h, uint256 k, RuleXShard[] memory cands) internal view returns (address[] memory out) {
        uint256 n;
        address[] memory t = new address[](cands.length);
        for (uint256 i; i < cands.length; ++i) {
            (, uint256 q,,,,) = cands[i].commitmentOf(address(fhooks[h]), k);
            if (q != 0) t[n++] = address(cands[i]);
        }
        out = new address[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = t[i];
        }
    }

    // ------------------------------------------------------------------ basics
    /// @notice A routed sell goes to the minimum-pass member; it is charged q / w; the next quote goes to the next
    ///         member in pass order; funders and backing are exact.
    function test_minPassOrderAndCharges() public {
        RuleXShard a = _mk(2, L);
        RuleXShard b = _mk(2, L);
        RuleXShard c = _mk(4, L);
        _mature();
        frouter.join(address(a));
        frouter.join(address(b));
        frouter.join(address(c));
        assertEq(frouter.peek(), address(a), "ties go to the lower position");
        uint256 wa = a.routerWeight();
        (uint256 k1, uint256 q1) = _sell(0, 6000e6);
        (, uint256 qa,,,,) = a.commitmentOf(address(fhooks[0]), k1);
        assertEq(qa, q1, "first leg in a");
        assertEq(frouter.passOf(address(a)), (q1 * UNIT + wa - 1) / wa, "charge ceil(q / w)");
        assertEq(frouter.peek(), address(b), "b and c still at 0; b has the lower position");
        (uint256 k2,) = _sell(0, 3000e6);
        (, uint256 qb,,,,) = b.commitmentOf(address(fhooks[0]), k2);
        assertGt(qb, 0, "second quote in b");
        _assertBacked(a);
        _assertBacked(b);
        _assertBacked(c);
    }

    /// @notice A quote larger than one shard takes the minimum-pass shard's whole capacity (charged one full unit) and
    ///         the rest from the next members in pass order; a shard is never used twice by one quote.
    function test_multiLegTakesWholeCapacityInPassOrder() public {
        RuleXShard a = _mk(1, L); // capacity 9,000
        RuleXShard b = _mk(1, L);
        RuleXShard c = _mk(3, L); // 27,000
        _mature();
        frouter.join(address(a));
        frouter.join(address(b));
        frouter.join(address(c));
        (uint256 k,) = _sell(0, 24_000e6);
        RuleXShard[] memory all = new RuleXShard[](3);
        (all[0], all[1], all[2]) = (a, b, c);
        address[] memory used = _legsOf(0, k, all);
        assertEq(used.length, 3);
        assertEq(frouter.passOf(address(a)), UNIT, "a: whole capacity, one unit");
        assertEq(frouter.passOf(address(b)), UNIT, "b: whole capacity, one unit");
        // c funded the 6,000 remainder of its 27,000.
        assertEq(frouter.passOf(address(c)), (6000e6 * UNIT + 27_000e6 - 1) / 27_000e6);
        assertEq(frouter.peek(), address(c), "c is now the minimum");
    }

    /// @notice A quote that the members cannot fund within the leg limit reverts `Fragmented`, and the router's
    ///         passes and tree, the shards and the hook nonce are all unchanged (EVM atomicity, including the
    ///         transient route state).
    function test_fragmentedIsAtomic() public {
        RuleXShard[] memory s = new RuleXShard[](5);
        for (uint256 i; i < 5; ++i) {
            s[i] = _mk(1, L);
        }
        _mature();
        for (uint256 i; i < 5; ++i) {
            frouter.join(address(s[i]));
        }
        bytes32[] memory before = new bytes32[](5);
        for (uint256 i; i < 5; ++i) {
            before[i] = _snap(s[i], LendingSleeve(address(0)));
        }
        // hook 1 has 4 legs: 4 x 9,000 < 40,000 although 5 x 9,000 >= 40,000.
        (uint256 aIn,) = _aInFor(1, 40_000e6);
        uint256 n0 = fhooks[1].nonce();
        (bool ok, bytes memory ret) = _call(_fairSwap(1, true, -int256(aIn), abi.encode(uint256(3))));
        assertFalse(ok);
        assertTrue(_contains(ret, FairShardHook.Fragmented.selector), "Fragmented");
        assertEq(fhooks[1].nonce(), n0);
        for (uint256 i; i < 5; ++i) {
            assertEq(_snap(s[i], LendingSleeve(address(0))), before[i], "shard unchanged");
            assertEq(frouter.passOf(address(s[i])), 0, "pass unchanged");
            assertEq(frouter.leafKey(frouter.posOf(address(s[i]))), frouter.posOf(address(s[i])), "key: pass 0");
        }
        // The same quote fits hook 0's 8 legs.
        (uint256 aIn0,) = _aInFor(0, 40_000e6);
        _mustCall(_fairSellCall(0, aIn0));
    }

    // ------------------------------------------------------------------ CE-6: no caller-chosen leg
    /// @notice RC1-style candidate lists (any order, any omission), caller-named legs and trailing bytes are refused:
    ///         the only accepted sell payload is the 32-byte mode word, so no caller input can name or order a shard.
    function test_hookDataIsStrict() public {
        RuleXShard a = _mk(2, L);
        RuleXShard b = _mk(2, L);
        _mature();
        frouter.join(address(a));
        frouter.join(address(b));
        (uint256 aIn,) = _aInFor(0, 3000e6);
        bytes[5] memory bad = [
            abi.encode(uint256(3), _list2(address(b), address(a))),
            abi.encode(uint256(3), _list1(address(b))),
            abi.encode(uint256(3), _none()),
            abi.encode(uint256(0), _list1(address(b))),
            abi.encodePacked(uint256(3), bytes1(0x01))
        ];
        for (uint256 i; i < bad.length; ++i) {
            (bool ok, bytes memory ret) = _call(_fairSwap(0, true, -int256(aIn), bad[i]));
            assertFalse(ok);
            assertTrue(_contains(ret, FairShardHook.BadData.selector), "BadData");
        }
        (bool ok2,) = _call(_fairSwap(0, true, -int256(aIn), abi.encode(uint256(2), uint256(1), _none())));
        assertFalse(ok2, "RC1 reservation fill mode does not exist");
    }

    /// @notice The shard a quote reaches does not depend on who submits it, the gas limit, prevrandao or the block:
    ///         four submitters on the same state reach the same shard. Gas limits from 100k to 1.5M either revert
    ///         or are served by the minimum-pass shard; none is served by any other shard. (GAS-01: the range started
    ///         at 300k in RC2; the cheaper ledger serves every limit from 300k, so the sweep now starts lower to keep
    ///         reverting limits in it.)
    function test_selectionIndependentOfSubmitterGasAndRandomness() public {
        RuleXShard a = _mk(2, L);
        RuleXShard b = _mk(2, L);
        RuleXShard c = _mk(2, L);
        _mature();
        frouter.join(address(a));
        frouter.join(address(b));
        frouter.join(address(c));
        _sell(0, 3000e6); // a's pass rises: b is now the minimum
        address expect = frouter.peek();
        assertEq(expect, address(b));
        (uint256 aIn,) = _aInFor(0, 3000e6);
        uint256 k = fhooks[0].nonce() + 1;
        uint256 served;
        uint256 reverted;
        for (uint256 g = 100_000; g <= 1_500_000; g += 20_000) {
            uint256 snap = vm.snapshotState();
            vm.prevrandao(bytes32(g));
            vm.roll(block.number + g);
            (bool ok,) = address(swapRouter).call{gas: g}(_fairSellCall(0, aIn));
            if (ok) {
                ++served;
                (, uint256 qb,,,,) = b.commitmentOf(address(fhooks[0]), k);
                (, uint256 qa,,,,) = a.commitmentOf(address(fhooks[0]), k);
                (, uint256 qc,,,,) = c.commitmentOf(address(fhooks[0]), k);
                assertGt(qb, 0, "served by the minimum-pass shard");
                assertEq(qa + qc, 0, "never by another shard");
            } else {
                ++reverted;
            }
            vm.revertToState(snap);
        }
        assertGt(served, 0);
        assertGt(reverted, 0);
        emit log_named_uint("gas limits served by the minimum-pass shard", served);
        emit log_named_uint("gas limits reverted", reverted);
    }

    // ------------------------------------------------------------------ eligibility and staleness
    /// @notice Stale capacity cannot steer: there is no stored weight. A member paused after joining becomes dormant
    ///         when it is reached (pass kept, no charge) and the quote is funded by the next member in the same
    ///         transaction; `poke` re-activates it at max(its pass, V) once eligible. A member whose capacity grew
    ///         without any router call is charged with its current weight.
    function test_staleCapacityPausedParkedGrowthChargedFresh() public {
        RuleXShard a = _mk(2, L);
        RuleXShard b = _mk(2, L);
        _mature();
        frouter.join(address(a));
        frouter.join(address(b));
        vm.prank(address(this)); // the curator of every test shard
        a.setPaused(true);
        (uint256 k, uint256 q) = _sell(0, 3000e6);
        assertFalse(frouter.isActive(address(a)), "a dormant");
        assertGt(frouter.posOf(address(a)), 0, "still a member");
        assertEq(frouter.passOf(address(a)), 0, "dormant without charge");
        assertFalse(frouter.poke(address(a)), "paused: stays dormant");
        (, uint256 qb,,,,) = b.commitmentOf(address(fhooks[0]), k);
        assertEq(qb, q, "b funded the quote in the same transaction");
        // b grows by 8 LPs without any router call; its next charge uses the new weight.
        for (uint256 i; i < 8; ++i) {
            _addLp(b, L, 0);
        }
        _mature();
        a.setPaused(false);
        uint256 v = frouter.minPass();
        assertTrue(frouter.poke(address(a)), "woken");
        assertEq(frouter.passOf(address(a)), v, "woken at V");
        uint256 pb;
        uint256 wb = b.routerWeight();
        // Make b the minimum: route to a first (a woke at V = b's pass with the lower position).
        while (frouter.peek() != address(b)) {
            _sell(0, 300e6);
        }
        pb = frouter.passOf(address(b));
        (, uint256 q2) = _sell(0, 9000e6);
        assertEq(frouter.passOf(address(b)) - pb, (q2 * UNIT + wb - 1) / wb, "charged with the current weight");
    }

    /// @notice A member with weight but no active capacity (every deposit still pending, < 12 s) is charged for what it
    ///         was asked up to its weight and funds nothing; the next member funds the quote in the same transaction.
    function test_pendingOnlyShardChargedAsDeclared() public {
        RuleXShard a = _mk(2, L);
        _mature();
        frouter.join(address(a));
        RuleXShard b = _mk(2, L);
        _mature();
        frouter.join(address(b));
        // Drain a's active capacity with one quote, then give a fresh (pending) deposit so its weight is back > 0.
        _sell(0, 18_000e6 - 3); // a (capacity 18,000) is the minimum and takes it all, if exact
        _addLp(a, 5 * L, 0); // pending for 12 s: weight +45,000, active +0
        assertFalse(frouter.isActive(address(a)), "drained: dormant");
        assertTrue(frouter.poke(address(a)), "anyone wakes it once its weight (pending included) is back");
        uint256 pa = frouter.passOf(address(a));
        // Force a to be the minimum again by routing to b until b's pass exceeds a's.
        while (frouter.peek() != address(a)) {
            _sell(0, 3000e6);
        }
        pa = frouter.passOf(address(a));
        uint256 wa = a.routerWeight();
        uint256 fa = a.fundable();
        (uint256 k, uint256 q) = _sell(0, 2000e6);
        (, uint256 got,,,,) = a.commitmentOf(address(fhooks[0]), k);
        assertEq(got, fa < q ? fa : q, "a funded only its active capacity");
        uint256 asked = q < wa ? q : wa;
        assertEq(frouter.passOf(address(a)) - pa, (asked * UNIT + wa - 1) / wa, "charged as declared");
    }

    /// @notice A member keeps its pass across leave and re-join (no reset by leaving), and a re-joined member above
    ///         the minimum still funds the remainder of a quote once the lower member is exhausted: exclusion is by
    ///         leaf, so no quote is refused for pass reasons.
    function test_rejoinKeepsPassAndStillFundsRemainder() public {
        RuleXShard a = _mk(1, L);
        RuleXShard b = _mk(1, L);
        _mature();
        frouter.join(address(a));
        frouter.join(address(b));
        (uint256 k,) = _sell(0, 9000e6); // a (lower position) drained: one unit
        _mustCall(_fairRecycleCall(0, k, _list1(address(a)), _aOutOf(0, k, _list1(address(a)))));
        assertEq(frouter.passOf(address(a)), UNIT);
        a.setPaused(true);
        frouter.evict(address(a));
        a.setPaused(false);
        frouter.join(address(a));
        assertEq(frouter.passOf(address(a)), UNIT, "stored pass kept: leaving resets nothing");
        (uint256 k2,) = _sell(0, 15_000e6);
        (, uint256 qa,,,,) = a.commitmentOf(address(fhooks[0]), k2);
        (, uint256 qb,,,,) = b.commitmentOf(address(fhooks[0]), k2);
        assertEq(qb, 9000e6, "b first (minimum pass)");
        assertEq(qa, 6000e6, "a funds the remainder");
    }

    // ------------------------------------------------------------------ membership and access
    function test_membershipRules() public {
        RuleXShard a = _mk(1, L);
        RuleXShard small = _mk(1, 1000e6); // capacity 900 < 1,000 minimum weight
        _mature();
        vm.expectRevert(FairRouter.NotShard.selector);
        frouter.join(address(0xBEEF));
        vm.expectRevert(FairRouter.BelowMinWeight.selector);
        frouter.join(address(small));
        frouter.join(address(a));
        vm.expectRevert(FairRouter.AlreadyMember.selector);
        frouter.join(address(a));
        vm.expectRevert(FairRouter.StillEligible.selector);
        frouter.evict(address(a));
        // Routing functions: registered hooks only, in order.
        vm.expectRevert(FairRouter.NotHook.selector);
        frouter.open(1, 1);
        vm.expectRevert(FairRouter.NoRoute.selector);
        frouter.next();
        vm.expectRevert(FairRouter.NoRoute.selector);
        frouter.close();
    }

    /// @notice A full router refuses joins (positions are bounded: no unbounded structure).
    function test_routerFull() public {
        FairRouter small = new FairRouter(frouter.factory(), 2, MIN_WEIGHT);
        RuleXShard[] memory sh = new RuleXShard[](5);
        for (uint256 i; i < 5; ++i) {
            sh[i] = _mk(1, L);
        }
        _mature();
        for (uint256 i; i < 4; ++i) {
            small.join(address(sh[i]));
        }
        vm.expectRevert(FairRouter.RouterFull.selector);
        small.join(address(sh[4]));
    }

    /// @notice If a registered hook opened a route and returned without closing it, nothing persistent changed: a
    ///         route hides used members only in transient storage and writes the tree at `close`. Within the same
    ///         transaction other routes and membership calls are refused (`RouteOpen`); in the next transaction (run
    ///         with --isolate) everything is as before.
    function test_unclosedRouteChangesNothingPersistent() public {
        RuleXShard a = _mk(2, L);
        _mature();
        frouter.join(address(a));
        uint256 key = frouter.leafKey(frouter.posOf(address(a)));
        UnclosingHook u = new UnclosingHook();
        factory.registerHook(address(u));
        assertEq(u.run(frouter), address(a));
        assertEq(frouter.leafKey(frouter.posOf(address(a))), key, "tree unchanged");
        assertEq(frouter.peek(), address(a));
        assertEq(frouter.passOf(address(a)), 0, "no charge");
        RuleXShard b = _mk(2, L);
        _mature();
        try frouter.join(address(b)) {
            emit log("next transaction: route state gone, join succeeded");
        } catch (bytes memory r) {
            assertEq(bytes4(r), FairRouter.RouteOpen.selector);
            emit log("same transaction: route still open (run with --isolate for the next-transaction case)");
        }
    }

    // ------------------------------------------------------------------ recycle
    /// @notice A routed quote's legs are recycled to their recorded funders. Recycles never change a pass; their only
    ///         router effect is to wake a shard that the quote drained (dormant) once its capacity is back.
    function test_recycleSettlesFundersAndWakesDrainedShard() public {
        RuleXShard a = _mk(1, L);
        RuleXShard b = _mk(2, L);
        _mature();
        frouter.join(address(a));
        frouter.join(address(b));
        (uint256 k,) = _sell(0, 12_000e6); // a (9,000) drained, b funds 3,000
        assertFalse(frouter.isActive(address(a)), "a drained: dormant");
        assertTrue(frouter.isActive(address(b)));
        address[] memory sh = _list2(address(a), address(b));
        uint256 pa = frouter.passOf(address(a));
        uint256 pb = frouter.passOf(address(b));
        vm.recordLogs();
        _mustCall(_fairRecycleCall(0, k, sh, _aOutOf(0, k, sh)));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(frouter)) {
                assertEq(logs[i].topics[0], FairRouter.Woken.selector, "only a wake");
            }
        }
        assertTrue(frouter.isActive(address(a)), "a woken by the recycle");
        assertEq(frouter.passOf(address(a)), pa, "a's pass >= V already: unchanged");
        assertEq(frouter.passOf(address(b)), pb);
        (,,, uint256 open,) = a.totals();
        assertEq(open, 0);
        _assertBacked(a);
        _assertBacked(b);
    }

    // ------------------------------------------------------------------ adversarial (preregistration section 6.2)
    /// @notice Sybil: a curator's capital as 1 shard or as 4 shards of a quarter each receives the same routed volume
    ///         within one full capacity, against an honest 1-shard competitor of equal capital, over 60 quotes.
    function test_sybilSplitGainsNothing() public {
        uint256[2] memory vol;
        for (uint256 mode; mode < 2; ++mode) {
            uint256 snap = vm.snapshotState();
            RuleXShard honest = _mk(8, L);
            RuleXShard[] memory syb = new RuleXShard[](mode == 0 ? 1 : 4);
            for (uint256 i; i < syb.length; ++i) {
                syb[i] = _mk(8 / syb.length, L);
            }
            _mature();
            frouter.join(address(honest));
            for (uint256 i; i < syb.length; ++i) {
                frouter.join(address(syb[i]));
            }
            uint256 hv;
            uint256 rng = 7;
            for (uint256 j; j < 60; ++j) {
                rng = uint256(keccak256(abi.encode(rng)));
                (uint256 k, uint256 q) = _sell(0, (1000 + rng % 8000) * 1e6 / 3 * 3);
                (, uint256 qh,,,,) = honest.commitmentOf(address(fhooks[0]), k);
                hv += qh;
                // Recycle every leg at once so that capacity, hence weight, stays constant.
                RuleXShard[] memory all = new RuleXShard[](syb.length + 1);
                all[0] = honest;
                for (uint256 i; i < syb.length; ++i) {
                    all[i + 1] = syb[i];
                }
                address[] memory used = _legsOf(0, k, all);
                _mustCall(_fairRecycleCall(0, k, used, _aOutOf(0, k, used)));
                q;
            }
            vol[mode] = hv;
            vm.revertToState(snap);
        }
        emit log_named_uint("honest volume vs 1 curator shard (USDC)", vol[0] / 1e6);
        emit log_named_uint("honest volume vs 4 sybil shards (USDC)", vol[1] / 1e6);
        // Each design keeps the honest shard within half a full capacity (36,000) of half the volume: see the bound
        // in FairRouter; so the two designs differ by at most 72,000.
        assertApproxEqAbs(vol[0], vol[1], 72_000e6, "within one full capacity (72,000)");
    }

    /// @notice Contention: two hooks routing in the same block share one pass order; neither hook's flow changes the
    ///         other's charges, and the spread bound holds.
    function test_twoHooksSameBlockShareOneOrder() public {
        RuleXShard[] memory s = new RuleXShard[](4);
        address[] memory mem = new address[](4);
        bool[] memory fresh = new bool[](4);
        for (uint256 i; i < 4; ++i) {
            s[i] = _mk(2, L);
            mem[i] = address(s[i]);
            fresh[i] = true;
        }
        _mature();
        for (uint256 i; i < 4; ++i) {
            frouter.join(address(s[i]));
        }
        for (uint256 j; j < 6; ++j) {
            address expect = frouter.peek();
            (uint256 k,) = _sell(j % 2, 2400e6);
            (, uint256 q,,,,) = RuleXShard(expect).commitmentOf(address(fhooks[j % 2]), k);
            assertGt(q, 0, "each hook's quote reached the shared minimum");
            (uint256 mx, uint256 mn) = _spread(mem, fresh);
            assertLe(mx - mn, UNIT, "spread bound");
        }
    }

    /// @notice CE-5 replay (preregistration rule 5b). The curator's shard holds 1/3 of the weight. It reads `peek()`;
    ///         when its shard is not next it waits (new prevrandao, new block: no effect, selection does not use them)
    ///         or burns with minimal swaps (1,000 USDC each), then sends its 20,000 USDC quote. Under RC1 this gave 20/20
    ///         own-shard hits for a 1/3 share. Here the own shard's share of all routed volume during the attack stays
    ///         within its weight share plus one shard capacity / total attack volume.
    function test_CE5_replay_noVolumeAdvantage() public {
        RuleXShard own = _mk(4, L); // 36,000 capacity
        RuleXShard o1 = _mk(4, L);
        RuleXShard o2 = _mk(4, L);
        _mature();
        frouter.join(address(o1));
        frouter.join(address(o2));
        frouter.join(address(own));
        RuleXShard[] memory all = new RuleXShard[](3);
        (all[0], all[1], all[2]) = (own, o1, o2);
        uint256 total;
        uint256 ownVol;
        uint256 ownHits;
        uint256 burns;
        for (uint256 round; round < 20; ++round) {
            // wait: 100 prevrandao values and blocks; selection unchanged
            address before = frouter.peek();
            for (uint256 w; w < 100; ++w) {
                vm.prevrandao(bytes32(w + round * 1000));
                vm.roll(block.number + 1);
                assertEq(frouter.peek(), before, "waiting changes nothing");
            }
            while (frouter.peek() != address(own)) {
                (uint256 kb, uint256 qb) = _sell(0, 1000e6);
                total += qb;
                ++burns;
                (, uint256 qob,,,,) = own.commitmentOf(address(fhooks[0]), kb);
                ownVol += qob;
                address[] memory ub = _legsOf(0, kb, all);
                _mustCall(_fairRecycleCall(0, kb, ub, _aOutOf(0, kb, ub)));
            }
            (uint256 k, uint256 q) = _sell(0, 20_000e6);
            total += q;
            (, uint256 qo,,,,) = own.commitmentOf(address(fhooks[0]), k);
            ownVol += qo;
            if (qo == q) ++ownHits;
            address[] memory u = _legsOf(0, k, all);
            _mustCall(_fairRecycleCall(0, k, u, _aOutOf(0, k, u)));
        }
        emit log_named_uint("attack quotes landing whole in the own shard (of 20)", ownHits);
        emit log_named_uint("burn swaps needed", burns);
        emit log_named_uint("own-shard share of all routed volume, ppm", ownVol * 1e6 / total);
        emit log_named_uint("total routed volume (USDC)", total / 1e6);
        // Rule 5b: share <= 1/3 + one capacity / total.
        assertLe(ownVol * 3, total + 3 * 36_000e6, "no volume advantage beyond one capacity");
    }

    /// @notice T2 residual (preregistration section 4): the smallest counterexample. Two shards of equal weight, a
    ///         submitter holding one "valuable" and one neutral quote of the same size. Selection is public, so it
    ///         sends the neutral quote while the other shard is next and the valuable one when its own shard is next.
    ///         Both shards receive the same volume; the own shard receives the chosen quote with certainty (a random
    ///         hidden draw would give it 1/2). This is composition steering, not volume steering, and it is not
    ///         removed by RC2.
    function test_T2_compositionCounterexample() public {
        RuleXShard other = _mk(2, L);
        RuleXShard own = _mk(2, L);
        _mature();
        frouter.join(address(other));
        frouter.join(address(own));
        assertEq(frouter.peek(), address(other));
        (uint256 kN,) = _sell(0, 3000e6); // neutral quote, while `other` is next
        assertEq(frouter.peek(), address(own));
        (uint256 kV,) = _sell(0, 3000e6); // valuable quote, now `own` is next
        (, uint256 qn,,,,) = other.commitmentOf(address(fhooks[0]), kN);
        (, uint256 qv,,,,) = own.commitmentOf(address(fhooks[0]), kV);
        assertEq(qn, 3000e6);
        assertEq(qv, 3000e6, "the chosen quote reached the own shard");
        assertEq(frouter.passOf(address(own)), frouter.passOf(address(other)), "equal volume");
    }
}

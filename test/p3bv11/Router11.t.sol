// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {P3BV11Base} from "./P3BV11Base.sol";
import {RuleXShard11} from "./RuleXShard11.sol";
import {RoutedShardHook} from "./RoutedShardHook.sol";
import {CapitalRouter} from "./CapitalRouter.sol";

/// @notice Capital router of P3B-V1.1 on a real PoolManager: membership and weights, the capacity-weighted draw, routed
///         sells (draw first, then caller candidates), skips, fragmentation, gas-limit steering, liveness and backing.
///         Hook 0 is R-H (1 draw, then candidates); hook 1 is R-S (4 draws, no candidates needed). Tests named
///         `test_CE_*` record what the router does NOT provide, with the smallest instance found.
contract Router11Test is P3BV11Base {
    RuleXShard11 internal sA;
    RuleXShard11 internal sB;
    RuleXShard11 internal sC;
    address internal curatorC = address(0xC0FFEE);

    function setUp() public {
        _setUpNetwork();
        _addHook(1, true);
        _addHook(4, true);
        sA = _shard(16);
        sB = _shard(16);
        vm.prank(curatorC);
        sC = RuleXShard11(factory.createShard(16, true, 0));
        _addLp(sA, 10_000e6, 0);
        _addLp(sB, 30_000e6, 0);
        _addLp(sC, 20_000e6, 0);
        router.join(address(sA));
        router.join(address(sB));
        router.join(address(sC));
        vm.warp(block.timestamp + 100);
    }

    /// @dev Sets prevrandao so that the next draw returns `s` (searches seeds; the draw is public, see the CE tests).
    function _aim(address s) internal {
        for (uint256 i = 1; i < 10_000; ++i) {
            vm.prevrandao(bytes32(i * 7919));
            if (router.peek() == s) return;
        }
        revert("no seed");
    }

    function _weight(RuleXShard11 s) internal view returns (uint256) {
        return router.weightAt(router.posOf(address(s)));
    }

    function _q(RuleXShard11 s, uint256 hookIdx, uint256 k) internal view returns (uint256 q) {
        (, q,,,,) = s.commitmentOf(address(hookList[hookIdx]), k);
    }

    // ------------------------------------------------------------------ membership and weights
    function test_joinRules() public {
        vm.expectRevert(CapitalRouter.NotShard.selector);
        router.join(address(0xDEAD));
        RuleXShard11 empty = _shard(16);
        vm.expectRevert(CapitalRouter.BelowMinWeight.selector);
        router.join(address(empty));
        vm.expectRevert(CapitalRouter.AlreadyMember.selector);
        router.join(address(sA));
        RuleXShard11 paused = _shard(16);
        _addLp(paused, 10_000e6, 0);
        paused.setPaused(true);
        assertEq(paused.routerWeight(), 0);
        vm.expectRevert(CapitalRouter.BelowMinWeight.selector);
        router.join(address(paused));
        RuleXShard11 masked = RuleXShard11(factory.createShard(16, false, 2));
        _addLp(masked, 10_000e6, 0);
        assertEq(masked.routerWeight(), 0, "a shard that does not accept every hook has no router weight");
    }

    /// Weights are read from the shard only; anyone may sync; a non-member sync is a no-op.
    function test_syncIsTruthfulAndPermissionless() public {
        assertEq(_weight(sA), 9000e6);
        _addLp(sA, 10_000e6, 0);
        assertEq(_weight(sA), 9000e6, "stale until synced");
        vm.prank(address(0x5157));
        router.sync(address(sA));
        assertEq(_weight(sA), 18_000e6);
        assertEq(_weight(sA), sA.capacityHint());
        assertEq(router.sync(address(0xDEAD)), 0);
        assertEq(router.total(), 18_000e6 + 27_000e6 + 18_000e6);
    }

    /// A member below W_min can be evicted by anyone and its position is reused; a member above cannot.
    function test_evictAndReuse() public {
        vm.expectRevert(CapitalRouter.StillEligible.selector);
        router.evict(address(sA));
        address lp = sA.lpOf(1);
        vm.warp(block.timestamp + 86_401);
        vm.prank(lp);
        sA.redeem(950_000); // 500 USDC left: capacity 450 < W_min
        uint256 pos = router.posOf(address(sA));
        vm.prank(address(0x1234));
        router.evict(address(sA));
        assertEq(router.posOf(address(sA)), 0);
        RuleXShard11 sD = _shard(16);
        _addLp(sD, 5000e6, 0);
        assertEq(router.join(address(sD)), pos, "evicted position reused");
        assertEq(router.total(), 4500e6 + 27_000e6 + 18_000e6);
    }

    function test_drawOnlyByRegisteredHooks() public {
        vm.prank(address(0xE0A));
        vm.expectRevert(CapitalRouter.NotHook.selector);
        router.draw();
    }

    /// Draw frequencies follow the weights 9 : 27 : 18 (3,000 draws, varying prevrandao; binomial s.d. below 1 point).
    function test_drawFrequencies() public {
        uint256[3] memory c;
        address h = address(hookList[0]);
        for (uint256 i; i < 3000; ++i) {
            vm.prevrandao(bytes32(i));
            vm.prank(h);
            address s = router.draw();
            if (s == address(sA)) ++c[0];
            else if (s == address(sB)) ++c[1];
            else ++c[2];
        }
        console2.log("draws A, B, C (expected 500, 1500, 1000)", c[0], c[1], c[2]);
        assertApproxEqAbs(c[0], 500, 90);
        assertApproxEqAbs(c[1], 1500, 90);
        assertApproxEqAbs(c[2], 1000, 90);
    }

    // ------------------------------------------------------------------ routed sells
    /// A small quote goes entirely to the drawn shard; ownership stays exact Rule X inside it; its weight is re-synced.
    function test_routedSellUsesTheDrawnShard() public {
        _aim(address(sB));
        _mustCall(_routedCall(0, _none(), 3000e6));
        assertEq(_q(sB, 0, 1), 3000e6);
        assertEq(_q(sA, 0, 1), 0);
        assertEq(_weight(sB), sB.capacityHint(), "weight re-synced in the swap");
        assertEq(sB.partOf(address(hookList[0]), 1, sB.lpOf(1)), 3000e6);
        _assertBacked(sB);
    }

    /// The drawn shard funds what it can; the remainder comes from the caller's candidates in order.
    function test_routedSellFallsBackToCandidates() public {
        _aim(address(sA));
        _mustCall(_routedCall(0, _list2(address(sB), address(sC)), 15_000e6));
        assertEq(_q(sA, 0, 1), 9000e6, "drawn shard: all its capacity");
        assertEq(_q(sB, 0, 1), 6000e6, "first candidate: the remainder");
        assertEq(_q(sC, 0, 1), 0);
        _assertBacked(sA);
        _assertBacked(sB);
    }

    /// A drawn shard that is paused (or no longer accepts the hook) is skipped, re-weighted to 0, and the quote is
    /// served by the candidates.
    function test_pausedOrNonAcceptingDrawnShardIsSkipped() public {
        _aim(address(sC));
        vm.prank(curatorC);
        sC.setPaused(true);
        _mustCall(_routedCall(0, _list1(address(sB)), 3000e6));
        assertEq(_q(sB, 0, 1), 3000e6);
        assertEq(_weight(sC), 0, "paused shard de-weighted");
        vm.prank(curatorC);
        sC.setPaused(false);
        router.sync(address(sC));
        _aim(address(sC));
        vm.prank(curatorC);
        sC.setAcceptance(false, 0);
        _mustCall(_routedCall(0, _list1(address(sA)), 3000e6));
        assertEq(_q(sA, 0, 2), 3000e6);
        assertEq(_weight(sC), 0);
    }

    /// A shard whose capacity fell after its last sync is over-weighted until drawn; the draw funds its real capacity
    /// (here 0) and re-syncs it.
    function test_staleWeightCorrectsWhenDrawn() public {
        address lp = sA.lpOf(1);
        vm.prank(lp);
        sA.request(1_000_000); // locks everything not under the lot floor... the lot is unexpired, so nothing
        vm.warp(block.timestamp + 86_401);
        vm.prank(lp);
        sA.request(1_000_000); // now locks all 10,000 USDC
        assertEq(_weight(sA), 9000e6, "stale");
        assertEq(sA.capacityHint(), 0);
        _aim(address(sA));
        _mustCall(_routedCall(0, _list1(address(sB)), 3000e6));
        assertEq(_q(sB, 0, 1), 3000e6);
        assertEq(_weight(sA), 0, "corrected by the swap");
    }

    /// A quote that 4 legs cannot fund reverts `Fragmented`; every shard and the router are unchanged.
    function test_fragmentedQuoteRevertsAtomically() public {
        bytes32 a = _snap(sA);
        bytes32 b = _snap(sB);
        bytes32 c = _snap(sC);
        uint256 total = router.total();
        uint256 nonceBefore = router.drawNonce();
        (bool ok, bytes memory ret) = _call(_routedCall(0, _list2(address(sB), address(sC)), 60_000e6));
        assertFalse(ok);
        ret;
        assertEq(_snap(sA), a);
        assertEq(_snap(sB), b);
        assertEq(_snap(sC), c);
        assertEq(router.total(), total);
        assertEq(router.drawNonce(), nonceBefore);
    }

    /// Fake candidates revert the swap; duplicates and the drawn shard repeated as a candidate are skipped (no double
    /// funding: each shard funds at most one leg per quote).
    function test_fakeAndDuplicateCandidates() public {
        _aim(address(sA));
        (bool ok,) = _call(_routedCall(0, _list2(address(sB), address(0xDEAD)), 50_000e6));
        assertFalse(ok, "fake shard reached");
        address[] memory c = new address[](3);
        c[0] = address(sA);
        c[1] = address(sB);
        c[2] = address(sB);
        _aim(address(sA));
        _mustCall(_routedCall(0, c, 12_000e6));
        assertEq(_q(sA, 0, 1), 9000e6);
        assertEq(_q(sB, 0, 1), 3000e6);
    }

    /// Gas-limit steering: a caller who limits gas so that a drawn shard's call runs out of gas must not get the swap
    /// served by its candidate instead. Every gas limit from 150k to 1.6M is tried; each attempt either reverts or is
    /// served by the drawn shard.
    function test_outOfGasCannotSkipTheDrawnShard() public {
        _aim(address(sA));
        bytes memory data = _routedCall(0, _list1(address(sC)), 3000e6);
        uint256 served;
        uint256 reverted;
        for (uint256 g = 150_000; g <= 1_600_000; g += 5000) {
            uint256 snap = vm.snapshotState();
            (bool ok,) = address(swapRouter).call{gas: g}(data);
            if (ok) {
                ++served;
                assertEq(_q(sA, 0, 1), 3000e6, "served by the drawn shard");
                assertEq(_q(sC, 0, 1), 0, "never by the candidate");
            } else {
                ++reverted;
            }
            vm.revertToState(snap);
        }
        console2.log("gas limits served by the drawn shard, reverted", served, reverted);
        assertGt(served, 0);
        assertGt(reverted, 0);
    }

    /// Ownership per leg in a routed two-leg quote: after a +10% recycle each leg's original funder gains exactly 10% of
    /// its part; an LP that joins a leg's shard after funding gains nothing from that quote.
    function test_routedLegsSettleToOriginalFunders() public {
        _aim(address(sA));
        _mustCall(_routedCall(0, _list1(address(sB)), 15_000e6));
        address late = _addLp(sB, 30_000e6, 0);
        address fa = sA.lpOf(1);
        address fb = sB.lpOf(1);
        (uint256 a0,,,,,) = sA.lpState(fa);
        (uint256 b0,,,,,) = sB.lpState(fb);
        hookList[0].setPrice(3300e6, 1e18); // +10%
        uint256 aOut = _wFor(15_000e6);
        _mustCall(_recycleCall(0, 1, _list2(address(sA), address(sB)), aOut));
        (uint256 a1,,,,,) = sA.lpState(fa);
        (uint256 b1,,,,,) = sB.lpState(fb);
        (uint256 l1,,,,,) = sB.lpState(late);
        assertEq(a1 - a0, 9000e6 + 900e6, "leg A funder: part plus 10%");
        assertEq(b1 - b0, 6000e6 + 600e6, "leg B funder: part plus 10%");
        assertEq(l1, 30_000e6, "late joiner unchanged");
        assertEq(_weight(sA), sA.capacityHint(), "recycle re-synced the weights");
        _assertBacked(sA);
        _assertBacked(sB);
    }

    // ------------------------------------------------------------------ liveness
    struct Ld {
        uint256 trials;
        uint256 rhOk;
        uint256 rsOk;
        uint256 rsRefusedIdle;
    }

    /// R-H liveness: in random states with stale weights, paused shards and varying draws, every quote that the 3
    /// largest fundable shards can fund is executed when an honest discovery service names them. R-S (4 draws, no
    /// candidates) is run on the same states for comparison; its refusals despite enough idle capacity are counted.
    function test_livenessHybridRandomized() public {
        RuleXShard11[] memory sh = new RuleXShard11[](7);
        sh[0] = sA;
        sh[1] = sB;
        sh[2] = sC;
        for (uint256 i = 3; i < 7; ++i) {
            sh[i] = _shard(16);
            for (uint256 j; j < 1 + i % 3; ++j) {
                _addLp(sh[i], (2000 + 3000 * j) * 1e6, 0);
            }
            router.join(address(sh[i]));
        }
        vm.warp(block.timestamp + 100);
        uint256 rng = 42;
        Ld memory d;
        for (uint256 t; t < 120; ++t) {
            rng = uint256(keccak256(abi.encode(rng)));
            // perturb: unsynced deposits, unsynced queued exits, a pause, time
            RuleXShard11 p = sh[rng % 7];
            if ((rng >> 8) % 3 == 0) _addLp(p, (1000 + (rng >> 16) % 9000) * 1e6, 0);
            if ((rng >> 24) % 5 == 0 && p.lpOf(1) != address(0)) {
                vm.prank(p.lpOf(1));
                try p.request((rng >> 32) % 1_000_000) {} catch {}
            }
            vm.warp(block.timestamp + 13 + (rng >> 40) % 90_000);
            uint256 pausedIdx = (rng >> 56) % 9; // 7, 8: nobody paused
            if (pausedIdx < 7) _pause(sh[pausedIdx], true);
            // honest discovery: the 3 largest fundable, unpaused shards
            (address[] memory top, uint256 reach, uint256 idle) = _top3(sh);
            if (reach == 0) continue;
            uint256 q = 3 * (1 + (rng >> 64) % (reach / 3));
            vm.prevrandao(bytes32(rng >> 72));
            uint256 snap = vm.snapshotState();
            (bool okH,) = _call(_routedCall(0, top, q));
            vm.revertToState(snap);
            (bool okS,) = _call(_routedCall(1, _none(), q));
            vm.revertToState(snap);
            ++d.trials;
            if (okH) ++d.rhOk;
            if (okS) ++d.rsOk;
            else if (idle >= q) ++d.rsRefusedIdle;
            assertTrue(okH, "R-H refused a quote 3 known shards can fund");
            if (pausedIdx < 7) _pause(sh[pausedIdx], false);
        }
        console2.log("trials, R-H served, R-S served", d.trials, d.rhOk, d.rsOk);
        console2.log("R-S refusals while total idle capacity >= q", d.rsRefusedIdle);
        assertGt(d.trials, 80);
    }

    function _pause(RuleXShard11 s, bool p) internal {
        vm.prank(s.curator());
        s.setPaused(p);
    }

    function _top3(RuleXShard11[] memory sh) internal view returns (address[] memory top, uint256 reach, uint256 idle) {
        uint256 n = sh.length;
        uint256[] memory f = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            f[i] = sh[i].paused() ? 0 : sh[i].fundable();
            idle += f[i];
        }
        top = new address[](3);
        for (uint256 j; j < 3; ++j) {
            uint256 best = type(uint256).max;
            for (uint256 i; i < n; ++i) {
                if (f[i] != 0 && (best == type(uint256).max || f[i] > f[best])) best = i;
            }
            if (best == type(uint256).max) {
                assembly ("memory-safe") {
                    mstore(top, j)
                }
                break;
            }
            top[j] = address(sh[best]);
            reach += f[best];
            f[best] = 0;
        }
    }

    // ------------------------------------------------------------------ counterexamples
    /// CE-5: the draw is public. A curator that also submits order flow reads `peek()` and, when the next draw is not
    /// its own shard, either waits for another block or burns the draw with a minimal quote. Every one of its 20 quotes
    /// then lands in its own shard, although that shard holds 18,000 / 54,000 of the weight. The burn quotes are real
    /// swaps served by the drawn shards.
    function test_CE_grindingSteersTheDrawnLeg() public {
        uint256 own;
        uint256 burns;
        uint256 burnGas;
        for (uint256 i; i < 20; ++i) {
            vm.prevrandao(bytes32(uint256(keccak256(abi.encode("block", i)))));
            while (router.peek() != address(sC)) {
                uint256 g0 = gasleft();
                _mustCall(_routedCall(0, _list1(address(sB)), 3e6)); // a 3 USDC quote advances the draw
                burnGas += g0 - gasleft();
                ++burns;
            }
            uint256 k = hookList[0].nonce() + 1;
            _mustCall(_routedCall(0, _none(), 300e6));
            if (_q(sC, 0, k) == 300e6) ++own;
        }
        console2.log("own-shard quotes of 20, burn quotes, burn gas (not isolated)", own, burns, burnGas);
        assertEq(own, 20, "every steered quote reached the curator's shard");
    }

    /// CE-6: for a quote larger than the drawn shard's capacity, the caller chooses where the remainder goes. Only the
    /// drawn part (event field drawnQ) is contract-selected.
    function test_CE_callerChoosesTheRemainder() public {
        _aim(address(sA));
        vm.recordLogs();
        _mustCall(_routedCall(0, _list1(address(sC)), 24_999e6));
        assertEq(_q(sA, 0, 1), 9000e6, "drawn part");
        assertEq(_q(sC, 0, 1), 15_999e6, "caller-chosen remainder: 64% of the quote");
    }

    // ------------------------------------------------------------------ randomized backing
    struct Open {
        uint256 hook;
        uint256 k;
        uint256 aOut;
    }

    Open[] internal opens;

    /// 10 sequences of 100 operations over 2 routed hooks and 5 shards: routed sells (random sizes, random candidate
    /// lists with fakes and duplicates), recycles, deposits, exits, queued exits and completions, pauses, syncs,
    /// evictions and time jumps. After every operation every shard is backed and the router's total equals the sum
    /// of member weights; every failed swap leaves every shard unchanged.
    function test_randomizedRoutedBacking() public {
        uint256 sells;
        uint256 refused;
        for (uint256 seq; seq < 10; ++seq) {
            setUp();
            delete opens;
            RuleXShard11[] memory sh = new RuleXShard11[](5);
            sh[0] = sA;
            sh[1] = sB;
            sh[2] = sC;
            sh[3] = _shard(16);
            sh[4] = _shard(16);
            _addLp(sh[3], 4000e6, 0);
            _addLp(sh[4], 7000e6, 0);
            router.join(address(sh[3]));
            router.join(address(sh[4]));
            uint256 rng = uint256(keccak256(abi.encode("routed", seq)));
            for (uint256 step; step < 100; ++step) {
                rng = uint256(keccak256(abi.encode(rng)));
                uint256 r = rng % 100;
                vm.prevrandao(bytes32(rng >> 128));
                if (r < 40) {
                    (bool ok, bool attempted) = _randomSell(sh, rng);
                    if (attempted) ok ? ++sells : ++refused;
                } else if (r < 60) {
                    _recycleOne(sh, rng);
                } else if (r < 70) {
                    _addLp(sh[(rng >> 8) % 5], (1000 + (rng >> 16) % 20_000) * 1e6, 0);
                } else if (r < 78) {
                    RuleXShard11 s = sh[(rng >> 8) % 5];
                    address lp = s.lpOf(1 + (rng >> 16) % 3);
                    if (lp != address(0)) {
                        vm.prank(lp);
                        if ((rng >> 24) % 2 == 0) s.redeem((rng >> 32) % 1_000_001);
                        else s.request((rng >> 32) % 1_000_001);
                    }
                } else if (r < 82) {
                    for (uint256 rid = 1; rid < 20; ++rid) {
                        try sh[(rng >> 8) % 5].complete(rid) {} catch {}
                    }
                } else if (r < 86) {
                    RuleXShard11 s = sh[(rng >> 8) % 5];
                    _pause(s, !s.paused());
                } else if (r < 92) {
                    router.sync(address(sh[(rng >> 8) % 5]));
                } else if (r < 94) {
                    try router.evict(address(sh[(rng >> 8) % 5])) {} catch {}
                } else {
                    vm.warp(block.timestamp + 1 + (rng >> 8) % 7200);
                }
                for (uint256 i; i < 5; ++i) {
                    _assertBacked(sh[i]);
                }
                _assertRouterConsistent(sh);
            }
        }
        console2.log("routed sells served, refused", sells, refused);
        assertGt(sells, 100);
        assertGt(refused, 0);
    }

    function _randomSell(RuleXShard11[] memory sh, uint256 rng) internal returns (bool ok, bool attempted) {
        uint256 hook = (rng >> 8) % 2;
        uint256 nc = (rng >> 12) % 5;
        address[] memory c = new address[](nc);
        for (uint256 i; i < nc; ++i) {
            uint256 pick = (rng >> (16 + 4 * i)) % 6;
            c[i] = pick == 5 ? address(0xDEAD) : address(sh[pick]);
        }
        uint256 q = 3 * (1 + (rng >> 40) % 12_000_000_000);
        bytes32[5] memory before;
        for (uint256 i; i < 5; ++i) {
            before[i] = _snap(sh[i]);
        }
        uint256 k = hookList[hook].nonce() + 1;
        (ok,) = _call(_routedCall(hook, c, q));
        attempted = true;
        if (!ok) {
            for (uint256 i; i < 5; ++i) {
                assertEq(_snap(sh[i]), before[i], "a failed swap changed a shard");
            }
            return (ok, attempted);
        }
        uint256 sumQ;
        uint256 legs;
        for (uint256 i; i < 5; ++i) {
            (uint8 st, uint256 qi,,,,) = sh[i].commitmentOf(address(hookList[hook]), k);
            if (st == 2) {
                sumQ += qi;
                ++legs;
            }
        }
        assertEq(sumQ, q, "legs sum to the quote");
        assertLe(legs, 4);
        opens.push(Open(hook, k, _wFor(q)));
    }

    function _recycleOne(RuleXShard11[] memory sh, uint256 rng) internal {
        if (opens.length == 0) return;
        uint256 j = (rng >> 8) % opens.length;
        Open memory o = opens[j];
        address[] memory legs = new address[](4);
        uint256 n;
        uint256 aOut;
        for (uint256 i; i < 5; ++i) {
            (uint8 st,,, uint256 p1,,) = sh[i].commitmentOf(address(hookList[o.hook]), o.k);
            if (st == 2) {
                legs[n++] = address(sh[i]);
                aOut += p1;
            }
        }
        opens[j] = opens[opens.length - 1];
        opens.pop();
        if (n == 0) return;
        assembly ("memory-safe") {
            mstore(legs, n)
        }
        (bool ok,) = _call(_recycleCall(o.hook, o.k, legs, aOut));
        if (!ok) {
            // a leg's shard no longer accepts the hook, or the deadline passed: recover in kind instead
            vm.warp(block.timestamp + 601);
            for (uint256 i; i < n; ++i) {
                RuleXShard11(legs[i]).recover(address(hookList[o.hook]), o.k);
            }
        }
    }

    function _assertRouterConsistent(RuleXShard11[] memory sh) internal view {
        uint256 sum;
        for (uint256 i; i < sh.length; ++i) {
            uint256 pos = router.posOf(address(sh[i]));
            if (pos != 0) sum += router.weightAt(pos);
        }
        assertEq(router.total(), sum, "router total = sum of member weights");
    }
}

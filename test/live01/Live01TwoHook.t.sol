// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Live01Base} from "./Live01Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {ImpactShardHook} from "../../src/rc2/ImpactShardHook.sol";

/// @notice Two independently implemented hooks on two real v4 pools fund quotes from ONE accepted Rule-X shard chosen
///         by `FairRouter`. After every action the test re-derives each funder's part from the accounts' public state
///         (exact Rule X) and checks the shard's physical claims against its accounted backing.
contract Live01TwoHookTest is Live01Base {
    using StateLibrary for IPoolManager;

    RuleXShard internal S;
    address[] internal lps;

    function setUp() public {
        _setUpLive();
        S = _shard(8);
        // Capital 10k / 20k / 30k USDC: capacities 9k / 18k / 27k, so parts split 1 : 2 : 3 exactly.
        for (uint256 i; i < 3; ++i) {
            address lp = _newLp();
            lps.push(lp);
            _lpDeposit(S, lp, (i + 1) * 10_000e6, 0);
        }
        vm.warp(block.timestamp + 13); // past the 12 s activation delay
        _setFeeds(3000e8);
        frouter.join(address(S));
    }

    // ------------------------------------------------------------------ identity
    /// @notice The two hooks are different programs on different pools of the same pair and the same PoolManager,
    ///         and are distinct registered hooks of one factory.
    function test_hooksAreDistinctImplementationsOnDistinctPools() public view {
        assertTrue(address(hookA).codehash != address(hookB).codehash, "same runtime");
        assertTrue(PoolId.unwrap(keyA.toId()) != PoolId.unwrap(keyB.toId()), "same pool");
        assertEq(address(keyA.hooks), address(hookA));
        assertEq(address(keyB.hooks), address(hookB));
        assertEq(address(hookA.manager()), address(manager));
        assertEq(address(hookB.manager()), address(manager));
        assertEq(factory.hookIdOf(address(hookA)), 1);
        assertEq(factory.hookIdOf(address(hookB)), 2);
        (uint160 pA,,,) = _slot0(keyA);
        (uint160 pB,,,) = _slot0(keyB);
        assertGt(pA, 0, "pool A not initialized");
        assertGt(pB, 0, "pool B not initialized");
    }

    // ------------------------------------------------------------------ the core claim
    /// @notice A then B sell from the same shard. Each quote's parts equal exact Rule X recomputed independently from
    ///         the accounts before the quote; the two hooks' quote ids are both 1 and do not collide; each LP's
    ///         committed USDC is the sum of its parts in both quotes; physical claims cover backing after each step.
    function test_bothHooksFundFromTheSameShard_exactAttribution() public {
        // Hook A: exact input W, about 5,400 USDC.
        (uint256 aIn,) = _aInFor(0, 5400e6);
        uint256 qA = hookA.sellQuote(aIn);
        uint256[] memory xA = _expectedParts(S, lps, qA);
        _mustCall(_fairSellCall(0, aIn));
        assertEq(hookA.nonce(), 1);
        _assertQuote(address(hookA), 1, qA, xA);
        _assertBacked(S);

        // Hook B: exact output 3,600 USDC.
        uint256 qB = 3600e6;
        uint256[] memory xB = _expectedParts(S, lps, qB);
        uint256 wBefore = tW.balanceOf(address(this));
        uint256 uBefore = tU.balanceOf(address(this));
        uint256 aB = hookB.sellQuote(qB);
        _mustCall(_sellBCall(qB, aB, block.timestamp));
        assertEq(hookB.nonce(), 1, "B's quote id is its own");
        assertEq(tU.balanceOf(address(this)) - uBefore, qB, "trader got exactly q");
        assertEq(wBefore - tW.balanceOf(address(this)), aB, "trader paid the quoted W");
        _assertQuote(address(hookB), 1, qB, xB);
        _assertBacked(S);

        // Combined: each LP's committed USDC is exactly its parts in the two quotes.
        for (uint256 i; i < 3; ++i) {
            (,,,, uint256 e,) = S.lpState(lps[i]);
            assertEq(e, xA[i] + xB[i], "E = parts in A's and B's quotes");
        }
        _assertExposureBound(S, lps);
        (, uint256[2] memory pools,, uint256 open,) = S.totals();
        assertEq(open, 2, "two open quotes, one per hook");
        assertEq(pools[1], _aOutOfHook(address(hookA), 1, _list1(address(S))) + aB, "W held = both fills");
    }

    /// @notice Quote ids are per hook: both hooks' first quotes are k = 1 in the same shard, stored under different
    ///         keys, and each hook can recycle only its own.
    function test_quoteIdsDoNotCollideAcrossHooks() public {
        (uint256 aIn,) = _aInFor(0, 3000e6);
        _mustCall(_fairSellCall(0, aIn));
        uint256 aB = hookB.sellQuote(1200e6);
        _mustCall(_sellBCall(1200e6, aB, block.timestamp));
        (uint8 sa, uint256 qa,,,,) = S.commitmentOf(address(hookA), 1);
        (uint8 sb, uint256 qb,,,,) = S.commitmentOf(address(hookB), 1);
        assertEq(sa, 2);
        assertEq(sb, 2);
        assertTrue(qa != qb);
        // Hook B recycling "its" quote 1 touches only B's commitment.
        address[] memory sh = _list1(address(S));
        uint256 aOut = _aOutOfHook(address(hookB), 1, sh);
        _mustCall(_recycleBCall(1, sh, aOut, type(uint256).max, block.timestamp));
        (sa,,,,,) = S.commitmentOf(address(hookA), 1);
        (sb,,,,,) = S.commitmentOf(address(hookB), 1);
        assertEq(sa, 2, "A's quote untouched");
        assertEq(sb, 0, "B's quote settled");
    }

    // ------------------------------------------------------------------ contention and physical capacity
    /// @notice The hooks compete for one capacity: A takes most of it, B's larger quote cannot be funded and reverts
    ///         `Fragmented` with nothing changed, and B's quote of exactly the rest succeeds. No quote ever exceeds the
    ///         active capacity, and the shard's claims cover backing throughout.
    function test_crossHookContentionCannotExceedCapacity() public {
        uint256 cap = S.fundable();
        assertEq(cap, 54_000e6);
        (uint256 aIn,) = _aInFor(0, 40_000e6);
        _mustCall(_fairSellCall(0, aIn));
        uint256 left = S.fundable();
        assertGt(left, 0);
        bytes32 before = _snap(S, _noSleeve());
        uint256 passBefore = frouter.passOf(address(S));
        (bool ok, bytes memory ret) = _call(_sellBCall(left + 1, type(uint256).max, block.timestamp));
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.Fragmented.selector), "Fragmented");
        assertEq(_snap(S, _noSleeve()), before, "a failed quote leaves the shard unchanged");
        assertEq(frouter.passOf(address(S)), passBefore, "and the router unchanged");
        assertEq(hookB.nonce(), 0);
        // Exactly the rest succeeds if B's edge allows it; else the largest quote B accepts.
        uint256 q = left < 47_500e6 ? left : 47_500e6;
        _mustCall(_sellBCall(q, type(uint256).max, block.timestamp));
        assertEq(S.fundable(), left - q);
        _assertBacked(S);
        _assertExposureBound(S, lps);
    }

    /// @notice Fuzzed interleaving of the two hooks' sells and recycles on one shard: after every step the claims
    ///         cover backing, every LP stays within its exposure bound, and the sum of all LPs' committed USDC equals
    ///         the open quotes' funded USDC.
    function testFuzz_interleavedTwoHooksConserve(uint256 seed) public {
        uint256 openA;
        uint256 openB;
        uint256[16] memory qs;
        bool[16] memory byA;
        uint256 n;
        for (uint256 step; step < 10; ++step) {
            seed = uint256(keccak256(abi.encode(seed, step)));
            uint256 avail = S.fundable();
            // The router only routes to active members with weight >= minWeight (dormant otherwise, until poked).
            if (seed % 3 != 0 && frouter.isActive(address(S)) && avail >= MIN_WEIGHT && n < 16) {
                uint256 q = 1e6 + (seed >> 8) % ((avail < 40_000e6 ? avail : 40_000e6) - 1e6 + 1); // 1 USDC <= q <= avail
                if (seed % 2 == 0) {
                    (uint256 aIn, uint256 qq) = _aInFor(0, q);
                    if (qq == 0) continue;
                    _mustCall(_fairSellCall(0, aIn));
                    qs[n] = qq;
                    byA[n++] = true;
                    ++openA;
                } else {
                    _mustCall(_sellBCall(q, type(uint256).max, block.timestamp));
                    qs[n] = q;
                    byA[n++] = false;
                    ++openB;
                }
            } else if (openA + openB > 0) {
                // Recycle the oldest open quote of one hook.
                bool useA = openA > 0 && (openB == 0 || seed % 2 == 0);
                uint256 k = useA ? hookA.nonce() - openA + 1 : hookB.nonce() - openB + 1;
                address h = useA ? address(hookA) : address(hookB);
                address[] memory sh = _list1(address(S));
                uint256 aOut = _aOutOfHook(h, k, sh);
                if (useA) {
                    _mustCall(_fairRecycleCall(0, k, sh, aOut));
                    --openA;
                } else {
                    _mustCall(_recycleBCall(k, sh, aOut, type(uint256).max, block.timestamp));
                    --openB;
                }
            }
            _assertBacked(S);
            _assertExposureBound(S, lps);
            uint256 sumE;
            for (uint256 i; i < 3; ++i) {
                (,,,, uint256 e,) = S.lpState(lps[i]);
                sumE += e;
            }
            uint256 openQ;
            for (uint256 k = hookA.nonce() - openA + 1; k <= hookA.nonce(); ++k) {
                (, uint256 q,,,,) = S.commitmentOf(address(hookA), k);
                openQ += q;
            }
            for (uint256 k = hookB.nonce() - openB + 1; k <= hookB.nonce(); ++k) {
                (, uint256 q,,,,) = S.commitmentOf(address(hookB), k);
                openQ += q;
            }
            assertEq(sumE, openQ, "committed USDC = open quotes' USDC");
        }
    }

    // ------------------------------------------------------------------ settlement and recovery
    /// @notice Both hooks' quotes are recycled: each funder receives the buy-back USDC in proportion to its part
    ///         (largest remainder, so the per-funder error is below one raw unit) and its commitment returns to zero.
    function test_recycleBothHooksSettlesToOriginalFunders() public {
        (uint256 aIn,) = _aInFor(0, 6000e6);
        _mustCall(_fairSellCall(0, aIn));
        _mustCall(_sellBCall(3000e6, type(uint256).max, block.timestamp));
        uint256[3] memory f0;
        uint256[3] memory p;
        for (uint256 i; i < 3; ++i) {
            (f0[i],,,,,) = S.lpState(lps[i]);
            p[i] = S.partOf(address(hookA), 1, lps[i]) + S.partOf(address(hookB), 1, lps[i]);
        }
        address[] memory sh = _list1(address(S));
        uint256 bal = tU.balanceOf(address(this));
        _mustCall(_fairRecycleCall(0, 1, sh, _aOutOfHook(address(hookA), 1, sh)));
        _mustCall(_recycleBCall(1, sh, _aOutOfHook(address(hookB), 1, sh), type(uint256).max, block.timestamp));
        uint256 paid = bal - tU.balanceOf(address(this));
        uint256 gained;
        uint256 qTot = p[0] + p[1] + p[2];
        for (uint256 i; i < 3; ++i) {
            (uint256 f,,,, uint256 e,) = S.lpState(lps[i]);
            assertEq(e, 0, "commitment released");
            // f0 was read after both sells (parts already committed); a recycle credits only the proceeds.
            uint256 got = f - f0[i];
            gained += got;
            // Each funder's proceeds are its pro-rata share of the buy-back within 2 raw units (one per quote).
            uint256 fair = paid * p[i] / qTot;
            assertApproxEqAbs(got, fair, 2, "pro-rata proceeds");
        }
        assertEq(gained, paid, "every buy-back unit went to a funder");
        _assertBacked(S);
    }

    /// @notice After the TTL anyone recovers a filled quote of either hook in kind: funders receive the W that was paid
    ///         for their USDC, in proportion to their parts.
    function test_recoverAfterTtlInKind_eitherHook() public {
        uint256 aB = hookB.sellQuote(6000e6);
        _mustCall(_sellBCall(6000e6, aB, block.timestamp));
        vm.expectRevert(RuleXShard.Deadline.selector);
        S.recover(address(hookB), 1);
        vm.warp(block.timestamp + hookB.TTL() + 1);
        vm.prank(address(0xBEEF));
        S.recover(address(hookB), 1);
        uint256 w;
        for (uint256 i; i < 3; ++i) {
            (, uint256 f1,,, uint256 e,) = S.lpState(lps[i]);
            assertEq(e, 0);
            w += f1;
            assertApproxEqAbs(f1, aB * (i + 1) / 6, 1, "W in kind pro rata");
        }
        assertEq(w, aB, "all W returned to funders");
        _assertBacked(S);
    }

    // ------------------------------------------------------------------ withdrawal liveness and tenure
    /// @notice LP withdrawal under the 86,400 s lot rule: before the lot expires an instant exit pays nothing; after
    ///         it, the LP exits fully (including recycle proceeds) and turns the claims back into tokens through the
    ///         gateway. A queued exit matures after 3,600 s.
    function test_withdrawAfterTenure_claimsToTokens() public {
        _mustCall(_sellBCall(3000e6, type(uint256).max, block.timestamp));
        address[] memory sh = _list1(address(S));
        _mustCall(_recycleBCall(1, sh, _aOutOfHook(address(hookB), 1, sh), type(uint256).max, block.timestamp));
        address lp = lps[0];
        // Before the lot expires an exit is limited by value to what lies above the unexpired-lot floor: the
        // recycle profit can leave, the deposited principal cannot.
        (uint256 g0,,,,,) = S.lpState(lp);
        vm.prank(lp);
        (uint256 p0, uint256 p1) = S.redeem(1e6);
        assertEq(p1, 0);
        assertEq(p0, g0 - 10_000e6, "only the value above the 10,000 USDC lot floor");
        (uint256 rest,,,,,) = S.lpState(lp);
        assertGe(rest * 1e18, S.lotFloor(lp), "remaining value covers the lot floor");
        vm.prank(lp);
        (p0,) = S.redeem(1e6);
        assertEq(p0, 0, "nothing more before the lot expires");
        vm.warp(block.timestamp + 86_400);
        (uint256 f0,,,,,) = S.lpState(lp);
        assertEq(f0, 10_000e6, "principal left after the early profit exit");
        vm.prank(lp);
        (p0, p1) = S.redeem(1e6);
        assertEq(p0, f0, "full exit");
        p0 = manager.balanceOf(lp, idU);
        assertEq(p0, 10_000e6 + (g0 - 10_000e6), "early profit plus principal");
        uint256 t0 = tU.balanceOf(lp);
        vm.startPrank(lp);
        manager.approve(address(gateway), idU, p0);
        gateway.redeemClaims(cU, p0, lp);
        vm.stopPrank();
        assertEq(tU.balanceOf(lp) - t0, p0, "claims redeemed 1:1 for tokens");
        assertEq(manager.balanceOf(lp, idU), 0);
        _assertBacked(S);
        // Queued exit of another LP: locks now, pays at maturity.
        vm.prank(lps[1]);
        (uint256 rid, uint256 r0,) = S.request(500_000);
        assertGt(r0, 0);
        vm.expectRevert();
        S.complete(rid);
        vm.warp(block.timestamp + 3600);
        S.complete(rid);
        assertEq(manager.balanceOf(lps[1], idU), r0);
    }

    // ------------------------------------------------------------------ helpers
    function _assertQuote(address hook, uint256 k, uint256 q, uint256[] memory x) internal view {
        (uint8 st, uint256 cq,,, uint256 funders,) = S.commitmentOf(hook, k);
        assertEq(st, 2, "filled");
        assertEq(cq, q, "funded q");
        uint256 sum;
        uint256 nf;
        for (uint256 i; i < lps.length; ++i) {
            uint256 part = S.partOf(hook, k, lps[i]);
            assertEq(part, x[i], "part = exact Rule X re-derivation");
            sum += part;
            if (part != 0) ++nf;
        }
        assertEq(sum, q, "parts sum to q");
        assertEq(funders, nf, "funders = LPs with a part");
    }

    function _noSleeve() internal pure returns (LendingSleeve) {
        return LendingSleeve(address(0));
    }

    function _slot0(PoolKey memory k) internal view returns (uint160, int24, uint24, uint24) {
        return manager.getSlot0(k.toId());
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {P3BV1Base} from "./P3BV1Base.sol";
import {RuleXShard} from "./RuleXShard.sol";
import {RuleXLedger} from "./RuleXLedger.sol";
import {ShardHook} from "./ShardHook.sol";

/// @notice P3B-V1 adversarial tests (brief section 7 and the scalability addendum). Each test states whether the
///         property it shows is contract-enforced or depends on router behaviour. Tests named `test_CE_*` record a
///         counterexample: a property the design does NOT provide, with the smallest instance found.
contract ShardAdversarialTest is P3BV1Base {
    ShardHook internal hA;
    ShardHook internal hB;
    RuleXShard internal s1;
    RuleXShard internal s2;
    RuleXShard internal s3;
    address[] internal lps1;

    function setUp() public {
        _setUpNetwork();
        (hA,) = _addHook();
        (hB,) = _addHook();
        s1 = _shard(16);
        s2 = _shard(16);
        s3 = _shard(16);
        lps1.push(_addLp(s1, 10_000e6, 0));
        lps1.push(_addLp(s1, 30_000e6, 0));
        _addLp(s2, 20_000e6, 0);
        _addLp(s3, 20_000e6, 0);
        vm.warp(block.timestamp + 100);
    }

    function _legs(address x, uint256 qx, address y, uint256 qy) internal pure returns (ShardHook.Leg[] memory l) {
        l = new ShardHook.Leg[](2);
        l[0] = ShardHook.Leg(x, qx);
        l[1] = ShardHook.Leg(y, qy);
    }

    function _trySell(uint256 hookIdx, ShardHook.Leg[] memory legs, uint256 q) internal returns (bool ok) {
        (ok,) = address(swapRouter).call(_swapCall(hookIdx, true, -int256(_wFor(q)), _sellData(legs)));
    }

    function _snap(RuleXShard s) internal view returns (bytes32) {
        (uint256[2] memory b, uint256[2] memory p, uint256[2] memory o, uint256 open, uint256 n) = s.totals();
        return
            keccak256(
                abi.encode(b, p, o, open, n, manager.balanceOf(address(s), idU), manager.balanceOf(address(s), idW))
            );
    }

    // 1, 2, 17: independent hooks compete for one shard's capacity; the last units go to exactly one of them.
    function test_twoHooksCompeteForTheLastUnits() public {
        uint256 cap = s1.fundable(); // 36,000e6 (90% of 40,000e6)
        assertEq(cap, 36_000e6);
        assertTrue(_trySell(0, _legs1(address(s1), cap - 3), cap - 3), "hook A takes all but 3 units");
        assertFalse(_trySell(1, _legs1(address(s1), 6), 6), "hook B cannot take more than remains");
        assertTrue(_trySell(1, _legs1(address(s1), 3), 3), "hook B takes the last 3");
        assertEq(s1.fundable(), 0);
        assertFalse(_trySell(0, _legs1(address(s1), 3), 3), "nothing left for anyone");
        _assertBacked(s1);
        // overlapping selections: A on (s2, s3), then B on (s3, s2) for more than s3 has left
        assertTrue(_trySell(0, _legs(address(s2), 9000e6, address(s3), 9000e6), 18_000e6));
        // s3 now has exactly 9,000e6 left: 0.9 x 11,000e6 unlocked - 0.1 x 9,000e6 committed
        assertEq(s3.fundable(), 9000e6);
        assertFalse(_trySell(1, _legs(address(s3), 9003e6, address(s2), 3e6), 9006e6), "beyond s3's remainder");
        assertTrue(_trySell(1, _legs(address(s3), 9000e6, address(s2), 3e6), 9003e6), "exactly the remainder");
        assertEq(s3.fundable(), 0);
        _assertBacked(s2);
        _assertBacked(s3);
    }

    // 15: one infeasible leg reverts the whole swap; every shard is unchanged.
    function test_failedLegRevertsEveryShard() public {
        bytes32 a = _snap(s1);
        bytes32 b = _snap(s2);
        assertFalse(_trySell(0, _legs(address(s1), 3000e6, address(s2), 30_000e6), 33_000e6));
        assertEq(_snap(s1), a, "shard 1 unchanged");
        assertEq(_snap(s2), b, "shard 2 unchanged");
    }

    // 11, 14: empty, paused, non-accepting, and fake shards are refused.
    function test_emptyPausedNonAcceptingAndFakeShards() public {
        RuleXShard empty = _shard(8);
        assertFalse(_trySell(0, _legs1(address(empty), 3e6), 3e6), "empty shard");
        vm.prank(s1.curator());
        s1.setPaused(true);
        assertFalse(_trySell(0, _legs1(address(s1), 3e6), 3e6), "paused shard");
        // a shard that accepts only hook B
        vm.prank(address(0xC0));
        RuleXShard onlyB = RuleXShard(factory.createShard(8, false, 1 << 2));
        _addLp(onlyB, 10_000e6, 0);
        vm.warp(block.timestamp + 20);
        assertFalse(_trySell(0, _legs1(address(onlyB), 3e6), 3e6), "hook A not accepted");
        assertTrue(_trySell(1, _legs1(address(onlyB), 3e6), 3e6), "hook B accepted");
        // a contract that is not a factory clone
        FakeShard fake = new FakeShard();
        assertFalse(_trySell(0, _legs1(address(fake), 3e6), 3e6), "fake shard");
        assertEq(fake.called(), 0, "fake never called");
    }

    // 16: duplicates, direct calls by non-hooks, and a registered hook that does not pay in first.
    function test_duplicateAndUnpaidFundingRejected() public {
        assertFalse(_trySell(0, _legs(address(s1), 3e6, address(s1), 3e6), 6e6), "same shard twice");
        vm.expectRevert(RuleXShard.HookNotAccepted.selector);
        s1.fundFill(1, 3e6, 1e15, block.timestamp + 60);
        // register an EOA as a hook: it still cannot take USDC without paying the counter asset in first
        address rogue = address(0xBAD);
        factory.registerHook(rogue);
        vm.prank(rogue);
        vm.expectRevert(RuleXShard.Unbacked.selector);
        s1.fundFill(1, 3e6, 1e15, block.timestamp + 60);
        // and a quote key cannot be funded twice
        vm.prank(rogue);
        s1.reserve(7, 3e6, block.timestamp + 60);
        vm.prank(rogue);
        vm.expectRevert(RuleXLedger.BadState.selector);
        s1.reserve(7, 3e6, block.timestamp + 60);
    }

    // 7: one leg of a multi-shard recycle fails (curator revokes the hook): the recycle reverts entirely; recovery
    //    in kind after the deadline still settles both legs.
    function test_multiShardSettlementFailureAndRecovery() public {
        assertTrue(_trySell(0, _legs(address(s1), 3000e6, address(s2), 3000e6), 6000e6));
        vm.prank(s2.curator());
        s2.setAcceptance(false, 0);
        address[] memory both = new address[](2);
        both[0] = address(s1);
        both[1] = address(s2);
        bytes32 a = _snap(s1);
        (bool ok,) = address(swapRouter)
            .call(_swapCall(0, false, int256(_wFor(6000e6)), abi.encode(uint256(1), uint256(1), both)));
        assertFalse(ok, "recycle with a failing leg reverts");
        assertEq(_snap(s1), a, "the working leg did not settle alone");
        vm.warp(block.timestamp + 601);
        s1.recover(address(hA), 1);
        s2.recover(address(hA), 1);
        _assertBacked(s1);
        _assertBacked(s2);
        (,, uint256 p0, uint256 p1, uint256 n,) = s2.commitmentOf(address(hA), 1);
        assertEq(p0 + p1 + n, 0);
    }

    // 8: release and recovery cannot be repeated or combined.
    function test_releaseAndRecoveryOnce() public {
        assertTrue(_trySell(0, _legs1(address(s1), 3000e6), 3000e6));
        address lpA = lps1[0];
        vm.warp(block.timestamp + 86_401);
        vm.prank(lpA);
        s1.redeem(1_000_000); // leaves entirely (E stays committed)
        (,,,,, bool leaving) = s1.lpState(lpA);
        assertTrue(leaving);
        (uint256 r0, uint256 r1) = s1.release(address(hA), 1, lpA);
        assertEq(r0, 0);
        assertEq(r1, _wFor(3000e6) / 4);
        vm.expectRevert(RuleXLedger.BadState.selector);
        s1.release(address(hA), 1, lpA);
        s1.recover(address(hA), 1);
        vm.expectRevert(RuleXLedger.BadState.selector);
        s1.recover(address(hA), 1);
        vm.prank(lpA);
        s1.claimOwed();
        assertEq(manager.balanceOf(lpA, idW), r1);
        _assertBacked(s1);
    }

    // 6: migrating between shards does not shorten the holding period.
    function test_migrationCannotBypassTenure() public {
        address lp = _addLp(s1, 5000e6, 0);
        vm.warp(block.timestamp + 3600);
        vm.prank(lp);
        (uint256 p0,) = s1.redeem(1_000_000);
        assertEq(p0, 0, "a 1-hour-old lot cannot leave");
        vm.warp(block.timestamp + 86_400);
        vm.prank(lp);
        (p0,) = s1.redeem(1_000_000);
        assertEq(p0, 5000e6);
        vm.startPrank(lp);
        manager.approve(address(s2), idU, p0);
        s2.deposit(p0, 0);
        (uint256 p0b,) = s2.redeem(1_000_000);
        vm.stopPrank();
        assertEq(p0b, 0, "the new shard starts a fresh 86,400 s lot");
    }

    // 10, 13: a withdrawal between the router's preview and the swap makes the swap revert or re-split; never a loss.
    function test_withdrawalBetweenPreviewAndSwap() public {
        vm.warp(block.timestamp + 86_401);
        uint256 preview = s1.fundable();
        vm.prank(lps1[1]);
        s1.redeem(1_000_000);
        assertFalse(_trySell(0, _legs1(address(s1), preview), preview), "stale preview reverts");
        uint256 now_ = s1.fundable();
        assertEq(now_, 9000e6);
        assertTrue(_trySell(0, _legs1(address(s1), now_), now_));
        // the reverted swap consumed no quote id: this is quote 1
        assertEq(s1.partOf(address(hA), 1, lps1[0]), 9000e6, "only the remaining LP funds");
        assertEq(s1.partOf(address(hA), 1, lps1[1]), 0);
        _assertBacked(s1);
    }

    // 12: a shard created after a quote cannot touch it; created before (acceptAll), it serves existing hooks with no
    //     governance step.
    function test_newShardServesExistingHooks() public {
        assertTrue(_trySell(0, _legs1(address(s1), 3000e6), 3000e6));
        vm.prank(address(0xFEED));
        RuleXShard late = RuleXShard(factory.createShard(8, true, 0));
        address lp = _addLp(late, 10_000e6, 0);
        assertEq(late.partOf(address(hA), 1, lp), 0);
        (uint8 st,,,,,) = late.commitmentOf(address(hA), 1);
        assertEq(st, 0, "the late shard has no part of quote 1");
        vm.warp(block.timestamp + 13);
        assertTrue(_trySell(1, _legs1(address(late), 3000e6), 3000e6), "serves hook B at once");
        _assertBacked(late);
    }

    // ------------------------------------------------------------------ counterexamples (not contract-enforced)

    /// CE-1 (selection fairness across shards). Two identical LPs in different shards: the router alone decides which
    /// one funds a quote, so one can receive every profitable quote and the other none. Smallest instance: 2 shards,
    /// 1 LP each, 1 quote. Rule X is exact inside each shard; nothing equalises across shards.
    function test_CE_routerChoosesWhichIdenticalLpEarns() public {
        RuleXShard x = _shard(4);
        RuleXShard y = _shard(4);
        address lx = _addLp(x, 10_000e6, 0);
        address ly = _addLp(y, 10_000e6, 0);
        vm.warp(block.timestamp + 13);
        assertTrue(_trySell(0, _legs1(address(x), 3000e6), 3000e6));
        hA.setPrice(PRICE_NUM * 11 / 10, PRICE_DEN); // the quote turns out profitable
        address[] memory one = new address[](1);
        one[0] = address(x);
        (bool ok,) = address(swapRouter)
            .call(_swapCall(0, false, int256(_wFor(3000e6)), abi.encode(uint256(1), uint256(1), one)));
        assertTrue(ok);
        (uint256 fx,,,,,) = x.lpState(lx);
        (uint256 fy,,,,,) = y.lpState(ly);
        assertEq(fx, 10_300e6);
        assertEq(fy, 10_000e6, "identical LP in the other shard earned nothing");
    }

    /// CE-2 (shard-slot exhaustion by dust accounts). A shard's LP cap counts accounts, not capital: with no minimum
    /// deposit, cap-many 1-raw deposits lock out every later LP of that shard. Smallest instance: cap 1, one 1-raw
    /// deposit. The excluded LP can still create or join another shard (not blocked protocol-wide).
    function test_CE_dustAccountsFillAShard() public {
        RuleXShard x = _shard(1);
        _addLp(x, 1, 0);
        address honest = address(0xAB);
        manager.transfer(honest, idU, 10_000e6);
        vm.startPrank(honest);
        manager.approve(address(x), idU, 10_000e6);
        vm.expectRevert(RuleXLedger.ShardFull.selector);
        x.deposit(10_000e6, 0);
        RuleXShard own = RuleXShard(factory.createShard(8, true, 0));
        manager.approve(address(own), idU, 10_000e6);
        own.deposit(10_000e6, 0);
        vm.stopPrank();
    }

    /// CE-3 (a curator routing to its own shard). The protocol cannot see or prevent a router that sends profitable
    /// quotes to one shard: routing is caller-supplied by design (no on-chain scan). Same mechanism as CE-1; here the
    /// curator of x is also the swapper.
    function test_CE_curatorRoutesToOwnShard() public {
        address curatorX = address(0xC1);
        vm.prank(curatorX);
        RuleXShard x = RuleXShard(factory.createShard(4, true, 0));
        _addLp(x, 10_000e6, 0);
        vm.warp(block.timestamp + 13);
        // s1 has far more capacity, yet the curator's swap goes to x: allowed, and indistinguishable on-chain
        assertTrue(_trySell(0, _legs1(address(x), 3000e6), 3000e6));
        (uint8 st,,,,,) = s1.commitmentOf(address(hA), 1);
        assertEq(st, 0);
    }

    // ------------------------------------------------------------------ randomized multi-shard backing
    uint256 internal rng;

    function _r(uint256 m) internal returns (uint256) {
        rng = uint256(keccak256(abi.encode(rng)));
        return rng % m;
    }

    /// 20 sequences of 120 operations over 2 hooks and 4 shards (each 6 LPs): sells with 1 to 4 random legs and
    /// random (often infeasible) sizes, recycles at moving prices, recoveries, reservations and lapses, exits, locks,
    /// completions, deposits and time jumps. After every operation every shard's physical claims cover its accounted
    /// backing plus unclaimed leaver payments, and its book balances (sum of LP balances + open pools = backing).
    function test_randomizedMultiShardBacking() public {
        RuleXShard[4] memory ss;
        address[][4] memory who;
        for (uint256 i; i < 4; ++i) {
            ss[i] = _shard(8);
            who[i] = new address[](6);
            for (uint256 j; j < 6; ++j) {
                who[i][j] = _addLp(ss[i], 1000e6 * (1 + j), j % 2 == 0 ? 0 : 1e18);
            }
        }
        vm.warp(block.timestamp + 13); // past the 12 s activation delay
        uint256 okSells;
        uint256 failedSells;
        for (uint256 seq; seq < 20; ++seq) {
            rng = uint256(keccak256(abi.encode("ms", seq)));
            for (uint256 step; step < 120; ++step) {
                uint256 fmp;
                assembly {
                    fmp := mload(0x40)
                }
                uint256 r = _r(100);
                if (r < 40) {
                    uint256 nl = 1 + _r(4);
                    ShardHook.Leg[] memory legs = new ShardHook.Leg[](nl);
                    uint256 start = _r(4);
                    uint256 q;
                    for (uint256 l; l < nl; ++l) {
                        legs[l] = ShardHook.Leg(address(ss[(start + l) % 4]), 3 * (1 + _r(_r(8) == 0 ? 3000e6 : 300e6)));
                        q += legs[l].q;
                    }
                    if (_trySell(_r(2), legs, q)) ++okSells;
                    else ++failedSells;
                } else if (r < 55) {
                    uint256 hk = _r(2);
                    uint256 k = 1 + _r(hookList[hk].nonce() + 1);
                    address[] memory sh = new address[](1);
                    sh[0] = address(ss[_r(4)]);
                    (,,, uint256 p1,,) = RuleXShard(sh[0]).commitmentOf(address(hookList[hk]), k);
                    if (p1 > 0) {
                        hookList[hk].setPrice(PRICE_NUM * (80 + _r(40)) / 100, PRICE_DEN);
                        address(swapRouter).call(_swapCall(hk, false, int256(p1), abi.encode(uint256(1), k, sh)));
                        hookList[hk].setPrice(PRICE_NUM, PRICE_DEN); // later sells size their legs at the reference price
                    }
                } else if (r < 62) {
                    uint256 hk = _r(2);
                    RuleXShard s = ss[_r(4)];
                    try s.recover(address(hookList[hk]), 1 + _r(hookList[hk].nonce() + 1)) {} catch {}
                } else if (r < 72) {
                    uint256 i = _r(4);
                    vm.prank(who[i][_r(6)]);
                    try ss[i].redeem(1 + _r(1_000_000)) {} catch {}
                } else if (r < 78) {
                    uint256 i = _r(4);
                    vm.prank(who[i][_r(6)]);
                    try ss[i].request(1 + _r(1_000_000)) {} catch {}
                } else if (r < 82) {
                    uint256 i = _r(4);
                    try ss[i].complete(1 + _r(20)) {} catch {}
                } else if (r < 90) {
                    uint256 i = _r(4);
                    _deposit(ss[i], who[i][_r(6)], 3 * (1 + _r(1000e6)), _r(2) == 0 ? 0 : _r(1e18));
                } else {
                    vm.warp(block.timestamp + (_r(2) == 0 ? 1 + _r(700) : 1 + _r(100_000)));
                }
                for (uint256 i; i < 4; ++i) {
                    _assertBacked(ss[i]);
                    _assertBookBalances(ss[i], who[i]);
                }
                assembly {
                    mstore(0x40, fmp)
                }
            }
        }
        emit Counts(okSells, failedSells);
        assertGt(okSells, 100);
        assertGt(failedSells, 50);
    }

    function _assertBookBalances(RuleXShard s, address[] memory who) internal view {
        (uint256[2] memory b, uint256[2] memory p,,,) = s.totals();
        uint256 f0;
        uint256 f1;
        for (uint256 j; j < who.length; ++j) {
            (uint256 a0, uint256 a1,,,,) = s.lpState(who[j]);
            f0 += a0;
            f1 += a1;
        }
        assertEq(f0 + p[0], b[0], "book0");
        assertEq(f1 + p[1], b[1], "book1");
    }

    event Counts(uint256 okSells, uint256 failedSells);
}

/// @dev Looks like a shard to a careless router; never registered by the factory.
contract FakeShard {
    uint256 public called;

    function fundFill(uint256, uint256, uint256, uint256) external {
        ++called;
    }
}

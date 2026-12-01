// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {P3BV11Base} from "./P3BV11Base.sol";
import {RuleXShard11} from "./RuleXShard11.sol";
import {RoutedShardHook} from "./RoutedShardHook.sol";

/// @notice Judge demonstration (P3BV11_JUDGE_DEMO.md): one reproducible scenario on a real PoolManager that prints
///         only measured values, favourable and unfavourable. Gas figures are complete transactions when run with
///         `--isolate`:
///         sh cache/p3bv11/t.sh --match-contract P3BV11Demo --isolate -vv
///         Lines: DEMO|step|what|value.
contract P3BV11DemoTest is P3BV11Base {
    RuleXShard11 internal sA;
    RuleXShard11 internal sB;
    RuleXShard11 internal sC;

    function _log(string memory step, string memory what, uint256 v) internal pure {
        console2.log(string.concat("DEMO|", step, "|", what, "|", vm.toString(v)));
    }

    function _aim(address s) internal {
        for (uint256 i = 1; i < 100_000; ++i) {
            vm.prevrandao(bytes32(i * 7919));
            if (router.peek() == s) return;
        }
        revert("no seed");
    }

    function _gas(bytes memory data) internal returns (uint256 g) {
        uint256 g0 = gasleft();
        _mustCall(data);
        g = g0 - gasleft();
    }

    function _q(RuleXShard11 s, uint256 hookIdx, uint256 k) internal view returns (uint256 q) {
        (, q,,,,) = s.commitmentOf(address(hookList[hookIdx]), k);
    }

    function _backing(string memory step, string memory name, RuleXShard11 s) internal {
        (uint256[2] memory b,, uint256[2] memory owed,,) = s.totals();
        uint256 phys = manager.balanceOf(address(s), idU);
        _log(step, string.concat(name, " physical USDC claims (raw)"), phys);
        _log(step, string.concat(name, " accounted USDC backing + owed (raw)"), b[0] + owed[0]);
        assertGe(phys, b[0] + owed[0]);
    }

    function _eightLps(RuleXShard11 s) internal {
        for (uint256 i; i < 8; ++i) {
            _addLp(s, 10_000e6, 0);
        }
    }

    function test_demo() public {
        _setUpNetwork();
        _addHook(1, true); // H1: R-H
        _addHook(1, true); // H2: R-H
        sA = _shard(16);
        sB = _shard(16);
        sC = _shard(16);
        _eightLps(sA);
        _eightLps(sB);
        _eightLps(sC);
        router.join(address(sA));
        router.join(address(sB));
        router.join(address(sC));
        vm.warp(block.timestamp + 100);
        _log("0", "shards", 3);
        _log("0", "LPs per shard (10,000 USDC each)", 8);
        _log("0", "capacity per shard (USDC)", sA.fundable() / 1e6);

        // 1. two independent hooks, exact physically backed capital
        _aim(address(sA));
        _mustCall(_routedCall(0, _none(), 9000e6));
        _aim(address(sB));
        _mustCall(_routedCall(1, _none(), 12_000e6));
        _log("1", "H1 quote 1 funded in shard A (USDC)", _q(sA, 0, 1) / 1e6);
        _log("1", "H2 quote 1 funded in shard B (USDC)", _q(sB, 1, 1) / 1e6);
        _log(
            "1",
            "H1 part of each of A's 8 equal LPs (USDC; exact Rule X)",
            sA.partOf(address(hookList[0]), 1, sA.lpOf(1)) / 1e6
        );
        _backing("1", "shard A", sA);
        _backing("1", "shard B", sB);

        // 2. a real PoolManager swap through the drawn shard
        _aim(address(sC));
        _log("2", "router.peek() before the swap is shard C (1 = yes)", router.peek() == address(sC) ? 1 : 0);
        uint256 u0 = tU.balanceOf(address(this));
        uint256 w0 = tW.balanceOf(address(this));
        uint256 g2 = _gas(_routedCall(0, _none(), 3000e6));
        _log("2", "swapper received USDC (raw)", tU.balanceOf(address(this)) - u0);
        _log("2", "swapper paid W (raw)", w0 - tW.balanceOf(address(this)));
        _log("2", "funded in shard C (USDC)", _q(sC, 0, 2) / 1e6);
        _log("2", "complete swap gas (routed, 1 leg, 8 LPs)", g2);

        // 3. unrelated LPs and hooks do not change this swap's cost
        uint256 snap = vm.snapshotState();
        _aim(address(sA));
        uint256 g3a = _gas(_routedCall(0, _none(), 3000e6));
        vm.revertToState(snap);
        for (uint256 i; i < 10; ++i) {
            RuleXShard11 s = _shard(16);
            for (uint256 j; j < 16; ++j) {
                _addLp(s, 10_000e6, 0);
            }
            router.join(address(s));
        }
        for (uint256 i; i < 8; ++i) {
            _addHook(1, true);
        }
        vm.warp(block.timestamp + 13);
        _aim(address(sA));
        uint256 g3b = _gas(_routedCall(0, _none(), 3000e6));
        _log("3", "same routed swap on shard A, before (gas)", g3a);
        _log("3", "after +160 LPs in 10 shards (router members 3 -> 13) and +8 hooks (gas)", g3b);
        _log("3", "absolute difference (gas)", g3b > g3a ? g3b - g3a : g3a - g3b);
        vm.revertToState(snap);

        // 4. a multi-shard quote and its complete gas
        _aim(address(sC));
        uint256 g4 = _gas(_routedCall(0, _list2(address(sA), address(sB)), 120_000e6));
        _log("4", "quote of 120,000 USDC: drawn shard C funded (USDC)", _q(sC, 0, 3) / 1e6);
        _log("4", "candidate shard A funded (USDC)", _q(sA, 0, 3) / 1e6);
        _log("4", "candidate shard B funded (USDC)", _q(sB, 0, 3) / 1e6);
        uint256 legs4 = (_q(sA, 0, 3) > 0 ? 1 : 0) + (_q(sB, 0, 3) > 0 ? 1 : 0) + (_q(sC, 0, 3) > 0 ? 1 : 0);
        _log("4", "legs used", legs4);
        _log("4", "complete swap gas (all legs, 8 LPs each)", g4);
        _backing("4", "shard C", sC);

        // 5. competing capital: the last units of one shard go to exactly one hook
        uint256 capB = sB.fundable() / 3 * 3;
        _mustCall(_sellCall(0, _legs1(address(sB), capB - 3000e6), capB - 3000e6));
        bytes32 before = _snap(sB);
        (bool ok5,) = _call(_sellCall(1, _legs1(address(sB), 6000e6), 6000e6));
        _log("5", "H2 asks shard B for 6,000 USDC when 3,000 remain: served (0 = refused)", ok5 ? 1 : 0);
        _log("5", "shard B unchanged by the refused swap (1 = yes)", _snap(sB) == before ? 1 : 0);
        _mustCall(_sellCall(1, _legs1(address(sB), 3000e6), 3000e6));
        _log("5", "H2 takes the last 3,000; shard B fundable now (USDC)", sB.fundable() / 1e6);
        _backing("5", "shard B", sB);

        // 6. a large quote refused because the capital is fragmented
        for (uint256 i; i < 12; ++i) {
            RuleXShard11 s = _shard(16);
            _addLp(s, 10_000e6, 0);
            router.join(address(s));
        }
        vm.warp(block.timestamp + 13);
        uint256 idle;
        uint256 n = factory.shardCount();
        uint256[4] memory top;
        address[] memory cands = new address[](4);
        for (uint256 i; i < n; ++i) {
            uint256 f = RuleXShard11(factory.shards(i)).fundable();
            idle += f;
            for (uint256 j; j < 4; ++j) {
                if (f > top[j]) {
                    for (uint256 m = 3; m > j; --m) {
                        top[m] = top[m - 1];
                        cands[m] = cands[m - 1];
                    }
                    top[j] = f;
                    cands[j] = factory.shards(i);
                    break;
                }
            }
        }
        uint256 reach = top[0] + top[1] + top[2] + top[3];
        uint256 q6 = (reach + idle) / 2 / 3 * 3;
        _log("6", "total idle capacity across shards (USDC)", idle / 1e6);
        _log("6", "capacity of the 4 largest shards: the most one quote can reach (USDC)", reach / 1e6);
        _log("6", "quote (USDC)", q6 / 1e6);
        (bool ok6, bytes memory err) = _call(_routedCall(0, cands, q6));
        _log("6", "served (0 = refused, Fragmented)", ok6 ? 1 : 0);
        _log(
            "6",
            "revert selector is Fragmented (1 = yes)",
            bytes4(_inner(err)) == RoutedShardHook.Fragmented.selector ? 1 : 0
        );

        // 7. what the router improves, and what it does not
        uint256[3] memory c;
        address h = address(hookList[0]);
        for (uint256 i; i < 600; ++i) {
            vm.prevrandao(bytes32(i + 1));
            vm.prank(h);
            address s = router.draw();
            if (s == address(sA)) ++c[0];
            else if (s == address(sB)) ++c[1];
            else if (s == address(sC)) ++c[2];
        }
        _log("7", "router total weight (USDC of capacity)", router.total() / 1e6);
        _log("7", "shard A weight (USDC)", router.weightAt(router.posOf(address(sA))) / 1e6);
        _log("7", "draws of shard A in 600", c[0]);
        _log("7", "shard C weight (USDC)", router.weightAt(router.posOf(address(sC))) / 1e6);
        _log(
            "7",
            "LIMIT: shard B weight still 60,000 after caller-named (mode 0) sells took it to 0 (USDC)",
            router.weightAt(router.posOf(address(sB))) / 1e6
        );
        router.sync(address(sB));
        _log("7", "shard B weight after anyone calls sync (USDC)", router.weightAt(router.posOf(address(sB))) / 1e6);
        _log("7", "draws of shard C in 600", c[2]);
        // limit: the draw is public; a submitter that waits for its shard gets it every time
        uint256 own;
        uint256 waited;
        for (uint256 i; i < 10; ++i) {
            uint256 seed = 1000 * (i + 1);
            while (true) {
                vm.prevrandao(bytes32(seed));
                if (router.peek() == address(sA)) break;
                ++seed;
                ++waited;
            }
            uint256 k = hookList[0].nonce() + 1;
            _mustCall(_routedCall(0, _none(), 300e6));
            if (_q(sA, 0, k) == 300e6) ++own;
        }
        _log("7", "LIMIT: quotes landing in shard A when the submitter waits for it, of 10", own);
        _log("7", "LIMIT: blocks skipped to get there (prevrandao values tried)", waited);
    }

    /// @dev PoolSwapTest wraps a hook revert; the innermost revert data is the last 4-byte selector found.
    function _inner(bytes memory err) internal pure returns (bytes memory) {
        for (uint256 i = 0; i + 4 <= err.length; ++i) {
            bytes4 s;
            assembly {
                s := mload(add(add(err, 32), i))
            }
            if (s == RoutedShardHook.Fragmented.selector) return abi.encodePacked(s);
        }
        return err;
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {P3BV11Base} from "./P3BV11Base.sol";
import {RuleXShard11} from "./RuleXShard11.sol";
import {RoutedShardHook} from "./RoutedShardHook.sol";
import {ShardFactory11} from "./ShardFactory11.sol";
import {CapitalRouter, IRouterFactory} from "./CapitalRouter.sol";

/// @notice P3B-V1.1 gas measurements for the declared workload W1 and the envelope E2 of
///         docs/engineering/P3BV11_ARCHITECTURE.md section 6. Every measured call is its own transaction under
///         `--isolate` (cold access lists, 21,000 intrinsic gas included). Swap rows are complete
///         `PoolSwapTest.swap` transactions: router -> PoolManager.unlock -> swap -> hook -> capital router and shards ->
///         ERC-20 settlement. Rows: P3BV11|section|label|x|gas, turned into JSON by simulations/p3bv11/bench_report.py.
///         Run: P3BV11_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv11/t.sh
///              --match-contract P3BV11GasBench --isolate -vv
contract P3BV11GasBenchTest is P3BV11Base {
    uint256 internal constant BASE = 10_000e6;
    uint256 internal constant TOP = 1000e6; // the minimum deposit (M = 1,000 USD)

    function _m(address target, bytes memory call) internal returns (uint256 gas) {
        uint256 before = gasleft();
        (bool ok, bytes memory ret) = target.call(call);
        gas = before - gasleft();
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _row(string memory section, string memory label, uint256 x, uint256 gas) internal pure {
        console2.log(string.concat("P3BV11|", section, "|", label, "|", vm.toString(x), "|", vm.toString(gas)));
    }

    function _aim(address s) internal {
        for (uint256 i = 1; i < 100_000; ++i) {
            vm.prevrandao(bytes32(i * 7919));
            if (router.peek() == s) return;
        }
        revert("no seed");
    }

    /// @dev `n` router members of one LP each (1,200 USDC: capacity 1,080 >= W_min), joined after the measured shards,
    ///      so that every Fenwick node on the measured shards' update paths is non-zero, as in a populated router.
    function _fillers(uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            RuleXShard11 f = _shard(1);
            _addLp(f, 1200e6, 0);
            router.join(address(f));
        }
    }

    function _shards(uint256 legs, uint256 p) internal returns (RuleXShard11[] memory sh, address[][] memory lps) {
        sh = new RuleXShard11[](legs);
        lps = new address[][](legs);
        for (uint256 s; s < legs; ++s) {
            sh[s] = _shard(p);
            lps[s] = new address[](p);
            for (uint256 i; i < p; ++i) {
                lps[s][i] = _addLp(sh[s], BASE, 0);
            }
        }
    }

    /// @dev Every LP of every shard tries one deposit of M; refusals (pending cap) are counted, not fatal.
    function _attackRound(RuleXShard11[] memory sh, address[][] memory lps) internal returns (uint256 refused) {
        for (uint256 s; s < sh.length; ++s) {
            for (uint256 i; i < lps[s].length; ++i) {
                _fund(lps[s][i], sh[s], TOP, 0);
                vm.prank(lps[s][i]);
                try sh[s].deposit(TOP, 0) {}
                catch {
                    ++refused;
                }
            }
        }
    }

    function _legsAll(RuleXShard11[] memory sh) internal view returns (RoutedShardHook.Leg[] memory l, uint256 q) {
        l = new RoutedShardHook.Leg[](sh.length);
        for (uint256 s; s < sh.length; ++s) {
            uint256 f = sh[s].fundable() / 3 * 3;
            l[s] = RoutedShardHook.Leg(address(sh[s]), f);
            q += f;
        }
    }

    function _cands(RuleXShard11[] memory sh, uint256 from) internal pure returns (address[] memory c) {
        c = new address[](sh.length - from);
        for (uint256 s = from; s < sh.length; ++s) {
            c[s - from] = address(sh[s]);
        }
    }

    // ------------------------------------------------------------------ 0. sizes
    function test_0_sizes() public {
        _benchOnly();
        _setUpNetwork();
        (RoutedShardHook h,) = _addHook(1, true);
        RuleXShard11 s = _shard(16);
        console2.log("P3BV11|size|shard implementation runtime bytes|0|", factory.implementation().code.length);
        console2.log("P3BV11|size|shard clone runtime bytes|0|", address(s).code.length);
        console2.log("P3BV11|size|routed hook runtime bytes|0|", address(h).code.length);
        console2.log("P3BV11|size|factory runtime bytes|0|", address(factory).code.length);
        console2.log("P3BV11|size|router runtime bytes|0|", address(router).code.length);
    }

    // ------------------------------------------------------------------ 1. pending attack, mitigated
    /// For P in {16, 32}, funded legs in {1, 2, 4} and k in {1, 2, 4, 8, 16, 32} attempted attack deposits per LP
    /// (each of M = 1,000 USDC, the minimum), with two strategies:
    /// - same second: all k in the swap's second (they merge into one tranche);
    /// - distinct seconds: one per second, the last in the swap's second (the pending cap K = 2 refuses the rest).
    /// Routing: R-O (caller-named legs, mode 0) for both strategies; R-H (1 draw + candidates, mode 3, depth 12, 15
    /// filler members) for the distinct-second strategy. Every LP of every leg funds its full active capacity.
    function test_1_pendingMatrix() public {
        _benchOnly();
        uint256[2] memory ps = [uint256(16), 32];
        uint256[3] memory ls = [uint256(1), 2, 4];
        uint256[6] memory ks = [uint256(1), 2, 4, 8, 16, 32];
        for (uint256 a; a < 2; ++a) {
            for (uint256 b; b < 3; ++b) {
                for (uint256 c; c < 6; ++c) {
                    _pendingCell(ps[a], ls[b], ks[c], false, false);
                    _pendingCell(ps[a], ls[b], ks[c], true, false);
                    _pendingCell(ps[a], ls[b], ks[c], true, true);
                }
            }
        }
    }

    function _pendingCell(uint256 p, uint256 legs, uint256 k, bool distinct, bool routed) internal {
        _setUpNetwork();
        _addHook(1, true);
        (RuleXShard11[] memory sh, address[][] memory lps) = _shards(legs, p);
        if (routed) {
            for (uint256 s; s < legs; ++s) {
                router.join(address(sh[s]));
            }
            _fillers(15);
        }
        vm.warp(block.timestamp + 13);
        uint256 refused;
        for (uint256 j; j < k; ++j) {
            if (distinct && j > 0) vm.warp(block.timestamp + 1);
            refused += _attackRound(sh, lps);
        }
        uint256 maxPend;
        for (uint256 i; i < p; ++i) {
            uint256 pt = sh[0].pendingTranches(lps[0][i]);
            if (pt > maxPend) maxPend = pt;
        }
        string memory tag = string.concat(
            "p",
            vm.toString(p),
            "-legs",
            vm.toString(legs),
            distinct ? "-distinct" : "-same",
            routed ? "-RH" : "-RO",
            "|refused=",
            vm.toString(refused),
            "|maxPending=",
            vm.toString(maxPend)
        );
        uint256 g;
        if (routed) {
            uint256 q;
            for (uint256 s; s < legs; ++s) {
                q += sh[s].fundable();
            }
            q = q / 3 * 3;
            _aim(address(sh[0]));
            g = _m(address(swapRouter), _routedCall(0, _cands(sh, 1), q));
        } else {
            (RoutedShardHook.Leg[] memory l, uint256 q) = _legsAll(sh);
            g = _m(address(swapRouter), _sellCall(0, l, q));
        }
        _row("mitigated-pending", tag, k, g);
    }

    // ------------------------------------------------------------------ 2. W1 (B1 workload) and router depth
    /// @dev Builds `legs` shards of `p` LPs in the W1 state: per LP the 10,000 USDC base deposit, 28 more lots of M
    ///      13 s apart (each tranche activated), then deposits of M at t - 1 and t: 31 live lots and K = 2 pending
    ///      tranches at the swap time t (the ring at the cap; at least as heavy as one pending and one activated).
    function _w1State(uint256 legs, uint256 p) internal returns (RuleXShard11[] memory sh) {
        address[][] memory lps;
        (sh, lps) = _shards(legs, p);
        for (uint256 j; j < 28; ++j) {
            vm.warp(block.timestamp + 13);
            _attackRound(sh, lps);
        }
        vm.warp(block.timestamp + 13);
        _attackRound(sh, lps);
        vm.warp(block.timestamp + 1);
        _attackRound(sh, lps);
        for (uint256 i; i < p; ++i) {
            require(sh[0].pendingTranches(lps[0][i]) == 2, "w1 state");
        }
    }

    /// W1: R-H routed sell, one funded leg (the drawn shard), P = 16, all LPs funding, 31 lots and 2 pending tranches
    /// per LP, first quote, router depth 12 with 63 other members. Also P = 32, and depths 10 and 16 at P = 16.
    function test_2_W1() public {
        _benchOnly();
        uint256[4] memory ps = [uint256(16), 32, 16, 16];
        uint256[4] memory ds = [uint256(12), 12, 10, 16];
        for (uint256 v; v < 4; ++v) {
            _setUpNetwork(K_PEND, MIN_VALUE, ds[v], MIN_WEIGHT);
            _addHook(1, true);
            RuleXShard11[] memory sh = _w1State(1, ps[v]);
            router.join(address(sh[0]));
            _fillers(63);
            uint256 q = sh[0].fundable() / 3 * 3;
            _aim(address(sh[0]));
            uint256 g = _m(address(swapRouter), _routedCall(0, _none(), q));
            _row(
                "W1",
                string.concat("routed sell, 1 leg, P=", vm.toString(ps[v]), ", depth=", vm.toString(ds[v])),
                ps[v],
                g
            );
            // the same state, caller-named leg (mode 0, no router): the router's share of W1
            if (v == 0) {
                _setUpNetwork(K_PEND, MIN_VALUE, ds[v], MIN_WEIGHT);
                _addHook(1, true);
                sh = _w1State(1, 16);
                q = sh[0].fundable() / 3 * 3;
                g = _m(address(swapRouter), _sellCall(0, _legs1(address(sh[0]), q), q));
                _row("W1", "caller-named sell (mode 0), 1 leg, P=16, same state", 16, g);
            }
        }
    }

    // ------------------------------------------------------------------ 3. envelope extras
    /// Concurrent activity in the swap's block on a P = 32 shard in the W1 state, routed single leg:
    /// open quotes from another hook, 16 queued exits, 16 instant exits.
    function test_3_concurrent() public {
        _benchOnly();
        for (uint256 v; v < 4; ++v) {
            _setUpNetwork();
            _addHook(1, true);
            _addHook(1, true);
            RuleXShard11[] memory sh = _w1State(1, 32);
            router.join(address(sh[0]));
            _fillers(15);
            RuleXShard11 s = sh[0];
            string memory label;
            if (v == 0) {
                label = "baseline (W1 state, P=32)";
            } else if (v == 1) {
                label = "20 open quotes from another hook, same block";
                for (uint256 i; i < 20; ++i) {
                    _mustCall(_sellCall(1, _legs1(address(s), 3000e6), 3000e6));
                }
            } else if (v == 2) {
                label = "16 queued exits (all lots unexpired: partial locks), same block";
                for (uint256 i; i < 16; ++i) {
                    vm.prank(s.lpOf(i + 1));
                    s.request(300_000);
                }
            } else {
                label = "16 instant exits, same block";
                for (uint256 i; i < 16; ++i) {
                    vm.prank(s.lpOf(i + 1));
                    s.redeem(300_000);
                }
            }
            uint256 q = s.fundable() / 3 * 3;
            _aim(address(s));
            _row("concurrent", label, 32, _m(address(swapRouter), _routedCall(0, _none(), q)));
        }
    }

    /// Worst routed shapes: (a) R-H, the drawn shard has 32 LPs and no active capacity (all locked after its last sync,
    /// so its stale weight still attracts the draw), then 4 candidate shards of 32 LPs in the W1 state fund 4 legs:
    /// 5 shard calls. (b) A 4-draw hook: 4 draws on zero-capacity shards, then the same 4 candidates: up to 8 calls.
    /// Then the 4-leg recycle, and recovery and lapse of a 32-LP leg.
    function test_3_worstRouted() public {
        _benchOnly();
        for (uint256 v; v < 2; ++v) {
            _setUpNetwork();
            _addHook(v == 0 ? 1 : 4, true);
            RuleXShard11[] memory zero = new RuleXShard11[](v == 0 ? 1 : 4);
            for (uint256 z; z < zero.length; ++z) {
                zero[z] = _shard(32);
                for (uint256 i; i < 32; ++i) {
                    _addLp(zero[z], BASE, 0);
                }
                router.join(address(zero[z]));
            }
            RuleXShard11[] memory sh = _w1State(4, 32);
            _fillers(15);
            // lock all capacity of the zero shards after they joined (lots expired first)
            vm.warp(block.timestamp + 86_401);
            sh = _refreshW1(sh);
            for (uint256 z; z < zero.length; ++z) {
                for (uint256 i; i < 32; ++i) {
                    vm.prank(zero[z].lpOf(i + 1));
                    zero[z].request(1_000_000);
                }
            }
            uint256 q;
            for (uint256 s; s < 4; ++s) {
                q += sh[s].fundable();
            }
            q = q / 3 * 3;
            uint256 seed = _seedHitting(zero, _cands(sh, 0), q);
            vm.prevrandao(bytes32(seed));
            uint256 g = _m(address(swapRouter), _routedCall(0, _cands(sh, 0), q));
            _row(
                "worst-routed",
                v == 0
                    ? "R-H: drawn shard (32 LPs, 0 capacity) + 4 funded candidate legs of 32 LPs (W1 state)"
                    : "4-draw hook: 4 zero-capacity drawn shards + 4 funded candidate legs of 32 LPs (W1 state)",
                v == 0 ? 5 : 8,
                g
            );
            if (v == 0) {
                uint256 k = hookList[0].nonce();
                address[] memory legs = _cands(sh, 0);
                uint256 aOut;
                for (uint256 s; s < 4; ++s) {
                    (,,, uint256 p1,,) = sh[s].commitmentOf(address(hookList[0]), k);
                    aOut += p1;
                }
                _row(
                    "worst-routed",
                    "recycle of the 4-leg quote (128 funders)",
                    4,
                    _m(address(swapRouter), _recycleCall(0, k, legs, aOut))
                );
                // recovery and lapse of a 32-LP leg
                uint256 q1 = sh[0].fundable() / 3 * 3;
                _mustCall(_sellCall(0, _legs1(address(sh[0]), q1), q1));
                uint256 k2 = hookList[0].nonce();
                vm.warp(block.timestamp + 601);
                _row(
                    "worst-routed",
                    "recover after deadline (32 funders)",
                    32,
                    _m(address(sh[0]), abi.encodeCall(RuleXShard11.recover, (address(hookList[0]), k2)))
                );
                uint256 q2 = sh[1].fundable() / 3 * 3;
                hookList[0].reserve(_legs1(address(sh[1]), q2));
                uint256 k3 = hookList[0].nonce();
                vm.warp(block.timestamp + 601);
                _row(
                    "worst-routed",
                    "lapse after deadline (32 funders)",
                    32,
                    _m(address(sh[1]), abi.encodeCall(RuleXShard11.lapse, (address(hookList[0]), k3)))
                );
            }
        }
    }

    /// @dev After a time jump, puts every LP of the shards back at K = 2 pending tranches (deposits at t - 1 and t).
    function _refreshW1(RuleXShard11[] memory sh) internal returns (RuleXShard11[] memory) {
        address[][] memory lps = new address[][](sh.length);
        for (uint256 s; s < sh.length; ++s) {
            lps[s] = new address[](32);
            for (uint256 i; i < 32; ++i) {
                lps[s][i] = sh[s].lpOf(i + 1);
            }
        }
        _attackRound(sh, lps);
        vm.warp(block.timestamp + 1);
        _attackRound(sh, lps);
        return sh;
    }

    /// @dev A prevrandao for which the routed sell draws as many zero-capacity shards as possible and still succeeds
    ///      (found by trial with state snapshots; a drawn zero shard is re-synced to weight 0 by the swap, which is how
    ///      it is recognised). Seeds whose draws hit a filler member are skipped: the filler funds a leg, so the 4
    ///      candidates no longer fit in the 4 leg slots and the quote reverts `Fragmented`.
    function _seedHitting(RuleXShard11[] memory zero, address[] memory cands, uint256 q) internal returns (uint256) {
        uint256 best;
        uint256 bestHits;
        for (uint256 seed = 1; seed < 400; ++seed) {
            uint256 snap = vm.snapshotState();
            vm.prevrandao(bytes32(seed));
            (bool ok,) = _call(_routedCall(0, cands, q));
            if (!ok) {
                // a draw landed on a small filler member, which takes one of the 4 leg slots: Fragmented
                vm.revertToState(snap);
                continue;
            }
            uint256 hits;
            for (uint256 z; z < zero.length; ++z) {
                if (router.weightAt(router.posOf(address(zero[z]))) == 0) ++hits;
            }
            vm.revertToState(snap);
            if (hits > bestHits) {
                bestHits = hits;
                best = seed;
                if (hits == zero.length) break;
            }
        }
        console2.log("P3BV11|meta|worst-routed zero shards drawn|", bestHits);
        return best;
    }

    // ------------------------------------------------------------------ 4. onboarding and slot costs
    function test_4_onboarding() public {
        _benchOnly();
        _setUpNetwork();
        _addHook(1, true);
        _fillers(63);
        _row(
            "onboarding",
            "createShard (clone + initialize + registry)",
            0,
            _m(address(factory), abi.encodeCall(ShardFactory11.createShard, (16, true, 0)))
        );
        RuleXShard11 s = RuleXShard11(factory.shards(factory.shardCount() - 1));
        address lp = address(0xAB01);
        _fund(lp, s, BASE, 0);
        vm.prank(lp);
        _row(
            "onboarding",
            "first deposit (admission) of 10,000 USDC",
            0,
            _m(address(s), abi.encodeCall(RuleXShard11.deposit, (BASE, 0)))
        );
        _row(
            "onboarding",
            "router join (depth 12, 64th member)",
            0,
            _m(address(router), abi.encodeCall(CapitalRouter.join, (address(s))))
        );
        vm.warp(block.timestamp + 13);
        _fund(lp, s, TOP, 0);
        vm.prank(lp);
        _row(
            "onboarding",
            "top-up deposit by an existing LP (M)",
            0,
            _m(address(s), abi.encodeCall(RuleXShard11.deposit, (TOP, 0)))
        );
        _row(
            "onboarding",
            "router sync (weight changed)",
            0,
            _m(address(router), abi.encodeCall(CapitalRouter.sync, (address(s))))
        );
        _row(
            "onboarding",
            "router sync (weight unchanged)",
            0,
            _m(address(router), abi.encodeCall(CapitalRouter.sync, (address(s))))
        );
        // displacement: a full cap-2 shard with a sub-M idle account
        RuleXShard11 d = _shard(2);
        address dust = _addLp(d, TOP, 0);
        _addLp(d, BASE, 0);
        vm.warp(block.timestamp + 86_401);
        vm.prank(dust);
        d.redeem(999_000);
        address newcomer = address(0xAB02);
        _fund(newcomer, d, BASE, 0);
        vm.prank(newcomer);
        _row(
            "onboarding",
            "displace a sub-M idle account and deposit 10,000 USDC",
            0,
            _m(address(d), abi.encodeCall(RuleXShard11.displace, (dust, BASE, 0)))
        );
        // CE-4 residual: a rolling queued exit holds a sub-M slot (one renewal per hour)
        RuleXShard11 e = _shard(2);
        address holder = _addLp(e, TOP, 0);
        vm.warp(block.timestamp + 86_401);
        vm.prank(holder);
        e.redeem(999_000);
        vm.prank(holder);
        _row(
            "onboarding",
            "CE-4 slot hold: queued exit renewal (first)",
            0,
            _m(address(e), abi.encodeCall(RuleXShard11.request, (10)))
        );
        vm.warp(block.timestamp + 3599);
        vm.prank(holder);
        _row(
            "onboarding",
            "CE-4 slot hold: queued exit renewal (steady)",
            0,
            _m(address(e), abi.encodeCall(RuleXShard11.request, (10)))
        );
        // eviction from the router
        RuleXShard11 v = _shard(1);
        address vl = _addLp(v, 1200e6, 0);
        router.join(address(v));
        vm.warp(block.timestamp + 86_401);
        vm.prank(vl);
        v.redeem(900_000);
        _row(
            "onboarding",
            "router evict (below W_min)",
            0,
            _m(address(router), abi.encodeCall(CapitalRouter.evict, (address(v))))
        );
        // depth 16 join
        _setUpNetwork(K_PEND, MIN_VALUE, 16, MIN_WEIGHT);
        RuleXShard11 s16 = _shard(16);
        _addLp(s16, BASE, 0);
        _row(
            "onboarding",
            "router join (depth 16, first member: 17 tree writes)",
            0,
            _m(address(router), abi.encodeCall(CapitalRouter.join, (address(s16))))
        );
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {P3BV1Base} from "./P3BV1Base.sol";
import {RuleXShard} from "./RuleXShard.sol";
import {ShardFactory} from "./ShardFactory.sol";
import {ShardHook} from "./ShardHook.sol";
import {RuleXLedgerHarness} from "./RuleXLedgerHarness.sol";

contract Noop {
    function noop() external {}
}

contract Deployer {
    function factory(IPoolManager m, uint256 a, uint256 b) external returns (address) {
        return address(new ShardFactory(m, a, b));
    }

    function hook(IPoolManager m, address reg, Currency u, Currency w) external returns (address) {
        return address(new ShardHook(m, reg, u, w, 3000e6, 1e18));
    }
}

/// @notice P3B-V1 gas matrix (docs/engineering/P3BV1_GAS_FEASIBILITY.md). Every measured call is its own transaction
///         under `--isolate`; "complete swap" rows are PoolSwapTest.swap transactions (router -> PoolManager.unlock ->
///         swap -> hook -> shards -> settlement of the router's deltas with ERC-20 transfers). Ledger-only rows call the
///         test harness and are labelled as research-ledger gas. Rows are printed as
///         P3BV1|section|label|x|gas|shardReads|shardWrites and turned into JSON by simulations/p3bv1/bench_report.py.
///         Run: P3BV1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv1/t.sh --match-contract P3BV1GasBench --isolate -vv
contract P3BV1GasBenchTest is P3BV1Base {
    struct G {
        uint256 gas;
        uint256 reads;
        uint256 writes;
    }

    /// @dev Measures one external call as a transaction; storage accesses counted on `watch`.
    function _m(address target, bytes memory call, address watch) internal returns (G memory g) {
        vm.record();
        uint256 before = gasleft();
        (bool ok, bytes memory ret) = target.call(call);
        g.gas = before - gasleft();
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        if (watch != address(0)) {
            (bytes32[] memory r, bytes32[] memory w) = vm.accesses(watch);
            g.reads = r.length;
            g.writes = w.length;
        }
    }

    function _row(string memory section, string memory label, uint256 x, G memory g) internal pure {
        console2.log(
            string.concat(
                "P3BV1|",
                section,
                "|",
                label,
                "|",
                vm.toString(x),
                "|",
                vm.toString(g.gas),
                "|",
                vm.toString(g.reads),
                "|",
                vm.toString(g.writes)
            )
        );
    }

    function _sellCall(uint256 hookIdx, ShardHook.Leg[] memory legs, uint256 q) internal view returns (bytes memory) {
        return _swapCall(hookIdx, true, -int256(_wFor(q)), _sellData(legs));
    }

    function _recycleCall(uint256 hookIdx, uint256 k, address[] memory shards, uint256 aOut)
        internal
        view
        returns (bytes memory)
    {
        return _swapCall(hookIdx, false, int256(aOut), abi.encode(uint256(1), k, shards));
    }

    function _fill(RuleXShard s, uint256 n, uint256 each) internal returns (address[] memory lps) {
        lps = new address[](n);
        for (uint256 i; i < n; ++i) {
            lps[i] = _addLp(s, each, 0);
        }
    }

    function _one(address x) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = x;
    }

    // ------------------------------------------------------------------ 0. calibration and sizes
    function test_0_calibrationAndSizes() public {
        _benchOnly();
        _setUpNetwork();
        Noop n = new Noop();
        _row(
            "calibration",
            "empty external call (intrinsic included under --isolate?)",
            0,
            _m(address(n), abi.encodeCall(n.noop, ()), address(0))
        );
        Deployer d = new Deployer();
        G memory gf = _m(address(d), abi.encodeCall(d.factory, (manager, idU, idW)), address(0));
        _row("deploy", "factory + shard implementation", 0, gf);
        _row(
            "deploy",
            "hook (constructor, non-flag address)",
            0,
            _m(address(d), abi.encodeCall(d.hook, (manager, address(factory), cU, cW)), address(0))
        );
        _row(
            "deploy",
            "createShard (EIP-1167 clone + initialize + registry)",
            0,
            _m(address(factory), abi.encodeCall(factory.createShard, (64, true, 0)), address(0))
        );
        _row(
            "deploy",
            "createShard (second, same creator)",
            0,
            _m(address(factory), abi.encodeCall(factory.createShard, (64, true, 0)), address(0))
        );
        Deployer d2 = new Deployer();
        address h = d2.hook(manager, address(factory), cU, cW);
        _row("deploy", "registerHook", 0, _m(address(factory), abi.encodeCall(factory.registerHook, (h)), address(0)));
        console2.log("P3BV1|size|shard implementation runtime bytes|0|", factory.implementation().code.length);
        console2.log("P3BV1|size|shard clone runtime bytes|0|", factory.shards(0).code.length);
        console2.log("P3BV1|size|hook runtime bytes|0|", h.code.length);
        console2.log("P3BV1|size|factory runtime bytes|0|", address(factory).code.length);
    }

    // ------------------------------------------------------------------ 1. hookless comparator
    function test_1_hooklessComparator() public {
        _benchOnly();
        _setUpNetwork();
        (Currency c0, Currency c1) = uIs0 ? (cU, cW) : (cW, cU);
        PoolKey memory k = PoolKey(c0, c1, 3000, 60, IHooks(address(0)));
        // price 1 W = 3,000 U in raw units: sqrt(3000e6 / 1e18) or its inverse, in Q64.96
        uint160 sqrtP =
            uIs0 ? uint160(4_339_505_179_874_779_489_431_521_786) : uint160(1_446_501_726_624_926_496_477_173_928_232);
        manager.initialize(k, sqrtP);
        modifyLiquidityRouter.modifyLiquidity(k, ModifyLiquidityParams(-887_220, 887_220, 1e17, 0), "");
        keys.push(k);
        uint256[3] memory sizes = [uint256(3000e6), 30_000e6, 300_000e6];
        for (uint256 i; i < 3; ++i) {
            G memory g = _m(address(swapRouter), _swapCall(0, true, -int256(_wFor(sizes[i])), ""), address(0));
            _row("hookless", "complete swap, W in, exact input, full-range pool, no tick crossed", sizes[i] / 1e6, g);
        }
    }

    // ------------------------------------------------------------------ 2. single-shard LP scaling
    function _singleShard(uint256 n, uint256 mode) internal {
        // mode 0: typical (deposits older than 12 s); 1: declared worst case (31 older lots + 1 pending tranche per LP);
        // 2: adversarial (32 deposits per LP within the last 12 s, so 32 pending tranches per LP)
        _setUpNetwork();
        _addHook();
        RuleXShard s = _shard(128);
        address[] memory lps = new address[](n);
        if (mode == 0) {
            lps = _fill(s, n, 10_000e6);
            vm.warp(block.timestamp + 13);
        } else if (mode == 1) {
            for (uint256 i; i < n; ++i) {
                lps[i] = _addLp(s, 10_000e6, 0);
            }
            for (uint256 d = 1; d < 31; ++d) {
                vm.warp(block.timestamp + 60);
                for (uint256 i; i < n; ++i) {
                    _deposit(s, lps[i], 1e6, 0);
                }
            }
            vm.warp(block.timestamp + 60);
            for (uint256 i; i < n; ++i) {
                _deposit(s, lps[i], 1e6, 0);
            }
        } else {
            for (uint256 i; i < n; ++i) {
                lps[i] = _addLp(s, 10_000e6, 0);
            }
            vm.warp(block.timestamp + 13);
            for (uint256 d; d < 31; ++d) {
                for (uint256 i; i < n; ++i) {
                    _deposit(s, lps[i], 1e6, 0);
                }
            }
        }
        string memory tag = mode == 0 ? "typical" : (mode == 1 ? "worst-declared" : "adversarial-32-pending");
        uint256 q = 3 * 1000e6 * n; // 3,000e6 per LP, all LPs fund
        string memory sec = string.concat("single-shard-", tag);
        G memory g = _m(address(swapRouter), _sellCall(0, _legs1(address(s), q), q), address(s));
        _row(sec, "complete sell swap (fund + fill), first quote", n, g);
        g = _m(address(swapRouter), _sellCall(0, _legs1(address(s), q), q), address(s));
        _row(sec, "complete sell swap (fund + fill), second quote", n, g);
        if (mode == 2) return;
        g = _m(address(swapRouter), _recycleCall(0, 1, _one(address(s)), _wFor(q)), address(s));
        _row(sec, "complete recycle swap (settles all funders)", n, g);
        vm.warp(block.timestamp + 601);
        g = _m(address(s), abi.encodeCall(s.recover, (address(hookList[0]), 2)), address(s));
        _row(sec, "recover after deadline (in kind, all funders)", n, g);
        g = _m(address(hookList[0]), abi.encodeCall(ShardHook.reserve, (_legs1(address(s), q))), address(s));
        _row(sec, "reserve (hook admin tx)", n, g);
        g = _m(
            address(swapRouter),
            _swapCall(0, true, int256(q), abi.encode(uint256(2), uint256(3), _one(address(s)))),
            address(s)
        );
        _row(sec, "complete fill-reserved swap", n, g);
        hookList[0].reserve(_legs1(address(s), q));
        vm.warp(block.timestamp + 601);
        g = _m(address(s), abi.encodeCall(s.lapse, (address(hookList[0]), 4)), address(s));
        _row(sec, "lapse after deadline (all funders)", n, g);
        vm.warp(block.timestamp + 86_401);
        vm.prank(lps[0]);
        g = _m(address(s), abi.encodeCall(s.redeem, (500_000)), address(s));
        _row(sec, "LP instant exit 50% (lots expired)", n, g);
        vm.prank(lps[n - 1]);
        g = _m(address(s), abi.encodeCall(s.request, (500_000)), address(s));
        _row(sec, "LP queued exit request 50%", n, g);
        vm.warp(block.timestamp + 3600);
        g = _m(address(s), abi.encodeCall(s.complete, (1)), address(s));
        _row(sec, "complete queued exit", n, g);
        address fresh = address(uint160(0xF000 + n));
        manager.transfer(fresh, idU, 10_000e6);
        vm.prank(fresh);
        manager.approve(address(s), idU, 10_000e6);
        vm.prank(fresh);
        if (n < 128) {
            g = _m(address(s), abi.encodeCall(s.deposit, (10_000e6, 0)), address(s));
            _row(sec, "deposit by a new LP (admission)", n, g);
        }
        manager.transfer(lps[0], idU, 1000e6);
        vm.prank(lps[0]);
        manager.approve(address(s), idU, 1000e6);
        vm.prank(lps[0]);
        g = _m(address(s), abi.encodeCall(s.deposit, (1000e6, 0)), address(s));
        _row(sec, "deposit by an existing LP", n, g);
    }

    function test_2_singleShard_typical() public {
        _benchOnly();
        uint256[8] memory ns = [uint256(1), 8, 16, 32, 48, 64, 96, 128];
        for (uint256 i; i < ns.length; ++i) {
            _singleShard(ns[i], 0);
        }
    }

    function test_2_singleShard_worstDeclared() public {
        _benchOnly();
        uint256[8] memory ns = [uint256(1), 8, 16, 32, 48, 64, 96, 128];
        for (uint256 i; i < ns.length; ++i) {
            _singleShard(ns[i], 1);
        }
    }

    function test_2_singleShard_adversarialPending() public {
        _benchOnly();
        uint256[5] memory ns = [uint256(1), 8, 16, 32, 64];
        for (uint256 i; i < ns.length; ++i) {
            _singleShard(ns[i], 2);
        }
    }

    /// Research-ledger gas only (no tokens, no PoolManager): RuleXLedgerHarness.fund and recover with n accounts.
    function test_2_ledgerOnly() public {
        _benchOnly();
        uint256[8] memory ns = [uint256(1), 8, 16, 32, 48, 64, 96, 128];
        for (uint256 z; z < ns.length; ++z) {
            uint256 n = ns[z];
            RuleXLedgerHarness h = new RuleXLedgerHarness(128);
            h.setRecord(false);
            for (uint32 o = 1; o <= n; ++o) {
                h.deposit(o, 10_000e6, 0, 0);
            }
            uint256 q = 3 * 1000e6 * n;
            _row(
                "ledger-only",
                "research ledger fund (no tokens)",
                n,
                _m(address(h), abi.encodeCall(h.fund, (1, q, 100)), address(h))
            );
            h.fill(1, _wFor(q));
            _row(
                "ledger-only",
                "research ledger recover (no tokens)",
                n,
                _m(address(h), abi.encodeCall(h.recover, (1)), address(h))
            );
        }
    }

    // ------------------------------------------------------------------ 3. total protocol LPs, shard size, shard count
    /// The measured shard always holds `p` LPs; every other LP sits in other shards of `p` LPs each.
    function _population(uint256 total, uint256 p, bool emptyShards) internal {
        _setUpNetwork();
        _addHook();
        RuleXShard s0 = _shard(p);
        address[] memory lps0 = _fill(s0, p, 10_000e6);
        uint256 rest = total > p ? total - p : 0;
        uint256 shards = 1;
        vm.pauseGasMetering();
        while (rest > 0) {
            RuleXShard s = _shard(p);
            uint256 m = rest < p ? rest : p;
            for (uint256 i; i < m; ++i) {
                _addLp(s, 10_000e6, 0);
            }
            rest -= m;
            ++shards;
        }
        if (emptyShards) {
            for (uint256 i; i < 1000; ++i) {
                _shard(p);
            }
            shards += 1000;
        }
        vm.resumeGasMetering();
        vm.warp(block.timestamp + 13);
        string memory sec = string.concat(
            "population-p", vm.toString(p), "-total", vm.toString(total), emptyShards ? "-plus1000empty" : ""
        );
        console2.log(string.concat("P3BV1|meta|", sec, "|shards|"), shards);
        uint256 q = 3 * 1000e6 * p;
        _row(
            sec,
            "complete sell swap on the measured shard",
            total,
            _m(address(swapRouter), _sellCall(0, _legs1(address(s0), q), q), address(s0))
        );
        _row(
            sec,
            "complete recycle swap on the measured shard",
            total,
            _m(address(swapRouter), _recycleCall(0, 1, _one(address(s0)), _wFor(q)), address(s0))
        );
        vm.warp(block.timestamp + 86_401);
        vm.prank(lps0[0]);
        _row(sec, "LP instant exit 50%", total, _m(address(s0), abi.encodeCall(s0.redeem, (500_000)), address(s0)));
        _row(
            sec,
            "createShard (with this many shards existing)",
            total,
            _m(address(factory), abi.encodeCall(factory.createShard, (p, true, 0)), address(0))
        );
    }

    function test_3_population_p64() public {
        _benchOnly();
        _population(100, 64, false);
        _population(1000, 64, false);
        _population(10_000, 64, false);
    }

    function test_3_population_p16() public {
        _benchOnly();
        _population(100, 16, false);
        _population(1000, 16, false);
        _population(10_000, 16, false);
    }

    function test_3_population_p128() public {
        _benchOnly();
        _population(1000, 128, false);
        _population(10_000, 128, false);
    }

    function test_3_population_emptyShards() public {
        _benchOnly();
        _population(100, 64, false);
        _population(100, 64, true);
    }

    /// 2, 4, 8 and 16 shards of 32 LPs; single-leg sell on shard 0.
    function test_3_shardCount() public {
        _benchOnly();
        uint256[4] memory cs = [uint256(2), 4, 8, 16];
        for (uint256 z; z < cs.length; ++z) {
            _population(cs[z] * 32, 32, false);
        }
    }

    // ------------------------------------------------------------------ 4. hook count
    function test_4_hookCount() public {
        _benchOnly();
        uint256[3] memory hs = [uint256(2), 8, 32];
        for (uint256 z; z < hs.length; ++z) {
            _setUpNetwork();
            for (uint256 i; i < hs[z]; ++i) {
                _addHook();
            }
            RuleXShard s = _shard(32);
            _fill(s, 32, 10_000e6);
            vm.warp(block.timestamp + 13);
            uint256 q = 3000e6 * 8;
            _row(
                "hooks",
                "complete sell swap via hook #1",
                hs[z],
                _m(address(swapRouter), _sellCall(0, _legs1(address(s), q), q), address(s))
            );
            _row(
                "hooks",
                "complete sell swap via the last-registered hook",
                hs[z],
                _m(address(swapRouter), _sellCall(hs[z] - 1, _legs1(address(s), q), q), address(s))
            );
            _row(
                "hooks",
                "complete recycle swap via hook #1",
                hs[z],
                _m(address(swapRouter), _recycleCall(0, 1, _one(address(s)), _wFor(q)), address(s))
            );
            delete hookList;
            delete keys;
        }
    }

    // ------------------------------------------------------------------ 5. legs per quote
    function test_5_legs() public {
        _benchOnly();
        uint256[3] memory ps = [uint256(16), 32, 64];
        uint256[3] memory ls = [uint256(1), 2, 4];
        for (uint256 a; a < ps.length; ++a) {
            for (uint256 b; b < ls.length; ++b) {
                uint256 p = ps[a];
                uint256 nl = ls[b];
                _setUpNetwork();
                _addHook();
                ShardHook.Leg[] memory legs = new ShardHook.Leg[](nl);
                address[] memory sh = new address[](nl);
                uint256 q;
                for (uint256 l; l < nl; ++l) {
                    RuleXShard s = _shard(p);
                    _fill(s, p, 10_000e6);
                    legs[l] = ShardHook.Leg(address(s), 3000e6 * p);
                    sh[l] = address(s);
                    q += legs[l].q;
                }
                vm.warp(block.timestamp + 13);
                string memory sec = string.concat("legs-p", vm.toString(p));
                _row(
                    sec,
                    "complete sell swap, all LPs of every leg fund",
                    nl,
                    _m(address(swapRouter), _sellCall(0, legs, q), address(0))
                );
                _row(
                    sec,
                    "complete recycle swap of every leg",
                    nl,
                    _m(address(swapRouter), _recycleCall(0, 1, sh, _wFor(q)), address(0))
                );
            }
        }
    }

    // ------------------------------------------------------------------ 7. worst cells not covered above
    /// Adversarial pending tranches at the 128-LP cap (single leg), 4 legs of 128 LPs (typical), and 4 legs of 16 LPs
    /// in the adversarial pending state.
    function test_7_worstCells() public {
        _benchOnly();
        _singleShard(128, 2);
        for (uint256 v; v < 5; ++v) {
            // v: 0 = 4 legs x 128 LPs, typical; 1..4 = 4 legs x 16, 32, 64, 128 LPs, 32 pending tranches per LP
            uint256 p = v == 0 ? 128 : (v == 1 ? 16 : (v == 2 ? 32 : (v == 3 ? 64 : 128)));
            _setUpNetwork();
            _addHook();
            ShardHook.Leg[] memory legs = new ShardHook.Leg[](4);
            address[][] memory lps = new address[][](4);
            uint256 q;
            for (uint256 l; l < 4; ++l) {
                RuleXShard s = _shard(p);
                lps[l] = _fill(s, p, 10_000e6);
                legs[l] = ShardHook.Leg(address(s), 3000e6 * p);
                q += legs[l].q;
            }
            vm.warp(block.timestamp + 13);
            if (v >= 1) {
                // every leg's LPs deposit 31 more times in this same second: all of them pending at the swap
                for (uint256 l; l < 4; ++l) {
                    for (uint256 d; d < 31; ++d) {
                        for (uint256 i; i < p; ++i) {
                            _deposit(RuleXShard(legs[l].shard), lps[l][i], 1e6, 0);
                        }
                    }
                }
            }
            string memory sec = v == 0
                ? "worst-cells-4legs-p128-typical"
                : string.concat("worst-cells-4legs-p", vm.toString(p), "-adversarial-32-pending");
            _row(
                sec,
                "complete sell swap, all LPs of every leg fund",
                4,
                _m(address(swapRouter), _sellCall(0, legs, q), address(0))
            );
        }
    }

    // ------------------------------------------------------------------ 6. contention and withdrawal activity
    function test_6_activity() public {
        _benchOnly();
        for (uint256 v; v < 4; ++v) {
            _setUpNetwork();
            _addHook();
            (ShardHook h2,) = _addHook();
            h2;
            RuleXShard s = _shard(32);
            address[] memory lps = _fill(s, 32, 10_000e6);
            vm.warp(block.timestamp + 86_401);
            string memory label;
            if (v == 0) {
                label = "baseline: idle shard";
            } else if (v == 1) {
                label = "20 open quotes from another hook";
                for (uint256 i; i < 20; ++i) {
                    _sell(1, _legs1(address(s), 3000e6), _wFor(3000e6));
                }
            } else if (v == 2) {
                label = "16 of 32 LPs with queued exits";
                for (uint256 i; i < 16; ++i) {
                    vm.prank(lps[i]);
                    s.request(300_000);
                }
            } else {
                label = "16 of 32 LPs exited 50% in the same block";
                for (uint256 i; i < 16; ++i) {
                    vm.prank(lps[i]);
                    s.redeem(500_000);
                }
            }
            uint256 q = 3000e6 * 8;
            _row(
                "activity",
                string.concat("complete sell swap; ", label),
                32,
                _m(address(swapRouter), _sellCall(0, _legs1(address(s), q), q), address(s))
            );
        }
    }
}

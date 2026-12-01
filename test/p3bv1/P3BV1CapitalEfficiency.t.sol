// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {P3BV1Base} from "./P3BV1Base.sol";
import {RuleXShard} from "./RuleXShard.sol";
import {ShardHook} from "./ShardHook.sol";

/// @notice Capital-efficiency retention on synthetic order flow (no research evaluation, adversarial or holdout world
///         is used, and nothing here is an economic evaluation: the price never moves, so there is no P&L).
///         Every configuration has the same 64 LPs x 10,000 USDC, the same 4 hooks and the same quote sequence; only
///         the vault topology and the router policy differ:
///         - single:   one shard of 64 LPs accepting all hooks (the D3-like shared reserve);
///         - isolated: one shard of 16 LPs per hook, accepting only that hook (the D1*-like control);
///         - k4-A / k16-A: 4 or 16 shards (16 or 4 LPs), every hook accepted, one shard per quote: the router picks
///           the shard with the largest current `fundable` (an off-chain preview), refusing if it is too small;
///         - k4-B / k16-B: same shards, up to 4 legs: greedy over shards by `fundable`, refusing if 4 legs are not
///           enough.
///         Every quote is a complete swap through PoolSwapTest; each is recycled by a complete reverse swap after its
///         holding time. Gas is measured per transaction under --isolate.
///         Run: P3BV1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv1/t.sh --match-contract P3BV1CapitalEfficiency --isolate -vv
contract P3BV1CapitalEfficiencyTest is P3BV1Base {
    uint256 internal constant NQ = 240;
    uint256 internal constant LPS = 64;
    uint256 internal constant EACH = 10_000e6;

    struct Open {
        uint256 hook;
        uint256 k;
        address[] shards;
        uint256 a;
        uint256 due;
    }

    /// @dev Largest quote, in units of 3 raw: 5,000e6 (light load, up to 15,000 USDC) or 15,000e6 (heavy: up to 45,000
    ///      USDC, more than one 16-shard slice can fund, and enough open quotes to saturate the single reserve).
    uint256 internal sizeMax = 5000e6;
    RuleXShard[] internal shards;
    Open[] internal open;
    uint256 internal rng;

    function _r(uint256 m) internal returns (uint256) {
        rng = uint256(keccak256(abi.encode(rng)));
        return rng % m;
    }

    function _build(uint256 topo) internal {
        _setUpNetwork();
        for (uint256 h; h < 4; ++h) {
            _addHook();
        }
        delete shards;
        delete open;
        if (topo == 0) {
            shards.push(_shard(64));
        } else if (topo == 1) {
            for (uint256 h; h < 4; ++h) {
                vm.prank(address(uint160(0xC000 + h)));
                shards.push(RuleXShard(factory.createShard(16, false, 1 << (h + 1))));
            }
        } else {
            uint256 k = topo == 2 ? 4 : 16;
            for (uint256 i; i < k; ++i) {
                shards.push(_shard(64 / k));
            }
        }
        uint256 per = LPS / shards.length;
        for (uint256 i; i < shards.length; ++i) {
            for (uint256 j; j < per; ++j) {
                _addLp(shards[i], EACH, 0);
            }
        }
        vm.warp(block.timestamp + 86_401);
    }

    /// @dev Demand: 0 balanced (each hook 25%), 1 concentrated (hook 0 gets 70%), 2 rotating (the hot hook, 70%,
    ///      changes every 40 quotes). Sizes: 3 x uniform(1, 5,000e6) raw, i.e. up to 15,000 USDC (2.3% of capital);
    ///      holding time 5 to 60 quotes.
    function _hookFor(uint256 pattern, uint256 i) internal returns (uint256) {
        if (pattern == 0) return _r(4);
        uint256 hot = pattern == 1 ? 0 : (i / 40) % 4;
        return _r(10) < 7 ? hot : (hot + 1 + _r(3)) % 4;
    }

    function _legsFor(uint256 topo, uint256 policyB, uint256 hook, uint256 q)
        internal
        view
        returns (ShardHook.Leg[] memory legs, bool ok)
    {
        if (topo == 0 || topo == 1) {
            RuleXShard s = topo == 0 ? shards[0] : shards[hook];
            if (s.fundable() < q) return (legs, false);
            return (_legs1(address(s), q), true);
        }
        uint256 n = shards.length;
        uint256[] memory f = new uint256[](n);
        uint256[] memory order = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            f[i] = shards[i].fundable() / 3 * 3;
            order[i] = i;
        }
        for (uint256 i = 1; i < n; ++i) {
            uint256 x = order[i];
            uint256 j = i;
            while (j > 0 && f[order[j - 1]] < f[x]) {
                order[j] = order[j - 1];
                --j;
            }
            order[j] = x;
        }
        if (policyB == 0) {
            if (f[order[0]] < q) return (legs, false);
            return (_legs1(address(shards[order[0]]), q), true);
        }
        uint256 left = q;
        uint256 m;
        ShardHook.Leg[] memory tmp = new ShardHook.Leg[](4);
        for (uint256 i; i < n && m < 4 && left > 0; ++i) {
            uint256 take = f[order[i]] < left ? f[order[i]] : left;
            if (take == 0) break;
            tmp[m++] = ShardHook.Leg(address(shards[order[i]]), take);
            left -= take;
        }
        if (left > 0) return (legs, false);
        legs = new ShardHook.Leg[](m);
        for (uint256 i; i < m; ++i) {
            legs[i] = tmp[i];
        }
        return (legs, true);
    }

    function _run(uint256 topo, uint256 policyB, uint256 pattern) internal {
        _build(topo);
        rng = uint256(keccak256(abi.encode("ce", pattern)));
        uint256 filledN;
        uint256 filledV;
        uint256 refusedN;
        uint256 refusedV;
        uint256 strandedAtRefusal;
        uint256 legsUsed;
        uint256 sellGas;
        uint256 recycleGas;
        uint256 utilSum;
        uint256 total = LPS * EACH;
        for (uint256 i; i < NQ; ++i) {
            // recycle everything due
            for (uint256 j; j < open.length;) {
                if (open[j].due <= i) {
                    Open memory o = open[j];
                    uint256 g0 = gasleft();
                    (bool okR,) = address(swapRouter)
                        .call(_swapCall(o.hook, false, int256(o.a), abi.encode(uint256(1), o.k, o.shards)));
                    recycleGas += g0 - gasleft();
                    require(okR, "recycle");
                    open[j] = open[open.length - 1];
                    open.pop();
                } else {
                    ++j;
                }
            }
            uint256 hook = _hookFor(pattern, i);
            uint256 q = 3 * (1 + _r(sizeMax));
            uint256 hold = 5 + _r(56);
            (ShardHook.Leg[] memory legs, bool ok) = _legsFor(topo, policyB, hook, q);
            uint256 freeCap;
            for (uint256 s; s < shards.length; ++s) {
                freeCap += shards[s].fundable();
            }
            if (!ok) {
                ++refusedN;
                refusedV += q;
                if (freeCap >= q) strandedAtRefusal += q; // enough capacity existed, but not where routing could use it
                continue;
            }
            uint256 g1 = gasleft();
            (bool okS,) = address(swapRouter).call(_sellCall(hook, legs, q));
            sellGas += g1 - gasleft();
            require(okS, "sell");
            ++filledN;
            filledV += q;
            legsUsed += legs.length;
            address[] memory sh = new address[](legs.length);
            for (uint256 l; l < legs.length; ++l) {
                sh[l] = legs[l].shard;
            }
            open.push(Open(hook, hookList[hook].nonce(), sh, _wFor(q), i + hold));
            uint256 committed;
            for (uint256 s; s < shards.length; ++s) {
                (, uint256[2] memory pools,,,) = shards[s].totals();
                committed += pools[0] + pools[1] * PRICE_NUM / PRICE_DEN;
            }
            utilSum += committed * 1e6 / total;
        }
        string[4] memory topoName = ["single", "isolated", "k4", "k16"];
        string memory cfg = string.concat(topoName[topo], topo >= 2 ? (policyB == 1 ? "-B" : "-A") : "");
        console2.log(
            string.concat(
                "P3BV1|capital|",
                cfg,
                sizeMax == 5000e6 ? "|pattern" : "|heavy-pattern",
                vm.toString(pattern),
                "|filledN=",
                vm.toString(filledN),
                "|filledUSDC=",
                vm.toString(filledV / 1e6),
                "|refusedN=",
                vm.toString(refusedN),
                "|refusedUSDC=",
                vm.toString(refusedV / 1e6),
                "|strandedUSDC=",
                vm.toString(strandedAtRefusal / 1e6)
            )
        );
        console2.log(
            string.concat(
                "P3BV1|capital-gas|",
                cfg,
                sizeMax == 5000e6 ? "|pattern" : "|heavy-pattern",
                vm.toString(pattern),
                "|sellGas=",
                vm.toString(sellGas),
                "|recycleGas=",
                vm.toString(recycleGas),
                "|legs=",
                vm.toString(legsUsed),
                "|meanUtilPpm=",
                vm.toString(filledN == 0 ? 0 : utilSum / filledN)
            )
        );
    }

    function _pattern(uint256 p) internal {
        _run(0, 0, p);
        _run(1, 0, p);
        _run(2, 0, p);
        _run(2, 1, p);
        _run(3, 0, p);
        _run(3, 1, p);
    }

    function test_balanced() public {
        _benchOnly();
        _pattern(0);
    }

    function test_concentrated() public {
        _benchOnly();
        _pattern(1);
    }

    function test_rotating() public {
        _benchOnly();
        _pattern(2);
    }

    function test_heavy_balanced() public {
        _benchOnly();
        sizeMax = 15_000e6;
        _pattern(0);
    }

    function test_heavy_concentrated() public {
        _benchOnly();
        sizeMax = 15_000e6;
        _pattern(1);
    }

    function test_heavy_rotating() public {
        _benchOnly();
        sizeMax = 15_000e6;
        _pattern(2);
    }

    function _sellCall(uint256 hookIdx, ShardHook.Leg[] memory legs, uint256 q) internal view returns (bytes memory) {
        return _swapCall(hookIdx, true, -int256(_wFor(q)), _sellData(legs));
    }
}

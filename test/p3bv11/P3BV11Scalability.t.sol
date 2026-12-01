// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {Vm} from "forge-std/Vm.sol";
import {P3BV11Base} from "./P3BV11Base.sol";
import {RuleXShard11} from "./RuleXShard11.sol";
import {RoutedShardHook} from "./RoutedShardHook.sol";

/// @notice Useful-capital scalability (architecture section 8, experiment 5): with 100, 1,000 and 10,000 LPs in shards
///         of at most 16, how much of the capital can quotes actually use? Complete swaps on a real PoolManager under
///         `--isolate`; synthetic quotes, no research data, no economic quantity.
/// @dev Distributions (P = 16):
///      - uniform: 16 LPs of 10,000 USDC per shard;
///      - skewed: 16 LPs per shard, deposits 1,000 * (1 + 99 u^3) USDC, u uniform (mean about 25,750; up to 100,000);
///      - imbalanced: shard i holds 1 + (7 i mod 16) LPs of 10,000 USDC (1 to 16, mean 8.5).
///      Workloads (100 quotes, each held 5 to 60 quotes, then recycled):
///      - Q-small: uniform up to the median shard's capacity at the start;
///      - Q-mixed: log-uniform from 0.01 F to 4 F, F = 144,000 USDC (one full uniform shard's capacity).
///      Routers: R-O (caller names the 4 largest fundable shards greedily, mode 0), R-S (4 draws), R-H (1 draw, then the
///      4 largest fundable shards as candidates). Discovery keeps an exact off-chain cache of every shard's fundable
///      capacity, refreshed for every shard a transaction touched (from the shards' `Reserved` events).
///      Rows: P3BV11|useful|... Run: P3BV11_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv11/t.sh
///      --match-contract P3BV11Scalability --isolate -vv
contract P3BV11ScalabilityTest is P3BV11Base {
    uint256 internal constant NQ = 100;
    uint256 internal constant F = 144_000e6;
    bytes32 internal constant RESERVED = keccak256("Reserved(address,uint256,uint256)");

    struct Open {
        uint256 k;
        uint256 due;
        address[] legs;
        uint256 aOut;
    }

    struct Stat {
        uint256 demand;
        uint256 filled;
        uint256 refusedN;
        uint256 refusedIdleN;
        uint256 refusedIdleV;
        uint256 refusedReachN;
        uint256 refusedTop3N;
        uint256 legsSum;
        uint256 maxLegs;
        uint256 gasSum;
        uint256 gasMax;
        uint256 served;
    }

    RuleXShard11[] internal sh;
    mapping(address => uint256) internal idxOf;
    uint256[] internal cache;
    Open[] internal opens;
    uint256 internal rng;

    function _r(uint256 m) internal returns (uint256) {
        rng = uint256(keccak256(abi.encode(rng)));
        return rng % m;
    }

    function _populate(uint256 n, uint256 dist) internal {
        _setUpNetwork();
        _addHook(0, false);
        _addHook(4, true);
        _addHook(1, true);
        delete sh;
        rng = uint256(keccak256(abi.encode("pop", n, dist)));
        uint256 left = n;
        uint256 i;
        while (left > 0) {
            uint256 m = dist == 2 ? 1 + (7 * i) % 16 : 16;
            if (m > left) m = left;
            RuleXShard11 s = _shard(16);
            for (uint256 j; j < m; ++j) {
                uint256 d = 10_000e6;
                if (dist == 1) {
                    uint256 u = _r(1e6);
                    d = 1000e6 + 99 * 1000e6 * u / 1e6 * u / 1e6 * u / 1e6;
                }
                _addLp(s, d, 0);
            }
            idxOf[address(s)] = sh.length;
            sh.push(s);
            left -= m;
            ++i;
        }
        vm.warp(block.timestamp + 13);
        for (uint256 j; j < sh.length; ++j) {
            if (sh[j].routerWeight() >= MIN_WEIGHT) router.join(address(sh[j]));
        }
        delete cache;
        for (uint256 j; j < sh.length; ++j) {
            cache.push(sh[j].fundable());
        }
    }

    function _top4() internal view returns (uint256[4] memory top, uint256 reach, uint256 idle) {
        uint256[4] memory v;
        for (uint256 j; j < cache.length; ++j) {
            uint256 f = cache[j];
            idle += f;
            if (f <= v[3]) continue;
            uint256 p = 3;
            while (p > 0 && v[p - 1] < f) {
                v[p] = v[p - 1];
                top[p] = top[p - 1];
                --p;
            }
            v[p] = f;
            top[p] = j;
        }
        reach = v[0] + v[1] + v[2] + v[3];
    }

    function _median() internal view returns (uint256) {
        uint256[] memory a = new uint256[](sh.length);
        for (uint256 j; j < sh.length; ++j) {
            a[j] = sh[j].capacityHint();
        }
        for (uint256 i = 1; i < a.length; ++i) {
            uint256 x = a[i];
            uint256 j = i;
            while (j > 0 && a[j - 1] > x) {
                a[j] = a[j - 1];
                --j;
            }
            a[j] = x;
        }
        return a[a.length / 2];
    }

    function _refresh(address s) internal {
        cache[idxOf[s]] = RuleXShard11(s).fundable();
    }

    /// @dev Shards that reserved for this transaction, from their `Reserved` events.
    function _touched(Vm.Log[] memory logs) internal pure returns (address[] memory t, uint256 n) {
        t = new address[](8);
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == RESERVED) t[n++] = logs[i].emitter;
        }
    }

    function _quote(uint256 router_, uint256 q, Stat memory st) internal returns (bool ok, address[] memory legs) {
        (uint256[4] memory top, uint256 reach, uint256 idle) = _top4();
        st.demand += q;
        bytes memory data;
        address[] memory named;
        if (router_ == 0) {
            RoutedShardHook.Leg[] memory l = new RoutedShardHook.Leg[](4);
            uint256 left = q;
            uint256 m;
            for (uint256 i; i < 4 && left > 0; ++i) {
                uint256 f = cache[top[i]] / 3 * 3;
                uint256 take = f < left ? f : left;
                if (take == 0) break;
                l[m++] = RoutedShardHook.Leg(address(sh[top[i]]), take);
                left -= take;
            }
            if (left > 0) {
                _refuse(st, q, idle, reach, _top3(top));
                return (false, legs);
            }
            assembly ("memory-safe") {
                mstore(l, m)
            }
            named = new address[](m);
            for (uint256 i; i < m; ++i) {
                named[i] = l[i].shard;
            }
            data = _sellCall(0, l, q);
        } else {
            address[] memory c = new address[](router_ == 2 ? 4 : 0);
            for (uint256 i; i < c.length; ++i) {
                c[i] = address(sh[top[i]]);
            }
            data = _routedCall(router_, c, q);
        }
        vm.recordLogs();
        uint256 g0 = gasleft();
        (ok,) = address(swapRouter).call(data);
        uint256 g = g0 - gasleft();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (!ok) {
            _refuse(st, q, idle, reach, _top3(top));
            return (false, legs);
        }
        uint256 n;
        if (router_ == 0) {
            legs = named;
            n = named.length;
        } else {
            (legs, n) = _touched(logs);
            assembly ("memory-safe") {
                mstore(legs, n)
            }
        }
        for (uint256 i; i < n; ++i) {
            _refresh(legs[i]);
        }
        st.filled += q;
        st.served += 1;
        st.legsSum += n;
        if (n > st.maxLegs) st.maxLegs = n;
        st.gasSum += g;
        if (g > st.gasMax) st.gasMax = g;
    }

    /// @dev Sum of the 3 largest fundable capacities (by value, so that fewer than 3 non-zero shards are not
    ///      double-counted through the default index 0).
    function _top3(uint256[4] memory) internal view returns (uint256 s) {
        uint256[3] memory v;
        for (uint256 j; j < cache.length; ++j) {
            uint256 f = cache[j];
            if (f <= v[2]) continue;
            uint256 p = 2;
            while (p > 0 && v[p - 1] < f) {
                v[p] = v[p - 1];
                --p;
            }
            v[p] = f;
        }
        s = v[0] + v[1] + v[2];
    }

    /// @dev refusedTop3N counts refusals of quotes the 3 largest fundable shards could fund: the R-H liveness claim says
    ///      there are none under R-H.
    function _refuse(Stat memory st, uint256 q, uint256 idle, uint256 reach, uint256 top3) internal pure {
        ++st.refusedN;
        if (top3 >= q) ++st.refusedTop3N;
        if (idle >= q) {
            ++st.refusedIdleN;
            st.refusedIdleV += q;
        }
        if (reach < q) ++st.refusedReachN;
    }

    function _run(uint256 n, uint256 dist, uint256 router_, uint256 workload, string memory label) internal {
        delete opens;
        rng = uint256(keccak256(abi.encode("q", n, dist, workload)));
        Stat memory st;
        uint256 med = _median();
        (, uint256 reach0, uint256 idle0) = _top4();
        uint256 eligible;
        for (uint256 j; j < sh.length; ++j) {
            (uint256[2] memory b,,,,) = sh[j].totals();
            eligible += b[0];
        }
        for (uint256 i; i < NQ; ++i) {
            vm.warp(block.timestamp + 1);
            vm.prevrandao(bytes32(uint256(keccak256(abi.encode("rand", n, dist, workload, i)))));
            _recycleDue(router_, i);
            uint256 q;
            if (workload == 0) {
                q = 3 * (1 + _r(med / 3));
            } else {
                // log-uniform on [0.01 F, 4 F]: F / 100 * 400^u, u in [0, 1), by exp2 on 1e6-scaled exponent
                uint256 u = _r(1e6);
                q = F / 100 * _pow400(u) / 1e18 / 3 * 3;
            }
            uint256 hold = 5 + _r(56);
            uint256 k = hookList[router_].nonce() + 1;
            (bool ok, address[] memory legs) = _quote(router_, q, st);
            if (ok) {
                uint256 aOut;
                for (uint256 j; j < legs.length; ++j) {
                    (,,, uint256 p1,,) = RuleXShard11(legs[j]).commitmentOf(address(hookList[router_]), k);
                    aOut += p1;
                }
                opens.push(Open(k, i + hold, legs, aOut));
            }
        }
        uint256 maxAdm = _maxAdmitted(router_);
        string[3] memory dn = ["uniform", "skewed", "imbalanced"];
        string[3] memory rn = ["R-O", "R-S", "R-H"];
        string memory head = string.concat(
            "P3BV11|useful|",
            label,
            "|",
            vm.toString(n),
            "|",
            dn[dist],
            "|",
            workload == 0 ? "Q-small" : "Q-mixed",
            "|",
            rn[router_]
        );
        console2.log(
            string.concat(
                head,
                "|shards=",
                vm.toString(sh.length),
                "|eligibleUSDC=",
                vm.toString(eligible / 1e6),
                "|idleCapStartUSDC=",
                vm.toString(idle0 / 1e6),
                "|reach4StartUSDC=",
                vm.toString(reach0 / 1e6),
                "|medianShardCapUSDC=",
                vm.toString(med / 1e6),
                "|maxAdmittedEndUSDC=",
                vm.toString(maxAdm / 1e6)
            )
        );
        console2.log(
            string.concat(
                head,
                "|demandUSDC=",
                vm.toString(st.demand / 1e6),
                "|filledUSDC=",
                vm.toString(st.filled / 1e6),
                "|refusedN=",
                vm.toString(st.refusedN),
                "|refusedIdleN=",
                vm.toString(st.refusedIdleN),
                "|refusedIdleUSDC=",
                vm.toString(st.refusedIdleV / 1e6),
                "|refusedBeyondReach4N=",
                vm.toString(st.refusedReachN),
                "|refusedWithinTop3N=",
                vm.toString(st.refusedTop3N)
            )
        );
        console2.log(
            string.concat(
                head,
                "|served=",
                vm.toString(st.served),
                "|meanLegsMilli=",
                vm.toString(st.served == 0 ? 0 : st.legsSum * 1000 / st.served),
                "|maxLegs=",
                vm.toString(st.maxLegs),
                "|gasMean=",
                vm.toString(st.served == 0 ? 0 : st.gasSum / st.served),
                "|gasMax=",
                vm.toString(st.gasMax)
            )
        );
    }

    /// @dev 400^(u / 1e6) * 1e18 by repeated squaring on the binary digits of u / 1e6 (20 digits; relative error well
    ///      below 1e-5, enough for a synthetic size distribution).
    function _pow400(uint256 u) internal pure returns (uint256 r) {
        r = 1e18;
        uint256 b = 400e18;
        uint256 frac = u * (1 << 20) / 1e6;
        for (uint256 i = 20; i > 0; --i) {
            b = _sqrt(b * 1e18);
            if ((frac >> (i - 1)) & 1 == 1) r = r * b / 1e18;
        }
    }

    function _sqrt(uint256 x) internal pure returns (uint256 y) {
        if (x == 0) return 0;
        y = x;
        uint256 z = (x + 1) / 2;
        while (z < y) {
            y = z;
            z = (x / z + z) / 2;
        }
    }

    function _recycleDue(uint256 router_, uint256 i) internal {
        for (uint256 j; j < opens.length;) {
            if (opens[j].due > i) {
                ++j;
                continue;
            }
            Open memory o = opens[j];
            _mustCall(_recycleCall(router_, o.k, o.legs, o.aOut));
            for (uint256 l; l < o.legs.length; ++l) {
                _refresh(o.legs[l]);
            }
            opens[j] = opens[opens.length - 1];
            opens.pop();
        }
    }

    /// @dev Largest quote the router serves in the final state (binary search on snapshots; R-O and R-H use the 4
    ///      largest fundable shards; R-S depends on the draws of this block).
    function _maxAdmitted(uint256 router_) internal returns (uint256 lo) {
        (uint256[4] memory top, uint256 reach,) = _top4();
        uint256 hi = reach + 3;
        lo = 0;
        for (uint256 it; it < 24 && hi - lo > 3e6; ++it) {
            uint256 mid = (lo + hi) / 2 / 3 * 3;
            uint256 snap = vm.snapshotState();
            bool ok;
            if (router_ == 0) {
                Stat memory st;
                (ok,) = _quote(0, mid, st);
            } else {
                address[] memory c = new address[](router_ == 2 ? 4 : 0);
                for (uint256 i; i < c.length; ++i) {
                    c[i] = address(sh[top[i]]);
                }
                (ok,) = address(swapRouter).call(_routedCall(router_, c, mid));
            }
            vm.revertToState(snap);
            if (ok) lo = mid;
            else hi = mid;
        }
    }

    function _scale(uint256 n) internal {
        for (uint256 dist; dist < 3; ++dist) {
            vm.pauseGasMetering();
            _populate(n, dist);
            vm.resumeGasMetering();
            uint256 snap = vm.snapshotState();
            for (uint256 w; w < 2; ++w) {
                for (uint256 r; r < 3; ++r) {
                    _run(n, dist, r, w, "declared");
                    vm.revertToState(snap); // also restores this contract's cache and open list
                }
            }
        }
    }

    function test_useful_100() public {
        _benchOnly();
        _scale(100);
    }

    function test_useful_1000() public {
        _benchOnly();
        _scale(1000);
    }

    function test_useful_10000() public {
        _benchOnly();
        _scale(10_000);
    }

    /// Sensitivity, not part of the predeclared verdict: 10,000 uniform LPs with about 60% of every shard's capacity
    /// already committed (each shard a random 20% to 100% of its capacity, by a mode-0 quote from another hook), then
    /// Q-mixed under each router.
    function test_useful_10000_preloaded() public {
        _benchOnly();
        vm.pauseGasMetering();
        _populate(10_000, 0);
        rng = uint256(keccak256("preload"));
        _addHook(0, false); // hook 3: background flow
        for (uint256 j; j < sh.length; ++j) {
            uint256 q = cache[j] * (20 + _r(81)) / 100 / 3 * 3;
            if (q == 0) continue;
            _mustCall(_sellCall(3, _legs1(address(sh[j]), q), q));
            router.sync(address(sh[j]));
            _refresh(address(sh[j]));
        }
        vm.resumeGasMetering();
        uint256 snap = vm.snapshotState();
        for (uint256 r; r < 3; ++r) {
            _run(10_000, 0, r, 1, "preload60");
            vm.revertToState(snap);
        }
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {Vm} from "forge-std/Vm.sol";
import {Rc2Base} from "./Rc2Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {RoutedShardHook} from "../../src/rc/RoutedShardHook.sol";

/// @notice Useful capital at 1,000 and 10,000 LPs (RC2 preregistration section 6.3): a port of P3B-V1.1's
///         `P3BV11Scalability.t.sol` to the RC contracts, with the same populations, quote sequences, holds and seeds,
///         for RC1-RO (caller names the 4 largest fundable shards), RC1-RH (RC1 router: 1 draw, then the 4 largest
///         fundable shards as candidates), RC2-FP4 and RC2-FP8. Complete swaps on a real PoolManager; synthetic quotes,
///         no research data, no economic quantity.
/// @dev Distributions (P = 16): uniform (16 LPs x 10,000 USDC per shard); skewed (16 LPs, 1,000 * (1 + 99 u^3) USDC);
///      imbalanced (shard i holds 1 + (7 i mod 16) LPs of 10,000 USDC). Workloads (100 quotes, each held 5 to 60 quotes,
///      then recycled): Q-small (uniform up to the median shard's capacity), Q-mixed (log-uniform 0.01 F to 4 F,
///      F = 144,000 USDC). RC1 discovery: an exact off-chain cache of every shard's fundable capacity, refreshed for
///      every shard a transaction touched (from `Reserved` events). RC2 needs no discovery. Every design runs from the
///      same snapshot. Rows: RC2USEFUL|... Opt-in: RC2_BENCH=true; run with --isolate.
contract Rc2UsefulTest is Rc2Base {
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

    RuleXShard[] internal sh;
    mapping(address => uint256) internal idxOf;
    uint256[] internal cache;
    Open[] internal opens;
    uint256 internal rng;

    function _r(uint256 m) internal returns (uint256) {
        rng = uint256(keccak256(abi.encode(rng)));
        return rng % m;
    }

    /// design 0 RC1-RO, 1 RC1-RH, 2 RC2-FP4, 3 RC2-FP8
    function _populate(uint256 n, uint256 dist) internal {
        _setUpRc2();
        _addHook(0); // RC1 hook 0: caller-named (R-O)
        _addHook(1); // RC1 hook 1: R-H
        _addFairHook(4, 8, madapter, 0);
        _addFairHook(8, 12, madapter, 0);
        delete sh;
        rng = uint256(keccak256(abi.encode("pop", n, dist)));
        uint256 left = n;
        uint256 i;
        while (left > 0) {
            uint256 m = dist == 2 ? 1 + (7 * i) % 16 : 16;
            if (m > left) m = left;
            RuleXShard s = _shard(16);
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
        vm.warp(vm.getBlockTimestamp() + 13);
        for (uint256 j; j < sh.length; ++j) {
            if (sh[j].routerWeight() >= MIN_WEIGHT) {
                router.join(address(sh[j]));
                frouter.join(address(sh[j]));
            }
        }
        delete cache;
        for (uint256 j; j < sh.length; ++j) {
            cache.push(sh[j].fundable());
        }
    }

    function _topK(uint256 kk) internal view returns (uint256[] memory top, uint256 reach, uint256 idle) {
        top = new uint256[](kk);
        uint256[] memory v = new uint256[](kk);
        for (uint256 j; j < cache.length; ++j) {
            uint256 f = cache[j];
            idle += f;
            if (f <= v[kk - 1]) continue;
            uint256 p = kk - 1;
            while (p > 0 && v[p - 1] < f) {
                v[p] = v[p - 1];
                top[p] = top[p - 1];
                --p;
            }
            v[p] = f;
            top[p] = j;
        }
        for (uint256 j; j < kk; ++j) {
            reach += v[j];
        }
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
        cache[idxOf[s]] = RuleXShard(s).fundable();
    }

    function _touched(Vm.Log[] memory logs) internal pure returns (address[] memory t, uint256 n) {
        t = new address[](16);
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == RESERVED) t[n++] = logs[i].emitter;
        }
    }

    function _hookOf(uint256 d) internal view returns (address) {
        return d < 2 ? address(hookList[d]) : address(fhooks[d - 2]);
    }

    function _nonceOf(uint256 d) internal view returns (uint256) {
        return d < 2 ? hookList[d].nonce() : fhooks[d - 2].nonce();
    }

    /// @dev The swap calldata for design d and quote q (and the quote actually sold: RC2 sells the largest W input
    ///      whose quote is at most q, equal to q here with the fixed-price adapter).
    function _data(uint256 d, uint256 q) internal view returns (bytes memory data, uint256 qq, bool feasible) {
        (uint256[] memory top,,) = _topK(4);
        qq = q;
        feasible = true;
        if (d == 0) {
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
            if (left > 0) return (data, qq, false);
            assembly ("memory-safe") {
                mstore(l, m)
            }
            data = _sellCall(0, l, q);
        } else if (d == 1) {
            address[] memory c = new address[](4);
            for (uint256 i; i < 4; ++i) {
                c[i] = address(sh[top[i]]);
            }
            data = _routedCall(1, c, q);
        } else {
            uint256 aIn;
            (aIn, qq) = _aInFor(d - 2, q);
            data = _fairSellCall(d - 2, aIn);
        }
    }

    function _quote(uint256 d, uint256 q, Stat memory st) internal returns (bool ok, address[] memory legs) {
        (uint256[] memory top4, uint256 reach, uint256 idle) = _topK(4);
        top4;
        (bytes memory data, uint256 qq, bool feasible) = _data(d, q);
        q = qq;
        st.demand += q;
        if (!feasible) {
            _refuse(st, q, idle, reach);
            return (false, legs);
        }
        vm.recordLogs();
        uint256 g0 = gasleft();
        (ok,) = address(swapRouter).call(data);
        uint256 g = g0 - gasleft();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        if (!ok) {
            _refuse(st, q, idle, reach);
            return (false, legs);
        }
        uint256 n;
        (legs, n) = _touched(logs);
        assembly ("memory-safe") {
            mstore(legs, n)
        }
        // Funded legs only (a shard can reserve 0 and emit nothing; a shard in `legs` funded > 0).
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

    function _top3() internal view returns (uint256 s) {
        (, s,) = _topK(3);
    }

    function _refuse(Stat memory st, uint256 q, uint256 idle, uint256 reach) internal view {
        ++st.refusedN;
        if (_top3() >= q) ++st.refusedTop3N;
        if (idle >= q) {
            ++st.refusedIdleN;
            st.refusedIdleV += q;
        }
        if (reach < q) ++st.refusedReachN;
    }

    struct Ctx {
        uint256 n;
        uint256 dist;
        uint256 d;
        uint256 workload;
        uint256 med;
        uint256 reach0;
        uint256 reach80;
        uint256 idle0;
        uint256 eligible;
        uint256 maxAdm;
    }

    function _run(uint256 n, uint256 dist, uint256 d, uint256 workload, string memory label) internal {
        delete opens;
        rng = uint256(keccak256(abi.encode("q", n, dist, workload)));
        Stat memory st;
        Ctx memory c;
        (c.n, c.dist, c.d, c.workload) = (n, dist, d, workload);
        c.med = _median();
        (, c.reach0, c.idle0) = _topK(4);
        (, c.reach80,) = _topK(8);
        for (uint256 j; j < sh.length; ++j) {
            (uint256[2] memory b,,,,) = sh[j].totals();
            c.eligible += b[0];
        }
        for (uint256 i; i < NQ; ++i) {
            _iter(c, i, st);
        }
        c.maxAdm = _maxAdmitted(d);
        _log(c, st, label);
    }

    function _iter(Ctx memory c, uint256 i, Stat memory st) internal {
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.prevrandao(bytes32(uint256(keccak256(abi.encode("rand", c.n, c.dist, c.workload, i)))));
        _recycleDue(c.d, i);
        uint256 q;
        if (c.workload == 0) {
            q = 3 * (1 + _r(c.med / 3));
        } else {
            uint256 u = _r(1e6);
            q = F / 100 * _pow400(u) / 1e18 / 3 * 3;
        }
        uint256 hold = 5 + _r(56);
        uint256 k = _nonceOf(c.d) + 1;
        (bool ok, address[] memory legs) = _quote(c.d, q, st);
        if (ok) {
            uint256 aOut;
            for (uint256 j; j < legs.length; ++j) {
                (,,, uint256 p1,,) = RuleXShard(legs[j]).commitmentOf(_hookOf(c.d), k);
                aOut += p1;
            }
            opens.push(Open(k, i + hold, legs, aOut));
        }
    }

    function _log(Ctx memory c, Stat memory st, string memory label) internal pure {
        string[3] memory dn = ["uniform", "skewed", "imbalanced"];
        string[4] memory rn = ["RC1-RO", "RC1-RH", "RC2-FP4", "RC2-FP8"];
        string memory head = string.concat(
            "RC2USEFUL|",
            label,
            "|",
            vm.toString(c.n),
            "|",
            dn[c.dist],
            "|",
            c.workload == 0 ? "Q-small" : "Q-mixed",
            "|",
            rn[c.d]
        );
        console2.log(
            string.concat(
                head,
                "|eligibleUSDC=",
                vm.toString(c.eligible / 1e6),
                "|idleCapStartUSDC=",
                vm.toString(c.idle0 / 1e6),
                "|reach4StartUSDC=",
                vm.toString(c.reach0 / 1e6),
                "|reach8StartUSDC=",
                vm.toString(c.reach80 / 1e6),
                "|maxAdmittedEndUSDC=",
                vm.toString(c.maxAdm / 1e6)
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

    function _recycleDue(uint256 d, uint256 i) internal {
        for (uint256 j; j < opens.length;) {
            if (opens[j].due > i) {
                ++j;
                continue;
            }
            Open memory o = opens[j];
            if (d < 2) _mustCall(_recycleCall(d, o.k, o.legs, o.aOut));
            else _mustCall(_fairRecycleCall(d - 2, o.k, o.legs, o.aOut));
            for (uint256 l; l < o.legs.length; ++l) {
                _refresh(o.legs[l]);
            }
            opens[j] = opens[opens.length - 1];
            opens.pop();
        }
    }

    /// @dev Largest quote the design serves in the final state (binary search on snapshots).
    function _maxAdmitted(uint256 d) internal returns (uint256 lo) {
        (, uint256 reach,) = _topK(d == 3 ? 8 : 4);
        uint256 hi = reach + 3;
        for (uint256 it; it < 24 && hi - lo > 3e6; ++it) {
            uint256 mid = (lo + hi) / 2 / 3 * 3;
            uint256 snap = vm.snapshotState();
            (bytes memory data,, bool feasible) = _data(d, mid);
            bool ok;
            if (feasible) (ok,) = address(swapRouter).call(data);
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
                for (uint256 d; d < 4; ++d) {
                    _run(n, dist, d, w, "declared");
                    vm.revertToState(snap);
                }
            }
        }
    }

    function test_useful_1000() public {
        if (!vm.envOr("RC2_BENCH", false)) vm.skip(true);
        _scale(1000);
    }

    function test_useful_10000() public {
        if (!vm.envOr("RC2_BENCH", false)) vm.skip(true);
        _scale(10_000);
    }
}

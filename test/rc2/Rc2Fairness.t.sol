// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {Rc2Base} from "./Rc2Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {RoutedShardHook} from "../../src/rc/RoutedShardHook.sol";

/// @notice Fairness simulation (RC2 preregistration section 6.1): a port of P3B-V1.1's `P3BV11Fairness.t.sol` to the RC
///         contracts, with the same populations, quote sizes, holds and seeds, for RC1-RO (caller-named greedy legs),
///         RC1-RH (RC1 router: 1 draw, then the 4 largest fundable shards as candidates) and RC2-FP4 / RC2-FP8. The
///         price never moves; the measured quantity is capital-time (committed USDC summed over quote steps).
/// @dev Eight shards of 2, 4, 8 and 16 LPs (twice each), every LP 10,000 USDC; the first LP of each shard is the probe.
///      A ninth shard (4 LPs) joins at step 150. 300 quotes, each recycled after 5 to 40 steps. Small: 300 to 9,000
///      USDC; large: 3,000 to 60,000 USDC. Clock moves use `vm.getBlockTimestamp()` (the P3B-V1.1 original used
///      `block.timestamp` in its loop, which via-IR hoists; here every step really advances one second). The newcomer's
///      weight share is its current `routerWeight` over the sum of the members' current weights (RC2 stores no
///      weights). Rows: RC2FAIR|... Opt-in: RC2_BENCH=true.
contract Rc2FairnessTest is Rc2Base {
    uint256 internal constant STEPS = 300;
    uint256 internal constant JOIN_AT = 150;

    struct Open {
        uint256 k;
        uint256 due;
    }

    struct Acc {
        uint256 refused;
        uint256 refusedIdle;
        uint256 newcomerVol;
        uint256 newcomerWeightPpmSum;
        uint256 joinedSteps;
        uint256 legsSum;
        uint256 served;
        uint256 volAfterJoin;
    }

    RuleXShard[] internal sh;
    address[] internal probes;
    Open[] internal opens;
    uint256[] internal capTime;
    uint256 internal rng;

    function _r(uint256 m) internal returns (uint256) {
        rng = uint256(keccak256(abi.encode(rng)));
        return rng % m;
    }

    function _build() internal {
        _setUpRc2();
        _addHook(0); // RC1 hook 0: caller-named legs (R-O)
        _addHook(1); // RC1 hook 1: R-H
        _addFairHook(4, 8, madapter, 0); // RC2-FP4
        _addFairHook(8, 12, madapter, 0); // RC2-FP8
        delete sh;
        delete probes;
        uint256[8] memory sizes = [uint256(2), 4, 8, 16, 2, 4, 8, 16];
        for (uint256 i; i < 8; ++i) {
            RuleXShard s = _shard(16);
            probes.push(_addLp(s, 10_000e6, 0));
            for (uint256 j = 1; j < sizes[i]; ++j) {
                _addLp(s, 10_000e6, 0);
            }
            sh.push(s);
        }
        vm.warp(vm.getBlockTimestamp() + 100);
        for (uint256 i; i < 8; ++i) {
            router.join(address(sh[i]));
            frouter.join(address(sh[i]));
        }
    }

    function _order() internal view returns (uint256[] memory order, uint256[] memory f) {
        uint256 n = sh.length;
        f = new uint256[](n);
        order = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            f[i] = sh[i].fundable() / 3 * 3;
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
    }

    /// @dev policy 0 R-O, 1 R-H (RC1), 2 FP4, 3 FP8 (RC2).
    function _hookAddr(uint256 policy) internal view returns (address) {
        return policy < 2 ? address(hookList[policy]) : address(fhooks[policy - 2]);
    }

    function _nonce(uint256 policy) internal view returns (uint256) {
        return policy < 2 ? hookList[policy].nonce() : fhooks[policy - 2].nonce();
    }

    function _run(uint256 policy, bool large) internal {
        _build();
        rng = uint256(keccak256(abi.encode("fair", large)));
        delete opens;
        delete capTime;
        for (uint256 i; i < 9; ++i) {
            capTime.push(0);
        }
        Acc memory a;
        for (uint256 step; step < STEPS; ++step) {
            _step(policy, large, step, a);
        }
        _report(policy, large, a);
    }

    function _newcomerWeightPpm() internal view returns (uint256) {
        uint256 tot;
        for (uint256 i; i < sh.length; ++i) {
            tot += sh[i].routerWeight();
        }
        return tot == 0 ? 0 : sh[8].routerWeight() * 1e6 / tot;
    }

    function _step(uint256 policy, bool large, uint256 step, Acc memory a) internal {
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.prevrandao(bytes32(uint256(keccak256(abi.encode("rand", large, step)))));
        if (step == JOIN_AT) {
            RuleXShard s = _shard(16);
            probes.push(_addLp(s, 10_000e6, 0));
            for (uint256 j = 1; j < 4; ++j) {
                _addLp(s, 10_000e6, 0);
            }
            vm.warp(vm.getBlockTimestamp() + 13);
            router.join(address(s));
            frouter.join(address(s));
            sh.push(s);
        }
        _recycleDue(policy, step);
        uint256 q = large ? 3 * (1000e6 + _r(19_000e6)) : 3 * (100e6 + _r(2900e6));
        uint256 hold = 5 + _r(36);
        (uint256[] memory order, uint256[] memory f) = _order();
        uint256 idle;
        for (uint256 i; i < f.length; ++i) {
            idle += f[i];
        }
        uint256 k = _nonce(policy) + 1;
        if (sh.length == 9) {
            a.newcomerWeightPpmSum += _newcomerWeightPpm();
            ++a.joinedSteps;
        }
        bool ok;
        if (policy == 0) {
            ok = _sellGreedy(order, f, q);
        } else if (policy == 1) {
            address[] memory c = new address[](4);
            for (uint256 i; i < 4; ++i) {
                c[i] = address(sh[order[i]]);
            }
            (ok,) = _call(_routedCall(1, c, q));
        } else {
            (uint256 aIn, uint256 qq) = _aInFor(policy - 2, q);
            q = qq;
            (ok,) = _call(_fairSellCall(policy - 2, aIn));
        }
        if (!ok) {
            ++a.refused;
            if (idle >= q) ++a.refusedIdle;
        } else {
            ++a.served;
            if (sh.length == 9) a.volAfterJoin += q;
            uint256 legs;
            for (uint256 i; i < sh.length; ++i) {
                (uint8 st, uint256 qi,,,,) = sh[i].commitmentOf(_hookAddr(policy), k);
                if (st == 2) {
                    ++legs;
                    if (i == 8) a.newcomerVol += qi;
                }
            }
            a.legsSum += legs;
            opens.push(Open(k, step + hold));
        }
        for (uint256 i; i < sh.length; ++i) {
            (,,,, uint256 E,) = sh[i].lpState(probes[i]);
            capTime[i] += E / 1e6;
        }
    }

    function _report(uint256 policy, bool large, Acc memory a) internal view {
        string[4] memory pn = ["RC1-RO", "RC1-RH", "RC2-FP4", "RC2-FP8"];
        string memory tag = string.concat(pn[policy], large ? "|large" : "|small");
        string memory ct = "";
        for (uint256 i; i < 8; ++i) {
            ct = string.concat(ct, i == 0 ? "" : ",", vm.toString(capTime[i]));
        }
        console2.log(string.concat("RC2FAIR|", tag, "|probeCapTime=", ct));
        console2.log(
            string.concat(
                "RC2FAIR|",
                tag,
                "|served=",
                vm.toString(a.served),
                "|refused=",
                vm.toString(a.refused),
                "|refusedIdle=",
                vm.toString(a.refusedIdle),
                "|meanLegsMilli=",
                vm.toString(a.served == 0 ? 0 : a.legsSum * 1000 / a.served)
            )
        );
        console2.log(
            string.concat(
                "RC2FAIR|",
                tag,
                "|newcomerProbeCapTime=",
                vm.toString(capTime[8]),
                "|newcomerVolume=",
                vm.toString(a.newcomerVol / 1e6),
                "|newcomerMeanWeightPpm=",
                vm.toString(a.joinedSteps == 0 ? 0 : a.newcomerWeightPpmSum / a.joinedSteps),
                "|volumeAfterJoin=",
                vm.toString(a.volAfterJoin / 1e6)
            )
        );
    }

    function _sellGreedy(uint256[] memory order, uint256[] memory f, uint256 q) internal returns (bool ok) {
        RoutedShardHook.Leg[] memory tmp = new RoutedShardHook.Leg[](4);
        uint256 left = q;
        uint256 m;
        for (uint256 i; i < order.length && m < 4 && left > 0; ++i) {
            uint256 take = f[order[i]] < left ? f[order[i]] : left;
            if (take == 0) break;
            tmp[m++] = RoutedShardHook.Leg(address(sh[order[i]]), take);
            left -= take;
        }
        if (left > 0) return false;
        assembly ("memory-safe") {
            mstore(tmp, m)
        }
        (ok,) = _call(_sellCall(0, tmp, q));
    }

    function _recycleDue(uint256 policy, uint256 step) internal {
        for (uint256 j; j < opens.length;) {
            Open memory o = opens[j];
            if (o.due > step) {
                ++j;
                continue;
            }
            address[] memory legs = new address[](8);
            uint256 n;
            uint256 aOut;
            for (uint256 i; i < sh.length; ++i) {
                (uint8 st,,, uint256 p1,,) = sh[i].commitmentOf(_hookAddr(policy), o.k);
                if (st == 2) {
                    legs[n++] = address(sh[i]);
                    aOut += p1;
                }
            }
            assembly ("memory-safe") {
                mstore(legs, n)
            }
            if (policy < 2) _mustCall(_recycleCall(policy, o.k, legs, aOut));
            else _mustCall(_fairRecycleCall(policy - 2, o.k, legs, aOut));
            opens[j] = opens[opens.length - 1];
            opens.pop();
        }
    }

    function test_fairness_small() public {
        if (!vm.envOr("RC2_BENCH", false)) vm.skip(true);
        for (uint256 p; p < 4; ++p) {
            _run(p, false);
        }
    }

    function test_fairness_large() public {
        if (!vm.envOr("RC2_BENCH", false)) vm.skip(true);
        for (uint256 p; p < 4; ++p) {
            _run(p, true);
        }
    }
}

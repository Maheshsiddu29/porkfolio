// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {P3BV11Base} from "./P3BV11Base.sol";
import {RuleXShard11} from "./RuleXShard11.sol";
import {RoutedShardHook} from "./RoutedShardHook.sol";

/// @notice Synthetic fairness simulation (architecture section 8, experiment 3): do identical LPs in different shards
///         receive equal commitments under each router? Nothing here is research data or an economic quantity: the
///         price never moves; the measured quantity is capital-time (committed USDC summed over quote steps).
/// @dev Eight shards with 2, 4, 8 and 16 LPs (twice each), every LP 10,000 USDC; the first LP of every shard is the
///      probe. A ninth shard (4 LPs) joins at step 150 to measure a newcomer's share of drawn volume against its weight
///      share. 300 quotes, each recycled after 5 to 40 steps. Routers, each on a fresh copy of the same state:
///      - R-O: caller-named legs; the caller picks the largest fundable shard, then greedily up to 4 legs;
///      - R-S: 4 router draws, no candidates;
///      - R-H: 1 router draw, then the 4 largest fundable shards as candidates (an honest discovery service).
///      Workloads: small (quotes of 300 to 9,000 USDC, below every shard's capacity) and large (3,000 to 60,000 USDC,
///      above the capacity of the 2-LP shards). Rows: P3BV11|fairness|... Run with P3BV11_BENCH=true.
contract P3BV11FairnessTest is P3BV11Base {
    uint256 internal constant STEPS = 300;
    uint256 internal constant JOIN_AT = 150;

    struct Open {
        uint256 k;
        uint256 aOut;
        uint256 due;
    }

    RuleXShard11[] internal sh;
    address[] internal probes;
    Open[] internal opens;
    uint256[] internal capTime;
    uint256 internal rng;
    /// @dev Total volume served after the newcomer joined, to compare the newcomer's share with its weight share.
    uint256 internal volAfterJoin;

    function _r(uint256 m) internal returns (uint256) {
        rng = uint256(keccak256(abi.encode(rng)));
        return rng % m;
    }

    function _build() internal {
        _setUpNetwork();
        _addHook(0, false); // R-O
        _addHook(4, true); // R-S
        _addHook(1, true); // R-H
        delete sh;
        delete probes;
        uint256[8] memory sizes = [uint256(2), 4, 8, 16, 2, 4, 8, 16];
        for (uint256 i; i < 8; ++i) {
            RuleXShard11 s = _shard(16);
            probes.push(_addLp(s, 10_000e6, 0));
            for (uint256 j = 1; j < sizes[i]; ++j) {
                _addLp(s, 10_000e6, 0);
            }
            router.join(address(s));
            sh.push(s);
        }
        vm.warp(block.timestamp + 100);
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

    struct Acc {
        uint256 refused;
        uint256 refusedIdle;
        uint256 newcomerVol;
        uint256 newcomerWeightPpmSum;
        uint256 drawnSteps;
        uint256 legsSum;
        uint256 served;
    }

    function _run(uint256 policy, bool large) internal {
        _build();
        rng = uint256(keccak256(abi.encode("fair", large)));
        delete opens;
        delete capTime;
        volAfterJoin = 0;
        for (uint256 i; i < 9; ++i) {
            capTime.push(0);
        }
        Acc memory a;
        for (uint256 step; step < STEPS; ++step) {
            _step(policy, large, step, a);
        }
        _report(policy, large, a);
    }

    function _step(uint256 policy, bool large, uint256 step, Acc memory a) internal {
        {
            vm.warp(block.timestamp + 1);
            vm.prevrandao(bytes32(uint256(keccak256(abi.encode("rand", large, step)))));
            if (step == JOIN_AT) {
                RuleXShard11 s = _shard(16);
                probes.push(_addLp(s, 10_000e6, 0));
                for (uint256 j = 1; j < 4; ++j) {
                    _addLp(s, 10_000e6, 0);
                }
                vm.warp(block.timestamp + 13);
                router.join(address(s));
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
            uint256 k = hookList[policy].nonce() + 1;
            if (sh.length == 9) {
                a.newcomerWeightPpmSum += router.weightAt(router.posOf(address(sh[8]))) * 1e6 / router.total();
                ++a.drawnSteps;
            }
            bool ok;
            if (policy == 0) {
                ok = _sellGreedy(order, f, q);
            } else {
                address[] memory c = new address[](policy == 2 ? 4 : 0);
                for (uint256 i; i < c.length; ++i) {
                    c[i] = address(sh[order[i]]);
                }
                (ok,) = _call(_routedCall(policy, c, q));
            }
            if (!ok) {
                ++a.refused;
                if (idle >= q) ++a.refusedIdle;
            } else {
                ++a.served;
                if (sh.length == 9) volAfterJoin += q;
                uint256 legs;
                for (uint256 i; i < sh.length; ++i) {
                    (uint8 st, uint256 qi,,,,) = sh[i].commitmentOf(address(hookList[policy]), k);
                    if (st == 2) {
                        ++legs;
                        if (i == 8) a.newcomerVol += qi;
                    }
                }
                a.legsSum += legs;
                opens.push(Open(k, _wFor(q), step + hold));
            }
            for (uint256 i; i < sh.length; ++i) {
                (,,,, uint256 E,) = sh[i].lpState(probes[i]);
                capTime[i] += E / 1e6;
            }
        }
    }

    function _report(uint256 policy, bool large, Acc memory a) internal view {
        string[3] memory pn = ["R-O", "R-S", "R-H"];
        string memory tag = string.concat(pn[policy], large ? "|large" : "|small");
        string memory ct = "";
        for (uint256 i; i < 8; ++i) {
            ct = string.concat(ct, i == 0 ? "" : ",", vm.toString(capTime[i]));
        }
        console2.log(string.concat("P3BV11|fairness|", tag, "|probeCapTime=", ct));
        console2.log(
            string.concat(
                "P3BV11|fairness|",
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
                "P3BV11|fairness|",
                tag,
                "|newcomerProbeCapTime=",
                vm.toString(capTime[8]),
                "|newcomerVolume=",
                vm.toString(a.newcomerVol / 1e6),
                "|newcomerMeanWeightPpm=",
                vm.toString(a.drawnSteps == 0 ? 0 : a.newcomerWeightPpmSum / a.drawnSteps)
            )
        );
        _logVolumeAfterJoin(tag);
    }

    function _logVolumeAfterJoin(string memory tag) internal view {
        console2.log(string.concat("P3BV11|fairness|", tag, "|volumeAfterJoin=", vm.toString(volAfterJoin / 1e6)));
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
            address[] memory legs = new address[](4);
            uint256 n;
            uint256 aOut;
            for (uint256 i; i < sh.length; ++i) {
                (uint8 st,,, uint256 p1,,) = sh[i].commitmentOf(address(hookList[policy]), o.k);
                if (st == 2) {
                    legs[n++] = address(sh[i]);
                    aOut += p1;
                }
            }
            assembly ("memory-safe") {
                mstore(legs, n)
            }
            _mustCall(_recycleCall(policy, o.k, legs, aOut));
            opens[j] = opens[opens.length - 1];
            opens.pop();
        }
    }

    function test_fairness_small() public {
        _benchOnly();
        for (uint256 p; p < 3; ++p) {
            _run(p, false);
        }
    }

    function test_fairness_large() public {
        _benchOnly();
        for (uint256 p; p < 3; ++p) {
            _run(p, true);
        }
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {P3BV11GasBenchTest} from "../p3bv11/P3BV11GasBench.t.sol";
import {RuleXShard11} from "../p3bv11/RuleXShard11.sol";

/// @notice Recheck of P3B-V1.1's W1 state (RC2 preregistration section 9): its helper `_w1State` advances the clock with
///         `vm.warp(block.timestamp + 13)` in a loop, a pattern that via-IR can hoist (RC1 finding F-RC1-2). This test
///         builds the state with the original helper and with a corrected copy (`vm.getBlockTimestamp()`), audits each
///         LP's unexpired lots directly from storage (acct slot 0, lot ring slot 4, the layout of `RuleXLedger11`),
///         and measures the W1 swap on both, in the same build. Opt-in: RC2_BENCH=true.
contract P3bv11W1RecheckTest is P3BV11GasBenchTest {
    function _audit(address s, uint256 idx, uint256 t) internal view returns (uint256 n, uint256 distinct) {
        uint256 a = uint256(vm.load(s, keccak256(abi.encode(idx, uint256(0)))));
        uint16 head = uint16(a >> 224);
        uint16 len = uint16(a >> 240);
        bytes32 base = keccak256(abi.encode(idx, uint256(4)));
        uint256 prev;
        unchecked {
            for (uint16 k = head; k != len; ++k) {
                uint256 e = uint256(vm.load(s, keccak256(abi.encode(uint256(k % 32), base))));
                uint256 exp = e >> 192;
                if (exp <= t) continue;
                ++n;
                if (exp != prev) ++distinct;
                prev = exp;
            }
        }
    }

    function _corrected(uint256 p) internal returns (RuleXShard11[] memory sh) {
        address[][] memory lps;
        (sh, lps) = _shards(1, p);
        for (uint256 j; j < 28; ++j) {
            vm.warp(vm.getBlockTimestamp() + 13);
            _attackRound(sh, lps);
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        _attackRound(sh, lps);
        vm.warp(vm.getBlockTimestamp() + 1);
        _attackRound(sh, lps);
    }

    function _report(string memory label, RuleXShard11 s) internal {
        uint256 t = vm.getBlockTimestamp();
        uint256 minN = type(uint256).max;
        uint256 maxN;
        uint256 minD = type(uint256).max;
        for (uint256 idx = 1; idx <= 16; ++idx) {
            (uint256 n, uint256 d) = _audit(address(s), idx, t);
            if (n < minN) minN = n;
            if (n > maxN) maxN = n;
            if (d < minD) minD = d;
        }
        router.join(address(s));
        _fillers(63);
        uint256 q = s.fundable() / 3 * 3;
        _aim(address(s));
        uint256 g = _m(address(swapRouter), _routedCall(0, _none(), q));
        console2.log(
            string.concat(
                "P3BV11W1|",
                label,
                "|unexpiredLotsMin=",
                vm.toString(minN),
                "|unexpiredLotsMax=",
                vm.toString(maxN),
                "|distinctExpiriesMin=",
                vm.toString(minD),
                "|W1gas=",
                vm.toString(g)
            )
        );
    }

    function test_recheckW1State() public {
        if (!vm.envOr("RC2_BENCH", false)) vm.skip(true);
        _setUpNetwork(K_PEND, MIN_VALUE, 12, MIN_WEIGHT);
        _addHook(1, true);
        RuleXShard11[] memory a = _w1State(1, 16);
        _report("original helper", a[0]);
        _setUpNetwork(K_PEND, MIN_VALUE, 12, MIN_WEIGHT);
        _addHook(1, true);
        RuleXShard11[] memory b = _corrected(16);
        _report("corrected helper", b[0]);
    }
}

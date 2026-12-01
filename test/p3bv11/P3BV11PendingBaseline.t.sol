// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {P3BV1Base} from "../p3bv1/P3BV1Base.sol";
import {RuleXShard} from "../p3bv1/RuleXShard.sol";
import {ShardHook} from "../p3bv1/ShardHook.sol";

/// @notice Unmitigated baseline for the pending-deposit gas attack: the unchanged P3B-V1 shard and hook (no minimum
///         deposit, no merging, no pending cap, P up to 128). Each LP makes k deposits in the swap's own second, so all
///         k are pending tranches that every funding must read. Complete transactions under --isolate.
///         Rows: P3BV11|section|label|x|gas.
///         Run: P3BV11_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv11/t.sh
///              --match-contract P3BV11PendingBaseline --isolate -vv
contract P3BV11PendingBaselineTest is P3BV1Base {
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

    function test_baselinePendingMatrix() public {
        _benchOnly();
        uint256[2] memory ps = [uint256(16), 32];
        uint256[3] memory ls = [uint256(1), 2, 4];
        // 31 is the most the P3B-V1 shard admits: the base deposit's lot plus 31 attack lots fill its 32-lot ring
        uint256[6] memory ks = [uint256(1), 2, 4, 8, 16, 31];
        for (uint256 a; a < 2; ++a) {
            for (uint256 b; b < 3; ++b) {
                for (uint256 c; c < 6; ++c) {
                    _cellAged(ps[a], ls[b], ks[c]);
                }
            }
        }
    }

    /// @dev The measured form of the attack: the original 10,000 USDC deposits are 13 s old (active); the k attack
    ///      deposits of 1 raw are in the swap's second (pending). k = 1 means one attack deposit.
    function _cellAged(uint256 p, uint256 legs, uint256 k) internal {
        _setUpNetwork();
        _addHook();
        ShardHook.Leg[] memory l = new ShardHook.Leg[](legs);
        address[][] memory lps = new address[][](legs);
        RuleXShard[] memory shs = new RuleXShard[](legs);
        for (uint256 s; s < legs; ++s) {
            shs[s] = _shard(128);
            lps[s] = new address[](p);
            for (uint256 i; i < p; ++i) {
                lps[s][i] = _addLp(shs[s], 10_000e6, 0);
            }
        }
        vm.warp(block.timestamp + 13);
        uint256 q;
        for (uint256 s; s < legs; ++s) {
            for (uint256 d; d < k; ++d) {
                for (uint256 i; i < p; ++i) {
                    _deposit(shs[s], lps[s][i], 1, 0);
                }
            }
            uint256 f = shs[s].fundable() / 3 * 3;
            l[s] = ShardHook.Leg(address(shs[s]), f);
            q += f;
        }
        uint256 g = _m(address(swapRouter), _swapCall(0, true, -int256(q * PRICE_DEN / PRICE_NUM), _sellData(l)));
        _row("baseline-pending", string.concat("p", vm.toString(p), "-legs", vm.toString(legs)), k, g);
    }

    /// Sybil form: one real LP (10,000 USDC) and p - 1 accounts of 1 raw each, every account with 31 pending tranches (the most its 32-lot ring admits);
    /// the real LP's capacity is sold. P3B-V1 accepts 1-raw deposits.
    function test_baselineSybils() public {
        _benchOnly();
        uint256[2] memory ps = [uint256(16), 32];
        for (uint256 a; a < 2; ++a) {
            uint256 p = ps[a];
            _setUpNetwork();
            _addHook();
            RuleXShard sh = _shard(128);
            address real = _addLp(sh, 10_000e6, 0);
            address[] memory sy = new address[](p - 1);
            for (uint256 i; i < p - 1; ++i) {
                sy[i] = _addLp(sh, 1, 0);
            }
            vm.warp(block.timestamp + 13);
            for (uint256 d; d < 31; ++d) {
                _deposit(sh, real, 1, 0);
                for (uint256 i; i < p - 1; ++i) {
                    _deposit(sh, sy[i], 1, 0);
                }
            }
            uint256 q = sh.fundable() / 3 * 3;
            uint256 g = _m(
                address(swapRouter),
                _swapCall(0, true, -int256(q * PRICE_DEN / PRICE_NUM), _sellData(_legs1(address(sh), q)))
            );
            _row("baseline-sybil", "1 real LP + (p-1) 1-raw sybils, 31 pending each, single leg", p, g);
        }
    }
}

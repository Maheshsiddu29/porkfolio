// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LegacyScanBase} from "./LegacyScanRouter.t.sol";

/// @dev Run in isolation. Gas is the cold PoolSwapTest.swap call frame, from unlock through token settlement.
contract LegacyScanGasTest is LegacyScanBase {
    function test_gas32() public {
        _gasMatrix(5);
    }

    function test_gas64() public {
        _gasMatrix(6);
    }

    function test_gas128() public {
        _gasMatrix(7);
    }

    function test_gas256() public {
        _gasMatrix(8);
    }

    function _gasMatrix(uint256 depth) internal {
        if (!vm.envOr("ROUTER01B1_GAS", false)) vm.skip(true);
        for (uint256 scenario; scenario < 2; ++scenario) {
            bool filtered = scenario == 1;
            _setUpRc2();
            _install(depth, padapter);
            RuleXShard w1 = _w1Market(filtered);
            _measure(w1.fundable(), 20_000e6, 1, 1, filtered ? "W1-filtered" : "W1-dense");

            _setUpRc2();
            _install(depth, padapter);
            uint256 available = _scalingMarket(filtered);
            _measure(available - 17, available - 17, 8, 12, filtered ? "E2-filtered" : "E2-dense");
        }
    }

    function _measure(uint256 amountA, uint256 amountB, uint256 legs, uint256 visits, string memory name) internal {
        assertEq(scan.members(), scan.size());
        _setFeeds(3000e8);
        uint256 state = vm.snapshotState();
        (bytes memory dataA,) = _sellData(false, amountA);
        vm.recordLogs();
        uint256 gasA = _trade(dataA);
        _assertCounts(false, legs, visits);
        assertTrue(vm.revertToState(state));

        (bytes memory dataB,) = _sellData(true, amountB);
        vm.recordLogs();
        uint256 gasB = _trade(dataB);
        _assertCounts(true, legs, visits);

        console2.log(
            string.concat(
                "ROUTER01B1|", vm.toString(scan.size()), "|", name, "|", vm.toString(gasA), "|", vm.toString(gasB)
            )
        );
    }

    function _fillers(uint256 count, bool filtered) internal {
        if (!filtered) {
            for (uint256 i; i < count; ++i) {
                _member(1500e6);
            }
            return;
        }
        RuleXShard[] memory shards = new RuleXShard[](count);
        address[] memory lps = new address[](count);
        for (uint256 i; i < count; ++i) {
            (shards[i], lps[i]) = _member(1500e6);
        }
        vm.warp(vm.getBlockTimestamp() + 86_400);
        // A funded-asset debit keeps each shard's flags set, so its cold weight read must also load capSum.
        for (uint256 i; i < count; ++i) {
            vm.prank(lps[i]);
            shards[i].redeem(500_000);
            assertEq(shards[i].routerWeight(), 675e6);
        }
    }

    /// @dev The W1 state has 16 LPs, 31 unexpired lots and two pending tranches per LP, like the GAS-01 cell.
    function _w1Market(bool filtered) internal returns (RuleXShard w1) {
        if (filtered) _fillers(scan.size() - 1, true);
        w1 = _shard(32);
        address[16] memory lps;
        for (uint256 i; i < lps.length; ++i) {
            lps[i] = _addLp(w1, 10_000e6, 0);
        }
        for (uint256 round; round < 30; ++round) {
            vm.warp(vm.getBlockTimestamp() + (round == 29 ? 1 : 13));
            for (uint256 i; i < lps.length; ++i) {
                _deposit(w1, lps[i], 1000e6, 0);
            }
        }
        for (uint256 i; i < lps.length; ++i) {
            assertEq(w1.pendingTranches(lps[i]), 2);
            assertEq(w1.lotFloor(lps[i]), 40_000e24);
        }
        scan.join(address(w1));
        if (!filtered) _fillers(scan.size() - 1, false);
    }

    /// @dev Four eligible zero-funding visits and eight 32-funder legs hit both LIVE-02 limits in the same sell.
    ///      Funded-asset deposits bind the pending ring and counter-asset amounts satisfy the immutable deposit floor.
    function _scalingMarket(bool filtered) internal returns (uint256 available) {
        if (filtered) _fillers(scan.size() - 12, true);
        RuleXShard[12] memory shards;
        address[32][12] memory lps;
        for (uint256 s = 4; s < shards.length; ++s) {
            shards[s] = _shard(32);
            for (uint256 i; i < lps[s].length; ++i) {
                lps[s][i] = _addLp(shards[s], 150e6, 0.4e18);
            }
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        for (uint256 s; s < 4; ++s) {
            shards[s] = _shard(32);
            for (uint256 i; i < lps[s].length; ++i) {
                lps[s][i] = _addLp(shards[s], 1000e6, 0);
            }
        }
        for (uint256 round; round < 2; ++round) {
            if (round == 1) vm.warp(vm.getBlockTimestamp() + 1);
            for (uint256 s = round == 0 ? 4 : 0; s < shards.length; ++s) {
                for (uint256 i; i < lps[s].length; ++i) {
                    if (s < 4) _deposit(shards[s], lps[s][i], 1000e6, 0);
                    else _deposit(shards[s], lps[s][i], 150e6, 0.4e18);
                }
            }
        }
        for (uint256 s; s < shards.length; ++s) {
            scan.join(address(shards[s]));
            uint256 a = shards[s].fundable();
            assertEq(a, s < 4 ? 0 : 4800e6);
            available += a;
        }
        if (!filtered) _fillers(scan.size() - 12, false);
    }
}

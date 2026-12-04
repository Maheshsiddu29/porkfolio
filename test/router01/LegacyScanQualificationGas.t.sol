// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LegacyScanBase} from "./LegacyScanRouter.t.sol";

contract LegacyScanQualificationGasTest is LegacyScanBase {
    uint256 internal constant GOVERNING_GAS_GATE = 15_000_000;
    uint256 internal constant EXHAUSTED_SLOTS = 4095;
    // These are RuleXLedger storage slots, confirmed with forge inspect on the pinned layout.
    uint256 internal constant COMMITMENTS_SLOT = 5;
    uint256 internal constant OPEN_COMMITMENTS_SLOT = 17;

    function test_middlePackingWithExhaustedSlots() public {
        _exercise(false, (1 << 51) + 1000, 1);
    }

    function test_widestPackingWithExhaustedSlots() public {
        _exercise(false, (1 << 72) + 1000, 0);
    }

    function test_hookBMaximumWithExhaustedSlots() public {
        _exercise(true, 187_500_000, 2);
    }

    function _exercise(bool exactOutput, uint256 activeDeposit, uint256 expectedPacking) internal {
        if (!vm.envOr("ROUTER01_RELEASE_GAS", false)) vm.skip(true);
        _setUpRc2();
        _install(7, padapter);
        for (uint256 i; i < 116; ++i) {
            _member(1500e6);
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        _setFeeds(3000e8);
        (bytes memory turn,) = _sellData(false, 1e6);
        for (uint256 i; i < 116; ++i) {
            _trade(turn);
        }
        vm.warp(vm.getBlockTimestamp() + 1 days);
        for (uint256 i = 1; i <= 116; ++i) {
            RuleXShard stale = RuleXShard(scan.shardAt(i));
            vm.prank(stale.lpOf(1));
            stale.redeem(500_000);
            assertLt(stale.routerWeight(), MIN_WEIGHT);
            assertGt(stale.routerWeight(), 0);
            assertGt(scan.passOf(address(stale)), 0);
        }

        RuleXShard[8] memory funded;
        address[32][8] memory lp;
        for (uint256 i; i < funded.length; ++i) {
            funded[i] = _shard(32);
            lp[i][0] = _addLp(funded[i], activeDeposit, 0.4 ether);
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        factory.registerHook(address(this));
        uint256 deadline = vm.getBlockTimestamp() + 600;
        // Build each exhausted book through real reservations. Each costs one raw funded unit and occupies a part slot.
        // No reserves are filled by the fixture hook, so their separate USDC pools remain backed.
        for (uint256 i; i < funded.length; ++i) {
            for (uint256 k = 1; k <= EXHAUSTED_SLOTS; ++k) {
                assertEq(funded[i].reserveUpTo(k, 1, deadline), 1);
            }
            uint256 openWord = uint256(vm.load(address(funded[i]), bytes32(OPEN_COMMITMENTS_SLOT)));
            assertEq(uint64(openWord), EXHAUSTED_SLOTS);
            assertEq((openWord >> 64) & 4095, 0);
            assertEq((openWord >> 76) & 4095, EXHAUSTED_SLOTS);
            for (uint256 j = 1; j < 32; ++j) {
                lp[i][j] = _addLp(funded[i], activeDeposit, 0.4 ether);
            }
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        RuleXShard[4] memory pending;
        address[32][4] memory pendingLp;
        for (uint256 i; i < pending.length; ++i) {
            pending[i] = _shard(32);
            for (uint256 j; j < 32; ++j) {
                pendingLp[i][j] = _addLp(pending[i], 1000e6, 0);
            }
            assertEq(scan.join(address(pending[i])), 117 + i);
        }
        _topUp(funded, lp, activeDeposit);
        vm.warp(vm.getBlockTimestamp() + 1);
        for (uint256 i; i < pending.length; ++i) {
            for (uint256 j; j < 32; ++j) {
                _deposit(pending[i], pendingLp[i][j], 1000e6, 0);
            }
            assertEq(pending[i].fundable(), 0);
        }
        _topUp(funded, lp, activeDeposit);
        uint256 perShard = activeDeposit * 32 - EXHAUSTED_SLOTS;
        for (uint256 i; i < funded.length; ++i) {
            assertEq(funded[i].fundable(), perShard);
            assertEq(funded[i].pendingTranches(lp[i][0]), 2);
            assertEq(scan.join(address(funded[i])), 121 + i);
        }
        assertEq(scan.members(), 128);
        // For synthetic wide-funded quotes, price W high enough that the filled counter-asset amount fits 96 bits.
        _setFeeds(expectedPacking == 0 ? int256(100_000_000e8) : int256(3000e8));
        uint256 q = exactOutput ? 47_500e6 : funded.length * perShard - 1;
        bytes memory input;
        if (exactOutput) {
            (input,) = _sellData(true, q);
        } else {
            (uint256 aIn, uint256 fundedAmount) = _aInFor(0, q);
            assertEq(fundedAmount, q);
            assertLt(aIn, 1 << 96);
            input = _fairSellCall(0, aIn);
        }
        address hook = exactOutput ? address(newB) : address(newA);
        uint256 nonce = (exactOutput ? newB.nonce() : newA.nonce()) + 1;
        vm.recordLogs();
        uint256 gasUsed = _trade(input);
        _assertCounts(exactOutput, 8, 12);
        emit log_named_uint("128 positions with exhausted part slots, swap call gas", gasUsed);
        _assertParts(funded, hook, nonce, expectedPacking, perShard, q);
        assertLt(gasUsed, GOVERNING_GAS_GATE);
    }

    function _topUp(RuleXShard[8] memory funded, address[32][8] memory lp, uint256 amount) internal {
        for (uint256 i; i < funded.length; ++i) {
            for (uint256 j; j < 32; ++j) {
                _deposit(funded[i], lp[i][j], amount, 0.4 ether);
            }
        }
    }

    function _assertParts(
        RuleXShard[8] memory funded,
        address hook,
        uint256 nonce,
        uint256 packing,
        uint256 perShard,
        uint256 total
    ) internal view {
        bytes32 key = keccak256(abi.encode(hook, nonce));
        bytes32 slot = keccak256(abi.encode(key, COMMITMENTS_SLOT));
        for (uint256 i; i < funded.length; ++i) {
            (uint8 state, uint256 q,,, uint256 funders,) = funded[i].commitmentOf(hook, nonce);
            assertEq(state, 2);
            assertEq(q, i < 7 ? perShard : total - 7 * perShard);
            assertEq(funders, 32);
            uint256 word = uint256(vm.load(address(funded[i]), slot));
            assertEq((word >> 2) & 3, packing);
            assertEq(word >> 244, 0, "parts are stored by quote key");
            _assertBacking(funded[i]);
        }
    }
}

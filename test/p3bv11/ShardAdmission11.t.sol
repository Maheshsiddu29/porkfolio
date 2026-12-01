// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {P3BV11Base} from "./P3BV11Base.sol";
import {RuleXShard11} from "./RuleXShard11.sol";
import {RuleXLedger11} from "./RuleXLedger11.sol";
import {RoutedShardHook} from "./RoutedShardHook.sol";

/// @notice Shard admission rules of P3B-V1.1 on a real PoolManager: the 32-account cap, the minimum deposit, same-second
///         merging, the pending-tranche cap, and displacement of sub-minimum idle accounts. Tests named `test_CE_*`
///         record what the rules do NOT provide, with the smallest instance found.
contract ShardAdmission11Test is P3BV11Base {
    RuleXShard11 internal s;

    function setUp() public {
        _setUpNetwork();
        _addHook(0, false);
        s = _shard(2);
    }

    function test_lpCapAtMost32() public {
        vm.expectRevert(RuleXLedger11.ShardFull.selector);
        factory.createShard(33, true, 0);
        RuleXShard11 big = _shard(32);
        for (uint256 i; i < 32; ++i) {
            _addLp(big, 1000e6, 0);
        }
        address extra = address(0xBEEF);
        _fund(extra, big, 1000e6, 0);
        vm.prank(extra);
        vm.expectRevert(RuleXLedger11.ShardFull.selector);
        big.deposit(1000e6, 0);
    }

    /// Every deposit, top-ups included, must be worth at least M = 1,000 USD at the research reference price. The
    /// counter asset counts at $3,000 per W.
    function test_minimumDeposit() public {
        address lp = address(0xA1);
        _fund(lp, s, 1000e6, 0);
        vm.prank(lp);
        vm.expectRevert(RuleXShard11.BelowMinimum.selector);
        s.deposit(1000e6 - 1, 0);
        vm.prank(lp);
        s.deposit(1000e6, 0);
        _fund(lp, s, 1, 0);
        vm.prank(lp);
        vm.expectRevert(RuleXShard11.BelowMinimum.selector);
        s.deposit(1, 0); // a dust top-up is refused too
        address w = address(0xA2);
        uint256 third = uint256(1e18) / 3 + 1; // just above $1,000 of W
        _fund(w, s, 0, third);
        vm.prank(w);
        s.deposit(0, third);
    }

    /// CE-2 of P3B-V1 (a 1-raw deposit takes a slot) no longer applies: the dust deposit is refused.
    function test_CE2_dustDepositRefused() public {
        address dust = address(0xD0);
        _fund(dust, s, 1, 0);
        vm.prank(dust);
        vm.expectRevert(RuleXShard11.BelowMinimum.selector);
        s.deposit(1, 0);
        (, uint256 used) = s.capacityOf();
        assertEq(used, 0);
    }

    /// Same-second deposits merge into one tranche and one lot; the pending cap counts distinct seconds only.
    function test_sameSecondDepositsMerge() public {
        address lp = _addLp(s, 1000e6, 0);
        for (uint256 i; i < 40; ++i) {
            _deposit(s, lp, 1000e6, 0);
        }
        assertEq(s.pendingTranches(lp), 1, "one tranche");
        (uint256 f0,,,,,) = s.lpState(lp);
        assertEq(f0, 41_000e6);
        assertEq(s.lotFloor(lp), 41_000e6 * 1e18, "one lot of the full amount");
    }

    /// At most K = 2 pending tranches: a deposit in a third distinct second within 12 s is refused; once the first
    /// tranche activates the next deposit is accepted. Accepted deposits are unaffected (differential test).
    function test_pendingCap() public {
        address lp = _addLp(s, 1000e6, 0);
        vm.warp(block.timestamp + 1);
        _deposit(s, lp, 1000e6, 0);
        assertEq(s.pendingTranches(lp), 2);
        vm.warp(block.timestamp + 1);
        _fund(lp, s, 1000e6, 0);
        vm.prank(lp);
        vm.expectRevert(RuleXLedger11.PendingCap.selector);
        s.deposit(1000e6, 0);
        vm.warp(block.timestamp + 10); // the first tranche is 12 s old now
        vm.prank(lp);
        s.deposit(1000e6, 0);
        assertEq(s.pendingTranches(lp), 2);
        assertEq(s.capacityHint(), 2700e6, "capacity hint counts pending deposits (90% of 3,000)");
    }

    /// The bound the cap gives: an LP that tries a new tranche every second for 32 s never holds more than K = 2
    /// pending tranches, so a funding reads at most K + 1 tranche slots for it.
    function test_pendingCapBoundsTrancheEntries() public {
        address lp = _addLp(s, 1000e6, 0);
        uint256 refused;
        for (uint256 i; i < 32; ++i) {
            vm.warp(block.timestamp + 1);
            _fund(lp, s, 1000e6, 0);
            vm.prank(lp);
            try s.deposit(1000e6, 0) {}
            catch {
                ++refused;
            }
            assertLe(s.pendingTranches(lp), K_PEND);
        }
        assertGt(refused, 0);
    }

    function _dustAccount(RuleXShard11 sh) internal returns (address lp) {
        lp = _addLp(sh, 1000e6, 0);
        vm.warp(block.timestamp + 86_401); // lot expired
        vm.prank(lp);
        sh.redeem(999_000); // keeps 1 USDC: worth less than M
    }

    /// A newcomer displaces a sub-M idle account from a full shard. The displaced LP is paid exactly its free balance
    /// (its own full redeem) and keeps every other right (here: an unrelated leaver credit stays claimable).
    function test_displacement() public {
        address dust = _dustAccount(s);
        _addLp(s, 5000e6, 0);
        (uint256 f0, uint256 f1,,,,) = s.lpState(dust);
        assertEq(f0, 1e6);
        uint256 before = manager.balanceOf(dust, idU);
        address newcomer = address(0xC0);
        _fund(newcomer, s, 2000e6, 0);
        vm.prank(newcomer);
        (uint256 p0, uint256 p1) = s.displace(dust, 2000e6, 0);
        assertEq(p0, f0, "paid its whole free USDC");
        assertEq(p1, f1);
        assertEq(manager.balanceOf(dust, idU) - before, f0);
        assertEq(s.idxOfLp(dust), 0, "slot released");
        (uint256 n0,,,,,) = s.lpState(newcomer);
        assertEq(n0, 2000e6);
        _assertBacked(s);
        (, uint256 used) = s.capacityOf();
        assertEq(used, 2);
    }

    function test_displacementRefusals() public {
        address dust = _dustAccount(s);
        address big = _addLp(s, 5000e6, 0);
        address newcomer = address(0xC0);
        _fund(newcomer, s, 4000e6, 0);
        // the victim is worth at least M
        vm.prank(newcomer);
        vm.expectRevert(RuleXShard11.NotDisplaceable.selector);
        s.displace(big, 2000e6, 0);
        // the caller is already an LP here
        vm.prank(big);
        vm.expectRevert(RuleXShard11.AlreadyLp.selector);
        s.displace(dust, 2000e6, 0);
        // the victim holds a lock (a queued exit not yet completed)
        vm.prank(dust);
        s.request(500_000);
        vm.prank(newcomer);
        vm.expectRevert(RuleXShard11.NotDisplaceable.selector);
        s.displace(dust, 2000e6, 0);
        // anyone may complete it after maturity; then the victim is displaceable
        vm.warp(block.timestamp + 3600);
        s.complete(1);
        vm.prank(newcomer);
        s.displace(dust, 2000e6, 0);
        // a shard with a free slot cannot displace
        RuleXShard11 roomy = _shard(4);
        address d2 = _dustAccount(roomy);
        address n2 = address(0xC1);
        _fund(n2, roomy, 2000e6, 0);
        vm.prank(n2);
        vm.expectRevert(RuleXShard11.NotDisplaceable.selector);
        roomy.displace(d2, 2000e6, 0);
    }

    /// An account with an open commitment (E > 0) or an unexpired lot cannot be displaced.
    function test_displacementRespectsCommitmentsAndLots() public {
        RuleXShard11 sh = _shard(2);
        address a = _addLp(sh, 1000e6, 0); // unexpired lot
        _addLp(sh, 1000e6, 0);
        address newcomer = address(0xC2);
        _fund(newcomer, sh, 2000e6, 0);
        vm.prank(newcomer);
        vm.expectRevert(RuleXShard11.NotDisplaceable.selector);
        sh.displace(a, 2000e6, 0);
        vm.warp(block.timestamp + 86_401);
        vm.prank(a);
        sh.redeem(500_000); // 500 USDC left: below M, no lot
        _mustCall(_sellCall(0, _legs1(address(sh), 900e6), 900e6)); // both LPs commit
        (,,,, uint256 E,) = sh.lpState(a);
        assertGt(E, 0);
        vm.prank(newcomer);
        vm.expectRevert(RuleXShard11.NotDisplaceable.selector);
        sh.displace(a, 2000e6, 0);
    }

    /// CE-4 (residual): a sub-M account can keep its slot without M of capital by always holding an unmatured queued
    /// exit. Each request locks about 10 raw units and must be renewed within 3,600 s, about 24 transactions a day per
    /// slot (the gas cost is measured in the benchmark). Displacement becomes possible as soon as one request matures
    /// and is completed (anyone may complete it).
    function test_CE_rollingLockHoldsASubMinimumSlot() public {
        address dust = _dustAccount(s);
        _addLp(s, 5000e6, 0);
        address newcomer = address(0xC3);
        _fund(newcomer, s, 2000e6, 0);
        uint256 rid;
        uint256 spent;
        for (uint256 h; h < 24; ++h) {
            vm.prank(dust);
            uint256 locked;
            (rid, locked,) = s.request(10); // 10 ppm of about 1 USDC: about 10 raw units locked
            assertGt(locked, 0);
            spent += locked;
            vm.warp(block.timestamp + 3599);
            vm.prank(newcomer);
            vm.expectRevert(RuleXShard11.NotDisplaceable.selector);
            s.displace(dust, 2000e6, 0);
            vm.warp(block.timestamp + 1);
            s.complete(rid); // matured: anyone completes it
        }
        (uint256 f0,,,,,) = s.lpState(dust);
        assertEq(f0, 1e6 - spent, "a few raw units paid out to hold the slot for 24 h");
        assertLt(spent, 300);
        vm.prank(newcomer);
        s.displace(dust, 2000e6, 0);
    }
}

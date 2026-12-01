// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {RcBase} from "./RcBase.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {RuleXLedger} from "../../src/rc/RuleXLedger.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {ShardFactory} from "../../src/rc/ShardFactory.sol";
import {RoutedShardHook} from "../../src/rc/RoutedShardHook.sol";
import {MockLendingVault} from "./mocks/MockLendingVault.sol";

/// @notice Lending sleeve matrix (docs/release/RC1_LENDING_ACCOUNTING_SPEC.md): ownership, limits, yield and loss
///         attribution, illiquidity, malicious vault behaviour and role boundaries, on a real PoolManager.
///         Three LPs of 50,000 / 30,000 / 20,000 USDC in one shard whose sleeve may lend up to 50%.
contract RcLendingTest is RcBase {
    RuleXShard internal s;
    LendingSleeve internal l;
    address internal A;
    address internal B;
    address internal C;
    address[] internal lps;

    function setUp() public {
        _setUpNetwork();
        _addHook(1);
        _addHook(1);
        (s, l) = _lendingShard(16, 500_000);
        A = _addLp(s, 50_000e6, 0);
        B = _addLp(s, 30_000e6, 0);
        C = _addLp(s, 20_000e6, 0);
        lps.push(A);
        lps.push(B);
        lps.push(C);
        router.join(address(s));
        vm.warp(vm.getBlockTimestamp() + 13);
    }

    /// @dev Shard-side reconciliation: sum of free USDC plus unfilled pool USDC equals accounted backing (every raw
    ///      unit of the shard's USDC belongs to an account or a pool), and physical claims cover backing plus owed.
    function _reconcile() internal view {
        uint256 sumFree;
        for (uint256 i; i < lps.length; ++i) {
            sumFree += _free0(s, lps[i]);
        }
        (uint256[2] memory b, uint256[2] memory p,,,) = s.totals();
        assertEq(sumFree + p[0], b[0], "free + pools != backing");
        _assertBacked(s);
        _assertSleeve(l, 0);
        assertEq(factory.exposure(address(vault)), l.totalPrincipal(), "L7 exposure");
    }

    // ------------------------------------------------------------------ ownership and backing
    function test_lend_splitsProRataAndLeavesBacking() public {
        uint256 phys0 = manager.balanceOf(address(s), idU);
        uint256 cap0 = s.capacityHint();
        uint256 sh = _lend(l, 40_000e6);
        assertEq(l.principalOf(A), 20_000e6);
        assertEq(l.principalOf(B), 12_000e6);
        assertEq(l.principalOf(C), 8000e6);
        assertEq(l.sharesOf(A) + l.sharesOf(B) + l.sharesOf(C), sh);
        assertEq(l.sharesOf(A), sh / 2);
        assertEq(_free0(s, A), 30_000e6);
        assertEq(manager.balanceOf(address(s), idU), phys0 - 40_000e6, "claims left the shard");
        assertEq(cap0 - s.capacityHint(), 36_000e6, "capacity falls by u * lent");
        assertEq(vault.balanceOf(address(l)), sh);
        _reconcile();
    }

    /// @dev The central safety property: lent USDC cannot back a quote. Capacity after lending 40,000 of 100,000 is
    ///      0.9 * 60,000 = 54,000; 54,003 is refused even though 40,000 more sits in the vault.
    function test_lentUsdcIsNotExecutionBacking() public {
        _lend(l, 40_000e6);
        assertEq(s.fundable(), 54_000e6);
        (bool ok,) = _call(_routedCall(0, _none(), 54_003e6));
        assertFalse(ok, "quote above in-shard capacity must fail");
        _mustCall(_routedCall(0, _none(), 54_000e6));
        _reconcile();
    }

    /// @dev Committed (E) and locked (queued-exit) USDC are never lent; the queued exit still completes in full.
    function test_neverLendsCommittedOrLockedUsdc() public {
        vm.warp(vm.getBlockTimestamp() + 1 days); // deposit lots expire; otherwise a queued exit is limited to zero
        _mustCall(_routedCall(0, _none(), 9000e6)); // E = 9,000 over A, B, C
        vm.prank(A);
        (uint256 rid, uint256 q0,) = s.request(100_000); // 10% of A's unlocked USDC
        assertGt(rid, 0);
        (,, uint256 lockA,, uint256 eA,) = s.lpState(A);
        uint256 U = s.lendable();
        assertEq(U, 100_000e6 - 9000e6 - q0);
        // (P + x) <= 0.5 (U + P) with P = 0
        uint256 xMax = U / 2;
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.OverLimit.selector);
        l.lend(xMax + 1, 1);
        _lend(l, xMax);
        (,, uint256 lockA2,, uint256 eA2,) = s.lpState(A);
        assertEq(lockA2, lockA, "lock untouched");
        assertEq(eA2, eA, "commitment untouched");
        vm.warp(vm.getBlockTimestamp() + 3600);
        uint256 before = manager.balanceOf(A, idU);
        s.complete(rid);
        assertEq(manager.balanceOf(A, idU) - before, q0, "queued exit paid in full");
        _reconcile();
    }

    // ------------------------------------------------------------------ yield and loss attribution
    function test_positiveYield_attributedByShares() public {
        _lend(l, 40_000e6);
        vault.accrue(4000e6); // simulated +10% on the vault's assets
        (uint256 red, uint256 got) = _recall(l, type(uint256).max);
        assertEq(red > 0, true);
        assertApproxEqAbs(l.realizedOf(A), 2000e6, 2);
        assertApproxEqAbs(l.realizedOf(B), 1200e6, 2);
        assertApproxEqAbs(l.realizedOf(C), 800e6, 2);
        assertEq(l.realizedOf(A) + l.realizedOf(B) + l.realizedOf(C), int256(got) - int256(40_000e6));
        assertEq(l.totalShares(), 0);
        assertEq(l.totalPrincipal(), 0);
        assertEq(_free0(s, A) + _free0(s, B) + _free0(s, C), 60_000e6 + got);
        _reconcile();
    }

    function test_zeroYield_noGainNoLossBeyondVaultRounding() public {
        _lend(l, 40_000e6);
        (, uint256 got) = _recall(l, type(uint256).max);
        assertLe(got, 40_000e6);
        assertGe(got + 3, 40_000e6);
        for (uint256 i; i < 3; ++i) {
            assertLe(l.realizedOf(lps[i]), 0);
            assertGe(l.realizedOf(lps[i]), -1);
        }
        _reconcile();
    }

    /// @dev A 10% vault loss falls on the three holders by shares; a later LP (D) who never lent keeps every raw unit,
    ///      and the shard stays fully backed.
    function test_loss_fallsOnlyOnHolders() public {
        _lend(l, 40_000e6);
        address D = _addLp(s, 10_000e6, 0);
        lps.push(D);
        vault.lose(4000e6);
        _recall(l, type(uint256).max);
        assertApproxEqAbs(l.realizedOf(A), -2000e6, 2);
        assertApproxEqAbs(l.realizedOf(B), -1200e6, 2);
        assertApproxEqAbs(l.realizedOf(C), -800e6, 2);
        assertEq(l.realizedOf(D), 0);
        assertEq(_free0(s, D), 10_000e6, "non-holder untouched");
        _reconcile();
    }

    /// @dev Income accrued before a newcomer's capital is lent goes only to the earlier holders.
    function test_newcomerCannotCaptureAccruedIncome() public {
        _lend(l, 40_000e6);
        vault.accrue(4000e6);
        address D = _addLp(s, 50_000e6, 0);
        lps.push(D);
        vm.warp(vm.getBlockTimestamp() + 13);
        // U = 60,000 + 50,000 = 110,000, P = 40,000: x <= 0.5 * 150,000 - 40,000 = 35,000
        _lend(l, 35_000e6);
        assertApproxEqAbs(l.principalOf(D), uint256(35_000e6) * 50_000 / 110_000, 1);
        (, uint256 got) = _recall(l, type(uint256).max);
        assertApproxEqAbs(l.realizedOf(D), int256(0), 3);
        assertApproxEqAbs(l.realizedOf(A), 2000e6, 3);
        assertApproxEqAbs(l.realizedOf(B), 1200e6, 3);
        assertApproxEqAbs(l.realizedOf(C), 800e6, 3);
        assertEq(l.realizedOf(A) + l.realizedOf(B) + l.realizedOf(C) + l.realizedOf(D), int256(got) - int256(75_000e6));
        _reconcile();
    }

    /// @dev An LP that left the shard entirely keeps its lending shares and the income they accrued.
    function test_leavingLpRetainsLendingEntitlement() public {
        _lend(l, 40_000e6);
        vm.warp(vm.getBlockTimestamp() + 1 days); // A's deposit lot expires
        uint256 w0 = manager.balanceOf(A, idU);
        vm.prank(A);
        s.redeem(1_000_000);
        assertEq(manager.balanceOf(A, idU) - w0, 30_000e6);
        vault.accrue(4000e6);
        uint256 sh = l.sharesOf(A);
        vm.prank(A);
        (, uint256 got) = l.exit(sh, 0);
        assertApproxEqAbs(got, 22_000e6, 2);
        assertEq(_free0(s, A), got, "credited back to A's shard account");
        vm.warp(vm.getBlockTimestamp() + 13);
        vm.prank(A);
        s.redeem(1_000_000);
        assertApproxEqAbs(manager.balanceOf(A, idU) - w0, 52_000e6, 2, "principal + accrued income");
        _reconcile();
    }

    // ------------------------------------------------------------------ own exit
    /// @dev An exit touches only the caller's shares and enters as a pending tranche, exactly like a deposit of the same
    ///      amount: the frozen model's capacity is min(u (un) - (1 - u) E, un - pending), so while the tranche is pending
    ///      B's active capacity rises only to its pre-exit unlocked USDC (18,000: the 10% haircut on its existing balance
    ///      is now covered), and the recalled USDC itself becomes fundable 12 s later.
    function test_exit_ownSharesOnly_creditedAsPending() public {
        _lend(l, 40_000e6);
        uint256 shA = l.sharesOf(A);
        uint256 shC = l.sharesOf(C);
        uint256 fundable0 = s.fundable();
        vm.prank(B);
        (, uint256 got) = l.exit(type(uint256).max, 0);
        assertEq(l.sharesOf(B), 0);
        assertEq(l.sharesOf(A), shA);
        assertEq(l.sharesOf(C), shC);
        assertEq(s.fundable(), fundable0 - 16_200e6 + 18_000e6, "pending: B capped at its pre-exit unlocked USDC");
        vm.warp(vm.getBlockTimestamp() + 12);
        assertEq(s.fundable(), fundable0 - 16_200e6 + (18_000e6 + got) * 9 / 10, "active after 12 s");
        _reconcile();
    }

    /// @dev An LP at its pending-tranche cap cannot exit lending for at most 12 s; nobody else can block it.
    function test_exit_pendingCapDelaysAtMost12s() public {
        _lend(l, 40_000e6);
        _deposit(s, B, 1000e6, 0);
        vm.warp(vm.getBlockTimestamp() + 1);
        _deposit(s, B, 1000e6, 0);
        vm.warp(vm.getBlockTimestamp() + 1); // a new second: a third pending tranche (same-second credits would merge)
        vm.prank(B);
        vm.expectRevert(RuleXLedger.PendingCap.selector);
        l.exit(type(uint256).max, 0);
        vm.warp(vm.getBlockTimestamp() + 10); // the first tranche is now 12 s old and active
        vm.prank(B);
        l.exit(type(uint256).max, 0);
        assertEq(l.sharesOf(B), 0);
        _reconcile();
    }

    // ------------------------------------------------------------------ illiquidity and vault failures
    function test_partialLiquidity_recallsOnlyAvailable() public {
        uint256 sh = _lend(l, 40_000e6);
        vault.setLiquidity(10_000e6);
        (uint256 red, uint256 got) = _recall(l, type(uint256).max);
        assertLt(red, sh);
        assertApproxEqAbs(got, 10_000e6, 1);
        assertEq(l.totalShares(), sh - red);
        // remaining shares stay pro rata (within one share of rounding)
        assertApproxEqAbs(l.sharesOf(A) * 2, (sh - red), 2);
        _reconcile();
    }

    /// @dev maxRedeem = 0: recall and exit revert and nothing changes; trading and in-shard exits still work.
    function test_illiquid_revertsChangesNothing_tradingAndExitsContinue() public {
        _lend(l, 40_000e6);
        vault.setLiquidity(0);
        bytes32 snap = _snap(s, l);
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.Illiquid.selector);
        l.recall(type(uint256).max, 0);
        vm.prank(A);
        vm.expectRevert(LendingSleeve.Illiquid.selector);
        l.exit(type(uint256).max, 0);
        assertEq(_snap(s, l), snap);
        _mustCall(_routedCall(1, _none(), 30_000e6));
        vm.warp(vm.getBlockTimestamp() + 1 days);
        uint256 w0 = manager.balanceOf(C, idU);
        vm.prank(C);
        s.redeem(1_000_000);
        assertGt(manager.balanceOf(C, idU), w0, "in-shard exit works while lending is illiquid");
        _reconcile();
    }

    function test_suspendedRedeem_reverts_nothingChanges() public {
        _lend(l, 40_000e6);
        vault.setMode(MockLendingVault.Mode.RevertRedeem);
        bytes32 snap = _snap(s, l);
        vm.prank(controller);
        vm.expectRevert(MockLendingVault.Suspended.selector);
        l.recall(1000, 0);
        assertEq(_snap(s, l), snap);
    }

    function test_unexpectedReturnValues_ignored() public {
        vault.setMode(MockLendingVault.Mode.LieReturns);
        uint256 sh = _lend(l, 40_000e6);
        assertEq(sh, vault.balanceOf(address(l)), "measured, not returned");
        (, uint256 got) = _recall(l, type(uint256).max);
        assertGe(got + 3, 40_000e6);
        _reconcile();
    }

    function test_vaultTakesLess_reverts() public {
        vault.setMode(MockLendingVault.Mode.TakeLess);
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.VaultMismatch.selector);
        l.lend(40_000e6, 1);
    }

    function test_vaultBurnsMore_reverts() public {
        _lend(l, 40_000e6);
        vault.setMode(MockLendingVault.Mode.BurnMore);
        bytes32 snap = _snap(s, l);
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.VaultMismatch.selector);
        l.recall(1e12, 0);
        assertEq(_snap(s, l), snap);
    }

    /// @dev A vault that calls back into the sleeve during deposit or redeem hits the transient lock; one that calls the
    ///      shard's sleeve-only entry is refused by the shard.
    function test_reentrancy_blocked() public {
        vault.setMode(MockLendingVault.Mode.Reenter);
        vault.setReenter(address(l), abi.encodeCall(LendingSleeve.recall, (1, 0)));
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.Reentrant.selector);
        l.lend(40_000e6, 1);

        vault.setMode(MockLendingVault.Mode.Normal);
        _lend(l, 40_000e6);
        vault.setMode(MockLendingVault.Mode.Reenter);
        vault.setReenter(address(l), abi.encodeCall(LendingSleeve.exit, (1, 0)));
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.Reentrant.selector);
        l.recall(1e12, 0);

        address[] memory one = _list1(A);
        uint256[] memory amt = new uint256[](1);
        amt[0] = 1;
        vault.setReenter(address(s), abi.encodeCall(RuleXShard.lendCredit, (one, amt, false)));
        vm.prank(controller);
        vm.expectRevert(RuleXShard.NotSleeve.selector);
        l.recall(1e12, 0);
    }

    /// @dev Donating USDC to the vault right before a lend raises the share price; the controller's minShares stops the
    ///      lend. Vault shares donated to the sleeve are reported as unattributed and never split.
    function test_sharePriceManipulation() public {
        _lend(l, 20_000e6); // a live vault (non-zero supply)
        uint256 expect = vault.previewDeposit(20_000e6);
        vault.accrue(1_000_000e6); // a donation that inflates the share price ~51x
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.Slippage.selector);
        l.lend(20_000e6, expect);

        address donor = address(0xD0);
        MockERC20(address(tU)).mint(donor, 1000e6);
        vm.startPrank(donor);
        IERC20(address(tU)).approve(address(vault), 1000e6);
        uint256 donated = vault.deposit(1000e6, address(l));
        vm.stopPrank();
        (uint256 S, uint256 phys,,, uint256 unattributed,,) = l.totals();
        assertEq(unattributed, donated);
        assertEq(phys - S, donated);
        _recall(l, type(uint256).max);
        assertEq(vault.balanceOf(address(l)), donated, "donation never redeemed for anyone");
        _assertSleeve(l, 0);
    }

    /// @dev Spec A-2 regression (found by the deep invariant campaign): an emptied vault that still holds assets prices
    ///      shares so coarsely that a small lender would get zero shares for its USDC. Such a lend is refused.
    function test_coarseShares_refused() public {
        _lend(l, 40_000e6);
        _recall(l, type(uint256).max);
        assertEq(vault.totalSupply(), 0);
        vault.accrue(5000e6); // assets left in an empty vault: 1 raw of USDC now buys 1e6 / 5e9 shares
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.CoarseShares.selector);
        l.lend(1000e6, 1);
        _reconcile();
    }

    /// @dev Spec A-3: real vaults such as Euler's eUSDC have 6-decimal shares worth a little more than one raw unit, so
    ///      a lender's part can round to zero shares when it is a few raw units. Sweeping share prices from 1.0 to 9.9
    ///      raw per share with a lender holding only a few raw units of idle USDC: lends succeed, a zero-share lender is
    ///      never a holder and carries exactly its x_i (< 10 raw) as a realized loss, and principal plus such dust equals
    ///      the amount lent. The zero-share path must occur at least once across the sweep.
    function test_sixDecimalShares_dustLenderAccounted() public {
        uint256 dustCases;
        for (uint256 k; k < 20; ++k) {
            _setUpNetwork();
            vault = new MockLendingVault(IERC20(address(tU)), 0); // 6-decimal shares, as eUSDC-1
            factory.approveVault(IERC4626(address(vault)), EXPOSURE_CAP);
            (RuleXShard s6, LendingSleeve l6) = _lendingShard(16, 500_000);
            address[4] memory who =
                [_addLp(s6, 50_000e6, 0), _addLp(s6, 30_000e6, 0), _addLp(s6, 20_000e6 + k * 7, 0), _newLp()];
            _deposit(s6, who[3], 1000e6, 0);
            // seed the vault with another depositor and income so that one share costs 1.0 + k * 0.45 raw
            address seed = address(0x5EED);
            MockERC20(address(tU)).mint(seed, 1000e6);
            vm.startPrank(seed);
            IERC20(address(tU)).approve(address(vault), 1000e6);
            vault.deposit(1000e6, seed);
            vm.stopPrank();
            vault.accrue(k * 450e6);
            vm.warp(vm.getBlockTimestamp() + 1 days);
            vm.startPrank(who[3]);
            s6.redeem(999_997); // leaves 3,000 raw
            s6.redeem(999_000); // leaves 3 raw
            vm.stopPrank();
            uint256 x = 40_000e6 + k * 13;
            vm.prank(controller);
            l6.lend(x, 1);
            _assertSleeve(l6, 0);
            uint256 sumP;
            int256 dust;
            for (uint256 i; i < 4; ++i) {
                sumP += l6.principalOf(who[i]);
                if (l6.sharesOf(who[i]) == 0) {
                    assertEq(l6.principalOf(who[i]), 0, "no principal without shares");
                    int256 r = l6.realizedOf(who[i]);
                    assertLe(r, 0);
                    assertGt(r, -10, "dust below MAX_SHARE_VALUE");
                    if (r < 0) ++dustCases;
                    dust += r;
                }
            }
            assertEq(int256(sumP) - dust, int256(x), "principal + dust == lent");
            assertEq(factory.exposure(address(vault)), l6.totalPrincipal());
        }
        assertGt(dustCases, 0, "the zero-share path was exercised");
    }

    /// @dev Conservative valuation: min(previewRedeem, convertToAssets); after a loss the reported value falls.
    function test_valuation_conservativeAfterLoss() public {
        uint256 sh = _lend(l, 40_000e6);
        uint256 v0 = l.valueOf(sh);
        assertLe(v0, 40_000e6);
        vault.lose(4000e6);
        assertApproxEqAbs(l.valueOf(sh), 36_000e6, 2);
        (,, uint256 vA,) = l.positionOf(A);
        assertApproxEqAbs(vA, 18_000e6, 2);
    }

    // ------------------------------------------------------------------ limits
    function test_limits() public {
        vm.startPrank(controller);
        vm.expectRevert(LendingSleeve.OverLimit.selector);
        l.lend(50_000e6 + 1, 1); // above 50% of uncommitted USDC
        vm.expectRevert(LendingSleeve.OverLimit.selector);
        l.lend(0, 0);
        vm.stopPrank();

        factory.approveVault(IERC4626(address(vault)), 10_000e6); // vault-wide principal cap
        vm.prank(controller);
        vm.expectRevert(ShardFactory.OverExposure.selector);
        l.lend(10_001e6, 1);
        _lend(l, 10_000e6);
        factory.approveVault(IERC4626(address(vault)), EXPOSURE_CAP);

        vault.setDepositsPaused(true);
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.OverLimit.selector);
        l.lend(1000e6, 1);
        vault.setDepositsPaused(false);

        factory.approveVault(IERC4626(address(vault)), 0); // revoked: no new lending, recall still works
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.VaultNotApproved.selector);
        l.lend(1000e6, 1);
        _recall(l, type(uint256).max);
        _reconcile();
    }

    function test_freezeAndDisable() public {
        _lend(l, 20_000e6);
        factory.setFrozen(address(l), true);
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.LendingClosed.selector);
        l.lend(1000e6, 1);
        // anyone may unwind a frozen sleeve
        vm.prank(address(0xBEEF));
        l.recall(type(uint256).max, 0);
        factory.setFrozen(address(l), false);
        _lend(l, 20_000e6);
        vm.prank(controller);
        l.disable();
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.LendingClosed.selector);
        l.lend(1000e6, 1);
        vm.prank(address(0xBEEF));
        l.recall(type(uint256).max, 0);
        assertEq(l.totalShares(), 0);
        _reconcile();
    }

    /// @dev Vault asset identity, not decimals: a look-alike 18-decimal "USDC" vault cannot be approved.
    function test_wrongAssetVault_refused() public {
        MockERC20 fake = new MockERC20("USD Coin", "USDC", 18);
        MockLendingVault bad = new MockLendingVault(IERC20(address(fake)), 6);
        vm.expectRevert(ShardFactory.BadVault.selector);
        factory.approveVault(IERC4626(address(bad)), 1e12);
        vm.expectRevert(ShardFactory.BadVault.selector);
        factory.createShardWithLending(16, true, 0, IERC4626(address(bad)), controller, 100_000);
        vm.expectRevert(LendingSleeve.OverLimit.selector);
        factory.createShardWithLending(16, true, 0, IERC4626(address(vault)), controller, 500_001);
    }

    // ------------------------------------------------------------------ roles
    function test_roleBoundaries() public {
        vm.expectRevert(LendingSleeve.NotController.selector);
        l.lend(1000e6, 1);
        _lend(l, 10_000e6);
        vm.expectRevert(LendingSleeve.NotController.selector);
        l.recall(1, 0);
        vm.expectRevert(RuleXShard.NotSleeve.selector);
        s.lendOut(1);
        vm.expectRevert(RuleXShard.NotSleeve.selector);
        s.lendCredit(new address[](0), new uint256[](0), false);
        vm.expectRevert(ShardFactory.NotSleeve.selector);
        factory.addExposure(address(vault), 1);
        vm.expectRevert(ShardFactory.NotSleeve.selector);
        factory.subExposure(address(vault), 1);
        vm.expectRevert(ShardFactory.NotAdmin.selector);
        vm.prank(controller);
        factory.setFrozen(address(l), true);
        vm.expectRevert(LendingSleeve.NotCurator.selector);
        vm.prank(controller);
        l.setController(controller);
        l.setController(address(0xC1)); // this contract created the shard: curator
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.NotController.selector);
        l.lend(1000e6, 1);
        // an LP who holds no shares cannot exit anything
        vm.prank(address(0xBEEF));
        vm.expectRevert(LendingSleeve.Illiquid.selector);
        l.exit(1, 0);
        // the factory admin can disable any sleeve
        l.disable();
        assertTrue(l.disabled());
        vm.expectRevert(LendingSleeve.NotManager.selector);
        l.unlockCallback(abi.encode(uint8(1), uint256(1)));
    }

    /// @dev An account holding lending shares can neither vacate nor be displaced, so its slot (and with it the shard's
    ///      record of the LP) cannot disappear while the sleeve still owes it.
    function test_vacateBlockedWhileHoldingShares() public {
        _lend(l, 40_000e6);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(C);
        s.redeem(1_000_000);
        vm.expectRevert(RuleXShard.HasLending.selector);
        s.vacate(C);
        vm.prank(C);
        l.exit(type(uint256).max, 0);
        vm.warp(vm.getBlockTimestamp() + 13);
        vm.prank(C);
        s.redeem(1_000_000);
        s.vacate(C);
        lps.pop();
        _reconcile();
    }

    // ------------------------------------------------------------------ concurrent activity
    /// @dev Two hooks' quotes, a queued exit, a lend, a yield, a partial recall, a recycle and an own exit interleaved;
    ///      the shard and sleeve reconcile after every step.
    function test_simultaneousHookDemandAndExits() public {
        _mustCall(_routedCall(0, _none(), 12_000e6));
        _reconcile();
        vm.prank(B);
        s.request(500_000);
        _reconcile();
        _lend(l, 20_000e6);
        _reconcile();
        _mustCall(_routedCall(1, _none(), 9000e6));
        _reconcile();
        vault.accrue(1000e6);
        vault.setLiquidity(5000e6);
        _recall(l, type(uint256).max);
        _reconcile();
        vault.setLiquidity(type(uint256).max);
        (,,, uint256 p1,,) = s.commitmentOf(address(hookList[0]), 1);
        _mustCall(_recycleCall(0, 1, _list1(address(s)), p1));
        _reconcile();
        vm.prank(A);
        l.exit(type(uint256).max, 0);
        _reconcile();
        vm.warp(vm.getBlockTimestamp() + 3600);
        _recall(l, type(uint256).max);
        _reconcile();
        assertEq(l.totalShares(), 0);
    }

    // ------------------------------------------------------------------ fuzz
    /// @dev Random LPs, lends, yield or loss, partial liquidity, recalls and exits. After everything is recalled with no
    ///      net vault change, the LPs' total USDC equals their deposits minus at most the vault's rounding (3 raw per
    ///      lend/redeem operation), and every reconciliation holds at each step.
    function testFuzz_lendRecallConservation(uint256 seed) public {
        uint256 deposits = 100_000e6;
        for (uint256 i; i < 1 + seed % 6; ++i) {
            uint256 amt = 1000e6 + uint256(keccak256(abi.encode(seed, i))) % 40_000e6;
            lps.push(_addLp(s, amt, 0));
            deposits += amt;
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        uint256 ops;
        for (uint256 k; k < 8; ++k) {
            uint256 r = uint256(keccak256(abi.encode(seed, "op", k)));
            uint256 kind = r % 4;
            if (kind == 0) {
                uint256 U = s.lendable();
                uint256 P = l.totalPrincipal();
                uint256 room = (U + P) / 2 > P ? (U + P) / 2 - P : 0;
                if (room > 1e6) {
                    _lend(l, 1e6 + (r >> 8) % (room - 1e6));
                    ++ops;
                }
            } else if (kind == 1 && l.totalShares() > 0) {
                vault.setLiquidity((r >> 8) % 2 == 0 ? type(uint256).max : 1e6 + (r >> 16) % 20_000e6);
                _recall(l, 1 + (r >> 24) % l.totalShares());
                vault.setLiquidity(type(uint256).max);
                ++ops;
            } else if (kind == 2 && l.totalShares() > 0) {
                address who = lps[(r >> 8) % lps.length];
                uint256 own = l.sharesOf(who);
                if (own > 0) {
                    vm.warp(vm.getBlockTimestamp() + 13); // clear the caller's pending tranches
                    vm.prank(who);
                    l.exit(1 + (r >> 16) % own, 0);
                    ++ops;
                }
            } else {
                vm.warp(vm.getBlockTimestamp() + 1 + (r >> 8) % 100);
            }
            _reconcile();
        }
        if (l.totalShares() > 0) {
            _recall(l, type(uint256).max);
            ++ops;
        }
        _reconcile();
        uint256 sumFree;
        for (uint256 i; i < lps.length; ++i) {
            sumFree += _free0(s, lps[i]);
        }
        assertLe(sumFree, deposits);
        assertGe(sumFree + 3 * ops, deposits, "only vault rounding lost");
    }
}

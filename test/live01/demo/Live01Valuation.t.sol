// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Live01DemoBase} from "./Live01DemoBase.sol";
import {RuleXShard} from "../../../src/rc/RuleXShard.sol";

/// @notice The Rule-X ledger's fixed valuation versus the hooks' live execution pricing, with the demo assets.
/// @dev Two different prices exist in the system and these tests keep them apart:
///      - Execution pricing (hooks): every sale and buy-back is priced from the adapter's live reference (mock feeds
///        here, set to the market price under test). It moves with the market.
///      - Ledger valuation `_V(a0, a1) = a0 * 1e18 + a1 * 3e9` (value units of 1e-24 USD): compile-time constants that
///        value a raw unit of asset 0 at 1e-6 USD and a raw unit of asset 1 at 3e-15 USD, i.e. pUSD at $1 and pETH at
///        a fixed $3,000. It is used only for (a) the minimum deposit `minValue` (1e27 = $1,000), (b) the displacement
///        threshold and (c) the unexpired-lot floor that limits exits during the 86,400 s tenure.
///      Funding, capacity, parts, settlement and every payout amount are computed in raw units of each asset and never
///      use `_V`. So a market move away from $3,000 changes only (a)-(c). The tests measure by how much.
contract Live01ValuationTest is Live01DemoBase {
    uint256 internal constant PX0 = 1e18;
    uint256 internal constant PX1 = 3e9;
    uint256 internal constant MIN_VALUE_ = 1e27;

    // ------------------------------------------------------------------ (a) admission
    /// @notice Admission uses the fixed $3,000: at a market of $1,662 the smallest admitted pETH deposit
    ///         (ceil(1e27 / 3e9) raw = 0.3333 pETH) is worth about $554, not $1,000. One raw unit less is refused.
    function test_admissionValuesPethAtTheFixedReference() public {
        _setUpDemo(1662e8);
        RuleXShard s = _shard(8);
        uint256 minEth = (MIN_VALUE_ + PX1 - 1) / PX1;
        assertEq(minEth, 333_333_333_333_333_334);
        _depositExpectRevert(s, _newLp(), 0, minEth - 1);
        _lpDeposit(s, _newLp(), 0, minEth);
        // Market value of the admitted deposit at $1,662: 0.3333 * 1662 = $554.
        assertApproxEqAbs(minEth * 1662 / 1e18, 554, 1);
        // pUSD: exactly $1,000 at any market price (valued at $1).
        _lpDeposit(s, _newLp(), 1000e6, 0);
        _depositExpectRevert(s, _newLp(), 1000e6 - 1, 0);
    }

    /// @notice Capacity and routing ignore the valuation: an LP holding only pETH has no capacity at any price, and the
    ///         hooks' prices follow the feeds while the ledger's constants do not move.
    function test_capacityAndExecutionPriceIndependentOfReference() public {
        _setUpDemo(1662e8);
        RuleXShard s = _shard(8);
        _lpDeposit(s, _newLp(), 0, 10e18);
        vm.warp(block.timestamp + 13);
        _setFeeds(1662e8);
        assertEq(s.capacityHint(), 0, "pETH-only capital funds nothing");
        assertEq(s.routerWeight(), 0);
        uint256 qLow = hookB.sellQuote(1000e6);
        _setFeeds(4500e8);
        uint256 qHigh = hookB.sellQuote(1000e6);
        // W charged for 1,000 USDC scales with 1 / price: ratio 4500 / 1662, within the band's rounding.
        assertApproxEqRel(qLow * 1662, qHigh * 4500, 1e12, "execution price follows the feeds");
    }

    // ------------------------------------------------------------------ (c) tenure floor under market moves
    /// @notice One LP deposits 10,000 pUSD; hook B sells 6,000 pUSD at the market price; the quote is recovered in kind
    ///         (the LP now holds 4,000 pUSD and the pETH the trader paid). Before the lot expires, an exit is limited to
    ///         the value above the lot floor measured at the fixed $3,000:
    ///           market $3,000 (= reference): the exitable market value is only the spread the LP earned;
    ///           market $1,662 (< reference): pETH is over-valued (by 3000 / 1662 = 1.81x), so about a third of the
    ///                                        principal's market value ($3,314 of $10,000) can leave before the
    ///                                        tenure ends;
    ///           market $4,500 (> reference): pETH is under-valued, nothing can leave although the LP is in profit.
    ///         Payouts are always the exact pro-rata amounts of both assets scaled by headroom / need.
    function test_tenureFloorUnderMarketMoves() public {
        uint256 atRef = _earlyExitMarketValue(3000e8);
        uint256 low = _earlyExitMarketValue(1662e8);
        uint256 high = _earlyExitMarketValue(4500e8);
        emit log_named_uint("early exit, market value, market 3000 (USD 1e-6)", atRef);
        emit log_named_uint("early exit, market value, market 1662 (USD 1e-6)", low);
        emit log_named_uint("early exit, market value, market 4500 (USD 1e-6)", high);
        // At the reference the headroom is the spread the LP earned: below 6,000 x (1 + u)(1 + e) - 6,000 with
        // u <= 1.03% (mock bands) and e = 34 pips, i.e. < $85.
        assertGt(atRef, 0);
        assertLt(atRef, 85e6, "at the reference only the earned spread can leave early");
        assertGt(low, 3000e6, "below the reference: about a third of the $10,000 principal can leave early");
        assertLt(low, 3600e6);
        assertEq(high, 0, "above the reference: nothing can leave early");
    }

    /// @notice A pUSD-only LP whose quotes are recycled (USDC back, never pETH) keeps the exact tenure protection at
    ///         any market price: its account holds only pUSD, valued at $1.
    function test_tenureExactForUsdOnlyWhenRecycled() public {
        for (uint256 i; i < 2; ++i) {
            int256 px = i == 0 ? int256(1662e8) : int256(4500e8);
            _setUpDemo(px);
            RuleXShard s = _shard(8);
            address lp = _newLp();
            _lpDeposit(s, lp, 10_000e6, 0);
            vm.warp(block.timestamp + 13);
            _setFeeds(px);
            frouter.join(address(s));
            _mustCall(_sellBCall(6000e6, type(uint256).max, block.timestamp));
            address[] memory sh = _list1(address(s));
            _mustCall(_recycleBCall(1, sh, _aOutOfHook(address(hookB), 1, sh), type(uint256).max, block.timestamp));
            (uint256 f0, uint256 f1,,,,) = s.lpState(lp);
            assertEq(f1, 0, "recycled: no pETH in the account");
            vm.prank(lp);
            (uint256 p0, uint256 p1) = s.redeem(1e6);
            assertEq(p1, 0);
            assertEq(p0, f0 - 10_000e6, "only the earned spread leaves before the lot expires");
        }
    }

    // ------------------------------------------------------------------ helpers
    /// @dev Runs the 10,000 / 6,000 recovery scenario at market `px` and returns the market value (USD, 6 decimals)
    ///      of what an immediate full exit pays before the lot expires, after checking the payout is exactly the
    ///      ledger's pro-rata limit.
    function _earlyExitMarketValue(int256 px) internal returns (uint256) {
        _setUpDemo(px);
        RuleXShard s = _shard(8);
        address lp = _newLp();
        _lpDeposit(s, lp, 10_000e6, 0);
        vm.warp(block.timestamp + 13);
        _setFeeds(px);
        frouter.join(address(s));
        _mustCall(_sellBCall(6000e6, type(uint256).max, block.timestamp));
        vm.warp(block.timestamp + hookB.TTL() + 1);
        s.recover(address(hookB), 1);
        (uint256 u0, uint256 u1,,,,) = s.lpState(lp);
        assertEq(u0, 4000e6);
        uint256 need = u0 * PX0 + u1 * PX1;
        uint256 floor = s.lotFloor(lp);
        assertEq(floor, 10_000e6 * PX0, "lot floor = deposit at the reference");
        vm.prank(lp);
        (uint256 p0, uint256 p1) = s.redeem(1e6);
        if (need <= floor) {
            assertEq(p0 + p1, 0);
        } else {
            uint256 h = need - floor;
            assertEq(p0, u0 * h / need, "pro-rata pUSD");
            assertEq(p1, u1 * h / need, "pro-rata pETH");
        }
        // Market value: pUSD at $1, pETH at px (8 decimals) -> USD with 6 decimals.
        return p0 + p1 * uint256(px) / 1e20;
    }

    function _depositExpectRevert(RuleXShard s, address lp, uint256 a0, uint256 a1) internal {
        _mintTokens(lp, a0, a1);
        vm.startPrank(lp);
        if (a0 != 0) {
            pUSD.approve(address(gateway), a0);
            gateway.mintClaims(cU, a0, lp);
            manager.approve(address(s), idU, a0);
        }
        if (a1 != 0) {
            pETH.approve(address(gateway), a1);
            gateway.mintClaims(cW, a1, lp);
            manager.approve(address(s), idW, a1);
        }
        vm.expectRevert(RuleXShard.BelowMinimum.selector);
        s.deposit(a0, a1);
        vm.stopPrank();
    }
}

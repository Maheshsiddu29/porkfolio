// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IV4Router} from "@uniswap/v4-periphery/src/interfaces/IV4Router.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {Live01Base} from "./Live01Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {FairRouter} from "../../src/rc2/FairRouter.sol";
import {FairShardHook} from "../../src/rc2/FairShardHook.sol";
import {ImpactShardHook} from "../../src/rc2/ImpactShardHook.sol";
import {ClaimGateway} from "../../src/periphery/ClaimGateway.sol";
import {PriceRiskAdapter} from "../../src/oracle/PriceRiskAdapter.sol";
import {ReferenceBracket} from "../../src/oracle/ReferenceBracket.sol";
import {IRcShard} from "../../src/rc/interfaces/IRcShard.sol";

/// @notice Negative and adversarial paths of the two-hook deployment: trader limits (in hook B; through the
///         periphery `V4Router` code that the UniversalRouter inherits, for both hooks), oracle refusals, hook and
///         shard authorization, call data meant for the other hook, atomicity of failed recycles, router fairness
///         across hooks, and the claim gateway's caller binding. Mock feeds: unit evidence only.
contract Live01AdversarialTest is Live01Base {
    RuleXShard internal S;
    RuleXShard internal T;
    address internal trader = address(0x7AAD);

    function setUp() public {
        _setUpLive();
        S = _shard(8);
        T = _shard(8);
        _lpDeposit(S, _newLp(), 30_000e6, 0);
        _lpDeposit(T, _newLp(), 30_000e6, 0);
        vm.warp(block.timestamp + 13);
        _setFeeds(3000e8);
        frouter.join(address(S));
        frouter.join(address(T));
        _mintTokens(trader, 1_000_000e6, 1000e18);
    }

    // ------------------------------------------------------------------ trader limits, hook B (in the hook)
    function test_B_sellRefusesAboveMaxIn() public {
        uint256 aIn = hookB.sellQuote(2000e6);
        (bool ok, bytes memory ret) = _call(_sellBCall(2000e6, aIn - 1, block.timestamp));
        assertFalse(ok);
        assertTrue(_contains(ret, abi.encodeWithSelector(ImpactShardHook.Slippage.selector, aIn, aIn - 1)));
        _mustCall(_sellBCall(2000e6, aIn, block.timestamp)); // exactly the quote is accepted
    }

    function test_B_sellRefusesAfterDeadline() public {
        (bool ok, bytes memory ret) = _call(_sellBCall(2000e6, type(uint256).max, block.timestamp - 1));
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.Expired.selector));
    }

    function test_B_recycleLimitsAndAtomicity() public {
        // Two legs: 50,000 USDC spans both shards (27,000 each).
        _mustCall(_sellBCall(45_000e6, type(uint256).max, block.timestamp));
        address[] memory sh = _list2(address(S), address(T));
        uint256 aOut = _aOutOfHook(address(hookB), 1, sh);
        bytes32 sS = _snap(S, LendingSleeve(address(0)));
        bytes32 sT = _snap(T, LendingSleeve(address(0)));
        // maxIn is checked after both legs are bought back: the whole recycle must revert.
        (bool ok, bytes memory ret) = _call(_recycleBCall(1, sh, aOut, 1, block.timestamp));
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.Slippage.selector));
        assertEq(_snap(S, LendingSleeve(address(0))), sS, "no partial settlement in S");
        assertEq(_snap(T, LendingSleeve(address(0))), sT, "no partial settlement in T");
        (ok, ret) = _call(_recycleBCall(1, sh, aOut, type(uint256).max, block.timestamp - 1));
        assertTrue(_contains(ret, ImpactShardHook.Expired.selector));
        _mustCall(_recycleBCall(1, sh, aOut, type(uint256).max, block.timestamp));
    }

    function test_B_refusesQuotesAboveItsSizeLimit() public {
        (bool ok, bytes memory ret) = _call(_sellBCall(47_500e6 + 1, type(uint256).max, block.timestamp));
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.SizeLimit.selector));
        (uint256 e, bool accepted) = hookB.edgeOf(47_500e6);
        assertEq(e, 200);
        assertTrue(accepted);
    }

    /// @notice The edge grows with size: a larger quote pays strictly more W per USDC.
    function test_B_pricingIsSizeDependent() public view {
        uint256 small = hookB.sellQuote(1000e6);
        uint256 large = hookB.sellQuote(40_000e6);
        assertGt(large * 1000e6, small * 40_000e6, "per-USDC price rises with size");
        (uint256 e,) = hookB.edgeOf(40_000e6);
        assertEq(e, B_BASE + 160);
    }

    // ------------------------------------------------------------------ trader limits through V4Router (both hooks)
    /// @notice Hook A has no limit of its own: an exact-input swap through `V4Router` (the code UniversalRouter's V4
    ///         swaps use) enforces `amountOutMinimum`, so a fill below the trader's minimum reverts.
    function test_A_minOutEnforcedByV4Router() public {
        uint256 aIn = 1e18;
        uint256 q = hookA.sellQuote(aIn);
        bytes memory tooMuch = _v4ExactIn(keyA, aIn, q + 1, abi.encode(uint256(3)));
        vm.startPrank(trader);
        IERC20(address(tW)).approve(address(v4r), aIn);
        vm.expectRevert(abi.encodeWithSelector(IV4Router.V4TooLittleReceived.selector, q + 1, q));
        v4r.executeActions(tooMuch);
        uint256 u0 = tU.balanceOf(trader);
        v4r.executeActions(_v4ExactIn(keyA, aIn, q, abi.encode(uint256(3))));
        vm.stopPrank();
        assertEq(tU.balanceOf(trader) - u0, q, "trader received exactly the quote");
        _assertBacked(S);
    }

    /// @notice Hook B through `V4Router` exact output: the router's `amountInMaximum` binds even when the hook's own
    ///         limit is loose.
    function test_B_maxInEnforcedByV4RouterToo() public {
        uint256 q = 2000e6;
        uint256 aIn = hookB.sellQuote(q);
        bytes memory hd = abi.encode(uint256(10), type(uint256).max, block.timestamp);
        vm.startPrank(trader);
        IERC20(address(tW)).approve(address(v4r), aIn);
        vm.expectRevert(abi.encodeWithSelector(IV4Router.V4TooMuchRequested.selector, aIn - 1, aIn));
        v4r.executeActions(_v4ExactOut(keyB, q, aIn - 1, hd));
        uint256 w0 = tW.balanceOf(trader);
        v4r.executeActions(_v4ExactOut(keyB, q, aIn, hd));
        vm.stopPrank();
        assertEq(w0 - tW.balanceOf(trader), aIn);
        assertEq(tU.balanceOf(trader), 1_000_000e6 + q);
    }

    // ------------------------------------------------------------------ oracle refusals (both hooks)
    function test_bothRefuseStaleFeeds() public {
        vm.warp(block.timestamp + 23_401); // past source 1's staleness limit: one live source, two required
        _expectBothRefuse(abi.encodeWithSelector(ReferenceBracket.InsufficientSources.selector, 1, 2));
    }

    function test_bothRefuseDivergentSources() public {
        legs[3].set(3100e8, vm.getBlockTimestamp()); // source 1's W leg 3.3% above source 0's
        _expectBothRefuse(abi.encodePacked(ReferenceBracket.ReferenceDivergence.selector));
    }

    function test_bothRefuseWhileSequencerDownOrInGrace() public {
        seqFeed.setStatus(1, vm.getBlockTimestamp() - 10);
        _expectBothRefuse(abi.encodeWithSelector(PriceRiskAdapter.SequencerUnavailable.selector));
        seqFeed.setStatus(0, vm.getBlockTimestamp() - 100); // back up 100 s ago, grace 3,600 s
        _expectBothRefuse(abi.encodeWithSelector(PriceRiskAdapter.SequencerUnavailable.selector));
    }

    function test_bothRefuseUnusableAnswer() public {
        legs[0].set(0, vm.getBlockTimestamp());
        _expectBothRefuse(abi.encodeWithSelector(PriceRiskAdapter.FeedUnusable.selector, address(legs[0])));
    }

    // ------------------------------------------------------------------ authorization
    function test_unregisteredHookCannotRoute() public {
        ImpactShardHook rogue = _deployImpactHook(padapter);
        PoolKey memory k = _poolOf(address(rogue));
        manager.initialize(k, SQRT_PRICE_1_1);
        (bool ok, bytes memory ret) = address(swapRouter)
            .call(
                abi.encodeCall(
                    PoolSwapTest.swap,
                    (
                        k,
                        _swapParams(true, int256(1000e6)),
                        PoolSwapTest.TestSettings(false, false),
                        abi.encode(uint256(10), type(uint256).max, block.timestamp)
                    )
                )
            );
        assertFalse(ok);
        assertTrue(_contains(ret, FairRouter.NotHook.selector));
        // Nor can it reach a shard directly.
        vm.prank(address(rogue));
        vm.expectRevert(IRcShard.HookNotAccepted.selector);
        S.reserveUpTo(1, 1e6, block.timestamp + 60);
    }

    /// @notice A shard that accepts only hook A has router weight 0, so it cannot join the router: the router only
    ///         holds shards that accept every registered hook, and hook B cannot be routed into a shard that refuses
    ///         it. Directly, B is refused.
    function test_maskedShardIsNotRoutableAndRefusesB() public {
        RuleXShard m = RuleXShard(factory.createShard(8, false, 1 << 1)); // hook id 1 = hook A only
        _lpDeposit(m, _newLp(), 30_000e6, 0);
        vm.warp(block.timestamp + 13);
        assertEq(m.routerWeight(), 0);
        vm.expectRevert(FairRouter.BelowMinWeight.selector);
        frouter.join(address(m));
        vm.prank(address(hookB));
        vm.expectRevert(IRcShard.HookNotAccepted.selector);
        m.reserveUpTo(1, 1e6, block.timestamp + 60);
    }

    /// @notice A curator pause makes the router skip the shard (no charge); with every shard paused a quote reverts
    ///         `Fragmented` and nothing changes.
    function test_pausedShardsAreSkippedNotCharged() public {
        S.setPaused(true);
        _mustCall(_sellBCall(1000e6, type(uint256).max, block.timestamp));
        (uint8 st,,,,,) = S.commitmentOf(address(hookB), 1);
        assertEq(st, 0, "paused shard funded nothing");
        (st,,,,,) = T.commitmentOf(address(hookB), 1);
        assertEq(st, 2, "the other shard funded the quote");
        T.setPaused(true);
        (bool ok, bytes memory ret) = _call(_sellBCall(1000e6, type(uint256).max, block.timestamp));
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.Fragmented.selector));
    }

    /// @notice A caller cannot steer a sell to a shard of its choice: both hooks refuse sell data carrying anything
    ///         beyond their fixed layout, and each refuses call data written for the other hook.
    function test_callerCannotNameShardsOrCrossHookData() public {
        address[] memory sh = _list1(address(S));
        uint256 aIn = 1e17;
        _expectFail(_fairSwap(0, true, -int256(aIn), abi.encode(uint256(3), sh)), FairShardHook.BadData.selector);
        _expectFail(
            _swapB(true, int256(1000e6), abi.encode(uint256(10), type(uint256).max, block.timestamp, sh)),
            ImpactShardHook.BadData.selector
        );
        // A's sell data sent to B, and B's to A.
        _expectFail(_swapB(true, -int256(aIn), abi.encode(uint256(3))), ImpactShardHook.BadAmount.selector);
        _expectFail(_swapB(true, int256(1000e6), abi.encode(uint256(3))), ImpactShardHook.BadData.selector);
        _expectFail(
            _fairSwap(0, true, -int256(aIn), abi.encode(uint256(10), type(uint256).max, block.timestamp)),
            FairShardHook.BadData.selector
        );
    }

    /// @notice A recycle can only buy back legs this hook actually sold: a factory shard holding no leg of k, a
    ///         non-factory address, or a repeated shard is refused, and nothing changes.
    function test_recycleCannotTouchForeignLegs() public {
        (uint256 aIn,) = _aInFor(0, 1000e6);
        _mustCall(_fairSellCall(0, aIn)); // hook A's quote 1, in S (minimum pass, lower position)
        _mustCall(_sellBCall(1000e6, type(uint256).max, block.timestamp)); // hook B's quote 1, in T
        address legShard = _legShardOf(address(hookB), 1);
        address other = legShard == address(S) ? address(T) : address(S);
        // B names the shard holding A's quote 1 but not B's: no filled leg of (B, 1) there.
        (bool ok,) = _call(_recycleBCall(1, _list1(other), 0, type(uint256).max, block.timestamp));
        assertFalse(ok);
        (ok,) = _call(_recycleBCall(1, _list1(address(0xdead)), 1, type(uint256).max, block.timestamp));
        assertFalse(ok);
        uint256 aOut = _aOutOfHook(address(hookB), 1, _list1(legShard));
        (ok,) = _call(_recycleBCall(1, _list2(legShard, legShard), aOut, type(uint256).max, block.timestamp));
        assertFalse(ok);
        (uint8 st,,,,,) = RuleXShard(other).commitmentOf(address(hookA), 1);
        if (other == _legShardOf(address(hookA), 1)) assertEq(st, 2, "A's leg untouched");
    }

    function test_hookEntryPointsRefuseOutsiders() public {
        SwapParams memory p = _swapParams(true, int256(1000e6));
        vm.expectRevert(ImpactShardHook.NotManager.selector);
        hookB.beforeSwap(address(this), keyB, p, abi.encode(uint256(10), type(uint256).max, block.timestamp));
        vm.expectRevert(FairShardHook.NotManager.selector);
        hookA.beforeSwap(address(this), keyA, p, abi.encode(uint256(3)));
        vm.expectRevert(FairRouter.NotHook.selector);
        frouter.open(1, 1);
        vm.expectRevert(FairRouter.NoRoute.selector);
        frouter.next();
        vm.expectRevert(IRcShard.HookNotAccepted.selector);
        S.fillReserved(1, 1);
    }

    function test_noLiquidityAndWrongPool() public {
        vm.expectRevert();
        modifyLiquidityRouter.modifyLiquidity(keyB, ModifyLiquidityParams(-60, 60, 1e18, 0), "");
        // Hook B attached to a pool of another pair: every swap is refused.
        MockERC20 x = new MockERC20("X", "X", 18);
        x.mint(address(this), 1e30);
        (Currency c0, Currency c1) =
            address(x) < address(tU) ? (Currency.wrap(address(x)), cU) : (cU, Currency.wrap(address(x)));
        PoolKey memory k = PoolKey(c0, c1, 0, 60, IHooks(address(hookB)));
        manager.initialize(k, SQRT_PRICE_1_1);
        IERC20(address(x)).approve(address(swapRouter), type(uint256).max);
        (bool ok, bytes memory ret) = address(swapRouter)
            .call(
                abi.encodeCall(
                    PoolSwapTest.swap,
                    (
                        k,
                        SwapParams(true, 1000, 4_295_128_740),
                        PoolSwapTest.TestSettings(false, false),
                        abi.encode(uint256(10), type(uint256).max, block.timestamp)
                    )
                )
            );
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.WrongPool.selector));
    }

    // ------------------------------------------------------------------ fairness across hooks
    /// @notice Both hooks' legs are charged to the same pass system: after alternating sells by A and B over two
    ///         equal shards, the shards' passes differ by at most one full capacity (1e6), the router's bound.
    function test_routerFairnessHoldsAcrossHooks() public {
        for (uint256 i; i < 12; ++i) {
            if (i % 2 == 0) {
                (uint256 aIn,) = _aInFor(0, 1000e6 + i * 100e6);
                _mustCall(_fairSellCall(0, aIn));
            } else {
                _mustCall(_sellBCall(1500e6 + i * 50e6, type(uint256).max, block.timestamp));
            }
        }
        uint256 pS = frouter.passOf(address(S));
        uint256 pT = frouter.passOf(address(T));
        assertLe(pS > pT ? pS - pT : pT - pS, 1e6);
        _assertBacked(S);
        _assertBacked(T);
    }

    // ------------------------------------------------------------------ claim gateway
    function test_gatewayActsOnlyForTheCaller() public {
        address lp = address(0x11B);
        _mintTokens(lp, 5000e6, 0);
        vm.startPrank(lp);
        IERC20(address(tU)).approve(address(gateway), 5000e6);
        gateway.mintClaims(cU, 5000e6, lp);
        vm.stopPrank();
        assertEq(manager.balanceOf(lp, idU), 5000e6);
        // A stranger cannot redeem the LP's claims (it can only burn its own, and has none).
        vm.prank(address(0xBAD));
        vm.expectRevert();
        gateway.redeemClaims(cU, 1, address(0xBAD));
        // The LP itself must grant the gateway an ERC-6909 allowance first.
        vm.prank(lp);
        vm.expectRevert();
        gateway.redeemClaims(cU, 1000e6, lp);
        // Nobody but the PoolManager can enter the callback.
        vm.expectRevert(ClaimGateway.NotManager.selector);
        gateway.unlockCallback(abi.encode(false, lp, address(this), cU, uint256(1000e6)));
        // A mint without an ERC-20 allowance reverts; native currency and zero amounts are refused.
        vm.prank(address(0xBAD));
        vm.expectRevert();
        gateway.mintClaims(cU, 1, address(0xBAD));
        vm.expectRevert(ClaimGateway.NativeNotSupported.selector);
        gateway.mintClaims(Currency.wrap(address(0)), 1, lp);
        vm.expectRevert(ClaimGateway.ZeroAmount.selector);
        gateway.mintClaims(cU, 0, lp);
    }

    // ------------------------------------------------------------------ helpers
    function _expectBothRefuse(bytes memory reason) internal {
        (bool ok, bytes memory ret) = _call(_fairSellCall(0, 1e17));
        assertFalse(ok, "A traded without a reference");
        assertTrue(_contains(ret, bytes4(reason)), "A: wrong refusal");
        (ok, ret) = _call(_sellBCall(1000e6, type(uint256).max, block.timestamp));
        assertFalse(ok, "B traded without a reference");
        assertTrue(_contains(ret, bytes4(reason)), "B: wrong refusal");
    }

    function _expectFail(bytes memory data, bytes4 sel) internal {
        (bool ok, bytes memory ret) = _call(data);
        assertFalse(ok, "accepted");
        assertTrue(_contains(ret, sel), "wrong refusal");
    }

    function _contains(bytes memory data, bytes memory needle) internal pure returns (bool) {
        for (uint256 i; i + needle.length <= data.length; ++i) {
            bool m = true;
            for (uint256 j; j < needle.length; ++j) {
                if (data[i + j] != needle[j]) {
                    m = false;
                    break;
                }
            }
            if (m) return true;
        }
        return false;
    }

    function _legShardOf(address hook, uint256 k) internal view returns (address) {
        (uint8 st,,,,,) = S.commitmentOf(hook, k);
        return st == 2 ? address(S) : address(T);
    }

    function _v4ExactIn(PoolKey memory k, uint256 aIn, uint256 minOut, bytes memory hd)
        internal
        view
        returns (bytes memory)
    {
        bool zfo = Currency.unwrap(k.currency0) == address(tW);
        bytes memory actions =
            abi.encodePacked(uint8(Actions.SWAP_EXACT_IN_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL));
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(IV4Router.ExactInputSingleParams(k, zfo, uint128(aIn), uint128(minOut), 0, hd));
        params[1] = abi.encode(cW, aIn);
        params[2] = abi.encode(cU, minOut);
        return abi.encode(actions, params);
    }

    function _v4ExactOut(PoolKey memory k, uint256 out, uint256 maxIn, bytes memory hd)
        internal
        view
        returns (bytes memory)
    {
        bool zfo = Currency.unwrap(k.currency0) == address(tW);
        bytes memory actions =
            abi.encodePacked(uint8(Actions.SWAP_EXACT_OUT_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL));
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(IV4Router.ExactOutputSingleParams(k, zfo, uint128(out), uint128(maxIn), 0, hd));
        params[1] = abi.encode(cW, maxIn);
        params[2] = abi.encode(cU, out);
        return abi.encode(actions, params);
    }
}

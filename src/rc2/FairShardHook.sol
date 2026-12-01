// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {BaseTestHooks} from "@uniswap/v4-core/src/test/BaseTestHooks.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IRcShard} from "../rc/interfaces/IRcShard.sol";
import {IMarketRiskAdapter} from "../interfaces/IMarketRiskAdapter.sol";
import {FairRouter} from "./FairRouter.sol";

interface IShardRegistry2 {
    function isShard(address) external view returns (bool);
}

/// @title FairShardHook
/// @notice A Uniswap v4 custom-curve hook that sells the funded asset U (USDC) from Rule-X shards chosen by `FairRouter`,
///         and buys it back (recycles) quote by quote, at prices taken from a fixed market-risk adapter. Nobody can
///         set a price and no caller chooses a shard. Release-candidate code for local and fork testing; not audited
///         and not deployed.
/// @dev Modes (first word of hookData):
///      - 3, routed sell, exact input W. hookData must be exactly `abi.encode(uint256(3))`: no candidates, no legs.
///        Legs are taken from `FairRouter` in its order (minimum pass first); each funds min(remaining, the shard's
///        active capacity) by exact Rule X (`reserveUpTo`). At most `maxLegs` funded legs and `maxVisits` shard calls.
///        A quote not fully funded reverts `Fragmented`; EVM atomicity leaves every shard and the router unchanged.
///      - 1, recycle quote k, exact output W: `abi.encode(uint256(1), k, shards)`. Each named shard's leg of quote k
///        is bought back at the current price; the leg's funders are settled in the shard. Naming shards here selects
///        nothing: a quote's legs were fixed when it was sold, and a shard that holds no leg of k reverts. Each recycled
///        shard is then `poke`d, so a shard the router holds dormant re-enters selection once its weight recovers.
///      Pricing. `adapter.currentReference()` gives a mid M (raw currency1 per raw currency0, Q64.96) and a
///      multiplicative uncertainty u: every live source allows a price in [M / (1 + u), M (1 + u)]. The hook trades at
///      the edge of that range that is worse for the trader, widened by a fixed edge e:
///      - sell (pool pays U, receives W): U per W at its lowest, (U per W at M) / ((1 + u)(1 + e)), rounded down;
///      - recycle (pool pays W, receives U): U per W at its highest, (U per W at M) (1 + u)(1 + e), rounded up per leg.
///      A reading with u above `maxUncertaintyPips`, or any adapter revert (stale, missing or contradictory sources,
///      sequencer down), refuses the swap. The adapter is fixed at construction and has no owner.
///      Trust: shards are factory clones that check this hook's registration and acceptance themselves; the router
///      only orders them. A shard reverting `Paused` or `HookNotAccepted` is skipped; any other revert, including
///      out-of-gas, reverts the swap, so the gas limit cannot be used to skip a shard.
///      Not implemented: caller-named sells, reservations announced ahead of a swap (RC1 modes 0 and 2), fees.
contract FairShardHook is BaseTestHooks {
    struct Leg {
        address shard;
        uint256 q;
    }

    uint256 internal constant PIPS = 1_000_000;
    uint256 internal constant Q96 = 1 << 96;
    /// @notice Lifetime of a routed quote's commitments: after it, anyone may recover a filled leg in kind.
    uint256 public constant TTL = 600;

    IPoolManager public immutable manager;
    address public immutable registry;
    FairRouter public immutable router;
    IMarketRiskAdapter public immutable adapter;
    /// @notice Most funded legs per routed quote.
    uint256 public immutable maxLegs;
    /// @notice Most shard calls per routed quote (funded or not).
    uint256 public immutable maxVisits;
    /// @notice Largest adapter uncertainty accepted, pips.
    uint256 public immutable maxUncertaintyPips;
    /// @notice Fixed edge added on top of the uncertainty, pips.
    uint256 public immutable edgePips;
    Currency public immutable U;
    Currency public immutable W;
    uint256 public immutable idU;
    uint256 public immutable idW;
    /// @dev Whether U is the adapter's currency0 (then the mid is W per U), else its currency1 (the mid is U per W).
    bool internal immutable uIsC0;

    /// @notice Number of routed quotes so far; quote ids are 1, 2, ...
    uint256 public nonce;

    error NotManager();
    error WrongPool();
    error BadData();
    error BadAmount();
    error BadLegs();
    error NoLiquidity();
    error BadAdapter();
    error Uncertain(uint256 uncertaintyPips);
    /// @notice A routed quote could not be fully funded: `funded` of `q` raw USDC.
    error Fragmented(uint256 funded, uint256 q);

    /// @notice Routed quote k: q raw USDC sold for a raw W over `legs` legs after `visits` shard calls.
    event Routed(uint256 indexed k, uint256 q, uint256 a, uint256 legs, uint256 visits);
    /// @notice Quote k's named legs were bought back: `aOut` raw W for `bIn` raw USDC.
    event Recycled(uint256 indexed k, uint256 aOut, uint256 bIn);

    /// @param manager_ PoolManager.
    /// @param registry_ Shard factory (`isShard`).
    /// @param router_ The fair router.
    /// @param adapter_ Market-risk adapter pricing the (U, W) pair.
    /// @param maxLegs_ Most funded legs per routed quote, 1 to 16.
    /// @param maxVisits_ Most shard calls per routed quote, at least `maxLegs_`, at most the router's touch limit minus
    ///        its park limit.
    /// @param maxUncertaintyPips_ Largest uncertainty accepted, pips, below 1e6.
    /// @param edgePips_ Fixed edge, pips, below 1e6.
    /// @param u Funded asset (USDC).
    /// @param w Counter asset.
    constructor(
        IPoolManager manager_,
        address registry_,
        FairRouter router_,
        IMarketRiskAdapter adapter_,
        uint256 maxLegs_,
        uint256 maxVisits_,
        uint256 maxUncertaintyPips_,
        uint256 edgePips_,
        Currency u,
        Currency w
    ) {
        if (
            maxLegs_ == 0 || maxLegs_ > 16 || maxVisits_ < maxLegs_
                || maxVisits_ + router_.MAX_PARKS() > router_.MAX_TOUCH() || maxUncertaintyPips_ >= PIPS
                || edgePips_ >= PIPS
        ) revert BadLegs();
        (address c0, address c1,,) = adapter_.pair();
        address ua = Currency.unwrap(u);
        address wa = Currency.unwrap(w);
        if (!((c0 == ua && c1 == wa) || (c0 == wa && c1 == ua))) revert BadAdapter();
        manager = manager_;
        registry = registry_;
        router = router_;
        adapter = adapter_;
        maxLegs = maxLegs_;
        maxVisits = maxVisits_;
        maxUncertaintyPips = maxUncertaintyPips_;
        edgePips = edgePips_;
        U = u;
        W = w;
        idU = u.toId();
        idW = w.toId();
        uIsC0 = c0 == ua;
    }

    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        override
        returns (bytes4)
    {
        revert NoLiquidity();
    }

    function beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        external
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (msg.sender != address(manager)) revert NotManager();
        bool uIs0 = Currency.unwrap(key.currency0) == Currency.unwrap(U);
        if (
            address(key.hooks) != address(this)
                || Currency.unwrap(uIs0 ? key.currency1 : key.currency0) != Currency.unwrap(W)
                || Currency.unwrap(uIs0 ? key.currency0 : key.currency1) != Currency.unwrap(U)
        ) revert WrongPool();
        if (hookData.length < 32) revert BadData();
        uint256 mode = abi.decode(hookData[:32], (uint256));
        bool inputIsW = params.zeroForOne != uIs0;
        if (mode == 3) {
            if (hookData.length != 32) revert BadData();
            if (!inputIsW || params.amountSpecified >= 0) revert BadAmount();
            uint256 aIn = uint256(-params.amountSpecified);
            uint256 q = sellQuote(aIn);
            _routedSell(q, aIn);
            return (IHooks.beforeSwap.selector, toBeforeSwapDelta(int128(int256(aIn)), -int128(int256(q))), 0);
        } else if (mode == 1) {
            if (inputIsW || params.amountSpecified <= 0) revert BadAmount();
            (, uint256 k, address[] memory shards) = abi.decode(hookData, (uint256, uint256, address[]));
            (uint256 aOut, uint256 bIn) = _recycle(k, shards);
            if (aOut != uint256(params.amountSpecified)) revert BadAmount();
            return (IHooks.beforeSwap.selector, toBeforeSwapDelta(-int128(int256(aOut)), int128(int256(bIn))), 0);
        }
        revert BadData();
    }

    // ------------------------------------------------------------------ pricing
    /// @notice Raw USDC the pool pays for `aIn` raw W now.
    /// @dev U per W at the mid, divided by (1 + u)(1 + e), rounded down (twice; each rounding favours the funders).
    ///      FullMath keeps the products in 512 bits. Reverts like `currentReference`, or `Uncertain`.
    /// @param aIn Raw W the trader pays.
    /// @return q Raw USDC.
    function sellQuote(uint256 aIn) public view returns (uint256 q) {
        (uint256 m, uint256 f) = _reading();
        uint256 atMid = uIsC0 ? FullMath.mulDiv(aIn, Q96, m) : FullMath.mulDiv(aIn, m, Q96);
        q = FullMath.mulDiv(atMid, PIPS * PIPS, f);
    }

    /// @notice Raw USDC a buyer pays now for `aOut` raw W of one recycled leg.
    /// @dev U per W at the mid, times (1 + u)(1 + e), rounded up (each rounding favours the funders).
    /// @param aOut Raw W of the leg.
    /// @return back Raw USDC.
    function recycleQuote(uint256 aOut) public view returns (uint256 back) {
        (uint256 m, uint256 f) = _reading();
        uint256 atMid = uIsC0 ? FullMath.mulDivRoundingUp(aOut, Q96, m) : FullMath.mulDivRoundingUp(aOut, m, Q96);
        back = FullMath.mulDivRoundingUp(atMid, f, PIPS * PIPS);
    }

    /// @dev Mid (Q64.96, adapter orientation) and the widening factor (1e6 + u)(1e6 + e) in pips squared.
    function _reading() internal view returns (uint256 m, uint256 f) {
        IMarketRiskAdapter.Reading memory r = adapter.currentReference();
        if (r.uncertaintyPips > maxUncertaintyPips) revert Uncertain(r.uncertaintyPips);
        if (r.priceX96 == 0) revert BadAdapter();
        m = r.priceX96;
        f = (PIPS + r.uncertaintyPips) * (PIPS + edgePips);
    }

    // ------------------------------------------------------------------ routed sell
    /// @dev Phase 1 asks the router for shards in its order and reserves min(remaining, capacity) in each, until the
    ///      quote is funded or a limit is reached; the router records each leg from the shard's own commitment. Phase
    ///      2 splits the W input over the funded legs (largest remainder, ties to the lower shard address), mints it to
    ///      each shard and fills; the hook burns the USDC it received, which pays the trader.
    function _routedSell(uint256 q, uint256 aIn) internal {
        if (q == 0) revert BadAmount();
        uint256 k = ++nonce;
        uint256 deadline = block.timestamp + TTL;
        Leg[] memory legs = new Leg[](maxLegs);
        uint256 n;
        uint256 visits;
        uint256 rem = q;
        router.open(k, q);
        while (rem != 0 && n < maxLegs && visits < maxVisits) {
            address s = router.next();
            if (s == address(0)) break;
            ++visits;
            uint256 got = _reserveUpTo(s, k, rem, deadline);
            if (got != 0) {
                legs[n++] = Leg(s, got);
                rem -= got;
            }
        }
        router.close();
        if (rem != 0) revert Fragmented(q - rem, q);
        assembly ("memory-safe") {
            mstore(legs, n)
        }
        uint256[] memory a = _splitByLegs(legs, aIn, q);
        for (uint256 i; i < n; ++i) {
            manager.mint(legs[i].shard, idW, a[i]);
            IRcShard(legs[i].shard).fillReserved(k, a[i]);
        }
        manager.burn(address(this), idU, q);
        emit Routed(k, q, aIn, n, visits);
    }

    /// @dev Skips (returns 0) only for `Paused` and `HookNotAccepted`; every other failure is re-raised.
    function _reserveUpTo(address s, uint256 k, uint256 rem, uint256 deadline) internal returns (uint256) {
        try IRcShard(s).reserveUpTo(k, rem, deadline) returns (uint256 got) {
            return got;
        } catch (bytes memory reason) {
            bytes4 sel = reason.length >= 4 ? bytes4(reason) : bytes4(0);
            if (sel == IRcShard.Paused.selector || sel == IRcShard.HookNotAccepted.selector) return 0;
            assembly ("memory-safe") {
                revert(add(reason, 32), mload(reason))
            }
        }
    }

    // ------------------------------------------------------------------ recycle
    /// @dev Mode 1. Each named shard's leg of quote k is bought back at the recycle price, rounded up per leg (the
    ///      buyer pays at most one raw unit per leg more; the funders receive it). 1 to 16 distinct factory shards.
    function _recycle(uint256 k, address[] memory shards) internal returns (uint256 aOut, uint256 bIn) {
        uint256 n = shards.length;
        if (n == 0 || n > 16) revert BadLegs();
        for (uint256 i; i < n; ++i) {
            address s = shards[i];
            if (!IShardRegistry2(registry).isShard(s)) revert BadLegs();
            for (uint256 j; j < i; ++j) {
                if (shards[j] == s) revert BadLegs();
            }
            (,,, uint256 p1,,) = IRcShard(s).commitmentOf(address(this), k);
            uint256 back = recycleQuote(p1);
            manager.mint(s, idU, back);
            aOut += IRcShard(s).recycle(k, back);
            bIn += back;
        }
        manager.burn(address(this), idW, aOut);
        // Recycled capital is free again: re-activate any shard the router holds dormant (no-op otherwise).
        for (uint256 i; i < n; ++i) {
            router.poke(shards[i]);
        }
        emit Recycled(k, aOut, bIn);
    }

    /// @dev floor(x q_i / q) per leg, then the remaining units one each to the largest remainders, ties to the lower
    ///      shard address (independent of the order in which legs were found).
    function _splitByLegs(Leg[] memory legs, uint256 x, uint256 q) internal pure returns (uint256[] memory a) {
        uint256 n = legs.length;
        a = new uint256[](n);
        uint256[] memory rem = new uint256[](n);
        uint256 tot;
        for (uint256 i; i < n; ++i) {
            a[i] = FullMath.mulDiv(x, legs[i].q, q);
            rem[i] = mulmod(x, legs[i].q, q);
            tot += a[i];
        }
        for (uint256 s = x - tot; s > 0; --s) {
            uint256 best = type(uint256).max;
            for (uint256 i; i < n; ++i) {
                if (rem[i] == 0) continue;
                if (
                    best == type(uint256).max || rem[i] > rem[best]
                        || (rem[i] == rem[best] && legs[i].shard < legs[best].shard)
                ) best = i;
            }
            rem[best] = 0;
            ++a[best];
        }
    }
}

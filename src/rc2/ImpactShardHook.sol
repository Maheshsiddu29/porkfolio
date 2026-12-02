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

interface IShardRegistryB {
    function isShard(address) external view returns (bool);
}

/// @title ImpactShardHook
/// @notice A Uniswap v4 custom-curve hook that sells exact amounts of the funded asset U (USDC) from Rule-X shards
///         chosen by `FairRouter`, and buys quotes back, at a size-dependent spread around a fixed market-risk
///         adapter's reference. The trader states, inside the hook data, the most it will pay and a deadline; the hook
///         refuses a fill outside either. Nobody can set a price and no caller chooses a shard. Not audited and not
///         deployed.
/// @dev Modes (first word of hookData; values chosen so that call data written for another hook is refused here):
///      - 10, routed sell, exact output q of U, input W: `abi.encode(uint256(10), maxIn, deadline)`. The hook prices
///        q, refuses `Expired` after `deadline` (seconds, inclusive) and `Slippage` if the W it charges exceeds
///        `maxIn` (raw W), then asks `FairRouter` for shards in its order (minimum pass first) and reserves
///        min(remaining, the shard's active capacity) in each by exact Rule X (`reserveUpTo`). At most `maxLegs` funded
///        legs and `maxVisits` shard calls. A quote not fully funded reverts `Fragmented`; EVM atomicity leaves every
///        shard and the router unchanged.
///      - 11, recycle quote k, exact output W, input U: `abi.encode(uint256(11), k, shards, maxIn, deadline)`. Each
///        named shard's leg of this hook's quote k is bought back; `maxIn` (raw U) and `deadline` bound the buyer as in
///        a sell. Naming shards selects nothing: a quote's legs were fixed when it was sold, and a shard that holds no
///        filled leg of k reverts. Each recycled shard is then `poke`d in the router.
///      Pricing. `adapter.currentReference()` gives a mid M (raw currency1 per raw currency0, Q64.96) and a
///      multiplicative uncertainty u. The hook widens M by (1 + u) and by a size-dependent edge
///        e(q) = baseEdgePips + ceil(impactPips * q / impactSize)    (pips; q in raw U)
///      and refuses a quote whose e(q) exceeds `maxEdgePips` (`SizeLimit`). A sell charges W per U at the widened
///      high end; a recycle charges U per W at the widened high end, with e taken at the recycled legs' original
///      funded USDC. Every rounding favours the funders. A reading with u above `maxUncertaintyPips`, or any adapter
///      revert (stale, missing or contradictory sources, sequencer down), refuses the swap. The adapter is fixed at
///      construction and has no owner.
///      Strategy relative to `FairShardHook`: exact output instead of exact input, a spread that grows with size
///      instead of a flat edge, and trader limits enforced by the hook itself rather than only by the swap router.
///      Both hooks route through the same `FairRouter`, so they compete for the same shards' capacity under the same
///      fairness rule.
///      Trust: shards are factory clones that check this hook's registration and acceptance themselves; the router
///      only orders them. A shard reverting `Paused` or `HookNotAccepted` is skipped; any other revert, including
///      out-of-gas, reverts the swap, so the gas limit cannot be used to skip a shard. Commitments are keyed by
///      (this hook, k) in every shard and in the router, so quote ids cannot collide with another hook's.
///      Not implemented: exact-input sells, caller-named sells, reservations announced ahead of a swap, fees.
contract ImpactShardHook is BaseTestHooks {
    struct Leg {
        address shard;
        uint256 q;
    }

    uint256 internal constant PIPS = 1_000_000;
    uint256 internal constant Q96 = 1 << 96;
    /// @dev Shards keep raw amounts below 2^96; a larger q could never be funded.
    uint256 internal constant MAX_Q = (1 << 96) - 1;
    /// @notice hookData mode of a routed exact-output sell.
    uint256 public constant MODE_SELL = 10;
    /// @notice hookData mode of a recycle.
    uint256 public constant MODE_RECYCLE = 11;
    /// @notice Lifetime of a routed quote's commitments, seconds: after it, anyone may recover a filled leg in kind.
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
    /// @notice Edge at size zero, pips.
    uint256 public immutable baseEdgePips;
    /// @notice Edge added per `impactSize` of quoted USDC, pips.
    uint256 public immutable impactPips;
    /// @notice Quote size, raw U, at which the size-dependent part of the edge equals `impactPips`.
    uint256 public immutable impactSize;
    /// @notice Largest total edge accepted, pips; it caps the quote size.
    uint256 public immutable maxEdgePips;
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
    error BadConfig();
    error NoLiquidity();
    error BadAdapter();
    error Uncertain(uint256 uncertaintyPips);
    /// @notice The quote's edge, `edgePips`, exceeds `maxEdgePips`: the quote is too large for this hook.
    error SizeLimit(uint256 edgePips);
    /// @notice The block timestamp is past the trader's deadline.
    error Expired(uint256 deadline);
    /// @notice The input the hook charges, `amountIn`, exceeds the trader's `maxIn`.
    error Slippage(uint256 amountIn, uint256 maxIn);
    /// @notice A routed quote could not be fully funded: `funded` of `q` raw USDC.
    error Fragmented(uint256 funded, uint256 q);

    /// @notice Routed quote k: q raw USDC sold for `aIn` raw W over `legs` legs after `visits` shard calls, at edge
    ///         `edgePips`.
    event Sold(uint256 indexed k, uint256 q, uint256 aIn, uint256 legs, uint256 visits, uint256 edgePips);
    /// @notice Quote k's named legs were bought back: `aOut` raw W for `bIn` raw USDC, at edge `edgePips`.
    event Recycled(uint256 indexed k, uint256 aOut, uint256 bIn, uint256 edgePips);

    /// @param manager_ PoolManager.
    /// @param registry_ Shard factory (`isShard`).
    /// @param router_ The fair router.
    /// @param adapter_ Market-risk adapter pricing the (U, W) pair.
    /// @param limits [maxLegs (1 to 16), maxVisits (at least maxLegs, at most the router's touch limit minus its park
    ///        limit), maxUncertaintyPips (below 1e6)].
    /// @param edge [baseEdgePips, impactPips, impactSize (raw U, non-zero), maxEdgePips (at least baseEdgePips, below
    ///        1e6)].
    /// @param u Funded asset (USDC).
    /// @param w Counter asset.
    constructor(
        IPoolManager manager_,
        address registry_,
        FairRouter router_,
        IMarketRiskAdapter adapter_,
        uint256[3] memory limits,
        uint256[4] memory edge,
        Currency u,
        Currency w
    ) {
        if (
            limits[0] == 0 || limits[0] > 16 || limits[1] < limits[0]
                || limits[1] + router_.MAX_PARKS() > router_.MAX_TOUCH() || limits[2] >= PIPS || edge[2] == 0
                || edge[3] < edge[0] || edge[3] >= PIPS || edge[1] >= PIPS
        ) revert BadConfig();
        (address c0, address c1,,) = adapter_.pair();
        address ua = Currency.unwrap(u);
        address wa = Currency.unwrap(w);
        if (!((c0 == ua && c1 == wa) || (c0 == wa && c1 == ua))) revert BadAdapter();
        manager = manager_;
        registry = registry_;
        router = router_;
        adapter = adapter_;
        (maxLegs, maxVisits, maxUncertaintyPips) = (limits[0], limits[1], limits[2]);
        (baseEdgePips, impactPips, impactSize, maxEdgePips) = (edge[0], edge[1], edge[2], edge[3]);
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

    /// @notice Executes a sell (mode 10) or a recycle (mode 11); see the contract notes.
    /// @dev PoolManager only, for a pool of this hook and the (U, W) pair. The returned delta absorbs the whole swap
    ///      (the specified side is the exact output), so the pool's own curve never trades.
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
        // Exact output only: amountSpecified > 0 is the output amount.
        if (params.amountSpecified <= 0) revert BadAmount();
        uint256 out = uint256(params.amountSpecified);
        if (mode == MODE_SELL) {
            if (hookData.length != 96 || !inputIsW) revert BadData();
            (, uint256 maxIn, uint256 deadline) = abi.decode(hookData, (uint256, uint256, uint256));
            _checkDeadline(deadline);
            if (out > MAX_Q) revert BadAmount();
            uint256 aIn = _routedSell(out, maxIn);
            // out <= MAX_Q < 2^127 and aIn <= MAX_Q (checked in `_routedSell`): the casts are exact.
            // forge-lint: disable-next-line(unsafe-typecast)
            return (IHooks.beforeSwap.selector, toBeforeSwapDelta(-int128(int256(out)), int128(int256(aIn))), 0);
        } else if (mode == MODE_RECYCLE) {
            if (inputIsW) revert BadData();
            (, uint256 k, address[] memory shards, uint256 maxIn, uint256 deadline) =
                abi.decode(hookData, (uint256, uint256, address[], uint256, uint256));
            _checkDeadline(deadline);
            (uint256 aOut, uint256 bIn) = _recycle(k, shards, maxIn);
            if (aOut != out) revert BadAmount();
            // Every shard keeps amounts below 2^96 and refuses a larger `back`, so over at most 16 legs both sums are
            // below 2^100: the casts are exact.
            // forge-lint: disable-next-line(unsafe-typecast)
            return (IHooks.beforeSwap.selector, toBeforeSwapDelta(-int128(int256(aOut)), int128(int256(bIn))), 0);
        }
        revert BadData();
    }

    // ------------------------------------------------------------------ pricing
    /// @notice The edge of a quote of q raw USDC, pips, and whether this hook accepts it.
    /// @dev baseEdgePips + ceil(impactPips * q / impactSize), rounded up (against the trader). FullMath keeps the
    ///      product in 512 bits. Example: base 10, impact 40 per 10,000 USDC (1e10 raw), q = 2,500 USDC: 10 + 10 = 20.
    /// @param q Raw USDC.
    /// @return e Edge, pips.
    /// @return ok Whether e <= maxEdgePips.
    function edgeOf(uint256 q) public view returns (uint256 e, bool ok) {
        e = baseEdgePips + FullMath.mulDivRoundingUp(impactPips, q, impactSize);
        ok = e <= maxEdgePips;
    }

    /// @notice Raw W a trader pays now for exactly q raw USDC.
    /// @dev W per U at the mid, times (1 + u)(1 + e(q)), rounded up twice (each rounding favours the funders). Reverts
    ///      like `currentReference`, `Uncertain`, or `SizeLimit`.
    /// @param q Raw USDC out.
    /// @return aIn Raw W in.
    function sellQuote(uint256 q) public view returns (uint256 aIn) {
        (uint256 m, uint256 u) = _reading();
        uint256 atMid = uIsC0 ? FullMath.mulDivRoundingUp(q, m, Q96) : FullMath.mulDivRoundingUp(q, Q96, m);
        aIn = FullMath.mulDivRoundingUp(atMid, _factor(u, q), PIPS * PIPS);
    }

    /// @notice Raw USDC a buyer pays now for `aOut` raw W of one recycled leg, when the recycled legs' original funded
    ///         USDC totals `qRef`.
    /// @dev U per W at the mid, times (1 + u)(1 + e(qRef)), rounded up twice (each rounding favours the funders).
    /// @param aOut Raw W of the leg.
    /// @param qRef Raw USDC the recycled legs originally funded (sets the edge).
    /// @return back Raw USDC.
    function recycleQuote(uint256 aOut, uint256 qRef) public view returns (uint256 back) {
        (uint256 m, uint256 u) = _reading();
        back = _recycleAt(aOut, m, _factor(u, qRef));
    }

    /// @dev Mid (Q64.96, adapter orientation) and uncertainty (pips), or a revert.
    function _reading() internal view returns (uint256 m, uint256 u) {
        IMarketRiskAdapter.Reading memory r = adapter.currentReference();
        if (r.uncertaintyPips > maxUncertaintyPips) revert Uncertain(r.uncertaintyPips);
        if (r.priceX96 == 0) revert BadAdapter();
        (m, u) = (r.priceX96, r.uncertaintyPips);
    }

    /// @dev Widening factor (1e6 + u)(1e6 + e(q)), pips squared; reverts `SizeLimit` above `maxEdgePips`. Both terms
    ///      are below 2e6, so the product is below 4e12.
    function _factor(uint256 u, uint256 q) internal view returns (uint256) {
        (uint256 e, bool ok) = edgeOf(q);
        if (!ok) revert SizeLimit(e);
        return (PIPS + u) * (PIPS + e);
    }

    function _recycleAt(uint256 aOut, uint256 m, uint256 f) internal view returns (uint256) {
        uint256 atMid = uIsC0 ? FullMath.mulDivRoundingUp(aOut, Q96, m) : FullMath.mulDivRoundingUp(aOut, m, Q96);
        return FullMath.mulDivRoundingUp(atMid, f, PIPS * PIPS);
    }

    function _checkDeadline(uint256 deadline) internal view {
        if (block.timestamp > deadline) revert Expired(deadline);
    }

    // ------------------------------------------------------------------ routed sell
    /// @dev Prices q, enforces `maxIn`, then funds q over router-chosen shards: phase 1 reserves min(remaining,
    ///      capacity) per shard in the router's order (the router records each leg from the shard's own commitment);
    ///      phase 2 splits the W input over the funded legs (largest remainder, ties to the lower shard address),
    ///      mints it to each shard and fills; the hook burns the USDC claims it received, which pays the trader.
    function _routedSell(uint256 q, uint256 maxIn) internal returns (uint256 aIn) {
        if (q == 0) revert BadAmount();
        aIn = sellQuote(q);
        if (aIn > maxIn) revert Slippage(aIn, maxIn);
        if (aIn > MAX_Q) revert BadAmount();
        (uint256 e,) = edgeOf(q);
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
        uint256[] memory a = _split(legs, aIn, q);
        for (uint256 i; i < n; ++i) {
            manager.mint(legs[i].shard, idW, a[i]);
            IRcShard(legs[i].shard).fillReserved(k, a[i]);
        }
        manager.burn(address(this), idU, q);
        emit Sold(k, q, aIn, n, visits, e);
    }

    /// @dev Skips (returns 0) only for `Paused` and `HookNotAccepted`; every other failure is re-raised.
    function _reserveUpTo(address s, uint256 k, uint256 rem, uint256 deadline) internal returns (uint256) {
        try IRcShard(s).reserveUpTo(k, rem, deadline) returns (uint256 got) {
            return got;
        } catch (bytes memory reason) {
            // forge-lint: disable-next-line(unsafe-typecast) the first four bytes are the selector.
            bytes4 sel = reason.length >= 4 ? bytes4(reason) : bytes4(0);
            if (sel == IRcShard.Paused.selector || sel == IRcShard.HookNotAccepted.selector) return 0;
            assembly ("memory-safe") {
                revert(add(reason, 32), mload(reason))
            }
        }
    }

    // ------------------------------------------------------------------ recycle
    /// @dev Mode 11. Reads every named leg first (1 to 16 distinct factory shards), so the edge uses the legs' total
    ///      original USDC; then buys each leg back at the recycle price, rounded up per leg (the buyer pays at most two
    ///      raw units per leg more; the funders receive them), and enforces `maxIn` on the total.
    function _recycle(uint256 k, address[] memory shards, uint256 maxIn) internal returns (uint256 aOut, uint256 bIn) {
        uint256 n = shards.length;
        if (n == 0 || n > 16) revert BadLegs();
        uint256[] memory p1 = new uint256[](n);
        uint256 qRef;
        for (uint256 i; i < n; ++i) {
            address s = shards[i];
            if (!IShardRegistryB(registry).isShard(s)) revert BadLegs();
            for (uint256 j; j < i; ++j) {
                if (shards[j] == s) revert BadLegs();
            }
            uint256 q;
            (, q,, p1[i],,) = IRcShard(s).commitmentOf(address(this), k);
            qRef += q;
        }
        (uint256 m, uint256 u) = _reading();
        uint256 f = _factor(u, qRef);
        for (uint256 i; i < n; ++i) {
            uint256 back = _recycleAt(p1[i], m, f);
            manager.mint(shards[i], idU, back);
            aOut += IRcShard(shards[i]).recycle(k, back);
            bIn += back;
        }
        if (bIn > maxIn) revert Slippage(bIn, maxIn);
        manager.burn(address(this), idW, aOut);
        // Recycled capital is free again: re-activate any shard the router holds dormant (no-op otherwise).
        for (uint256 i; i < n; ++i) {
            router.poke(shards[i]);
        }
        (uint256 e,) = edgeOf(qRef);
        emit Recycled(k, aOut, bIn, e);
    }

    /// @dev floor(x q_i / q) per leg, then the remaining units one each to the largest remainders, ties to the lower
    ///      shard address (independent of the order in which legs were found). Sums to x exactly.
    function _split(Leg[] memory legs, uint256 x, uint256 q) internal pure returns (uint256[] memory a) {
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

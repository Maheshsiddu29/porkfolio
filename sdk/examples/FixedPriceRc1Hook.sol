// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {Rc1Capital} from "../../src/sdk/Rc1Capital.sol";
import {Rc1HookAdapter} from "../../src/sdk/Rc1HookAdapter.sol";

/// @title FixedPriceRc1Hook
/// @notice Independent local example trading against one RC1 shard also used by other registered hooks.
/// @dev The fixed price is for test tokens. Quotes belong to this contract and all traders can fill or recycle
///      through its curve. The shard holds custody and assigns proceeds. There is no price source or native LP book.
contract FixedPriceRc1Hook is Rc1HookAdapter {
    address public immutable shard;
    uint256 public immutable priceNumerator;
    uint256 public immutable priceDenominator;
    uint256 public nonce;

    error BadOrder();
    error PriceLimit();

    event Sold(uint256 indexed quoteId, uint256 fundedOut, uint256 counterIn);
    event Recycled(uint256 indexed quoteId, uint256 fundedIn, uint256 counterOut);

    /// @param reserve Verified manager, factory and currencies, with optional router.
    /// @param spacing V4 tick spacing in ticks.
    /// @param shard_ Factory-created shard address. Factory admin and curator must allow this hook to use it.
    /// @param numerator Raw funded units in one price lot.
    /// @param denominator Raw counter units in one price lot.
    constructor(
        Rc1Capital.Reserve memory reserve,
        int24 spacing,
        address shard_,
        uint256 numerator,
        uint256 denominator
    ) Rc1HookAdapter(reserve, spacing) {
        if (numerator == 0 || denominator == 0 || !reserve.factory.isShard(shard_)) {
            revert BadOrder();
        }
        shard = shard_;
        priceNumerator = numerator;
        priceDenominator = denominator;
    }

    /// @notice Previews active raw funded capital for this hook.
    /// @dev Reads current admission and capacity. The later swap can still revert.
    /// @return Raw funded units.
    function available() external view returns (uint256) {
        return Rc1Capital.available(factory, shard, address(this));
    }

    /// @dev Exact-input counter buys funded, rounding funded output down. Exact-output counter recycles one quote,
    ///      rounding required funded payment up. Both favor the reserve by less than one funded raw unit.
    ///      FullMath uses a 512-bit product. The input and both resulting delta magnitudes fit the shard's uint96.
    ///      Calldata is exactly (quote id, minimum funded out or maximum funded in, deadline in Unix seconds).
    function _execute(address, SwapParams calldata params, bytes calldata data)
        internal
        override
        returns (BeforeSwapDelta)
    {
        if (data.length != 96) revert BadOrder();
        (uint256 quoteId, uint256 limit, uint256 deadline) = abi.decode(data, (uint256, uint256, uint256));
        int256 a = params.amountSpecified;
        if (a == 0 || a < -int256(uint256(type(uint96).max)) || a > int256(uint256(type(uint96).max)) || limit == 0) {
            revert BadOrder();
        }

        bool inputIsCounter = params.zeroForOne == (counter < funded);
        if (inputIsCounter && a < 0 && quoteId == 0) {
            uint256 counterIn = uint256(-a);
            uint256 fundedOut = FullMath.mulDiv(counterIn, priceNumerator, priceDenominator);
            if (fundedOut < limit) revert PriceLimit();
            quoteId = ++nonce;
            _sell(Rc1Capital.Execution(shard, quoteId, fundedOut, counterIn, deadline));
            emit Sold(quoteId, fundedOut, counterIn);
            return toBeforeSwapDelta(int128(a * -1), -int128(int256(fundedOut)));
        }
        if (!inputIsCounter && a > 0 && quoteId != 0) {
            uint256 counterOut = uint256(a);
            uint256 fundedIn = FullMath.mulDivRoundingUp(counterOut, priceNumerator, priceDenominator);
            if (fundedIn > limit) revert PriceLimit();
            _recycle(Rc1Capital.Execution(shard, quoteId, fundedIn, counterOut, deadline));
            emit Recycled(quoteId, fundedIn, counterOut);
            return toBeforeSwapDelta(-int128(a), int128(int256(fundedIn)));
        }
        revert BadOrder();
    }

    /// @dev Forwards execution to RC1 under this hook's quote namespace.
    function _sell(Rc1Capital.Execution memory order) internal virtual {
        Rc1Capital.sell(_reserve(), order);
    }

    /// @dev Settles to the funders recorded by RC1.
    function _recycle(Rc1Capital.Execution memory order) internal virtual {
        Rc1Capital.recycle(_reserve(), order);
    }
}

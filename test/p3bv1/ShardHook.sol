// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {BaseTestHooks} from "@uniswap/v4-core/src/test/BaseTestHooks.sol";
import {RuleXShard} from "./RuleXShard.sol";

interface IShardRegistry {
    function isShard(address) external view returns (bool);
}

/// @title ShardHook
/// @notice A Uniswap v4 custom-curve hook that sells the funded asset U from caller-selected Rule-X shards at a fixed
///         test price. Test-only research prototype.
/// @dev The router or swapper names the shards in `hookData`; nothing is trusted from it except the choice:
///      - every shard must be a factory clone (`isShard`, O(1)) and is checked again by the shard itself (hook
///        registered and accepted, not paused);
///      - leg amounts must sum exactly to the quote; each leg is an independent exact Rule-X funding in its shard;
///      - any failing leg reverts the whole swap (EVM atomicity), so no partial state survives.
///      Modes (first word of hookData):
///      0 sell U for W, exact input W, funded and filled now: (0, Leg[])
///      1 recycle: buy back exactly the pools' W of quote k with U, exact output W: (1, k, shards)
///      2 fill a reservation of quote k, exact output U: (2, k, shards)
///      The price (U raw per W raw = num / den) is admin-set: there is no oracle in this study.
contract ShardHook is BaseTestHooks {
    struct Leg {
        address shard;
        uint256 q;
    }

    IPoolManager public immutable manager;
    address public immutable registry;
    Currency public immutable U;
    Currency public immutable W;
    uint256 public immutable idU;
    uint256 public immutable idW;
    uint256 public constant TTL = 600;
    uint256 public constant MAX_LEGS = 4;

    address public admin;
    uint256 public priceNum;
    uint256 public priceDen;
    uint256 public nonce;

    error NotManager();
    error WrongPool();
    error BadLegs();
    error BadAmount();
    error NotAdmin();
    error NoLiquidity();

    event Quote(uint256 indexed k, uint256 q, uint256 a, uint256 legs);

    constructor(IPoolManager manager_, address registry_, Currency u, Currency w, uint256 num, uint256 den) {
        manager = manager_;
        registry = registry_;
        U = u;
        W = w;
        idU = u.toId();
        idW = w.toId();
        admin = msg.sender;
        priceNum = num;
        priceDen = den;
    }

    function setPrice(uint256 num, uint256 den) external {
        if (msg.sender != admin) revert NotAdmin();
        priceNum = num;
        priceDen = den;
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
        uint256 mode = abi.decode(hookData[:32], (uint256));
        bool inputIsW = params.zeroForOne != uIs0;
        if (mode == 0) {
            if (!inputIsW || params.amountSpecified >= 0) revert BadAmount();
            (, Leg[] memory legs) = abi.decode(hookData, (uint256, Leg[]));
            uint256 aIn = uint256(-params.amountSpecified);
            uint256 q = aIn * priceNum / priceDen;
            _sell(legs, q, aIn);
            return (IHooks.beforeSwap.selector, toBeforeSwapDelta(int128(int256(aIn)), -int128(int256(q))), 0);
        } else if (mode == 1) {
            if (inputIsW || params.amountSpecified <= 0) revert BadAmount();
            (, uint256 k, address[] memory shards) = abi.decode(hookData, (uint256, uint256, address[]));
            (uint256 aOut, uint256 bIn) = _recycle(k, shards);
            if (aOut != uint256(params.amountSpecified)) revert BadAmount();
            return (IHooks.beforeSwap.selector, toBeforeSwapDelta(-int128(int256(aOut)), int128(int256(bIn))), 0);
        } else if (mode == 2) {
            if (!inputIsW || params.amountSpecified <= 0) revert BadAmount();
            (, uint256 k, address[] memory shards) = abi.decode(hookData, (uint256, uint256, address[]));
            (uint256 qOut, uint256 aIn) = _fillReserved(k, shards);
            if (qOut != uint256(params.amountSpecified)) revert BadAmount();
            return (IHooks.beforeSwap.selector, toBeforeSwapDelta(-int128(int256(qOut)), int128(int256(aIn))), 0);
        }
        revert BadAmount();
    }

    /// @notice Announces a quote by reserving USDC in the named shards until now + TTL. Admin only (a reservation
    ///         locks LP capacity, so an open reserve function would be a free griefing tool).
    function reserve(Leg[] calldata legs) external returns (uint256 k) {
        if (msg.sender != admin) revert NotAdmin();
        _checkLegs(legs);
        k = ++nonce;
        for (uint256 i; i < legs.length; ++i) {
            RuleXShard(legs[i].shard).reserve(k, legs[i].q, block.timestamp + TTL);
        }
    }

    /// @dev Mode 0. Counter asset split over legs by the funded USDC: floor(aIn q_i / q), the remaining units one each
    ///      to the largest remainders, ties to the lower shard address (independent of the caller's leg order).
    function _sell(Leg[] memory legs, uint256 q, uint256 aIn) internal {
        uint256 sum = _checkLegs(legs);
        if (q == 0 || sum != q) revert BadLegs();
        uint256[] memory a = _splitByLegs(legs, aIn, q);
        uint256 k = ++nonce;
        uint256 deadline = block.timestamp + TTL;
        for (uint256 i; i < legs.length; ++i) {
            manager.mint(legs[i].shard, idW, a[i]);
            RuleXShard(legs[i].shard).fundFill(k, legs[i].q, a[i], deadline);
        }
        manager.burn(address(this), idU, q);
        emit Quote(k, q, aIn, legs.length);
    }

    /// @dev Mode 1. Each named shard's leg of quote k is recycled at the current price, rounded up per leg (the buyer
    ///      pays at most one raw unit per leg more; the funders receive it).
    function _recycle(uint256 k, address[] memory shards) internal returns (uint256 aOut, uint256 bIn) {
        if (shards.length == 0 || shards.length > MAX_LEGS) revert BadLegs();
        for (uint256 i; i < shards.length; ++i) {
            address s = shards[i];
            if (!IShardRegistry(registry).isShard(s)) revert BadLegs();
            (,,, uint256 p1,,) = RuleXShard(s).commitmentOf(address(this), k);
            uint256 back = (p1 * priceNum + priceDen - 1) / priceDen;
            manager.mint(s, idU, back);
            aOut += RuleXShard(s).recycle(k, back);
            bIn += back;
        }
        manager.burn(address(this), idW, aOut);
    }

    /// @dev Mode 2. The buyer pays ceil(q den / num) of W, split over the legs like mode 0.
    function _fillReserved(uint256 k, address[] memory shards) internal returns (uint256 qOut, uint256 aIn) {
        if (shards.length == 0 || shards.length > MAX_LEGS) revert BadLegs();
        Leg[] memory legs = new Leg[](shards.length);
        for (uint256 i; i < shards.length; ++i) {
            if (!IShardRegistry(registry).isShard(shards[i])) revert BadLegs();
            (,, uint256 p0,,,) = RuleXShard(shards[i]).commitmentOf(address(this), k);
            legs[i] = Leg(shards[i], p0);
            qOut += p0;
        }
        _checkLegs(legs);
        aIn = (qOut * priceDen + priceNum - 1) / priceNum;
        uint256[] memory a = _splitByLegs(legs, aIn, qOut);
        for (uint256 i; i < legs.length; ++i) {
            manager.mint(legs[i].shard, idW, a[i]);
            RuleXShard(legs[i].shard).fillReserved(k, a[i]);
        }
        manager.burn(address(this), idU, qOut);
    }

    /// @dev 1 to 4 distinct registered shards with positive amounts; returns the sum.
    function _checkLegs(Leg[] memory legs) internal view returns (uint256 sum) {
        uint256 n = legs.length;
        if (n == 0 || n > MAX_LEGS) revert BadLegs();
        for (uint256 i; i < n; ++i) {
            if (legs[i].q == 0 || !IShardRegistry(registry).isShard(legs[i].shard)) revert BadLegs();
            for (uint256 j; j < i; ++j) {
                if (legs[j].shard == legs[i].shard) revert BadLegs();
            }
            sum += legs[i].q;
        }
    }

    function _splitByLegs(Leg[] memory legs, uint256 x, uint256 q) internal pure returns (uint256[] memory a) {
        uint256 n = legs.length;
        a = new uint256[](n);
        uint256[] memory rem = new uint256[](n);
        uint256 tot;
        for (uint256 i; i < n; ++i) {
            a[i] = x * legs[i].q / q;
            rem[i] = x * legs[i].q % q;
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

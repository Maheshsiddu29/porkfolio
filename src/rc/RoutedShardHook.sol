// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {BaseTestHooks} from "@uniswap/v4-core/src/test/BaseTestHooks.sol";
import {IRcShard} from "./interfaces/IRcShard.sol";
import {CapitalRouter} from "./CapitalRouter.sol";

interface IShardRegistry {
    function isShard(address) external view returns (bool);
}

/// @title RoutedShardHook
/// @notice A Uniswap v4 custom-curve hook that sells the funded asset U from Rule-X shards at a fixed test price, with
///         either caller-named legs or contract-drawn legs. Release-candidate code for local testing; not audited and
///         not deployed.
/// @dev Modes (first word of hookData):
///      0 sell U for W, exact input W, caller-named legs: (0, Leg[]). Each leg is funded for exactly its amount.
///      1 recycle quote k: (1, k, shards). Exact output W.
///      2 fill a reservation of quote k: (2, k, shards). Exact output U.
///      3 routed sell, exact input W: (3, candidates). `draws` legs are drawn by the router first, then the caller's
///        candidates are tried in order. Each attempt funds min(remaining, the shard's active capacity) by exact Rule X.
///        Funded legs <= 4; shard calls <= draws + candidates <= 8.
///      Trust: nothing in hookData is trusted beyond a choice of shards:
///      - every shard is a factory clone (`isShard`, O(1)) and checks the hook's registration and acceptance itself;
///      - a shard that reverts `Paused` or `HookNotAccepted` is skipped. Any other revert, including out-of-gas,
///        reverts the swap, so a caller cannot make a drawn shard fail by limiting gas;
///      - a quote not fully funded within 4 legs reverts `Fragmented`; EVM atomicity leaves every shard unchanged.
///      After any sell or recycle, every touched shard's router weight is re-synced (no-op for non-members).
///      The price (U raw per W raw = num / den) is admin-set: there is no oracle. A deployment would need a price
///      source; this hook is for local and fork testing only.
contract RoutedShardHook is BaseTestHooks {
    struct Leg {
        address shard;
        uint256 q;
    }

    IPoolManager public immutable manager;
    address public immutable registry;
    CapitalRouter public immutable router;
    /// @notice Router draws before caller candidates in mode 3 (0 to 4).
    uint256 public immutable draws;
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
    /// @notice A caller-named leg could not be funded in full: shard `shard` lacks capacity for `q` raw USDC.
    error LegInfeasible(address shard, uint256 q);
    /// @notice A routed quote could not be fully funded within 4 legs: `funded` of `q` raw USDC.
    error Fragmented(uint256 funded, uint256 q);

    event Quote(uint256 indexed k, uint256 q, uint256 a, uint256 legs);
    /// @notice Routed quote k: q USDC over `legs` legs, of which `drawnQ` came from router-drawn shards.
    event Routed(uint256 indexed k, uint256 q, uint256 legs, uint256 drawnQ);

    constructor(
        IPoolManager manager_,
        address registry_,
        CapitalRouter router_,
        uint256 draws_,
        Currency u,
        Currency w,
        uint256 num,
        uint256 den,
        address admin_
    ) {
        require(draws_ <= MAX_LEGS && admin_ != address(0));
        manager = manager_;
        registry = registry_;
        router = router_;
        draws = draws_;
        U = u;
        W = w;
        idU = u.toId();
        idW = w.toId();
        admin = admin_;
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
        if (mode == 0 || mode == 3) {
            if (!inputIsW || params.amountSpecified >= 0) revert BadAmount();
            uint256 aIn = uint256(-params.amountSpecified);
            uint256 q = aIn * priceNum / priceDen;
            if (mode == 0) {
                (, Leg[] memory legs) = abi.decode(hookData, (uint256, Leg[]));
                _sell(legs, q, aIn);
            } else {
                (, address[] memory cands) = abi.decode(hookData, (uint256, address[]));
                _routedSell(cands, q, aIn);
            }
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
            _reserveExact(legs[i].shard, k, legs[i].q, block.timestamp + TTL);
        }
    }

    /// @dev Mode 0 (caller-named legs). Counter asset split over legs by the funded USDC. Every leg shard is re-synced
    ///      in the router afterwards, so caller-named sells do not leave stale router weights.
    function _sell(Leg[] memory legs, uint256 q, uint256 aIn) internal {
        uint256 sum = _checkLegs(legs);
        if (q == 0 || sum != q) revert BadLegs();
        uint256[] memory a = _splitByLegs(legs, aIn, q);
        uint256 k = ++nonce;
        uint256 deadline = block.timestamp + TTL;
        for (uint256 i; i < legs.length; ++i) {
            _reserveExact(legs[i].shard, k, legs[i].q, deadline);
            manager.mint(legs[i].shard, idW, a[i]);
            IRcShard(legs[i].shard).fillReserved(k, a[i]);
        }
        manager.burn(address(this), idU, q);
        if (address(router) != address(0)) {
            for (uint256 i; i < legs.length; ++i) {
                router.sync(legs[i].shard);
            }
        }
        emit Quote(k, q, aIn, legs.length);
    }

    /// @dev Mode 3. Phase 1 reserves legs (draws, then candidates), each for min(remaining, capacity). Phase 2 splits the
    ///      counter asset over the funded legs (largest remainder, ties to the lower shard address), mints it to each
    ///      shard and fills. Phase 3 re-syncs every touched shard's router weight.
    function _routedSell(address[] memory cands, uint256 q, uint256 aIn) internal {
        if (q == 0 || cands.length > MAX_LEGS || address(router) == address(0)) revert BadLegs();
        uint256 k = ++nonce;
        uint256 deadline = block.timestamp + TTL;
        Leg[] memory legs = new Leg[](MAX_LEGS);
        address[] memory touched = new address[](draws + cands.length);
        uint256 n;
        uint256 nt;
        uint256 rem = q;
        uint256 drawnQ;
        for (uint256 d; d < draws && rem != 0 && n < MAX_LEGS; ++d) {
            address s = router.draw();
            if (s == address(0)) break;
            if (_has(touched, nt, s)) continue;
            touched[nt++] = s;
            uint256 got = _reserveUpTo(s, k, rem, deadline);
            if (got != 0) {
                legs[n++] = Leg(s, got);
                rem -= got;
                drawnQ += got;
            }
        }
        for (uint256 i; i < cands.length && rem != 0 && n < MAX_LEGS; ++i) {
            address s = cands[i];
            if (!IShardRegistry(registry).isShard(s)) revert BadLegs();
            if (_has(touched, nt, s)) continue;
            touched[nt++] = s;
            uint256 got = _reserveUpTo(s, k, rem, deadline);
            if (got != 0) {
                legs[n++] = Leg(s, got);
                rem -= got;
            }
        }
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
        for (uint256 i; i < nt; ++i) {
            router.sync(touched[i]);
        }
        emit Routed(k, q, n, drawnQ);
    }

    /// @dev Reserves exactly q in shard s: `reserveUpTo` funds min(q, capacity) by exact Rule X, so anything less than
    ///      q means the shard cannot fund the leg, and the whole swap reverts (`LegInfeasible`), leaving every
    ///      shard unchanged. When q <= capacity the parts equal those of an exact-q funding.
    function _reserveExact(address s, uint256 k, uint256 q, uint256 deadline) internal {
        if (IRcShard(s).reserveUpTo(k, q, deadline) != q) revert LegInfeasible(s, q);
    }

    /// @dev Skips (returns 0) only for the two refusals a shard may legitimately raise to a router: `Paused` and
    ///      `HookNotAccepted`. Every other failure is re-raised, so out-of-gas cannot be used to skip a drawn shard.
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

    function _has(address[] memory xs, uint256 n, address s) internal pure returns (bool) {
        for (uint256 i; i < n; ++i) {
            if (xs[i] == s) return true;
        }
        return false;
    }

    /// @dev Mode 1. Each named shard's leg of quote k is recycled at the current price, rounded up per leg (the buyer
    ///      pays at most one raw unit per leg more; the funders receive it).
    function _recycle(uint256 k, address[] memory shards) internal returns (uint256 aOut, uint256 bIn) {
        if (shards.length == 0 || shards.length > MAX_LEGS) revert BadLegs();
        for (uint256 i; i < shards.length; ++i) {
            address s = shards[i];
            if (!IShardRegistry(registry).isShard(s)) revert BadLegs();
            (,,, uint256 p1,,) = IRcShard(s).commitmentOf(address(this), k);
            uint256 back = (p1 * priceNum + priceDen - 1) / priceDen;
            manager.mint(s, idU, back);
            aOut += IRcShard(s).recycle(k, back);
            bIn += back;
        }
        manager.burn(address(this), idW, aOut);
        if (address(router) != address(0)) {
            for (uint256 i; i < shards.length; ++i) {
                router.sync(shards[i]);
            }
        }
    }

    /// @dev Mode 2. The buyer pays ceil(q den / num) of W, split over the legs like mode 0.
    function _fillReserved(uint256 k, address[] memory shards) internal returns (uint256 qOut, uint256 aIn) {
        if (shards.length == 0 || shards.length > MAX_LEGS) revert BadLegs();
        Leg[] memory legs = new Leg[](shards.length);
        for (uint256 i; i < shards.length; ++i) {
            if (!IShardRegistry(registry).isShard(shards[i])) revert BadLegs();
            (,, uint256 p0,,,) = IRcShard(shards[i]).commitmentOf(address(this), k);
            legs[i] = Leg(shards[i], p0);
            qOut += p0;
        }
        _checkLegs(legs);
        aIn = (qOut * priceDen + priceNum - 1) / priceNum;
        uint256[] memory a = _splitByLegs(legs, aIn, qOut);
        for (uint256 i; i < legs.length; ++i) {
            manager.mint(legs[i].shard, idW, a[i]);
            IRcShard(legs[i].shard).fillReserved(k, a[i]);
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

    /// @dev floor(x q_i / q) per leg, then the remaining units one each to the largest remainders, ties to the lower
    ///      shard address (independent of the order in which legs were found).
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

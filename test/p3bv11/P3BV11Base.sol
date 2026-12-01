// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Deployers} from "@uniswap/v4-core/test/utils/Deployers.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {ShardFactory11} from "./ShardFactory11.sol";
import {RuleXShard11} from "./RuleXShard11.sol";
import {RoutedShardHook} from "./RoutedShardHook.sol";
import {CapitalRouter, IRouterFactory} from "./CapitalRouter.sol";

/// @notice Shared setup for the P3B-V1.1 tests: a real PoolManager and its test routers, two ERC-20s (U: 6 decimals,
///         funded; W: 18 decimals, counter), `ShardFactory11`, a `CapitalRouter`, and helpers to register routed hooks,
///         create shards, admit LPs and swap through `PoolSwapTest` (the complete router -> PoolManager -> hook ->
///         router and shards path).
abstract contract P3BV11Base is Deployers {
    uint160 internal constant HOOK_FLAGS =
        Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG;
    uint256 internal constant PRICE_NUM = 3000e6; // U raw per 1e18 W raw: $3,000 per WETH
    uint256 internal constant PRICE_DEN = 1e18;
    /// @dev Architecture section 4: K = 2, M = 1,000 USD (value units 1e-24 USD), depth 12, W_min = 1,000 USDC.
    uint256 internal constant K_PEND = 2;
    uint256 internal constant MIN_VALUE = 1e27;
    uint256 internal constant DEPTH = 12;
    uint256 internal constant MIN_WEIGHT = 1000e6;

    MockERC20 internal tU;
    MockERC20 internal tW;
    Currency internal cU;
    Currency internal cW;
    uint256 internal idU;
    uint256 internal idW;
    bool internal uIs0;
    ShardFactory11 internal factory;
    CapitalRouter internal router;
    RoutedShardHook[] internal hookList;
    PoolKey[] internal keys;
    uint256 internal lpNonce;
    uint256 internal hookSalt;

    /// @dev Benchmarks and long simulations need far more than the default test gas limit; they run only with
    ///      P3BV11_BENCH=true and a raised FOUNDRY_GAS_LIMIT, and are reported as skipped otherwise.
    function _benchOnly() internal {
        if (!vm.envOr("P3BV11_BENCH", false)) vm.skip(true);
    }

    function _setUpNetwork() internal {
        _setUpNetwork(K_PEND, MIN_VALUE, DEPTH, MIN_WEIGHT);
    }

    function _setUpNetwork(uint256 pendCap, uint256 minValue, uint256 depth, uint256 minWeight) internal {
        deployFreshManagerAndRouters();
        tU = new MockERC20("U", "U", 6);
        tW = new MockERC20("W", "W", 18);
        cU = Currency.wrap(address(tU));
        cW = Currency.wrap(address(tW));
        idU = cU.toId();
        idW = cW.toId();
        uIs0 = address(tU) < address(tW);
        tU.mint(address(this), 2 ** 200);
        tW.mint(address(this), 2 ** 200);
        tU.approve(address(swapRouter), type(uint256).max);
        tW.approve(address(swapRouter), type(uint256).max);
        tU.approve(address(claimsRouter), type(uint256).max);
        tW.approve(address(claimsRouter), type(uint256).max);
        claimsRouter.deposit(cU, address(this), 2 ** 120);
        claimsRouter.deposit(cW, address(this), 2 ** 120);
        address impl;
        string memory art = vm.envOr("P3BV11_SHARD_ARTIFACT", string(""));
        if (bytes(art).length != 0) {
            // a separately compiled shard implementation (see the gas report): deployed first, with the factory's
            // address (the next CREATE address of this contract) as its immutable `factory`
            address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
            impl = vm.deployCode(art, abi.encode(manager, predicted, idU, idW, pendCap, minValue));
        }
        factory = new ShardFactory11(manager, idU, idW, pendCap, minValue, impl);
        router = new CapitalRouter(IRouterFactory(address(factory)), depth, minWeight);
        delete hookList;
        delete keys;
    }

    /// @dev Registers a hook with `draws` router draws per routed quote (0 to 4); `routed` false gives it no router (pure
    ///      caller-named routing, the P3B-V1 baseline).
    function _addHook(uint256 draws, bool routed) internal returns (RoutedShardHook h, PoolKey memory k) {
        address addr = address(uint160(HOOK_FLAGS) | (uint160(++hookSalt) << 120));
        deployCodeTo(
            "test/p3bv11/RoutedShardHook.sol:RoutedShardHook",
            abi.encode(
                manager,
                address(factory),
                routed ? router : CapitalRouter(address(0)),
                draws,
                cU,
                cW,
                PRICE_NUM,
                PRICE_DEN
            ),
            addr
        );
        h = RoutedShardHook(addr);
        factory.registerHook(addr);
        (Currency c0, Currency c1) = uIs0 ? (cU, cW) : (cW, cU);
        k = PoolKey(c0, c1, 0, 60, IHooks(addr));
        manager.initialize(k, SQRT_PRICE_1_1);
        hookList.push(h);
        keys.push(k);
    }

    function _shard(uint256 cap) internal returns (RuleXShard11) {
        return RuleXShard11(factory.createShard(cap, true, 0));
    }

    function _addLp(RuleXShard11 s, uint256 a0, uint256 a1) internal returns (address lp) {
        lp = address(uint160(0x10000000 + ++lpNonce));
        _deposit(s, lp, a0, a1);
    }

    function _fund(address lp, RuleXShard11 s, uint256 a0, uint256 a1) internal {
        if (a0 != 0) manager.transfer(lp, idU, a0);
        if (a1 != 0) manager.transfer(lp, idW, a1);
        vm.startPrank(lp);
        if (a0 != 0) manager.approve(address(s), idU, a0);
        if (a1 != 0) manager.approve(address(s), idW, a1);
        vm.stopPrank();
    }

    function _deposit(RuleXShard11 s, address lp, uint256 a0, uint256 a1) internal {
        _fund(lp, s, a0, a1);
        vm.prank(lp);
        s.deposit(a0, a1);
    }

    function _legs1(address s, uint256 q) internal pure returns (RoutedShardHook.Leg[] memory l) {
        l = new RoutedShardHook.Leg[](1);
        l[0] = RoutedShardHook.Leg(s, q);
    }

    function _swapParams(bool inputIsW, int256 amountSpecified) internal view returns (SwapParams memory p) {
        bool zeroForOne = inputIsW ? !uIs0 : uIs0;
        p = SwapParams(
            zeroForOne, amountSpecified, zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        );
    }

    function _swapCall(uint256 hookIdx, bool inputIsW, int256 amountSpecified, bytes memory data)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodeCall(
            PoolSwapTest.swap,
            (keys[hookIdx], _swapParams(inputIsW, amountSpecified), PoolSwapTest.TestSettings(false, false), data)
        );
    }

    /// @dev W amount whose price is q U; q must be a multiple of 3 raw units for q to be reproduced exactly.
    function _wFor(uint256 q) internal pure returns (uint256) {
        return q * PRICE_DEN / PRICE_NUM;
    }

    function _sellCall(uint256 hookIdx, RoutedShardHook.Leg[] memory legs, uint256 q)
        internal
        view
        returns (bytes memory)
    {
        return _swapCall(hookIdx, true, -int256(_wFor(q)), abi.encode(uint256(0), legs));
    }

    function _routedCall(uint256 hookIdx, address[] memory cands, uint256 q) internal view returns (bytes memory) {
        return _swapCall(hookIdx, true, -int256(_wFor(q)), abi.encode(uint256(3), cands));
    }

    function _recycleCall(uint256 hookIdx, uint256 k, address[] memory shards, uint256 aOut)
        internal
        view
        returns (bytes memory)
    {
        return _swapCall(hookIdx, false, int256(aOut), abi.encode(uint256(1), k, shards));
    }

    function _call(bytes memory data) internal returns (bool ok, bytes memory ret) {
        (ok, ret) = address(swapRouter).call(data);
    }

    function _mustCall(bytes memory data) internal {
        (bool ok, bytes memory ret) = address(swapRouter).call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _none() internal pure returns (address[] memory) {
        return new address[](0);
    }

    function _list1(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function _list2(address a, address b) internal pure returns (address[] memory l) {
        l = new address[](2);
        l[0] = a;
        l[1] = b;
    }

    /// @dev Physical claims of a shard must cover its accounted backing plus unclaimed leaver payments.
    function _assertBacked(RuleXShard11 s) internal view {
        (uint256[2] memory b,, uint256[2] memory owed,,) = s.totals();
        assertGe(manager.balanceOf(address(s), idU), b[0] + owed[0], "U unbacked");
        assertGe(manager.balanceOf(address(s), idW), b[1] + owed[1], "W unbacked");
    }

    function _snap(RuleXShard11 s) internal view returns (bytes32) {
        (uint256[2] memory b, uint256[2] memory p, uint256[2] memory o, uint256 open, uint256 n) = s.totals();
        return keccak256(
            abi.encode(
                b,
                p,
                o,
                open,
                n,
                s.capacityHint(),
                manager.balanceOf(address(s), idU),
                manager.balanceOf(address(s), idW)
            )
        );
    }
}

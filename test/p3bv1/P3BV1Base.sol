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
import {ShardFactory} from "./ShardFactory.sol";
import {RuleXShard} from "./RuleXShard.sol";
import {ShardHook} from "./ShardHook.sol";

/// @notice Shared setup for the P3B-V1 tests: a real PoolManager and its test routers, two ERC-20s (U: 6 decimals,
///         funded; W: 18 decimals, counter), the shard factory, and helpers to register hooks, create shards, admit
///         LPs and swap through `PoolSwapTest` (the complete router -> PoolManager -> hook -> shard path).
abstract contract P3BV1Base is Deployers {
    uint160 internal constant HOOK_FLAGS =
        Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG;
    uint256 internal constant PRICE_NUM = 3000e6; // U raw per 1e18 W raw: $3,000 per WETH
    uint256 internal constant PRICE_DEN = 1e18;

    MockERC20 internal tU;
    MockERC20 internal tW;
    Currency internal cU;
    Currency internal cW;
    uint256 internal idU;
    uint256 internal idW;
    bool internal uIs0;
    ShardFactory internal factory;
    ShardHook[] internal hookList;
    PoolKey[] internal keys;
    uint256 internal lpNonce;
    uint256 internal hookSalt;

    /// @dev The gas matrix and the capital study need far more than the default 2^30 test gas limit; they run only with
    ///      P3BV1_BENCH=true and a raised FOUNDRY_GAS_LIMIT, and are reported as skipped otherwise.
    function _benchOnly() internal {
        if (!vm.envOr("P3BV1_BENCH", false)) vm.skip(true);
    }

    function _setUpNetwork() internal {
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
        tU.approve(address(modifyLiquidityRouter), type(uint256).max);
        tW.approve(address(modifyLiquidityRouter), type(uint256).max);
        // a stock of ERC-6909 claims for this test contract, handed to LPs by plain transfers
        claimsRouter.deposit(cU, address(this), 2 ** 120);
        claimsRouter.deposit(cW, address(this), 2 ** 120);
        factory = new ShardFactory(manager, idU, idW);
        delete hookList;
        delete keys;
    }

    function _addHook() internal returns (ShardHook h, PoolKey memory k) {
        // a fresh address for every hook ever deployed in this test contract, so no storage carries over
        address addr = address(uint160(HOOK_FLAGS) | (uint160(++hookSalt) << 120));
        deployCodeTo(
            "test/p3bv1/ShardHook.sol:ShardHook",
            abi.encode(manager, address(factory), cU, cW, PRICE_NUM, PRICE_DEN),
            addr
        );
        h = ShardHook(addr);
        factory.registerHook(addr);
        (Currency c0, Currency c1) = uIs0 ? (cU, cW) : (cW, cU);
        k = PoolKey(c0, c1, 0, 60, IHooks(addr));
        manager.initialize(k, SQRT_PRICE_1_1);
        hookList.push(h);
        keys.push(k);
    }

    function _shard(uint256 cap) internal returns (RuleXShard) {
        return RuleXShard(factory.createShard(cap, true, 0));
    }

    /// @dev Admits a fresh LP address with the given deposit.
    function _addLp(RuleXShard s, uint256 a0, uint256 a1) internal returns (address lp) {
        lp = address(uint160(0x10000000 + ++lpNonce));
        _deposit(s, lp, a0, a1);
    }

    function _deposit(RuleXShard s, address lp, uint256 a0, uint256 a1) internal {
        if (a0 != 0) manager.transfer(lp, idU, a0);
        if (a1 != 0) manager.transfer(lp, idW, a1);
        vm.startPrank(lp);
        if (a0 != 0) manager.approve(address(s), idU, a0);
        if (a1 != 0) manager.approve(address(s), idW, a1);
        s.deposit(a0, a1);
        vm.stopPrank();
    }

    function _legs1(address s, uint256 q) internal pure returns (ShardHook.Leg[] memory l) {
        l = new ShardHook.Leg[](1);
        l[0] = ShardHook.Leg(s, q);
    }

    /// @dev W in -> U out, exact input aIn; returns q.
    function _sellData(ShardHook.Leg[] memory legs) internal pure returns (bytes memory) {
        return abi.encode(uint256(0), legs);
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

    function _sell(uint256 hookIdx, ShardHook.Leg[] memory legs, uint256 aIn) internal {
        (bool ok, bytes memory ret) = address(swapRouter).call(_swapCall(hookIdx, true, -int256(aIn), _sellData(legs)));
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    /// @dev Physical claims of a shard must cover its accounted backing plus unclaimed leaver payments.
    function _assertBacked(RuleXShard s) internal view {
        (uint256[2] memory b,, uint256[2] memory owed,,) = s.totals();
        assertGe(manager.balanceOf(address(s), idU), b[0] + owed[0], "U unbacked");
        assertGe(manager.balanceOf(address(s), idW), b[1] + owed[1], "W unbacked");
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Deployers} from "@uniswap/v4-core/test/utils/Deployers.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ShardFactory} from "../../src/rc/ShardFactory.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {RoutedShardHook} from "../../src/rc/RoutedShardHook.sol";
import {CapitalRouter, IRouterFactory} from "../../src/rc/CapitalRouter.sol";
import {MockLendingVault} from "./mocks/MockLendingVault.sol";

/// @notice Shared setup for the RC1 tests: a real PoolManager and its test routers, USDC-like U (6 decimals, funded)
///         and WETH-like W (18 decimals, counter; reference $3,000), the RC1 factory with shard and sleeve
///         implementations, a capital router, a mock ERC-4626 vault approved for lending, and helpers to register hooks,
///         create shards with sleeves, admit LPs, swap and reconcile.
abstract contract RcBase is Deployers {
    uint160 internal constant HOOK_FLAGS =
        Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG;
    uint256 internal constant PRICE_NUM = 3000e6; // U raw per 1e18 W raw: $3,000 per WETH
    uint256 internal constant PRICE_DEN = 1e18;
    uint256 internal constant K_PEND = 2;
    uint256 internal constant MIN_VALUE = 1e27; // 1,000 USD in value units (1e-24 USD)
    uint256 internal constant DEPTH = 12;
    uint256 internal constant MIN_WEIGHT = 1000e6;
    uint256 internal constant EXPOSURE_CAP = 10_000_000e6;

    MockERC20 internal tU;
    MockERC20 internal tW;
    Currency internal cU;
    Currency internal cW;
    uint256 internal idU;
    uint256 internal idW;
    bool internal uIs0;
    ShardFactory internal factory;
    CapitalRouter internal router;
    MockLendingVault internal vault;
    RoutedShardHook[] internal hookList;
    PoolKey[] internal keys;
    uint256 internal lpNonce;
    uint256 internal hookSalt;
    address internal controller = address(0xC0C0);

    function _setUpNetwork() internal {
        deployFreshManagerAndRouters();
        tU = new MockERC20("Test USDC", "tUSDC", 6);
        tW = new MockERC20("Test WETH", "tWETH", 18);
        _wire();
    }

    /// @dev Everything after the PoolManager and tokens exist (shared with the fork suite, which brings real ones).
    function _wire() internal {
        cU = Currency.wrap(address(tU));
        cW = Currency.wrap(address(tW));
        idU = cU.toId();
        idW = cW.toId();
        uIs0 = address(tU) < address(tW);
        _mintTokens(address(this), 2 ** 120, 2 ** 120);
        IERC20(address(tU)).approve(address(swapRouter), type(uint256).max);
        IERC20(address(tW)).approve(address(swapRouter), type(uint256).max);
        IERC20(address(tU)).approve(address(claimsRouter), type(uint256).max);
        IERC20(address(tW)).approve(address(claimsRouter), type(uint256).max);
        claimsRouter.deposit(cU, address(this), _seedClaims(true));
        claimsRouter.deposit(cW, address(this), _seedClaims(false));
        _deployFactory();
        router = new CapitalRouter(IRouterFactory(address(factory)), DEPTH, MIN_WEIGHT);
        vault = new MockLendingVault(IERC20(address(tU)), 6);
        factory.approveVault(IERC4626(address(vault)), EXPOSURE_CAP);
        delete hookList;
        delete keys;
    }

    /// @dev PoolManager claims this contract holds to fund LPs and hooks (U if `u`, else W).
    function _seedClaims(bool u) internal view virtual returns (uint256) {
        u;
        return 2 ** 100;
    }

    /// @dev Test tokens are minted; the fork suite overrides this with `deal`.
    function _mintTokens(address to, uint256 u, uint256 w) internal virtual {
        tU.mint(to, u);
        tW.mint(to, w);
    }

    /// @dev Shard and sleeve implementations first, with the factory's (next CREATE) address as their `factory`.
    function _deployFactory() internal {
        uint256 n = vm.getNonce(address(this));
        address predicted = vm.computeCreateAddress(address(this), n + 2);
        RuleXShard shardImpl = new RuleXShard(manager, predicted, idU, idW, K_PEND, MIN_VALUE);
        LendingSleeve sleeveImpl = new LendingSleeve(manager, predicted, cU);
        factory = new ShardFactory(manager, address(tU), address(shardImpl), address(sleeveImpl));
        require(address(factory) == predicted, "factory address");
    }

    function _addHook(uint256 draws) internal returns (RoutedShardHook h, PoolKey memory k) {
        address addr = address(uint160(HOOK_FLAGS) | (uint160(++hookSalt) << 120));
        deployCodeTo(
            "src/rc/RoutedShardHook.sol:RoutedShardHook",
            abi.encode(manager, address(factory), router, draws, cU, cW, PRICE_NUM, PRICE_DEN, address(this)),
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

    function _shard(uint256 cap) internal returns (RuleXShard) {
        return RuleXShard(factory.createShard(cap, true, 0));
    }

    function _lendingShard(uint256 cap, uint256 ppm) internal returns (RuleXShard s, LendingSleeve l) {
        (address a, address b) = factory.createShardWithLending(cap, true, 0, IERC4626(address(vault)), controller, ppm);
        return (RuleXShard(a), LendingSleeve(b));
    }

    function _newLp() internal returns (address) {
        return address(uint160(0x10000000 + ++lpNonce));
    }

    function _addLp(RuleXShard s, uint256 a0, uint256 a1) internal returns (address lp) {
        lp = _newLp();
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

    function _lend(LendingSleeve l, uint256 x) internal returns (uint256 sh) {
        vm.prank(controller);
        sh = l.lend(x, 1);
    }

    function _recall(LendingSleeve l, uint256 r) internal returns (uint256 red, uint256 a) {
        vm.prank(controller);
        (red, a) = l.recall(r, 0);
    }

    // ------------------------------------------------------------------ swaps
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

    function _legs1(address s, uint256 q) internal pure returns (RoutedShardHook.Leg[] memory l) {
        l = new RoutedShardHook.Leg[](1);
        l[0] = RoutedShardHook.Leg(s, q);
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

    function _list1(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function _list2(address a, address b) internal pure returns (address[] memory l) {
        l = new address[](2);
        l[0] = a;
        l[1] = b;
    }

    function _none() internal pure returns (address[] memory) {
        return new address[](0);
    }

    // ------------------------------------------------------------------ reconciliation
    /// @dev Physical shard claims cover accounted backing plus unclaimed leaver payments (L3).
    function _assertBacked(RuleXShard s) internal view {
        (uint256[2] memory b,, uint256[2] memory owed,,) = s.totals();
        assertGe(manager.balanceOf(address(s), idU), b[0] + owed[0], "U unbacked");
        assertGe(manager.balanceOf(address(s), idW), b[1] + owed[1], "W unbacked");
    }

    /// @dev L1, L2: physical shares >= accounted; accounted totals equal the per-holder sums; holders distinct and
    ///      non-zero; no USDC at rest except donations (`extraAssets`).
    function _assertSleeve(LendingSleeve l, uint256 extraAssets) internal view {
        (uint256 S, uint256 phys, uint256 P,,,, uint256 n) = l.totals();
        assertGe(phys, S, "L1 shares unbacked");
        address[] memory h = l.holderList();
        assertEq(h.length, n);
        uint256 sumS;
        uint256 sumP;
        for (uint256 i; i < h.length; ++i) {
            uint256 sh = l.sharesOf(h[i]);
            assertGt(sh, 0, "L2 zero-share holder");
            sumS += sh;
            sumP += l.principalOf(h[i]);
            for (uint256 j; j < i; ++j) {
                assertTrue(h[j] != h[i], "L2 duplicate holder");
            }
        }
        assertEq(sumS, S, "L2 shares");
        assertEq(sumP, P, "L2 principal");
        assertEq(IERC20(address(tU)).balanceOf(address(l)), extraAssets, "USDC at rest");
    }

    /// @dev State fingerprint of a shard and its sleeve, for "nothing changed" checks after a revert.
    function _snap(RuleXShard s, LendingSleeve l) internal view returns (bytes32) {
        (uint256[2] memory b, uint256[2] memory p, uint256[2] memory o, uint256 open, uint256 n) = s.totals();
        bytes memory sl;
        if (address(l) != address(0)) {
            (uint256 S, uint256 phys, uint256 P,,,,) = l.totals();
            address[] memory h = l.holderList();
            sl = abi.encode(S, phys, P, h);
            for (uint256 i; i < h.length; ++i) {
                sl = abi.encode(sl, l.sharesOf(h[i]), l.principalOf(h[i]), l.realizedOf(h[i]));
            }
        }
        return keccak256(
            abi.encode(
                b,
                p,
                o,
                open,
                n,
                s.capacityHint(),
                manager.balanceOf(address(s), idU),
                manager.balanceOf(address(s), idW),
                sl
            )
        );
    }

    function _free0(RuleXShard s, address lp) internal view returns (uint256 f) {
        (f,,,,,) = s.lpState(lp);
    }
}

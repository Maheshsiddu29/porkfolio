// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolClaimsTest} from "@uniswap/v4-core/src/test/PoolClaimsTest.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ShardFactory} from "../../src/rc/ShardFactory.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {RoutedShardHook} from "../../src/rc/RoutedShardHook.sol";
import {CapitalRouter, IRouterFactory} from "../../src/rc/CapitalRouter.sol";
import {MockLendingVault} from "../../test/rc/mocks/MockLendingVault.sol";

/// @notice Staged Porkfolio RC1 walkthrough for a local anvil chain (optionally forked from Unichain mainnet, chain 130,
///         using the canonical PoolManager there). Every stage is real transactions signed by anvil's public development
///         keys; nothing here holds value and nothing may be sent to a public network. `script/rc/demo.sh` runs the
///         stages in order, advances the anvil clock between them and records state and receipts after each one.
/// @dev Environment of the recording, stated in every output:
///      - TEST USDC (6 decimals) and TEST WETH (18 decimals) are mintable test tokens, not Circle USDC or WETH.
///      - The lending vault is `MockLendingVault`, an OpenZeppelin ERC-4626 test vault. Its "yield" is a deterministic
///        mint of TEST USDC into the vault (stage `accrue`), a labelled simulation, not a market rate.
///      - The hook price is admin-set (no oracle). The stage `reprice` moves it from 3,000 to 3,100 TEST USDC per
///        TEST WETH so that the buy-back produces a trading result; the move is a scripted input, not market data.
contract DemoRC1 is Script {
    using stdJson for string;
    using PoolIdLibrary for PoolKey;

    /// @dev Run directory (`DEMO_OUT`, set by script/rc/demo.sh; never a committed recording).
    string internal constant DEFAULT_OUT = "cache/demo/run";
    string internal constant MNEMONIC = "test test test test test test test test test test test junk";
    uint160 internal constant HOOK_FLAGS =
        Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG;
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    uint160 internal constant SQRT_PRICE_1_1 = 79_228_162_514_264_337_593_543_950_336;

    uint256 internal constant A_USDC = 50_000e6;
    uint256 internal constant B_USDC = 30_000e6;
    uint256 internal constant C_USDC = 20_000e6;
    uint256 internal constant QUOTE_A = 12_000e6; // hook A: 4 TEST WETH at 3,000
    uint256 internal constant QUOTE_B = 9000e6; // hook B: 3 TEST WETH at 3,000
    /// @dev The sleeve may lend at most 50% of uncommitted USDC: with 21,000 committed, (100,000 - 21,000) / 2 = 39,500.
    uint256 internal constant LEND = 39_500e6;
    /// @dev Simulated vault income: 1% of the lent amount, minted into the vault.
    uint256 internal constant SIM_YIELD = 395e6;

    function _key(uint256 i) internal pure returns (uint256) {
        return vm.deriveKey(MNEMONIC, uint32(i));
    }

    function _addr(uint256 i) internal pure returns (address) {
        return vm.addr(_key(i));
    }

    // roles: 0 admin (factory admin, shard curator, hook admin), 1-3 LPs A-C, 4 sleeve controller, 5 seller, 6 buyer
    function _admin() internal pure returns (uint256) {
        return _key(0);
    }

    // ------------------------------------------------------------------ stage 1: deploy
    IPoolManager internal manager;
    MockERC20 internal tU;
    MockERC20 internal tW;
    PoolSwapTest internal swapRouter;
    PoolClaimsTest internal claimsRouter;
    ShardFactory internal factory;
    CapitalRouter internal router;
    MockLendingVault internal vault;
    RoutedShardHook internal hA;
    RoutedShardHook internal hB;
    PoolKey internal kA;
    PoolKey internal kB;
    address internal shardAddr;
    address internal sleeveAddr;
    bool internal pmDeployedHere;

    function deploy() external {
        vm.startBroadcast(_admin());
        _deployCore();
        _deployLending();
        _deployHooks();
        _mintParticipants();
        vm.stopBroadcast();
        _writeAddresses();
    }

    function _deployCore() internal {
        address pm = vm.envOr("POOL_MANAGER", address(0));
        pmDeployedHere = pm == address(0);
        if (pmDeployedHere) {
            manager = new PoolManager(_addr(0));
        } else {
            require(pm.code.length > 0, "POOL_MANAGER has no code");
            manager = IPoolManager(pm);
        }
        tU = new MockERC20("TEST USDC", "tUSDC", 6);
        tW = new MockERC20("TEST WETH", "tWETH", 18);
        swapRouter = new PoolSwapTest(manager);
        claimsRouter = new PoolClaimsTest(manager);
    }

    function _deployLending() internal {
        Currency cU = Currency.wrap(address(tU));
        Currency cW = Currency.wrap(address(tW));
        address predicted = vm.computeCreateAddress(_addr(0), vm.getNonce(_addr(0)) + 2);
        RuleXShard shardImpl = new RuleXShard(manager, predicted, cU.toId(), cW.toId(), 2, 1e27);
        LendingSleeve sleeveImpl = new LendingSleeve(manager, predicted, cU);
        factory = new ShardFactory(manager, address(tU), address(shardImpl), address(sleeveImpl));
        require(address(factory) == predicted, "factory address");
        router = new CapitalRouter(IRouterFactory(address(factory)), 12, 1000e6);
        vault = new MockLendingVault(IERC20(address(tU)), 6);
        factory.approveVault(IERC4626(address(vault)), 1_000_000e6);
        (shardAddr, sleeveAddr) =
            factory.createShardWithLending(16, true, 0, IERC4626(address(vault)), _addr(4), 500_000);
    }

    function _deployHooks() internal {
        Currency cU = Currency.wrap(address(tU));
        Currency cW = Currency.wrap(address(tW));
        hA = _deployHook(manager, factory, router, cU, cW, 1);
        hB = _deployHook(manager, factory, router, cU, cW, 2);
        factory.registerHook(address(hA));
        factory.registerHook(address(hB));
        kA = _poolKey(cU, cW, hA);
        kB = _poolKey(cU, cW, hB);
        manager.initialize(kA, SQRT_PRICE_1_1);
        manager.initialize(kB, SQRT_PRICE_1_1);
    }

    function _mintParticipants() internal {
        tU.mint(_addr(1), A_USDC);
        tU.mint(_addr(2), B_USDC);
        tU.mint(_addr(3), C_USDC);
        tW.mint(_addr(5), 10e18);
        tU.mint(_addr(6), 30_000e6);
    }

    function _writeAddresses() internal {
        string memory j = "addr";
        j.serialize("poolManager", address(manager));
        j.serialize("poolManagerDeployedHere", pmDeployedHere);
        j.serialize("usdc", address(tU));
        j.serialize("weth", address(tW));
        j.serialize("swapRouter", address(swapRouter));
        j.serialize("claimsRouter", address(claimsRouter));
        j.serialize("factory", address(factory));
        j.serialize("router", address(router));
        j.serialize("vault", address(vault));
        j.serialize("hookA", address(hA));
        j.serialize("hookB", address(hB));
        j.serialize("poolIdA", PoolId.unwrap(kA.toId()));
        j.serialize("poolIdB", PoolId.unwrap(kB.toId()));
        j.serialize("shard", shardAddr);
        j.serialize("sleeve", sleeveAddr);
        j.serialize("admin", _addr(0));
        j.serialize("lpA", _addr(1));
        j.serialize("lpB", _addr(2));
        j.serialize("lpC", _addr(3));
        j.serialize("controller", _addr(4));
        j.serialize("seller", _addr(5));
        string memory out = j.serialize("buyer", _addr(6));
        vm.writeJson(out, _out());
    }

    // ------------------------------------------------------------------ stage 2: LP deposits
    function deposits() external {
        _depositAs(1, A_USDC);
        _depositAs(2, B_USDC);
        _depositAs(3, C_USDC);
        vm.startBroadcast(_admin());
        CapitalRouter(_a("router")).join(_a("shard"));
        vm.stopBroadcast();
    }

    // ------------------------------------------------------------------ stage 3: two hooks draw from the reserve
    function trades() external {
        vm.startBroadcast(_key(5));
        IERC20(_a("weth")).approve(_a("swapRouter"), type(uint256).max);
        _routedSell(_a("hookA"), QUOTE_A);
        _routedSell(_a("hookB"), QUOTE_B);
        vm.stopBroadcast();
    }

    // ------------------------------------------------------------------ stage 4: lend idle USDC
    function lend() external {
        LendingSleeve sleeve = LendingSleeve(_a("sleeve"));
        uint256 minShares = MockLendingVault(_a("vault")).previewDeposit(LEND);
        vm.startBroadcast(_key(4));
        sleeve.lend(LEND, minShares);
        CapitalRouter(_a("router")).sync(_a("shard"));
        vm.stopBroadcast();
    }

    // ------------------------------------------------------------------ stage 5: simulated vault income
    function accrue() external {
        vm.startBroadcast(_admin());
        MockLendingVault(_a("vault")).accrue(SIM_YIELD);
        vm.stopBroadcast();
    }

    // ------------------------------------------------------------------ stage 6: scripted price input
    function reprice() external {
        vm.startBroadcast(_admin());
        RoutedShardHook(_a("hookA")).setPrice(3100e6, 1e18);
        RoutedShardHook(_a("hookB")).setPrice(3100e6, 1e18);
        vm.stopBroadcast();
    }

    // ------------------------------------------------------------------ stage 7: buy-backs settle both quotes to their funders
    function settle() external {
        vm.startBroadcast(_key(6));
        IERC20(_a("usdc")).approve(_a("swapRouter"), type(uint256).max);
        _recycle(_a("hookA"), 1);
        _recycle(_a("hookB"), 1);
        vm.stopBroadcast();
    }

    // ------------------------------------------------------------------ stage 8: recall lent USDC
    function recall() external {
        vm.startBroadcast(_key(4));
        LendingSleeve(_a("sleeve")).recall(type(uint256).max, 0);
        CapitalRouter(_a("router")).sync(_a("shard"));
        vm.stopBroadcast();
    }

    // ------------------------------------------------------------------ stage 9: LP C exits in full
    function exitC() external {
        vm.startBroadcast(_key(3));
        RuleXShard(_a("shard")).redeem(1_000_000);
        CapitalRouter(_a("router")).sync(_a("shard")); // anyone may re-sync the router weight after an exit
        vm.stopBroadcast();
    }

    // ------------------------------------------------------------------ verification (dry-run calls, no transactions)
    /// @notice Read-only checks against the current anvil state: a competing quote above the remaining capacity is
    ///         refused, and (on a state copy) a recall from an illiquid vault is refused. Run without --broadcast.
    function verifyRefusals() external {
        string memory j = "verify";
        RuleXShard shard = RuleXShard(_a("shard"));
        uint256 cap = shard.fundable();
        uint256 q = (cap / 3e6 + 1) * 3e6; // just above the remaining capacity, a multiple of 3 raw
        vm.startPrank(_addr(5));
        IERC20(_a("weth")).approve(_a("swapRouter"), type(uint256).max);
        bytes memory call = _sellCall(_a("hookB"), q);
        (bool ok, bytes memory ret) = _a("swapRouter").call(call);
        vm.stopPrank();
        j.serialize("competingQuoteUsdc", q);
        j.serialize("remainingCapacityUsdc", cap);
        j.serialize("competingQuoteAccepted", ok);
        j.serialize("competingQuoteRevertData", ret);

        LendingSleeve sleeve = LendingSleeve(_a("sleeve"));
        if (sleeve.totalShares() != 0) {
            vm.prank(_addr(0));
            MockLendingVault(_a("vault")).setLiquidity(0); // state copy only: this script is not broadcast
            vm.prank(_addr(4));
            (bool ok2, bytes memory ret2) =
                address(sleeve).call(abi.encodeCall(LendingSleeve.recall, (type(uint256).max, 0)));
            j.serialize("illiquidRecallAccepted", ok2);
            j.serialize("illiquidRecallRevertData", ret2);
        }
        string memory out = j.serialize("block", block.number);
        vm.writeJson(out, string.concat(_dir(), "/verify_", vm.envOr("VERIFY_TAG", string("x")), ".json"));
    }

    // ------------------------------------------------------------------ helpers
    function _dir() internal view returns (string memory) {
        return vm.envOr("DEMO_OUT", string(DEFAULT_OUT));
    }

    function _out() internal view returns (string memory) {
        return string.concat(_dir(), "/addresses.json");
    }

    function _a(string memory k) internal view returns (address) {
        return vm.readFile(_out()).readAddress(string.concat(".", k));
    }

    function _depositAs(uint256 who, uint256 amt) internal {
        address lp = _addr(who);
        address shard = _a("shard");
        IPoolManager pm = IPoolManager(_a("poolManager"));
        Currency cU = Currency.wrap(_a("usdc"));
        vm.startBroadcast(_key(who));
        IERC20(_a("usdc")).approve(_a("claimsRouter"), amt);
        PoolClaimsTest(_a("claimsRouter")).deposit(cU, lp, amt);
        pm.approve(shard, cU.toId(), amt);
        RuleXShard(shard).deposit(amt, 0);
        vm.stopBroadcast();
    }

    function _poolKey(Currency cU, Currency cW, RoutedShardHook h) internal pure returns (PoolKey memory) {
        (Currency c0, Currency c1) = Currency.unwrap(cU) < Currency.unwrap(cW) ? (cU, cW) : (cW, cU);
        return PoolKey(c0, c1, 0, 60, IHooks(address(h)));
    }

    function _keyOf(address hook) internal view returns (PoolKey memory) {
        return _poolKey(Currency.wrap(_a("usdc")), Currency.wrap(_a("weth")), RoutedShardHook(hook));
    }

    function _sellCall(address hook, uint256 q) internal view returns (bytes memory) {
        bool uIs0 = _a("usdc") < _a("weth");
        bool zeroForOne = !uIs0; // input is W
        SwapParams memory p = SwapParams(
            zeroForOne,
            -int256(q * 1e18 / 3000e6),
            zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        );
        return abi.encodeCall(
            PoolSwapTest.swap,
            (_keyOf(hook), p, PoolSwapTest.TestSettings(false, false), abi.encode(uint256(3), new address[](0)))
        );
    }

    function _routedSell(address hook, uint256 q) internal {
        (bool ok, bytes memory ret) = _a("swapRouter").call(_sellCall(hook, q));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _recycle(address hook, uint256 k) internal {
        address shard = _a("shard");
        (,,, uint256 p1,,) = RuleXShard(shard).commitmentOf(hook, k);
        bool uIs0 = _a("usdc") < _a("weth");
        bool zeroForOne = uIs0; // input is U, output exactly p1 of W
        SwapParams memory p =
            SwapParams(zeroForOne, int256(p1), zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1);
        address[] memory shards = new address[](1);
        shards[0] = shard;
        PoolSwapTest(_a("swapRouter"))
            .swap(_keyOf(hook), p, PoolSwapTest.TestSettings(false, false), abi.encode(uint256(1), k, shards));
    }

    /// @dev CREATE2 through the deterministic deployer, with a salt mined so that the address carries exactly the hook
    ///      permission bits (the low 14 bits of a v4 hook address are its flags).
    function _deployHook(
        IPoolManager manager_,
        ShardFactory factory_,
        CapitalRouter router_,
        Currency cU,
        Currency cW,
        uint256 start
    ) internal returns (RoutedShardHook h) {
        bytes memory args = abi.encode(manager_, address(factory_), router_, uint256(1), cU, cW, 3000e6, 1e18, _addr(0));
        bytes32 initHash = keccak256(abi.encodePacked(type(RoutedShardHook).creationCode, args));
        uint160 mask = uint160((1 << 14) - 1); // v4 hook permission bits
        for (uint256 salt = start << 128; salt < (start << 128) + 400_000; ++salt) {
            address a = vm.computeCreate2Address(bytes32(salt), initHash, CREATE2_DEPLOYER);
            if (uint160(a) & mask == HOOK_FLAGS && a.code.length == 0) {
                h = new RoutedShardHook{salt: bytes32(salt)}(
                    manager_, address(factory_), router_, 1, cU, cW, 3000e6, 1e18, _addr(0)
                );
                require(address(h) == a, "hook address");
                return h;
            }
        }
        revert("no hook salt");
    }
}

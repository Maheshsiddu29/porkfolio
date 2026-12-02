// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {CommonBase} from "forge-std/Base.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {HookMiner} from "@uniswap/v4-periphery/test/shared/HookMiner.sol";
import {IAggregatorV3} from "../../src/interfaces/IAggregatorV3.sol";
import {IMarketRiskAdapter} from "../../src/interfaces/IMarketRiskAdapter.sol";

/// @dev The views of the deployed contracts that deployment and verification read. Declared here, not imported, so
///      that this file never compiles the shard (the shard's 200-run profile would otherwise apply to this file and
///      to every contract it creates with `new`). Every contract is created from its production artifact instead.
interface ILiveFactory {
    function manager() external view returns (address);
    function asset() external view returns (address);
    function implementation() external view returns (address);
    function sleeveImplementation() external view returns (address);
    function admin() external view returns (address);
    function hookIdOf(address) external view returns (uint8);
    function isShard(address) external view returns (bool);
    function registerHook(address) external returns (uint8);
    function createShard(uint256 lpCap, bool acceptAll, uint256 mask) external returns (address);
}

interface ILiveShardImpl {
    function factory() external view returns (address);
    function manager() external view returns (address);
    function id0() external view returns (uint256);
    function id1() external view returns (uint256);
    function minValue() external view returns (uint256);
}

interface ILiveShard {
    function curator() external view returns (address);
    function acceptAll() external view returns (bool);
    function paused() external view returns (bool);
    function capacityOf() external view returns (uint256 cap, uint256 used);
}

interface ILiveRouter {
    function factory() external view returns (address);
    function depth() external view returns (uint256);
    function minWeight() external view returns (uint256);
}

interface ILiveAdapter {
    function pair() external view returns (address, address, uint8, uint8);
    function minSources() external view returns (uint256);
    function sequencerFeed() external view returns (address);
    function sequencerGrace() external view returns (uint256);
    function configVersion() external view returns (bytes32);
}

interface ILiveHook {
    function manager() external view returns (address);
    function registry() external view returns (address);
    function router() external view returns (address);
    function adapter() external view returns (address);
}

interface ILiveGateway {
    function manager() external view returns (address);
}

interface ILiveToken {
    function symbol() external view returns (string memory);
    function totalSupply() external view returns (uint256);
    function initialSupply() external view returns (uint256);
}

/// @title Live01System
/// @notice Deployment, verification and manifest writing for the two-hook Rule-X system, shared by the deployment
///         scripts (script/live01/) and the fork tests (test/live01/fork/), so that the tests exercise exactly the
///         deployment code a broadcast would run.
/// @dev Every contract is created from its production artifact in out/ (`vm.getCode`), never with `new`, so the
///      deployed runtime is the build that was measured and tested (the shard at 200 optimizer runs, everything else
///      at the default setting). The two hooks are created through the canonical CREATE2 deployer with mined salts,
///      so their addresses carry exactly the permission bits the hooks implement. Nothing here holds or moves tokens.
abstract contract Live01System is CommonBase {
    using StateLibrary for IPoolManager;

    /// @notice Hook permissions of both hooks: beforeSwap with a returned delta (custom curve) and beforeAddLiquidity
    ///         (which refuses liquidity). Every other bit must be clear.
    uint160 internal constant HOOK_FLAGS =
        Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG;
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    uint160 internal constant SQRT_PRICE_1_1 = 79_228_162_514_264_337_593_543_950_336;

    string internal constant A_SHARD = "out/RuleXShard.sol/RuleXShard.json";
    string internal constant A_SLEEVE = "out/LendingSleeve.sol/LendingSleeve.json";
    string internal constant A_FACTORY = "out/ShardFactory.sol/ShardFactory.json";
    string internal constant A_ROUTER = "out/FairRouter.sol/FairRouter.json";
    string internal constant A_ADAPTER = "out/PriceRiskAdapter.sol/PriceRiskAdapter.json";
    string internal constant A_HOOK_A = "out/FairShardHook.sol/FairShardHook.json";
    string internal constant A_HOOK_B = "out/ImpactShardHook.sol/ImpactShardHook.json";
    string internal constant A_GATEWAY = "out/ClaimGateway.sol/ClaimGateway.json";
    string internal constant A_MANAGER = "out/PoolManager.sol/PoolManager.default.json";
    string internal constant A_TOKEN = "out/PorkfolioDemoToken.sol/PorkfolioDemoToken.json";

    /// @notice One price-feed leg: the feed and its error bounds (see `PriceRiskAdapter.Source`).
    struct Feed {
        address feed;
        uint256 deviationPips; // published deviation threshold plus 1 bp latency margin
        uint256 maxAge; // published heartbeat plus 30 minutes
    }

    /// @notice A verified public network. Every address here was read from the network at the recorded pin
    ///         (docs/live01/NETWORK_ORACLE_VERIFICATION.md).
    struct Net {
        string name;
        uint256 chainId;
        address manager;
        address usdc; // the funded asset U: 6-decimal USD token, priced by the USDC/USD legs (either address order)
        address weth; // the counter asset W: 18-decimal ETH-like token, priced by the ETH/USD legs
        address universalRouter;
        address permit2;
        Feed s0u; // source 0 (Chainlink), USDC/USD
        Feed s0w; // source 0, ETH/USD
        Feed s1u; // source 1 (RedStone), USDC/USD
        Feed s1w; // source 1, ETH/USD
        address sequencer; // L2 uptime feed or address(0)
        uint256 sequencerGrace;
        bool l2; // whether the chain is an L2 (a missing sequencer feed is then a policy deviation)
        bool demo; // assets are the Porkfolio demo tokens deployed with the system (usdc/weth zero until then)
    }

    /// @notice The two fixed-supply demo assets (PorkfolioDemoToken): names, tickers, decimals and supplies.
    struct DemoSpec {
        string usdName;
        string usdSymbol;
        uint256 usdSupply; // raw units, 6 decimals
        string ethName;
        string ethSymbol;
        uint256 ethSupply; // raw units, 18 decimals
    }

    /// @notice Protocol parameters. The RC2 values are the defaults; changing any is an owner decision.
    struct Params {
        uint256 pendCap; // pending tranches per LP
        uint256 minValue; // minimum deposit, value units (1e27 = 1,000 USD at the ledger's reference price)
        uint256 routerDepth;
        uint256 minWeight; // smallest routable capacity, raw USDC
        uint256 lpCap; // LP slots of the demo shard
        uint256 maxLegs;
        uint256 maxVisits;
        uint256 maxUncertaintyPips;
        uint256 edgeA; // hook A flat edge, pips
        uint256[4] edgeB; // hook B [base, impact, impactSize (raw USDC), max], pips
    }

    /// @notice Addresses of one deployment.
    struct Deployed {
        address shardImpl;
        address sleeveImpl;
        address factory;
        address router;
        address adapter;
        address hookA;
        address hookB;
        address gateway;
        address shard;
        bytes32 saltA;
        bytes32 saltB;
    }

    /// @dev One immutable reference of a solc artifact.
    struct ImmutableRef {
        uint256 length;
        uint256 start;
    }

    error WrongChain(uint256 expected, uint256 actual);
    error WrongCode(string what);
    error Mismatch(string what);

    // ------------------------------------------------------------------ verified networks
    /// @notice Unichain Sepolia (1301), read at block 69,343,252. Chainlink and RedStone both list these feeds for
    ///         this chain; no provider lists a sequencer uptime feed for it (see the verification report).
    function unichainSepolia() internal pure returns (Net memory n) {
        n.name = "unichain-sepolia";
        n.chainId = 1301;
        n.manager = 0x00B036B58a818B1BC34d502D3fE730Db729e62AC;
        n.usdc = 0x31d0220469e10c4E71834a79b1f276d740d3768F;
        n.weth = 0x4200000000000000000000000000000000000006;
        n.universalRouter = 0xDf38F24fE153761634Be942F9d859f3DBA857E95; // v2.1.2, Uniswap deployments.json
        n.permit2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
        n.s0u = Feed(0x25DdD2fEd0d51fe79d292Da47dd9f10AbdB4b3EC, 3100, 88_200);
        n.s0w = Feed(0xd9c93081210dFc33326B2af4C2c11848095E6a9a, 5100, 88_200);
        n.s1u = Feed(0xAB7f623fb2F6fea6601D4350FA0E2290663C28Fc, 5100, 23_400);
        n.s1w = Feed(0x67F6838e58859d612E4ddF04dA396d6DABB66Dc4, 5100, 23_400);
        n.sequencer = address(0);
        n.sequencerGrace = 0;
        n.l2 = true;
    }

    /// @notice Ethereum Sepolia (11155111), read at block 12,255,388. An L1: there is no sequencer to monitor.
    ///         Chainlink publishes 1% thresholds here; RedStone 0.1%.
    function ethereumSepolia() internal pure returns (Net memory n) {
        n.name = "ethereum-sepolia";
        n.chainId = 11_155_111;
        n.manager = 0xE03A1074c86CFeDd5C142C4F04F1a1536e203543;
        n.usdc = 0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238;
        n.weth = 0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14;
        n.universalRouter = 0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3; // v2.1.2, Uniswap deployments.json
        n.permit2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
        n.s0u = Feed(0xA2F78ab2355fe2f984D808B5CeE7FD0A93D5270E, 10_100, 88_200);
        n.s0w = Feed(0x694AA1769357215DE4FAC081bf1f309aDC325306, 10_100, 5400);
        n.s1u = Feed(0xAd1A270a3F7FF685B90445d9da3EE7Eb22F8A1Ec, 1100, 23_400);
        n.s1w = Feed(0xefe76D1C11F267d8735D240f53317F238D8C77c9, 1100, 23_400);
        n.sequencer = address(0);
        n.sequencerGrace = 0;
        n.l2 = false;
    }

    /// @notice RC2 parameters (the values the RC2 release and GAS-01 measured), with hook B's edge schedule.
    function rc2Params() internal pure returns (Params memory p) {
        p.pendCap = 2;
        p.minValue = 1e27;
        p.routerDepth = 12;
        p.minWeight = 1000e6;
        p.lpCap = 32;
        p.maxLegs = 8;
        p.maxVisits = 12;
        p.maxUncertaintyPips = 20_000;
        p.edgeA = 0;
        p.edgeB = [uint256(10), 40, 10_000e6, 200];
    }

    /// @notice The demo variant of a network: same PoolManager, routers and feeds; the assets are deployed demo tokens
    ///         priced by the network's USDC/USD (pUSD) and ETH/USD (pETH) legs.
    function demoOf(Net memory n) internal pure returns (Net memory d) {
        d = n;
        d.name = string.concat(n.name, "-demo");
        d.usdc = address(0);
        d.weth = address(0);
        d.demo = true;
    }

    /// @notice pUSD (6 decimals, 10,000,000) and pETH (18 decimals, 4,000).
    function demoSpec() internal pure returns (DemoSpec memory s) {
        s.usdName = "Porkfolio Demo USD (test, non-redeemable)";
        s.usdSymbol = "pUSD";
        s.usdSupply = 10_000_000e6;
        s.ethName = "Porkfolio Demo ETH (test, non-redeemable)";
        s.ethSymbol = "pETH";
        s.ethSupply = 4000e18;
    }

    /// @notice Deploys the two demo tokens from their artifact, the whole supply of each to `treasury`, and returns the
    ///         network with them as its assets.
    function _deployDemoTokens(Net memory n, DemoSpec memory s, address treasury) internal returns (Net memory) {
        n.usdc = _create(A_TOKEN, abi.encode(s.usdName, s.usdSymbol, uint8(6), s.usdSupply, treasury));
        n.weth = _create(A_TOKEN, abi.encode(s.ethName, s.ethSymbol, uint8(18), s.ethSupply, treasury));
        return n;
    }

    /// @notice Checks deployed demo tokens: runtime equal to the artifact (immutables masked), decimals, symbols, the
    ///         fixed supply equal to the spec and to `initialSupply`.
    function _verifyDemoTokens(Net memory n, DemoSpec memory s) internal view {
        _sameMaskedCode(n.usdc, A_TOKEN);
        _sameMaskedCode(n.weth, A_TOKEN);
        _checkDemoToken(n.usdc, s.usdSymbol, 6, s.usdSupply);
        _checkDemoToken(n.weth, s.ethSymbol, 18, s.ethSupply);
    }

    function _checkDemoToken(address t, string memory symbol, uint8 dec, uint256 supply) internal view {
        if (_decimals(t) != dec) revert Mismatch("demo decimals");
        if (keccak256(bytes(ILiveToken(t).symbol())) != keccak256(bytes(symbol))) revert Mismatch("demo symbol");
        if (ILiveToken(t).totalSupply() != supply || ILiveToken(t).initialSupply() != supply) {
            revert Mismatch("demo supply");
        }
    }

    /// @dev The pair in PoolKey order: currency0 < currency1, with each one's decimals and its two USD legs.
    function _sorted(Net memory n)
        internal
        pure
        returns (
            address c0,
            address c1,
            uint8 d0,
            uint8 d1,
            Feed memory a0,
            Feed memory a1,
            Feed memory b0,
            Feed memory b1
        )
    {
        if (n.usdc < n.weth) return (n.usdc, n.weth, 6, 18, n.s0u, n.s0w, n.s1u, n.s1w);
        return (n.weth, n.usdc, 18, 6, n.s0w, n.s0u, n.s1w, n.s1u);
    }

    // ------------------------------------------------------------------ preflight (read-only)
    /// @notice Checks the network before anything is deployed: chain id, PoolManager runtime equal to the pinned
    ///         build (immutable masked), token decimals, every feed's decimals and freshness, Permit2, the
    ///         UniversalRouter's PoolManager and the CREATE2 deployer.
    function _preflight(Net memory n) internal view {
        if (block.chainid != n.chainId) revert WrongChain(n.chainId, block.chainid);
        if (_maskedManagerHash(n.manager) != _artifactManagerHash()) revert WrongCode("PoolManager");
        // Demo assets do not exist yet; they are checked after deployment (`_verifyDemoTokens`).
        if (!n.demo) {
            if (_decimals(n.usdc) != 6) revert Mismatch("USDC decimals");
            if (_decimals(n.weth) != 18) revert Mismatch("WETH decimals");
        }
        if (CREATE2_DEPLOYER.code.length == 0) revert WrongCode("CREATE2 deployer");
        if (n.permit2.code.length == 0) revert WrongCode("Permit2");
        (bool ok, bytes memory r) = n.universalRouter.staticcall(abi.encodeWithSignature("poolManager()"));
        if (!ok || abi.decode(r, (address)) != n.manager) revert WrongCode("UniversalRouter");
        _checkFeed(n.s0u);
        _checkFeed(n.s0w);
        _checkFeed(n.s1u);
        _checkFeed(n.s1w);
    }

    function _checkFeed(Feed memory f) internal view {
        if (f.feed.code.length == 0) revert WrongCode("feed");
        (, int256 a,, uint256 t,) = IAggregatorV3(f.feed).latestRoundData();
        if (a <= 0 || t > block.timestamp || block.timestamp - t > f.maxAge) revert Mismatch("feed stale or unusable");
    }

    function _decimals(address t) internal view returns (uint8) {
        (bool ok, bytes memory r) = t.staticcall(abi.encodeWithSignature("decimals()"));
        if (!ok) revert WrongCode("token");
        return abi.decode(r, (uint8));
    }

    /// @dev keccak of the deployed PoolManager runtime with its immutable (`NoDelegateCall.original`, its own address)
    ///      zeroed at every reference recorded in the pinned artifact.
    function _maskedManagerHash(address m) internal view returns (bytes32) {
        return keccak256(_mask(m.code, A_MANAGER));
    }

    /// @dev keccak of the pinned build's runtime, read from its artifact, masked the same way (solc leaves the
    ///      immutable's positions zero in the artifact; masking them again changes nothing).
    function _artifactManagerHash() internal view returns (bytes32) {
        return keccak256(_mask(vm.parseJsonBytes(vm.readFile(A_MANAGER), ".deployedBytecode.object"), A_MANAGER));
    }

    /// @dev `code` with every immutable reference recorded in `artifact` zeroed.
    function _mask(bytes memory code, string memory artifact) internal view returns (bytes memory) {
        string memory j = vm.readFile(artifact);
        string[] memory keys = vm.parseJsonKeys(j, ".deployedBytecode.immutableReferences");
        for (uint256 i; i < keys.length; ++i) {
            string memory base = string.concat(".deployedBytecode.immutableReferences.", keys[i]);
            // Each reference is {length, start}; parseJson decodes object keys in alphabetical order.
            ImmutableRef[] memory refs = abi.decode(vm.parseJson(j, base), (ImmutableRef[]));
            for (uint256 r; r < refs.length; ++r) {
                for (uint256 b; b < refs[r].length; ++b) {
                    if (refs[r].start + b < code.length) code[refs[r].start + b] = 0;
                }
            }
        }
        return code;
    }

    // ------------------------------------------------------------------ deployment
    /// @notice Deploys the system from production artifacts. `deployer` is the account that sends every
    ///         transaction (the broadcaster in a script, the test contract in a fork test); it becomes the factory
    ///         admin and the demo shard's curator.
    /// @dev Order: shard and sleeve implementations (with the factory's predicted address), factory (checked against
    ///      the prediction), router, adapter (constructor validates feeds and decimals), gateway, hook A and hook B
    ///      through the CREATE2 deployer with mined salts, hook registration (A = id 1, B = id 2), the two pools'
    ///      initialization, and one shard accepting every registered hook.
    function _deploy(Net memory n, Params memory p, address deployer) internal returns (Deployed memory d) {
        (Currency cu, Currency cw) = (Currency.wrap(n.usdc), Currency.wrap(n.weth));
        uint256 nonce = vm.getNonce(deployer);
        address predicted = vm.computeCreateAddress(deployer, nonce + 2);
        d.shardImpl = _create(A_SHARD, abi.encode(n.manager, predicted, cu.toId(), cw.toId(), p.pendCap, p.minValue));
        d.sleeveImpl = _create(A_SLEEVE, abi.encode(n.manager, predicted, cu));
        d.factory = _create(A_FACTORY, abi.encode(n.manager, n.usdc, d.shardImpl, d.sleeveImpl));
        if (d.factory != predicted) revert Mismatch("factory address");
        d.router = _create(A_ROUTER, abi.encode(d.factory, p.routerDepth, p.minWeight));
        d.adapter = _create(A_ADAPTER, _adapterArgs(n));
        d.gateway = _create(A_GATEWAY, abi.encode(n.manager));
        bytes memory argsA = _hookAArgs(n, p, d);
        bytes memory argsB = _hookBArgs(n, p, d);
        (d.hookA, d.saltA) = _create2Hook(A_HOOK_A, argsA);
        (d.hookB, d.saltB) = _create2Hook(A_HOOK_B, argsB);
        ILiveFactory(d.factory).registerHook(d.hookA);
        ILiveFactory(d.factory).registerHook(d.hookB);
        IPoolManager(n.manager).initialize(_key(n, d.hookA), SQRT_PRICE_1_1);
        IPoolManager(n.manager).initialize(_key(n, d.hookB), SQRT_PRICE_1_1);
        d.shard = ILiveFactory(d.factory).createShard(p.lpCap, true, 0);
    }

    /// @dev Source = (leg0 = currency0/USD, leg1 = currency1/USD, dev0, dev1, age0, age1, fresh tier off), for both
    ///      sources, then the pair in PoolKey order with its decimals. The legs follow the address order of the assets.
    function _adapterArgs(Net memory n) internal pure returns (bytes memory) {
        (address c0, address c1, uint8 d0, uint8 d1, Feed memory a0, Feed memory a1, Feed memory b0, Feed memory b1) =
            _sorted(n);
        return abi.encode(_source(a0, a1), _source(b0, b1), c0, c1, d0, d1, n.sequencer, n.sequencerGrace, uint256(2));
    }

    /// @dev Field-for-field mirror of `PriceRiskAdapter.Source` (all static, so it ABI-encodes inline exactly like it).
    struct SourceArgs {
        address leg0;
        address leg1;
        uint256 deviation0;
        uint256 deviation1;
        uint256 maxAge0;
        uint256 maxAge1;
        uint256 freshMaxAge;
        uint256 freshDeviation0;
        uint256 freshDeviation1;
    }

    function _source(Feed memory l0, Feed memory l1) internal pure returns (SourceArgs memory) {
        return SourceArgs(l0.feed, l1.feed, l0.deviationPips, l1.deviationPips, l0.maxAge, l1.maxAge, 0, 0, 0);
    }

    function _hookAArgs(Net memory n, Params memory p, Deployed memory d) internal pure returns (bytes memory) {
        return abi.encode(
            n.manager,
            d.factory,
            d.router,
            d.adapter,
            p.maxLegs,
            p.maxVisits,
            p.maxUncertaintyPips,
            p.edgeA,
            Currency.wrap(n.usdc),
            Currency.wrap(n.weth)
        );
    }

    function _hookBArgs(Net memory n, Params memory p, Deployed memory d) internal pure returns (bytes memory) {
        uint256[3] memory limits = [p.maxLegs, p.maxVisits, p.maxUncertaintyPips];
        return abi.encode(
            n.manager, d.factory, d.router, d.adapter, limits, p.edgeB, Currency.wrap(n.usdc), Currency.wrap(n.weth)
        );
    }

    function _key(Net memory n, address hook) internal pure returns (PoolKey memory) {
        (address c0, address c1,,,,,,) = _sorted(n);
        return PoolKey(Currency.wrap(c0), Currency.wrap(c1), 0, 60, IHooks(hook));
    }

    function _create(string memory artifact, bytes memory args) internal returns (address a) {
        bytes memory init = abi.encodePacked(vm.getCode(artifact), args);
        assembly ("memory-safe") {
            a := create(0, add(init, 0x20), mload(init))
        }
        if (a == address(0)) revert WrongCode(artifact);
    }

    /// @dev Mines a salt whose CREATE2 address (canonical deployer) carries exactly `HOOK_FLAGS` in its low 14 bits
    ///      and has no code, then deploys through the deployer. Deterministic for given bytecode and arguments.
    function _create2Hook(string memory artifact, bytes memory args) internal returns (address hook, bytes32 salt) {
        bytes memory code = vm.getCode(artifact);
        (hook, salt) = HookMiner.find(CREATE2_DEPLOYER, HOOK_FLAGS, code, args);
        (bool ok, bytes memory ret) = CREATE2_DEPLOYER.call(abi.encodePacked(salt, code, args));
        if (!ok || ret.length != 20 || address(bytes20(ret)) != hook) revert Mismatch("CREATE2 hook");
    }

    // ------------------------------------------------------------------ verification (read-only)
    /// @notice Verifies a deployment against its configuration: code at every address equal to the code of a twin
    ///         created here from the same artifact and arguments (so immutables match too), every immutable binding,
    ///         hook permission bits, registration ids, pool initialization and the shard's acceptance.
    /// @dev Creates twins in the local simulation only; call it in a script without `--broadcast` or in a test.
    function _verify(Net memory n, Params memory p, Deployed memory d) internal {
        if (block.chainid != n.chainId) revert WrongChain(n.chainId, block.chainid);
        (Currency cu, Currency cw) = (Currency.wrap(n.usdc), Currency.wrap(n.weth));
        _sameCode(d.shardImpl, A_SHARD, abi.encode(n.manager, d.factory, cu.toId(), cw.toId(), p.pendCap, p.minValue));
        _sameCode(d.sleeveImpl, A_SLEEVE, abi.encode(n.manager, d.factory, cu));
        // The factory's constructor requires implementations naming its own address, so no twin can exist: its
        // runtime is compared with the artifact with immutables masked, and every immutable is read below.
        _sameMaskedCode(d.factory, A_FACTORY);
        _sameCode(d.router, A_ROUTER, abi.encode(d.factory, p.routerDepth, p.minWeight));
        _sameCode(d.adapter, A_ADAPTER, _adapterArgs(n));
        _sameCode(d.gateway, A_GATEWAY, abi.encode(n.manager));
        _sameCode(d.hookA, A_HOOK_A, _hookAArgs(n, p, d));
        _sameCode(d.hookB, A_HOOK_B, _hookBArgs(n, p, d));
        ILiveFactory f = ILiveFactory(d.factory);
        if (f.manager() != n.manager || f.asset() != n.usdc) revert Mismatch("factory bindings");
        if (f.implementation() != d.shardImpl || f.sleeveImplementation() != d.sleeveImpl) {
            revert Mismatch("factory implementations");
        }
        if (ILiveShardImpl(d.shardImpl).factory() != d.factory) revert Mismatch("shard impl factory");
        if (ILiveRouter(d.router).factory() != d.factory) revert Mismatch("router factory");
        (address c0, address c1, uint8 d0, uint8 d1) = ILiveAdapter(d.adapter).pair();
        (address w0, address w1, uint8 e0, uint8 e1,,,,) = _sorted(n);
        if (c0 != w0 || c1 != w1 || d0 != e0 || d1 != e1) revert Mismatch("adapter pair");
        if (ILiveAdapter(d.adapter).minSources() != 2) revert Mismatch("adapter minSources");
        for (uint256 i; i < 2; ++i) {
            address h = i == 0 ? d.hookA : d.hookB;
            if (uint160(h) & Hooks.ALL_HOOK_MASK != HOOK_FLAGS) revert Mismatch("hook permission bits");
            ILiveHook hk = ILiveHook(h);
            if (hk.manager() != n.manager || hk.registry() != d.factory || hk.router() != d.router) {
                revert Mismatch("hook bindings");
            }
            if (hk.adapter() != d.adapter) revert Mismatch("hook adapter");
            if (f.hookIdOf(h) != i + 1) revert Mismatch("hook id");
            (uint160 sp,,,) = IPoolManager(n.manager).getSlot0(_key(n, h).toId());
            if (sp == 0) revert Mismatch("pool not initialized");
        }
        if (d.hookA.codehash == d.hookB.codehash) revert Mismatch("hooks share runtime");
        if (!f.isShard(d.shard) || !ILiveShard(d.shard).acceptAll()) revert Mismatch("shard");
        if (ILiveGateway(d.gateway).manager() != n.manager) revert Mismatch("gateway");
    }

    function _sameMaskedCode(address deployed, string memory artifact) internal view {
        bytes memory want = _mask(vm.parseJsonBytes(vm.readFile(artifact), ".deployedBytecode.object"), artifact);
        if (keccak256(_mask(deployed.code, artifact)) != keccak256(want)) revert WrongCode(artifact);
    }

    function _sameCode(address deployed, string memory artifact, bytes memory args) internal {
        address twin = _create(artifact, args);
        if (deployed.code.length == 0 || deployed.codehash != twin.codehash) revert WrongCode(artifact);
    }

    // ------------------------------------------------------------------ manifest
    /// @notice Writes the deployment manifest (schema docs/live01/manifest.schema.v2.json, version 2) to `path`.
    /// @param env "local", "fork" or "public-testnet".
    /// @param verified Whether `_verify` passed on this state.
    function _writeManifest(
        string memory path,
        string memory env,
        Net memory n,
        Params memory p,
        Deployed memory d,
        uint256 startBlock,
        bool verified
    ) internal {
        string memory o = "m";
        vm.serializeUint(o, "schemaVersion", 2);
        vm.serializeBool(o, "demoAssets", n.demo);
        vm.serializeString(o, "environment", env);
        vm.serializeString(o, "network", n.name);
        vm.serializeUint(o, "chainId", n.chainId);
        vm.serializeString(o, "sourceCommit", _gitHead());
        vm.serializeString(o, "compiler", "solc 0.8.26, via-IR, cancun, bytecode_hash none");
        vm.serializeUint(o, "eventStartBlock", startBlock);
        vm.serializeBool(o, "verified", verified);
        vm.serializeBool(o, "sequencerFeedConfigured", n.sequencer != address(0));
        vm.serializeBool(o, "l2", n.l2);
        vm.serializeString(o, "poolManager", _addrInfo("pm", n.manager));
        vm.serializeString(o, "tokens", _tokens(n));
        vm.serializeString(o, "feeds", _feeds(n));
        vm.serializeString(o, "contracts", _contracts(d));
        vm.serializeString(o, "pools", _pools(n, d));
        vm.serializeString(o, "params", _params(p));
        string memory json = vm.serializeString(
            o,
            "capabilities",
            "routedExactInputSellA,routedExactOutputSellB,recycleA,recycleB,recoverAfterTtl,lapseAfterTtl,"
            "instantRedeem,queuedExit,claimGateway,universalRouterLimits,hookBLimits"
        );
        vm.writeJson(json, path);
    }

    function _addrInfo(string memory key, address a) internal returns (string memory) {
        vm.serializeAddress(key, "address", a);
        vm.serializeUint(key, "codeSize", a.code.length);
        return vm.serializeBytes32(key, "codeHash", a.codehash);
    }

    function _tokens(Net memory n) internal returns (string memory) {
        string memory t = "tokens";
        vm.serializeString(t, "fundedAsset", _token("usdc", n.usdc, 6, "USDC/USD", n.demo, n.usdc < n.weth));
        return vm.serializeString(t, "counterAsset", _token("weth", n.weth, 18, "ETH/USD", n.demo, n.weth < n.usdc));
    }

    function _token(string memory key, address a, uint256 dec, string memory ref, bool demo, bool isC0)
        internal
        returns (string memory)
    {
        vm.serializeAddress(key, "address", a);
        vm.serializeString(key, "symbol", ILiveToken(a).symbol());
        vm.serializeUint(key, "decimals", dec);
        vm.serializeString(key, "referenceFeeds", ref);
        vm.serializeBool(key, "demo", demo);
        vm.serializeBool(key, "currency0", isC0);
        vm.serializeUint(key, "totalSupply", ILiveToken(a).totalSupply());
        vm.serializeBytes32(key, "codeHash", a.codehash);
        return vm.serializeUint(key, "claimId", uint256(uint160(a)));
    }

    function _feeds(Net memory n) internal returns (string memory) {
        string memory f = "feeds";
        vm.serializeString(f, "source0_USDC_USD", _feed("f0", n.s0u));
        vm.serializeString(f, "source0_ETH_USD", _feed("f1", n.s0w));
        vm.serializeString(f, "source1_USDC_USD", _feed("f2", n.s1u));
        vm.serializeString(f, "source1_ETH_USD", _feed("f3", n.s1w));
        vm.serializeAddress(f, "sequencer", n.sequencer);
        return vm.serializeUint(f, "sequencerGrace", n.sequencerGrace);
    }

    function _feed(string memory key, Feed memory x) internal returns (string memory) {
        vm.serializeAddress(key, "address", x.feed);
        vm.serializeUint(key, "deviationPips", x.deviationPips);
        return vm.serializeUint(key, "maxAge", x.maxAge);
    }

    function _contracts(Deployed memory d) internal returns (string memory) {
        string memory c = "contracts";
        vm.serializeString(c, "shardImplementation", _addrInfo("c0", d.shardImpl));
        vm.serializeString(c, "sleeveImplementation", _addrInfo("c1", d.sleeveImpl));
        vm.serializeString(c, "shardFactory", _addrInfo("c2", d.factory));
        vm.serializeString(c, "fairRouter", _addrInfo("c3", d.router));
        vm.serializeString(c, "priceRiskAdapter", _addrInfo("c4", d.adapter));
        vm.serializeBytes32(c, "adapterConfigVersion", ILiveAdapter(d.adapter).configVersion());
        vm.serializeString(c, "hookA_FairShardHook", _addrInfo("c5", d.hookA));
        vm.serializeString(c, "hookB_ImpactShardHook", _addrInfo("c6", d.hookB));
        vm.serializeBytes32(c, "saltA", d.saltA);
        vm.serializeBytes32(c, "saltB", d.saltB);
        vm.serializeString(c, "claimGateway", _addrInfo("c7", d.gateway));
        return vm.serializeString(c, "shard", _addrInfo("c8", d.shard));
    }

    function _pools(Net memory n, Deployed memory d) internal returns (string memory) {
        string memory p = "pools";
        vm.serializeUint(p, "hookPermissionBits", HOOK_FLAGS);
        vm.serializeBytes32(p, "poolIdA", PoolId.unwrap(_key(n, d.hookA).toId()));
        vm.serializeBytes32(p, "poolIdB", PoolId.unwrap(_key(n, d.hookB).toId()));
        vm.serializeUint(p, "fee", 0);
        return vm.serializeUint(p, "tickSpacing", 60);
    }

    function _params(Params memory x) internal returns (string memory) {
        string memory p = "params";
        vm.serializeUint(p, "pendCap", x.pendCap);
        vm.serializeUint(p, "minValue", x.minValue);
        vm.serializeUint(p, "routerDepth", x.routerDepth);
        vm.serializeUint(p, "minWeight", x.minWeight);
        vm.serializeUint(p, "lpCap", x.lpCap);
        vm.serializeUint(p, "maxLegs", x.maxLegs);
        vm.serializeUint(p, "maxVisits", x.maxVisits);
        vm.serializeUint(p, "maxUncertaintyPips", x.maxUncertaintyPips);
        vm.serializeUint(p, "edgeA", x.edgeA);
        uint256[] memory b = new uint256[](4);
        for (uint256 i; i < 4; ++i) {
            b[i] = x.edgeB[i];
        }
        return vm.serializeUint(p, "edgeB", b);
    }

    /// @dev The source commit is passed in by the caller's environment (scripts) since Foundry has no git access
    ///      without ffi; "unknown" otherwise.
    function _gitHead() internal view returns (string memory) {
        return vm.envOr("LIVE01_SOURCE_COMMIT", string("unknown"));
    }
}

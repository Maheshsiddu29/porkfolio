// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolClaimsTest} from "@uniswap/v4-core/src/test/PoolClaimsTest.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Rc2GasBenchTest} from "../Rc2GasBench.t.sol";
import {RcForkPin} from "../../rc/fork/RcForkPin.sol";
import {RuleXShard} from "../../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../../src/rc/LendingSleeve.sol";
import {PriceRiskAdapter} from "../../../src/oracle/PriceRiskAdapter.sol";
import {IAggregatorV3} from "../../../src/interfaces/IAggregatorV3.sol";
import {IMarketRiskAdapter} from "../../../src/interfaces/IMarketRiskAdapter.sol";
import {MockRiskAdapter} from "../../utils/MockRiskAdapter.sol";
import {FairRouter, IFairRouterFactory} from "../../../src/rc2/FairRouter.sol";

/// @notice RC2 on the pinned Unichain mainnet fork (`RcForkPin`: chain 130, block 64,201,758, parent hash checked): the
///         canonical v4 PoolManager, Circle USDC and WETH9, and the unmodified G04 `PriceRiskAdapter` reading the live
///         Chainlink (USDC/USD #1, ETH/USD) and RedStone (USDC, ETH) push feeds with the Chainlink sequencer uptime
///         feed (not provider-supported on Unichain; see G04 section 2.4). Everything is deployed into the LOCAL fork;
///         nothing is broadcast; balances come from `deal`. Skipped without UNICHAIN_RPC_URL.
///         Adapter configuration (preregistration section 7): thresholds + 1 bp, staleness = heartbeat + 30 min,
///         minSources 2, sequencer grace 1 h; hook uncertainty cap 2%, edge 0.
contract Rc2UnichainForkTest is Rc2GasBenchTest, RcForkPin {
    address internal constant POOL_MANAGER = 0x1F98400000000000000000000000000000000004;
    address internal constant USDC = 0x078D782b760474a361dDA0AF3839290b0EF57AD6;
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant CL_ETH_USD = 0xBcE70e194940a157f3A80566505a7E96f5238CCa;
    address internal constant CL_USDC_USD = 0xbd1cD1518eFB92a92100da62D4C488c810dFd75b;
    address internal constant CL_SEQUENCER = 0x495639D9914e7D270c5dCC641BfB1d807423F813;
    address internal constant RS_ETH = 0xe8D9FbC10e00ecc9f0694617075fDAF657a76FB2;
    address internal constant RS_USDC = 0xD15862FC3D5407A03B696548b6902D6464A69b8c;

    function setUp() public {
        if (!_fork()) return;
        require(POOL_MANAGER.code.length > 0, "no PoolManager at the pin");
        require(IERC20Metadata(USDC).decimals() == 6 && IERC20Metadata(WETH).decimals() == 18, "token decimals");
        _forkWire();
    }

    function _forkWire() internal {
        manager = IPoolManager(POOL_MANAGER);
        tU = MockERC20(USDC);
        tW = MockERC20(WETH);
        swapRouter = new PoolSwapTest(manager);
        claimsRouter = new PoolClaimsTest(manager);
        _wire();
        frouter = new FairRouter(IFairRouterFactory(address(factory)), DEPTH, MIN_WEIGHT);
        delete fhooks;
        delete fkeys;
        _deployAdapters();
    }

    /// @dev The live adapter (USDC is currency0 on Unichain: lower address).
    function _deployAdapters() internal override {
        padapter = new PriceRiskAdapter(
            PriceRiskAdapter.Source(
                IAggregatorV3(CL_USDC_USD), IAggregatorV3(CL_ETH_USD), 3100, 5100, 88_200, 88_200, 0, 0, 0
            ),
            PriceRiskAdapter.Source(IAggregatorV3(RS_USDC), IAggregatorV3(RS_ETH), 5100, 5100, 12_600, 23_400, 0, 0, 0),
            USDC,
            WETH,
            6,
            18,
            IAggregatorV3(CL_SEQUENCER),
            3600,
            2
        );
        madapter = new MockRiskAdapter(USDC, WETH, 6, 18, bytes32("fixed"));
        madapter.set(padapter.currentReference().priceX96, 0, type(uint256).max);
    }

    /// @dev Live feeds: nothing to set.
    function _setFeeds(int256) internal override {}

    function _mintTokens(address to, uint256 u, uint256 w) internal override {
        if (block.chainid != 130) return super._mintTokens(to, u, w);
        deal(USDC, to, u > 1e15 ? 1e15 : u);
        deal(WETH, to, w > 1e24 ? 1e24 : w);
    }

    function _seedClaims(bool u) internal view override returns (uint256) {
        if (block.chainid != 130) return 2 ** 100;
        return u ? 1e14 : 1e23;
    }

    function _skipIfOffline() internal {
        if (!live) vm.skip(true);
    }

    /// @notice The live reading at the pin: both sources live, the uncertainty under the hook's 2% cap, the mid a
    ///         plausible ETH price; the sell and recycle quotes bracket the mid by about the uncertainty.
    function test_fork_liveReferenceAndQuotes() public {
        _skipIfOffline();
        IMarketRiskAdapter.Reading memory r = padapter.currentReference();
        assertEq(r.liveSources, 2, "both providers live at the pin");
        assertLt(r.uncertaintyPips, MAX_U, "under the hook cap");
        // priceX96 = raw WETH per raw USDC; USD per ETH = 1e12 * 2^96 / priceX96.
        uint256 usdPerEth = (uint256(1e12) << 96) / r.priceX96;
        assertGt(usdPerEth, 500);
        assertLt(usdPerEth, 20_000);
        _addFairHook(8, 12, padapter, 0);
        uint256 sellPerEth = fhooks[0].sellQuote(1 ether);
        uint256 recyclePerEth = fhooks[0].recycleQuote(1 ether);
        assertLt(sellPerEth, usdPerEth * 1e6);
        assertGt(recyclePerEth, usdPerEth * 1e6);
        console2.log("FORK|block", block.number);
        console2.log("FORK|uncertaintyPips", r.uncertaintyPips);
        console2.log("FORK|validUntil - now (s)", r.validUntil - block.timestamp);
        console2.log("FORK|USD per ETH at mid", usdPerEth);
        console2.log("FORK|sell USDC raw per 1 WETH", sellPerEth);
        console2.log("FORK|recycle USDC raw per 1 WETH", recyclePerEth);
        console2.logBytes32(padapter.configVersion());
    }

    /// @notice An RC2 routed sell over two shards and its recycle on Unichain's PoolManager with real USDC and WETH,
    ///         priced by the live feeds; funders and backing reconcile; the drained shard is woken by the recycle.
    function test_fork_routedSellAndRecycle() public {
        _skipIfOffline();
        _addFairHook(8, 12, padapter, 0);
        RuleXShard a = _shard(16);
        RuleXShard b = _shard(16);
        _addLp(a, 20_000e6, 0);
        _addLp(b, 30_000e6, 0);
        _addLp(b, 10_000e6, 0);
        vm.warp(vm.getBlockTimestamp() + 13);
        frouter.join(address(a));
        frouter.join(address(b));
        (uint256 aIn, uint256 q) = _aInFor(0, 30_000e6);
        uint256 k = fhooks[0].nonce() + 1;
        uint256 g = _m(address(swapRouter), _fairSellCall(0, aIn));
        (, uint256 qa,,,,) = a.commitmentOf(address(fhooks[0]), k);
        (, uint256 qb,,,,) = b.commitmentOf(address(fhooks[0]), k);
        assertEq(qa + qb, q);
        assertEq(qa, 18_000e6, "a (minimum position) drained");
        assertFalse(frouter.isActive(address(a)));
        _assertBacked(a);
        _assertBacked(b);
        address[] memory sh2 = _list2(address(a), address(b));
        uint256 g2 = _m(address(swapRouter), _fairRecycleCall(0, k, sh2, _aOutOf(0, k, sh2)));
        assertTrue(frouter.isActive(address(a)), "woken by the recycle");
        _assertBacked(a);
        _assertBacked(b);
        console2.log("FORK|routed sell 2 legs, call gas", g);
        console2.log("FORK|recycle 2 legs, call gas", g2);
    }

    /// @notice W1 with the live adapter (every feed cold under --isolate): 1 funded leg, P = 16, 31 unexpired lots
    ///         (lot audit from storage) and 2 pending tranches per LP, first quote, depth 12 with 63 other members.
    function test_fork_W1_liveAdapter() public {
        _skipIfOffline();
        _addFairHook(8, 12, padapter, 0);
        (, uint256 q) = _cellW1(16, 1, 0);
        (uint256 aIn,) = _aInFor(0, q);
        uint256 g = _m(address(swapRouter), _fairSellCall(0, aIn));
        _row("W1", "RC2-FP live G04 adapter (fork)", 16, 1, g);
    }

    /// @notice The same W1 cell for RC1-RH on the fork (RC1 router and hook, admin price, real USDC and WETH): separates
    ///         the cost of the real tokens and PoolManager from the cost of the live adapter.
    function test_fork_W1_rc1() public {
        _skipIfOffline();
        _addHook(1);
        _addFairHook(8, 12, madapter, 0);
        (RuleXShard[] memory sh, uint256 q) = _cellW1(16, 1, 0);
        _aimRc1(address(sh[0]));
        uint256 g = _m(address(swapRouter), _routedCall(0, _none(), q));
        _row("W1", "RC1-RH (fork)", 16, 1, g);
    }

    /// @notice W1 for RC2-FP at the fixed-price adapter on the fork (real tokens, no feeds): the router and hook cost.
    function test_fork_W1_fixedPrice() public {
        _skipIfOffline();
        _addFairHook(8, 12, madapter, 0);
        (, uint256 q) = _cellW1(16, 1, 0);
        (uint256 aIn,) = _aInFor(0, q);
        uint256 g = _m(address(swapRouter), _fairSellCall(0, aIn));
        _row("W1", "RC2-FP fixed price (fork)", 16, 1, g);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolClaimsTest} from "@uniswap/v4-core/src/test/PoolClaimsTest.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RcBase} from "../RcBase.sol";
import {RcForkPin} from "./RcForkPin.sol";
import {RuleXShard} from "../../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../../src/rc/LendingSleeve.sol";

/// @notice RC1 on a pinned Unichain mainnet fork (chain 130, the block and parent hash of `RcForkPin`): the canonical
///         v4 PoolManager deployed there, Circle USDC and WETH9 as the two assets. The RC1 contracts, the two hooks and
///         their pools are deployed into the LOCAL fork only; nothing is broadcast. Token balances are set with `deal`
///         (a fork cheat, not a mainnet transfer). Lending uses `MockLendingVault` over real USDC here (illiquidity and
///         recall are mock switches); a real ERC-4626 vault is exercised by `RcUnichainVaultFork` when verified.
///         Skipped without UNICHAIN_RPC_URL.
contract RcUnichainForkTest is RcBase, RcForkPin {
    address internal constant POOL_MANAGER = 0x1F98400000000000000000000000000000000004;
    address internal constant USDC = 0x078D782b760474a361dDA0AF3839290b0EF57AD6;
    address internal constant WETH = 0x4200000000000000000000000000000000000006;

    RuleXShard internal s;
    LendingSleeve internal l;
    RuleXShard internal s2;
    address internal A;
    address internal B;
    address internal C;

    function setUp() public {
        if (!_fork()) return;
        require(POOL_MANAGER.code.length > 0, "no PoolManager at the pin");
        require(IERC20Metadata(USDC).decimals() == 6 && IERC20Metadata(WETH).decimals() == 18, "token decimals");
        manager = IPoolManager(POOL_MANAGER);
        tU = MockERC20(USDC);
        tW = MockERC20(WETH);
        swapRouter = new PoolSwapTest(manager);
        claimsRouter = new PoolClaimsTest(manager);
        _wire();
        _addHook(1);
        _addHook(1);
        (s, l) = _lendingShard(16, 500_000);
        A = _addLp(s, 50_000e6, 0);
        B = _addLp(s, 30_000e6, 0);
        C = _addLp(s, 20_000e6, 0);
        s2 = _shard(16);
        _addLp(s2, 40_000e6, 0);
        router.join(address(s));
        router.join(address(s2));
        vm.warp(vm.getBlockTimestamp() + 13);
    }

    /// @dev Fork balances via `deal`: real USDC and WETH contracts, test-only balances.
    function _mintTokens(address to, uint256 u, uint256 w) internal override {
        if (block.chainid != 130) return super._mintTokens(to, u, w);
        deal(USDC, to, u > 1e15 ? 1e15 : u);
        deal(WETH, to, w > 1e24 ? 1e24 : w);
    }

    function _seedClaims(bool u) internal view override returns (uint256) {
        if (block.chainid != 130) return 2 ** 100;
        return u ? 1e14 : 1e23; // 100M USDC, 100k WETH of test balances inside the fork
    }

    function _skipIfOffline() internal {
        if (!live) vm.skip(true);
    }

    function _recon() internal view {
        _assertBacked(s);
        _assertBacked(s2);
        _assertSleeve(l, 0);
        uint256 sumFree = _free0(s, A) + _free0(s, B) + _free0(s, C);
        (uint256[2] memory b, uint256[2] memory p,,,) = s.totals();
        assertEq(sumFree + p[0], b[0], "free + pools != backing");
        assertEq(factory.exposure(address(vault)), l.totalPrincipal(), "exposure");
    }

    /// @dev The whole lifecycle against forked state, reconciled after every action.
    function test_fork_fullLifecycle() public {
        _skipIfOffline();
        assertEq(block.chainid, 130);
        // two independent hooks draw from the shared reserve
        _mustCall(_sellCall(0, _legs1(address(s), 12_000e6), 12_000e6));
        _recon();
        _mustCall(_sellCall(1, _legs1(address(s), 9000e6), 9000e6));
        _recon();
        assertEq(s.partOf(address(hookList[0]), 1, A), 6000e6);
        assertEq(s.partOf(address(hookList[1]), 1, C), 1800e6);
        // a competing request above the remaining capacity is refused atomically
        bytes32 snap = _snap(s, l);
        uint256 left = s.fundable();
        (bool ok,) = _call(_sellCall(1, _legs1(address(s), left + 3), left + 3));
        assertFalse(ok);
        assertEq(_snap(s, l), snap);
        // lending of idle USDC (real USDC moves PoolManager -> sleeve -> vault)
        uint256 pmUsdc = IERC20(USDC).balanceOf(POOL_MANAGER);
        vm.prank(controller);
        l.lend(39_500e6, 1);
        assertEq(IERC20(USDC).balanceOf(POOL_MANAGER), pmUsdc - 39_500e6, "real USDC left the PoolManager");
        assertEq(IERC20(USDC).balanceOf(address(vault)), 39_500e6);
        _recon();
        // illiquid vault: recall and exit refused, nothing changes; trading continues
        vault.setLiquidity(0);
        snap = _snap(s, l);
        vm.prank(controller);
        vm.expectRevert(LendingSleeve.Illiquid.selector);
        l.recall(type(uint256).max, 0);
        assertEq(_snap(s, l), snap);
        _mustCall(_routedCall(0, _list2(address(s), address(s2)), 30_000e6));
        _recon();
        // partial liquidity, then full recall
        vault.setLiquidity(10_000e6);
        vm.prank(controller);
        (, uint256 got1) = l.recall(type(uint256).max, 0);
        assertApproxEqAbs(got1, 10_000e6, 1);
        _recon();
        vault.setLiquidity(type(uint256).max);
        vm.prank(controller);
        (, uint256 got2) = l.recall(type(uint256).max, 0);
        assertApproxEqAbs(got1 + got2, 39_500e6, 3);
        // the routed 30,000 sell above paid 30,000 real USDC out of the PoolManager to the trader
        assertEq(IERC20(USDC).balanceOf(POOL_MANAGER), pmUsdc - 39_500e6 - 30_000e6 + got1 + got2, "real USDC returned");
        _recon();
        // buy-back settles both quotes to their funders
        (,,, uint256 p1,,) = s.commitmentOf(address(hookList[0]), 1);
        _mustCall(_recycleCall(0, 1, _list1(address(s)), p1));
        (,,, p1,,) = s.commitmentOf(address(hookList[1]), 1);
        _mustCall(_recycleCall(1, 1, _list1(address(s)), p1));
        _recon();
        // LP withdrawal after the lot expires
        vm.warp(vm.getBlockTimestamp() + 1 days);
        uint256 c0 = manager.balanceOf(C, idU);
        vm.prank(C);
        s.redeem(1_000_000);
        assertGt(manager.balanceOf(C, idU), c0);
        _recon();
    }

    /// @dev Multi-shard funding against forked state: one quote across a lending shard and a plain shard.
    function test_fork_multiShard() public {
        _skipIfOffline();
        uint256 q = (s.fundable() + s2.fundable()) / 3 * 3;
        _mustCall(_routedCall(0, _list2(address(s), address(s2)), q));
        assertLe(s.fundable() + s2.fundable(), 2);
        _recon();
    }
}

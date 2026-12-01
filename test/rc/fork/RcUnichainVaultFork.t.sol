// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolClaimsTest} from "@uniswap/v4-core/src/test/PoolClaimsTest.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {RcBase} from "../RcBase.sol";
import {RuleXShard} from "../../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../../src/rc/LendingSleeve.sol";

interface IEulerVault {
    function cash() external view returns (uint256);
}

/// @notice The RC1 lending sleeve against a REAL ERC-4626 vault on a pinned Unichain mainnet fork: Euler EVK "eUSDC-1"
///         (0x6eae95ee783e4d862867c4e0e4c3f4b95aa682ba; asset Circle USDC; 6-decimal shares), selected and verified by
///         the historical workstream (../Piggybank-rc1-hist, data/rc1/historical/erc4626_vault_verification.json).
///         Everything runs in the LOCAL fork: the RC1 contracts and the lend are not on mainnet; nothing is broadcast.
///         USDC balances come from `deal`. Interest over a warped month is the vault's own interest-rate model applied
///         to forked state: a mechanical consequence of the fork, not a forecast or a market APY.
///         Skipped without UNICHAIN_RPC_URL.
contract RcUnichainVaultForkTest is RcBase {
    address internal constant POOL_MANAGER = 0x1F98400000000000000000000000000000000004;
    address internal constant USDC = 0x078D782b760474a361dDA0AF3839290b0EF57AD6;
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant EUSDC1 = 0x6eAe95ee783e4D862867C4e0E4c3f4B95AA682Ba;
    /// @dev The historical workstream's pinned finalized block (number, and the parent hash read with `cast block`).
    uint256 internal constant PIN = 65_368_411;
    bytes32 internal constant PIN_PARENT = 0x3a36e471d61565114bd6ac0e4d3f5b2b171190675d85222af4f2cdffa4dfbdc9;

    bool internal live;
    RuleXShard internal s;
    LendingSleeve internal l;
    address internal A;
    address internal B;
    address internal C;

    function setUp() public {
        string memory rpc = vm.envOr("UNICHAIN_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc, PIN);
        require(block.chainid == 130 && block.number == PIN, "fork: chain or block");
        require(blockhash(PIN - 1) == PIN_PARENT, "fork: parent hash differs from the pin");
        require(IERC4626(EUSDC1).asset() == USDC, "vault asset");
        live = true;
        manager = IPoolManager(POOL_MANAGER);
        tU = MockERC20(USDC);
        tW = MockERC20(WETH);
        swapRouter = new PoolSwapTest(manager);
        claimsRouter = new PoolClaimsTest(manager);
        _wire();
        factory.approveVault(IERC4626(EUSDC1), 1_000_000e6);
        (address a, address b) = factory.createShardWithLending(16, true, 0, IERC4626(EUSDC1), controller, 500_000);
        s = RuleXShard(a);
        l = LendingSleeve(b);
        _addHook(1);
        A = _addLp(s, 50_000e6, 0);
        B = _addLp(s, 30_000e6, 0);
        C = _addLp(s, 20_000e6, 0);
        vm.warp(vm.getBlockTimestamp() + 13);
    }

    function _mintTokens(address to, uint256 u, uint256 w) internal override {
        deal(USDC, to, u > 1e15 ? 1e15 : u);
        deal(WETH, to, w > 1e24 ? 1e24 : w);
    }

    function _seedClaims(bool u) internal pure override returns (uint256) {
        return u ? 1e14 : 1e23;
    }

    function _recon() internal view {
        _assertBacked(s);
        _assertSleeve(l, 0);
        assertEq(factory.exposure(EUSDC1), l.totalPrincipal());
    }

    function test_realVault_lendAccrueRecall() public {
        if (!live) vm.skip(true);
        uint256 cash0 = IEulerVault(EUSDC1).cash();
        uint256 expect = IERC4626(EUSDC1).previewDeposit(39_500e6);
        vm.prank(controller);
        uint256 sh = l.lend(39_500e6, expect);
        assertEq(sh, IERC4626(EUSDC1).balanceOf(address(l)), "measured shares");
        assertEq(IEulerVault(EUSDC1).cash(), cash0 + 39_500e6, "real USDC entered the vault");
        assertEq(l.sharesOf(A) + l.sharesOf(B) + l.sharesOf(C), sh);
        _recon();
        uint256 v0 = l.valueOf(sh);
        assertLe(v0, 39_500e6, "conservative value at deposit");
        assertGe(v0 + 2, 39_500e6);

        // a month of the vault's own interest accrual on forked state (mechanical; not a forecast)
        vm.warp(vm.getBlockTimestamp() + 30 days);
        uint256 v1 = l.valueOf(sh);
        emit log_named_uint("eUSDC-1 value of the sleeve's shares after a warped 30 days (raw USDC)", v1);
        emit log_named_uint("vault maxRedeem for the sleeve (shares)", IERC4626(EUSDC1).maxRedeem(address(l)));

        // trading continues while capital is lent
        _mustCall(_sellCall(0, _legs1(address(s), 9000e6), 9000e6));
        _recon();

        // LP B exits its own lending position, then the controller recalls the rest
        uint256 shB = l.sharesOf(B);
        vm.prank(B);
        (, uint256 gotB) = l.exit(shB, 0);
        assertEq(l.realizedOf(B), int256(gotB) - int256(11_850e6), "B's result is its own shares' price change");
        _recon();
        vm.prank(controller);
        (uint256 red, uint256 got) = l.recall(type(uint256).max, 0);
        emit log_named_uint("recalled shares", red);
        emit log_named_uint("recalled USDC (raw)", got);
        assertEq(l.totalShares(), 0, "the vault had the liquidity to return everything");
        _recon();
        int256 total = l.realizedOf(A) + l.realizedOf(B) + l.realizedOf(C);
        assertEq(total, int256(got + gotB) - int256(39_500e6), "realized = returned - principal");
        // pro-rata attribution between A and C (same holding period), within vault rounding
        assertApproxEqAbs(l.realizedOf(A) * 2, l.realizedOf(C) * 5, 10);
    }

    /// @dev Recall is limited by what the real vault can pay now (Euler: its cash). With the sleeve's lend in place,
    ///      maxRedeem is checked against the sleeve's shares; a recall never asks for more than maxRedeem.
    function test_realVault_recallBoundedByMaxRedeem() public {
        if (!live) vm.skip(true);
        vm.prank(controller);
        uint256 sh = l.lend(39_500e6, 1);
        uint256 mr = IERC4626(EUSDC1).maxRedeem(address(l));
        emit log_named_uint("maxRedeem (shares)", mr);
        emit log_named_uint("sleeve shares", sh);
        vm.prank(controller);
        (uint256 red,) = l.recall(type(uint256).max, 0);
        assertEq(red, mr < sh ? mr : sh);
        _recon();
    }
}

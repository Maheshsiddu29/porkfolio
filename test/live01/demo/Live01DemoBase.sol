// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Live01Base} from "../Live01Base.sol";
import {FairRouter, IFairRouterFactory} from "../../../src/rc2/FairRouter.sol";
import {ClaimGateway} from "../../../src/periphery/ClaimGateway.sol";
import {MockV4Router} from "@uniswap/v4-periphery/test/mocks/MockV4Router.sol";
import {PorkfolioDemoToken} from "../../../src/demo/PorkfolioDemoToken.sol";

/// @notice The LIVE-01 two-hook setup with the demo assets instead of mintable mocks: pUSD (6 decimals, 10,000,000)
///         and pETH (18 decimals, 4,000) are `PorkfolioDemoToken`s whose whole supply this test contract holds as the
///         treasury, and every other wallet is funded by an ordinary `transfer`. Real v4 PoolManager; mock feeds (local
///         unit evidence only; the fork suites use the live feeds).
abstract contract Live01DemoBase is Live01Base {
    PorkfolioDemoToken internal pUSD;
    PorkfolioDemoToken internal pETH;

    function _setUpDemo(int256 ethUsd8) internal {
        vm.warp(1_790_000_000);
        deployFreshManagerAndRouters();
        pUSD =
            new PorkfolioDemoToken("Porkfolio Demo USD (test, non-redeemable)", "pUSD", 6, 10_000_000e6, address(this));
        pETH = new PorkfolioDemoToken("Porkfolio Demo ETH (test, non-redeemable)", "pETH", 18, 4000e18, address(this));
        // The RC1/RC2 bases type their tokens as solmate MockERC20; only ERC-20 calls are made through these handles
        // (`_mintTokens` below replaces minting with transfers).
        tU = MockERC20(address(pUSD));
        tW = MockERC20(address(pETH));
        _wire();
        frouter = new FairRouter(IFairRouterFactory(address(factory)), DEPTH, MIN_WEIGHT);
        delete fhooks;
        delete fkeys;
        _deployAdapters();
        _setFeeds(ethUsd8);
        hookA = _addFairHook(8, 12, padapter, EDGE_A);
        keyA = fkeys[0];
        (hookB, keyB) = _addImpactHook(padapter);
        gateway = new ClaimGateway(manager);
        v4r = new MockV4Router(manager);
    }

    /// @dev Ordinary transfers from the treasury (this contract); nothing is minted. A transfer to the treasury itself
    ///      is a no-op.
    function _mintTokens(address to, uint256 u, uint256 w) internal override {
        if (to == address(this)) return;
        if (u != 0) require(IERC20(address(pUSD)).transfer(to, u));
        if (w != 0) require(IERC20(address(pETH)).transfer(to, w));
    }

    /// @dev Claims this contract converts up front for the RC test helpers: within the fixed supplies.
    function _seedClaims(bool u) internal pure override returns (uint256) {
        return u ? 1_000_000e6 : 400e18;
    }
}

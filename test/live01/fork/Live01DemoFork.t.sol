// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Live01NetworkForkBase} from "./Live01NetworkFork.t.sol";

/// @notice The full two-hook lifecycle with the Porkfolio demo assets (pUSD 6 decimals, 10,000,000; pETH 18 decimals,
///         4,000) on a pinned fork: the network's real PoolManager, both providers' live USDC/USD and ETH/USD feeds
///         (pUSD priced by the USDC/USD legs, pETH by the ETH/USD legs) and the canonical UniversalRouter v2.1.2.
///         The tokens are deployed by the same code as the script, with the whole supply to the deployer (here the test
///         contract), and every wallet is funded by an ordinary `transfer`: no balance is written, no `deal`.
/// @dev Token addresses decide which is currency0, and the adapter legs, the pool keys and the swap directions follow.
///      Each suite redeploys the token pair (discarding earlier pairs) until it has the order it is meant to test.
abstract contract Live01DemoForkBase is Live01NetworkForkBase {
    function _usdFirst() internal pure virtual returns (bool);

    function _assets(Net memory x) internal override returns (Net memory) {
        DemoSpec memory sp = demoSpec();
        for (uint256 i; i < 32; ++i) {
            Net memory y = _deployDemoTokens(x, sp, address(this));
            if ((y.usdc < y.weth) == _usdFirst()) {
                _verifyDemoTokens(y, sp);
                return y;
            }
        }
        revert("could not obtain the wanted token order");
    }

    function _give(address token, address who, uint256 amt) internal override {
        require(IERC20(token).transfer(who, amt), "transfer");
    }

    /// @notice The supply stays fixed through the lifecycle: every unit is in the treasury, a wallet, the PoolManager or
    ///         the shard (as claims backed one-for-one by PoolManager balances).
    function test_fork_demoSupplyFixedAndOrder() public {
        if (!live) vm.skip(true);
        assertEq(IERC20(n.usdc).totalSupply(), 10_000_000e6);
        assertEq(IERC20(n.weth).totalSupply(), 4000e18);
        assertEq(IERC20(n.usdc).balanceOf(address(this)), 10_000_000e6, "treasury holds the whole pUSD supply");
        assertEq(n.usdc < n.weth, _usdFirst(), "tested order");
        test_fork_twoHooksOneShard_lifecycle();
        assertEq(IERC20(n.usdc).totalSupply(), 10_000_000e6, "no pUSD minted or burned");
        assertEq(IERC20(n.weth).totalSupply(), 4000e18, "no pETH minted or burned");
    }
}

/// @notice Ethereum Sepolia (the qualifying network), pUSD = currency0.
contract Live01DemoEthereumSepoliaForkTest is Live01DemoForkBase {
    function _net() internal pure override returns (Net memory) {
        return demoOf(ethereumSepolia());
    }

    function _usdFirst() internal pure override returns (bool) {
        return true;
    }

    function _rpcVar() internal pure override returns (string memory) {
        return "ETHEREUM_SEPOLIA_RPC_URL";
    }

    function _pinBlock() internal pure override returns (uint256) {
        return 12_255_388;
    }

    function _pinParent() internal pure override returns (bytes32) {
        return 0x1a6bc5686fa002dc2f282f231195aa17ff2ae865603e322cd46206ed5c379293;
    }
}

/// @notice Ethereum Sepolia, pETH = currency0 (the other ordering of the same assets).
contract Live01DemoEthereumSepoliaReversedForkTest is Live01DemoForkBase {
    function _net() internal pure override returns (Net memory) {
        return demoOf(ethereumSepolia());
    }

    function _usdFirst() internal pure override returns (bool) {
        return false;
    }

    function _rpcVar() internal pure override returns (string memory) {
        return "ETHEREUM_SEPOLIA_RPC_URL";
    }

    function _pinBlock() internal pure override returns (uint256) {
        return 12_255_388;
    }

    function _pinParent() internal pure override returns (bytes32) {
        return 0x1a6bc5686fa002dc2f282f231195aa17ff2ae865603e322cd46206ed5c379293;
    }
}

/// @notice Unichain Sepolia, technical compatibility only: the network does not qualify under the unchanged policy
///         (no sequencer uptime feed exists; docs/live01b/NETWORK_QUALIFICATION.md). The adapter here has no sequencer
///         feed, which is exactly the deviation the owner would have to approve.
contract Live01DemoUnichainSepoliaForkTest is Live01DemoForkBase {
    function _net() internal pure override returns (Net memory) {
        return demoOf(unichainSepolia());
    }

    function _usdFirst() internal pure override returns (bool) {
        return true;
    }

    function _rpcVar() internal pure override returns (string memory) {
        return "UNICHAIN_SEPOLIA_RPC_URL";
    }

    function _pinBlock() internal pure override returns (uint256) {
        return 69_343_252;
    }

    function _pinParent() internal pure override returns (bytes32) {
        return 0x9830ef85465fd95078ce0c6fdfafd213228a39a4cb832c0c18adf756da460d90;
    }
}

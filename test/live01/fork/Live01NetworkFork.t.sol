// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {Live01System} from "../../../script/live01/Live01System.sol";
import {IMarketRiskAdapter} from "../../../src/interfaces/IMarketRiskAdapter.sol";

interface IUniversalRouter {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

interface IPermit2Approve {
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
}

interface IShardOps {
    function deposit(uint256 a0, uint256 a1) external;
    function redeem(uint256 frac) external returns (uint256, uint256);
    function recover(address hook, uint256 k) external;
    function fundable() external view returns (uint256);
    function lpState(address lp) external view returns (uint256, uint256, uint256, uint256, uint256, bool);
    function partOf(address hook, uint256 k, address lp) external view returns (uint256);
    function commitmentOf(address hook, uint256 k)
        external
        view
        returns (uint8 state, uint256 q, uint256 p0, uint256 p1, uint256 funders, uint256 deadline);
    function totals()
        external
        view
        returns (uint256[2] memory backing, uint256[2] memory pools, uint256[2] memory owed, uint256 open, uint256 lps);
}

interface IHookAOps {
    function sellQuote(uint256 aIn) external view returns (uint256);
    function recycleQuote(uint256 aOut) external view returns (uint256);
    function nonce() external view returns (uint256);
}

interface IHookBOps {
    function sellQuote(uint256 q) external view returns (uint256);
    function recycleQuote(uint256 aOut, uint256 qRef) external view returns (uint256);
    function nonce() external view returns (uint256);
    function TTL() external view returns (uint256);
}

interface IGatewayOps {
    function mintClaims(Currency c, uint256 amount, address to) external;
    function redeemClaims(Currency c, uint256 amount, address to) external;
}

interface IRouterOps {
    function join(address shard) external returns (uint256);
    function isActive(address shard) external view returns (bool);
}

/// @notice The full two-hook lifecycle on a pinned fork of a public test network, deployed by the same code the
///         deployment script runs (`Live01System`): the real PoolManager, the real USDC and WETH (balances set with
///         `deal`, the only fork-local state edit besides `warp`), both providers' real feeds, and trades through the
///         network's deployed UniversalRouter and Permit2, so the trader's minimum output, maximum input and deadline
///         are enforced by the router users would call. Time is advanced with `warp` on the local fork only (activation
///         12 s, TTL 600 s, lot 86,400 s); a public run must wait for real time instead. Nothing is broadcast.
/// @dev Skipped without the network's RPC variable. UniversalRouter command 0x10 = V4_SWAP; its swap parameter
///      structs are those of the canonical v2.1.2 routers in Uniswap's deployments.json (with the per-hop price field,
///      set to 0 = off), verified by these calls succeeding; the older routers' layout without it is refused there.
abstract contract Live01NetworkForkBase is Test, Live01System {
    struct ExactInSingle {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 amountIn;
        uint128 amountOutMinimum;
        uint256 minHopPriceX36; // per-hop price floor, 0 = off (v2.1.x layout)
        bytes hookData;
    }

    struct ExactOutSingle {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 amountOut;
        uint128 amountInMaximum;
        uint256 minHopPriceX36; // 0 = off
        bytes hookData;
    }

    Net internal n;
    Params internal p;
    Deployed internal d;
    bool internal live;
    address internal trader = address(0x7AAD);
    address[] internal lps;

    function _net() internal pure virtual returns (Net memory);
    function _rpcVar() internal pure virtual returns (string memory);
    function _pinBlock() internal pure virtual returns (uint256);
    function _pinParent() internal pure virtual returns (bytes32);

    function setUp() public {
        string memory rpc = vm.envOr(_rpcVar(), string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc, _pinBlock());
        n = _net();
        require(block.chainid == n.chainId, "fork: wrong chain");
        require(blockhash(_pinBlock() - 1) == _pinParent(), "fork: parent hash differs from the pin");
        p = rc2Params();
        _preflight(n);
        n = _assets(n);
        d = _deploy(n, p, address(this));
        _verify(n, p, d);
        live = true;
    }

    /// @dev The network's assets: the existing tokens by default; the demo suites deploy pUSD/pETH here.
    function _assets(Net memory x) internal virtual returns (Net memory) {
        return x;
    }

    /// @dev Gives `who` `amt` raw units of `token`: `deal` for the network's existing tokens (fork-local balance edit);
    ///      the demo suites override it with an ordinary transfer from the treasury.
    function _give(address token, address who, uint256 amt) internal virtual {
        deal(token, who, amt);
    }

    /// @dev Whether W is currency0 (then selling W for U is zeroForOne).
    function _wIs0() internal view returns (bool) {
        return n.weth < n.usdc;
    }

    /// @notice Preflight, deployment and verification succeeded; the adapter reads both live sources.
    function test_fork_deployVerifyAndLiveReference() public {
        if (!live) vm.skip(true);
        IMarketRiskAdapter.Reading memory r = IMarketRiskAdapter(d.adapter).currentReference();
        assertEq(r.liveSources, 2, "both providers live");
        assertLe(r.uncertaintyPips, p.maxUncertaintyPips, "within the hooks' uncertainty cap");
        console2.log("LIVE01|", n.name);
        console2.log("LIVE01| uncertainty pips", r.uncertaintyPips);
        console2.log("LIVE01| valid for (s)", r.validUntil - block.timestamp);
        // priceX96 is raw currency1 per raw currency0.
        uint256 usdPerEth6 = _wIs0() ? (r.priceX96 * 1e18) >> 96 : (uint256(1e18) << 96) / r.priceX96;
        console2.log("LIVE01| USD per ETH-like asset (1e6)", usdPerEth6);
        console2.log("LIVE01| hookA", d.hookA);
        console2.log("LIVE01| hookB", d.hookB);
    }

    /// @notice The demonstration, end to end: three LPs deposit through the gateway; hook A (exact input) and hook B
    ///         (exact output) each sell from the same accepted shard through the UniversalRouter, with exact Rule-X
    ///         parts; limits refuse bad fills; both quotes are recycled through the router; a third quote is recovered
    ///         after its TTL; after the 86,400 s lot the LPs exit and redeem claims for tokens; physical claims cover
    ///         backing after every step and the shard ends empty.
    function test_fork_twoHooksOneShard_lifecycle() public {
        if (!live) vm.skip(true);
        IShardOps s = IShardOps(d.shard);
        uint256[3] memory dep = [uint256(10_000e6), 20_000e6, 30_000e6];
        for (uint256 i; i < 3; ++i) {
            address lp = address(uint160(0x1000 + i));
            lps.push(lp);
            _gatewayDeposit(lp, dep[i]);
        }
        vm.warp(block.timestamp + 13); // activation delay (fork-local)
        IRouterOps(d.router).join(d.shard);
        _fund(trader, 100_000e6, 20e18);

        // ---- hook A, exact input 0.5 WETH through the UniversalRouter
        uint256 aIn = 5e17;
        uint256 qA = IHookAOps(d.hookA).sellQuote(aIn);
        uint256[] memory xA = _expectedParts(s, qA);
        vm.startPrank(trader);
        vm.expectRevert(); // minimum output one unit above the quote: V4TooLittleReceived
        _urExactIn(_key(n, d.hookA), aIn, qA + 1, abi.encode(uint256(3)), block.timestamp);
        vm.expectRevert(); // deadline passed: TransactionDeadlinePassed
        _urExactIn(_key(n, d.hookA), aIn, qA, abi.encode(uint256(3)), block.timestamp - 1);
        uint256 u0 = IERC20(n.usdc).balanceOf(trader);
        uint256 g = gasleft();
        _urExactIn(_key(n, d.hookA), aIn, qA, abi.encode(uint256(3)), block.timestamp);
        console2.log("LIVE01| UR sell via hook A, call gas", g - gasleft());
        vm.stopPrank();
        assertEq(IERC20(n.usdc).balanceOf(trader) - u0, qA, "A: trader received the quote");
        _assertParts(s, d.hookA, 1, qA, xA);
        _assertBacked(s);

        // ---- hook B, exact output 2,000 USDC through the UniversalRouter, same shard
        uint256 qB = 2000e6;
        uint256 aB = IHookBOps(d.hookB).sellQuote(qB);
        uint256[] memory xB = _expectedParts(s, qB);
        bytes memory hdB = abi.encode(uint256(10), aB, block.timestamp + 60);
        vm.startPrank(trader);
        vm.expectRevert(); // router maximum input one unit below the charge: V4TooMuchRequested
        _urExactOut(_key(n, d.hookB), qB, aB - 1, hdB, block.timestamp);
        vm.expectRevert(); // hook B's own maxIn one unit below the charge: Slippage
        _urExactOut(_key(n, d.hookB), qB, aB, abi.encode(uint256(10), aB - 1, block.timestamp), block.timestamp);
        uint256 w0 = IERC20(n.weth).balanceOf(trader);
        g = gasleft();
        _urExactOut(_key(n, d.hookB), qB, aB, hdB, block.timestamp);
        console2.log("LIVE01| UR sell via hook B, call gas", g - gasleft());
        vm.stopPrank();
        assertEq(w0 - IERC20(n.weth).balanceOf(trader), aB, "B: trader paid the quote");
        _assertParts(s, d.hookB, 1, qB, xB);
        _assertBacked(s);
        for (uint256 i; i < 3; ++i) {
            (,,,, uint256 e,) = s.lpState(lps[i]);
            assertEq(e, xA[i] + xB[i], "E = parts of both hooks' quotes in the one shard");
        }

        // ---- recycle both through the UniversalRouter (USDC in, exact W out)
        (,,, uint256 pA,,) = s.commitmentOf(d.hookA, 1);
        uint256 backA = IHookAOps(d.hookA).recycleQuote(pA);
        address[] memory sh = new address[](1);
        sh[0] = d.shard;
        vm.startPrank(trader);
        g = gasleft();
        _urBuyW(_key(n, d.hookA), pA, backA, abi.encode(uint256(1), uint256(1), sh), block.timestamp);
        console2.log("LIVE01| UR recycle via hook A, call gas", g - gasleft());
        (, uint256 qRef,, uint256 pB,,) = s.commitmentOf(d.hookB, 1);
        uint256 backB = IHookBOps(d.hookB).recycleQuote(pB, qRef);
        _urBuyW(
            _key(n, d.hookB),
            pB,
            backB,
            abi.encode(uint256(11), uint256(1), sh, backB, block.timestamp),
            block.timestamp
        );
        vm.stopPrank();
        _assertBacked(s);
        for (uint256 i; i < 3; ++i) {
            (,,,, uint256 e,) = s.lpState(lps[i]);
            assertEq(e, 0, "recycled: nothing committed");
        }

        // ---- a third quote (hook B) recovered in kind after its TTL by anyone
        uint256 a3 = IHookBOps(d.hookB).sellQuote(1500e6);
        vm.prank(trader);
        _urExactOut(_key(n, d.hookB), 1500e6, a3, abi.encode(uint256(10), a3, block.timestamp), block.timestamp);
        vm.warp(block.timestamp + IHookBOps(d.hookB).TTL() + 1);
        vm.prank(address(0xBEEF));
        s.recover(d.hookB, 2);
        _assertBacked(s);

        // ---- after the lot (fork-local warp), every LP exits and redeems claims for tokens
        vm.warp(block.timestamp + 86_400);
        for (uint256 i; i < 3; ++i) {
            address lp = lps[i];
            vm.startPrank(lp);
            (uint256 p0, uint256 p1) = s.redeem(1e6);
            assertGe(p0 + p1, 0);
            IPoolManager(n.manager).approve(d.gateway, uint256(uint160(n.usdc)), p0);
            IGatewayOps(d.gateway).redeemClaims(Currency.wrap(n.usdc), p0, lp);
            if (p1 != 0) {
                IPoolManager(n.manager).approve(d.gateway, uint256(uint160(n.weth)), p1);
                IGatewayOps(d.gateway).redeemClaims(Currency.wrap(n.weth), p1, lp);
            }
            vm.stopPrank();
            assertEq(IERC20(n.usdc).balanceOf(lp), p0, "USDC tokens back");
            assertEq(IERC20(n.weth).balanceOf(lp), p1, "WETH tokens back");
            // Value: principal plus net spread (W at the mid counts at least its sale value).
            console2.log("LIVE01| LP", i, p0, p1);
        }
        (uint256[2] memory b,, uint256[2] memory o, uint256 open,) = s.totals();
        assertEq(b[0] + b[1] + o[0] + o[1] + open, 0, "shard empty");
        assertEq(IPoolManager(n.manager).balanceOf(d.shard, uint256(uint160(n.usdc))), 0, "no USDC claims left");
        assertEq(IPoolManager(n.manager).balanceOf(d.shard, uint256(uint160(n.weth))), 0, "no WETH claims left");
    }

    // ------------------------------------------------------------------ helpers
    function _fund(address who, uint256 u, uint256 w) internal {
        _give(n.usdc, who, u);
        _give(n.weth, who, w);
        vm.startPrank(who);
        IERC20(n.usdc).approve(n.permit2, type(uint256).max);
        IERC20(n.weth).approve(n.permit2, type(uint256).max);
        IPermit2Approve(n.permit2).approve(n.usdc, n.universalRouter, type(uint160).max, type(uint48).max);
        IPermit2Approve(n.permit2).approve(n.weth, n.universalRouter, type(uint160).max, type(uint48).max);
        vm.stopPrank();
    }

    function _gatewayDeposit(address lp, uint256 a0) internal {
        _give(n.usdc, lp, a0);
        vm.startPrank(lp);
        IERC20(n.usdc).approve(d.gateway, a0);
        IGatewayOps(d.gateway).mintClaims(Currency.wrap(n.usdc), a0, lp);
        IPoolManager(n.manager).approve(d.shard, uint256(uint160(n.usdc)), a0);
        IShardOps(d.shard).deposit(a0, 0);
        vm.stopPrank();
    }

    /// @dev Sell W for USDC, exact input (zeroForOne when W is currency0).
    function _urExactIn(PoolKey memory k, uint256 aIn, uint256 minOut, bytes memory hd, uint256 deadline) internal {
        bytes memory actions =
            abi.encodePacked(uint8(Actions.SWAP_EXACT_IN_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL));
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(ExactInSingle(k, _wIs0(), uint128(aIn), uint128(minOut), 0, hd));
        params[1] = abi.encode(Currency.wrap(n.weth), aIn);
        params[2] = abi.encode(Currency.wrap(n.usdc), minOut);
        _ur(actions, params, deadline);
    }

    /// @dev Sell W for exactly `out` USDC.
    function _urExactOut(PoolKey memory k, uint256 out, uint256 maxIn, bytes memory hd, uint256 deadline) internal {
        bytes memory actions =
            abi.encodePacked(uint8(Actions.SWAP_EXACT_OUT_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL));
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(ExactOutSingle(k, _wIs0(), uint128(out), uint128(maxIn), 0, hd));
        params[1] = abi.encode(Currency.wrap(n.weth), maxIn);
        params[2] = abi.encode(Currency.wrap(n.usdc), out);
        _ur(actions, params, deadline);
    }

    /// @dev Buy exactly `aOut` W with at most `maxIn` USDC (a recycle; zeroForOne when USDC is currency0).
    function _urBuyW(PoolKey memory k, uint256 aOut, uint256 maxIn, bytes memory hd, uint256 deadline) internal {
        bytes memory actions =
            abi.encodePacked(uint8(Actions.SWAP_EXACT_OUT_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL));
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(ExactOutSingle(k, !_wIs0(), uint128(aOut), uint128(maxIn), 0, hd));
        params[1] = abi.encode(Currency.wrap(n.usdc), maxIn);
        params[2] = abi.encode(Currency.wrap(n.weth), aOut);
        _ur(actions, params, deadline);
    }

    function _ur(bytes memory actions, bytes[] memory params, uint256 deadline) internal {
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(actions, params);
        IUniversalRouter(n.universalRouter).execute(hex"10", inputs, deadline);
    }

    /// @dev Exact Rule X re-derived from public account state (see test/live01/Live01Base.sol `_expectedParts`).
    function _expectedParts(IShardOps s, uint256 q) internal view returns (uint256[] memory x) {
        uint256 m = lps.length;
        uint256[] memory w = new uint256[](m);
        uint256 sum;
        for (uint256 i; i < m; ++i) {
            (uint256 f0,, uint256 l0,, uint256 e,) = s.lpState(lps[i]);
            uint256 pos = 900_000 * (f0 - l0);
            uint256 neg = 100_000 * e;
            w[i] = pos > neg ? (pos - neg) / 1e6 : 0;
            sum += w[i];
        }
        x = new uint256[](m);
        uint256[] memory r = new uint256[](m);
        uint256 tot;
        for (uint256 i; i < m; ++i) {
            x[i] = q * w[i] / sum;
            r[i] = q * w[i] % sum;
            tot += x[i];
        }
        for (uint256 left = q - tot; left > 0; --left) {
            uint256 best = type(uint256).max;
            for (uint256 i; i < m; ++i) {
                if (w[i] == 0 || r[i] == type(uint256).max) continue;
                if (best == type(uint256).max || r[i] > r[best]) best = i;
            }
            r[best] = type(uint256).max;
            ++x[best];
        }
    }

    function _assertParts(IShardOps s, address hook, uint256 k, uint256 q, uint256[] memory x) internal view {
        (uint8 st, uint256 cq,,,,) = s.commitmentOf(hook, k);
        assertEq(st, 2, "filled in the shared shard");
        assertEq(cq, q);
        for (uint256 i; i < lps.length; ++i) {
            assertEq(s.partOf(hook, k, lps[i]), x[i], "part = exact Rule X");
        }
    }

    function _assertBacked(IShardOps s) internal view {
        (uint256[2] memory b,, uint256[2] memory o,,) = s.totals();
        assertGe(IPoolManager(n.manager).balanceOf(d.shard, uint256(uint160(n.usdc))), b[0] + o[0], "USDC unbacked");
        assertGe(IPoolManager(n.manager).balanceOf(d.shard, uint256(uint160(n.weth))), b[1] + o[1], "WETH unbacked");
    }
}

/// @notice Unichain Sepolia (1301) at block 69,343,252. Set UNICHAIN_SEPOLIA_RPC_URL (e.g. https://sepolia.unichain.org).
contract Live01UnichainSepoliaForkTest is Live01NetworkForkBase {
    function _net() internal pure override returns (Net memory) {
        return unichainSepolia();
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

/// @notice Ethereum Sepolia (11155111) at block 12,255,388, the L1 alternative. Set ETHEREUM_SEPOLIA_RPC_URL.
contract Live01EthereumSepoliaForkTest is Live01NetworkForkBase {
    function _net() internal pure override returns (Net memory) {
        return ethereumSepolia();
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

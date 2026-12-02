// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {Live01System} from "./Live01System.sol";

interface IERC20Min {
    function approve(address, uint256) external returns (bool);
}

interface IPermit2Min {
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
}

interface IURMin {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

interface IShardMin {
    function deposit(uint256 a0, uint256 a1) external;
    function redeem(uint256 frac) external returns (uint256, uint256);
    function request(uint256 frac) external returns (uint256, uint256, uint256);
    function complete(uint256 rid) external returns (uint256, uint256);
    function recover(address hook, uint256 k) external;
    function commitmentOf(address hook, uint256 k)
        external
        view
        returns (uint8 state, uint256 q, uint256 p0, uint256 p1, uint256 funders, uint256 deadline);
}

interface IHookQuotes {
    function sellQuote(uint256) external view returns (uint256);
    function recycleQuote(uint256) external view returns (uint256);
    function recycleQuote(uint256, uint256) external view returns (uint256);
}

interface IGatewayMin {
    function mintClaims(Currency c, uint256 amount, address to) external;
    function redeemClaims(Currency c, uint256 amount, address to) external;
}

/// @title Live01Deploy
/// @notice Stages of the two-hook deployment and demonstration. Read-only by default: `preflight` and `verify` only
///         simulate. Every state-changing stage refuses to run unless the environment names the network, the
///         environment kind, the signer, and the exact configuration the owner approved, and, for a public network,
///         a separate public-broadcast approval of that same configuration.
/// @dev Environment:
///      LIVE01_NETWORK        unichain-sepolia | ethereum-sepolia (selects the verified configuration; the chain id
///                            must match)
///      LIVE01_ENV            local-fork | public-testnet. local-fork requires an anvil node (`anvil_nodeInfo`
///                            answers); public-testnet requires that it does not.
///      LIVE01_SIGNER         address that signs (the deployer, an LP or the trader, per stage); the broadcast
///                            uses exactly this account, or fails
///      LIVE01_APPROVED_CONFIG  the config hash `preflight` prints (network + parameters)
///      LIVE01_PUBLIC_BROADCAST_APPROVED  same hash again; required only for public-testnet
///      LIVE01_MANIFEST       manifest path (written by `deploy`, read by every later stage)
///      LIVE01_SOURCE_COMMIT  git commit recorded in the manifest
///      Stage arguments are function parameters (`--sig "swapA(uint256,uint256,uint256)" ...`).
///      No private key is read or printed here; the signer comes from forge's own `--account`/`--private-key`.
contract Live01Deploy is Script, Live01System {
    /// @dev The canonical UniversalRouter v2.1.2's single-pool swap parameters (per-hop price floor 0 = off; the fork
    ///      tests executed trades with exactly these encodings). They are ABI-encoded as structs, with the outer offset the
    ///      router's calldata decoder expects.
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

    error NotApproved(string what);

    // ------------------------------------------------------------------ read-only stages
    /// @notice Network checks and the configuration hash to approve. Never broadcasts.
    function preflight() external view {
        (Net memory n, Params memory p) = _config();
        _preflight(n);
        console2.log("network", n.name, "chain", n.chainId);
        console2.log("sequencer feed configured", n.sequencer != address(0), "l2", n.l2);
        console2.log("CONFIG HASH");
        console2.logBytes32(configHash(n, p));
    }

    /// @notice Re-verifies a deployed manifest against the configuration (simulation only; do not broadcast).
    function verify() external {
        (Net memory n, Params memory p) = _config();
        Deployed memory d = _readManifest(vm.envString("LIVE01_MANIFEST"));
        _verify(n, p, d);
        console2.log("verified", n.name);
    }

    /// @notice keccak256 of the network configuration and the protocol parameters.
    function configHash(Net memory n, Params memory p) public pure returns (bytes32) {
        return keccak256(abi.encode(n, p));
    }

    // ------------------------------------------------------------------ deployment
    /// @notice Deploys, verifies in simulation, and writes the manifest.
    function deploy() external {
        (Net memory n, Params memory p) = _config();
        address signer = _authorize(n, p);
        _preflight(n);
        uint256 startBlock = block.number;
        vm.startBroadcast(signer);
        Deployed memory d = _deploy(n, p, signer);
        vm.stopBroadcast();
        _verify(n, p, d); // twins are simulation-only (after stopBroadcast)
        _writeManifest(vm.envString("LIVE01_MANIFEST"), vm.envString("LIVE01_ENV"), n, p, d, startBlock, true);
        console2.log("hookA", d.hookA);
        console2.log("hookB", d.hookB);
        console2.log("shard", d.shard);
    }

    // ------------------------------------------------------------------ LP stages
    /// @notice The signer (an LP) converts `a0` raw USDC to claims through the gateway and deposits them in the shard.
    function lpDeposit(uint256 a0) external {
        (Net memory n,, Deployed memory d, address s) = _opContext();
        vm.startBroadcast(s);
        IERC20Min(n.usdc).approve(d.gateway, a0);
        IGatewayMin(d.gateway).mintClaims(Currency.wrap(n.usdc), a0, s);
        IPoolManager(n.manager).approve(d.shard, uint256(uint160(n.usdc)), a0);
        IShardMin(d.shard).deposit(a0, 0);
        vm.stopBroadcast();
    }

    /// @notice Anyone adds the shard to the router (after its capacity reaches the router's minimum weight).
    function joinRouter() external {
        (,, Deployed memory d, address s) = _opContext();
        vm.startBroadcast(s);
        (bool ok, bytes memory r) = d.router.call(abi.encodeWithSignature("join(address)", d.shard));
        vm.stopBroadcast();
        if (!ok) _bubble(r);
    }

    /// @notice The signer (an LP) exits `frac` ppm of its unlocked tokens and redeems the claims it receives.
    function lpRedeem(uint256 frac) external {
        (Net memory n,, Deployed memory d, address s) = _opContext();
        vm.startBroadcast(s);
        (uint256 p0, uint256 p1) = IShardMin(d.shard).redeem(frac);
        if (p0 != 0) {
            IPoolManager(n.manager).approve(d.gateway, uint256(uint160(n.usdc)), p0);
            IGatewayMin(d.gateway).redeemClaims(Currency.wrap(n.usdc), p0, s);
        }
        if (p1 != 0) {
            IPoolManager(n.manager).approve(d.gateway, uint256(uint160(n.weth)), p1);
            IGatewayMin(d.gateway).redeemClaims(Currency.wrap(n.weth), p1, s);
        }
        vm.stopBroadcast();
        console2.log("redeemed USDC, WETH", p0, p1);
    }

    // ------------------------------------------------------------------ trader stages (UniversalRouter)
    /// @notice One-time Permit2 approvals of the signer (trader) for the UniversalRouter, bounded by `maxU`/`maxW`
    ///         and an expiry of `ttl` seconds.
    function traderApprove(uint160 maxU, uint160 maxW, uint48 ttl) external {
        (Net memory n,,, address s) = _opContext();
        vm.startBroadcast(s);
        IERC20Min(n.usdc).approve(n.permit2, maxU);
        IERC20Min(n.weth).approve(n.permit2, maxW);
        IPermit2Min(n.permit2).approve(n.usdc, n.universalRouter, maxU, uint48(block.timestamp) + ttl);
        IPermit2Min(n.permit2).approve(n.weth, n.universalRouter, maxW, uint48(block.timestamp) + ttl);
        vm.stopBroadcast();
    }

    /// @notice Hook A sell: exactly `aIn` raw WETH in, at least `minOut` raw USDC out, by now + `ttl` seconds.
    function swapA(uint256 aIn, uint256 minOut, uint256 ttl) external {
        (Net memory n,, Deployed memory d, address s) = _opContext();
        console2.log("hook A quote now (raw USDC)", IHookQuotes(d.hookA).sellQuote(aIn));
        bytes memory actions =
            abi.encodePacked(uint8(Actions.SWAP_EXACT_IN_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL));
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(
            ExactInSingle(_key(n, d.hookA), false, uint128(aIn), uint128(minOut), 0, abi.encode(uint256(3)))
        );
        params[1] = abi.encode(Currency.wrap(n.weth), aIn);
        params[2] = abi.encode(Currency.wrap(n.usdc), minOut);
        _ur(n, s, actions, params, block.timestamp + ttl);
    }

    /// @notice Hook B sell: exactly `q` raw USDC out, at most `maxIn` raw WETH in (checked by the router and by the
    ///         hook), by now + `ttl` seconds.
    function swapB(uint256 q, uint256 maxIn, uint256 ttl) external {
        (Net memory n,, Deployed memory d, address s) = _opContext();
        console2.log("hook B charge now (raw WETH)", IHookQuotes(d.hookB).sellQuote(q));
        uint256 dl = block.timestamp + ttl;
        bytes memory actions =
            abi.encodePacked(uint8(Actions.SWAP_EXACT_OUT_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL));
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(
            ExactOutSingle(_key(n, d.hookB), false, uint128(q), uint128(maxIn), 0, abi.encode(uint256(10), maxIn, dl))
        );
        params[1] = abi.encode(Currency.wrap(n.weth), maxIn);
        params[2] = abi.encode(Currency.wrap(n.usdc), q);
        _ur(n, s, actions, params, dl);
    }

    /// @notice Recycle hook `which` (0 = A, 1 = B) quote k from the demo shard: buy its W back paying at most `maxIn`
    ///         raw USDC, by now + `ttl` seconds.
    function recycle(uint256 which, uint256 k, uint256 maxIn, uint256 ttl) external {
        (Net memory n,, Deployed memory d, address s) = _opContext();
        address hook = which == 0 ? d.hookA : d.hookB;
        (, uint256 q,, uint256 p1,,) = IShardMin(d.shard).commitmentOf(hook, k);
        address[] memory sh = new address[](1);
        sh[0] = d.shard;
        uint256 dl = block.timestamp + ttl;
        bytes memory hd = which == 0 ? abi.encode(uint256(1), k, sh) : abi.encode(uint256(11), k, sh, maxIn, dl);
        console2.log(
            "buy-back charge now (raw USDC)",
            which == 0 ? IHookQuotes(hook).recycleQuote(p1) : IHookQuotes(hook).recycleQuote(p1, q)
        );
        bytes memory actions =
            abi.encodePacked(uint8(Actions.SWAP_EXACT_OUT_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL));
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(ExactOutSingle(_key(n, hook), true, uint128(p1), uint128(maxIn), 0, hd));
        params[1] = abi.encode(Currency.wrap(n.usdc), maxIn);
        params[2] = abi.encode(Currency.wrap(n.weth), p1);
        _ur(n, s, actions, params, dl);
    }

    /// @notice Anyone settles hook `which`'s quote k in kind after its deadline.
    function recover(uint256 which, uint256 k) external {
        (,, Deployed memory d, address s) = _opContext();
        vm.startBroadcast(s);
        IShardMin(d.shard).recover(which == 0 ? d.hookA : d.hookB, k);
        vm.stopBroadcast();
    }

    // ------------------------------------------------------------------ internals
    function _ur(Net memory n, address s, bytes memory actions, bytes[] memory params, uint256 deadline) internal {
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(actions, params);
        vm.startBroadcast(s);
        IURMin(n.universalRouter).execute(hex"10", inputs, deadline);
        vm.stopBroadcast();
    }

    function _config() internal view returns (Net memory n, Params memory p) {
        bytes32 net = keccak256(bytes(vm.envString("LIVE01_NETWORK")));
        if (net == keccak256("unichain-sepolia")) n = unichainSepolia();
        else if (net == keccak256("ethereum-sepolia")) n = ethereumSepolia();
        else revert NotApproved("LIVE01_NETWORK");
        if (block.chainid != n.chainId) revert WrongChain(n.chainId, block.chainid);
        p = rc2Params();
    }

    /// @dev The deliberate-authorization gate of every state-changing stage. Returns the signer.
    function _authorize(Net memory n, Params memory p) internal returns (address signer) {
        bytes32 h = configHash(n, p);
        if (vm.envBytes32("LIVE01_APPROVED_CONFIG") != h) revert NotApproved("LIVE01_APPROVED_CONFIG");
        bytes32 env = keccak256(bytes(vm.envString("LIVE01_ENV")));
        bool anvil = _isAnvil();
        if (env == keccak256("local-fork")) {
            if (!anvil) revert NotApproved("local-fork requires an anvil node");
        } else if (env == keccak256("public-testnet")) {
            if (anvil) revert NotApproved("public-testnet on an anvil node");
            if (vm.envOr("LIVE01_PUBLIC_BROADCAST_APPROVED", bytes32(0)) != h) {
                revert NotApproved("LIVE01_PUBLIC_BROADCAST_APPROVED");
            }
        } else {
            revert NotApproved("LIVE01_ENV");
        }
        signer = vm.envAddress("LIVE01_SIGNER");
    }

    function _opContext() internal returns (Net memory n, Params memory p, Deployed memory d, address signer) {
        (n, p) = _config();
        signer = _authorize(n, p);
        d = _readManifest(vm.envString("LIVE01_MANIFEST"));
    }

    /// @dev Whether the RPC is an anvil node: `anvil_nodeInfo` exists only there.
    function _isAnvil() internal returns (bool) {
        try vm.rpc("anvil_nodeInfo", "[]") returns (bytes memory) {
            return true;
        } catch {
            return false;
        }
    }

    function _readManifest(string memory path) internal view returns (Deployed memory d) {
        string memory j = vm.readFile(path);
        d.shardImpl = vm.parseJsonAddress(j, ".contracts.shardImplementation.address");
        d.sleeveImpl = vm.parseJsonAddress(j, ".contracts.sleeveImplementation.address");
        d.factory = vm.parseJsonAddress(j, ".contracts.shardFactory.address");
        d.router = vm.parseJsonAddress(j, ".contracts.fairRouter.address");
        d.adapter = vm.parseJsonAddress(j, ".contracts.priceRiskAdapter.address");
        d.hookA = vm.parseJsonAddress(j, ".contracts.hookA_FairShardHook.address");
        d.hookB = vm.parseJsonAddress(j, ".contracts.hookB_ImpactShardHook.address");
        d.gateway = vm.parseJsonAddress(j, ".contracts.claimGateway.address");
        d.shard = vm.parseJsonAddress(j, ".contracts.shard.address");
        d.saltA = vm.parseJsonBytes32(j, ".contracts.saltA");
        d.saltB = vm.parseJsonBytes32(j, ".contracts.saltB");
    }

    function _bubble(bytes memory r) internal pure {
        assembly ("memory-safe") {
            revert(add(r, 32), mload(r))
        }
    }
}

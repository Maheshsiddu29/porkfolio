// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IERC6909Claims} from "@uniswap/v4-core/src/interfaces/external/IERC6909Claims.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Live01Deploy, IERC20Min, IShardMin, IGatewayMin} from "../live01/Live01Deploy.s.sol";
import {ILiveFactory, ILiveShardImpl} from "../live01/Live01System.sol";
import {IMarketRiskAdapter} from "../../src/interfaces/IMarketRiskAdapter.sol";
import {IAggregatorV3} from "../../src/interfaces/IAggregatorV3.sol";

interface IERC20View {
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
}

interface IFactoryView {
    function shardCount() external view returns (uint256);
    function shards(uint256) external view returns (address);
    function nonceOf(address) external view returns (uint256);
}

interface IShardView {
    function idxOfLp(address) external view returns (uint256);
}

interface IRouterView {
    function posOf(address) external view returns (uint256);
    function isActive(address) external view returns (bool);
    function poke(address) external returns (bool);
}

/// @title Live02Deploy
/// @notice Resumable form of the LIVE-01B demo deployment and demonstration. The single 15-transaction `deploy()` of
///         `Live01Deploy` is split into seven deployer stages, each of which skips whatever already exists, so that a
///         transaction that fails or never lands is retried by re-running its stage without redeploying contracts
///         that succeeded. The operator stages (funding, LP deposit and exit, joining the router, recovery) are made
///         idempotent the same way. Trades (`swapA`, `swapB`, `recycle`) and `traderApprove` are inherited unchanged:
///         each trade is one atomic transaction and the approvals set absolute values, so re-running them is safe.
/// @dev What a stage knows about earlier stages comes from the deployment ledger (LIVE02_LEDGER), which only
///      `script/live02/ledger.py` writes, from transaction receipts it fetches from the RPC. A stage never records
///      anything itself, so a simulated transaction that was not mined can never appear as deployed.
///
///      Resume guard: every deployer stage requires the deployer's current nonce to equal the ledger's
///      `nonces.deployer`, i.e. every transaction the deployer has mined is in the ledger. This is what makes the
///      nonce-dependent parts safe: the implementations name the factory's predicted CREATE address, and a CREATE
///      address is only reproducible if no unrecorded transaction moved the nonce.
///
///      Idempotency per stage (what is checked on chain or in the ledger before sending):
///        stageTokens     ledger: pUSD, pETH (CREATE)
///        stageCore       ledger: shard and sleeve implementations, factory; `corePlan` decides what to (re)send
///        stagePeriphery  ledger: router, adapter, gateway (CREATE)
///        stageHooks      chain: code at the mined CREATE2 address (`mineHook`: deterministic from the init code)
///        stageRegister   chain: `hookIdOf` (A must be id 1, B id 2)
///        stagePools      chain: slot0 of each pool
///        stageShard      chain: the factory's shard list (the shard is a deterministic clone)
///        finalize        read-only: full verification, then the manifest core (LIVE02_MANIFEST_CORE)
///      Every transaction a stage sends is announced first as `LIVE02 TX <label> <kind> <to> <creates>` (kind create,
///      create2 or call; `to` zero for a creation; `creates` the address the transaction is expected to create, zero
///      for a plain call). The ledger tool pairs these lines with the broadcast's transactions in order and checks each
///      against its receipt. Contracts a stage finds already deployed, or supersedes, are `LIVE02 NOTE` lines.
///      Environment: as `Live01Deploy`, plus LIVE02_LEDGER and, for `finalize`, LIVE02_MANIFEST_CORE.
contract Live02Deploy is Live01Deploy {
    using StateLibrary for IPoolManager;

    /// @notice What `stageCore` sends: all three core contracts, the sleeve and factory only, or the factory only.
    enum CorePlan {
        Full,
        SleeveAndFactory,
        FactoryOnly,
        Done
    }

    // ------------------------------------------------------------------ read-only
    /// @notice Live oracle check, simulation only: runs `preflight`, then creates the demo tokens and the production
    ///         adapter (same artifact and arguments as the deployment) inside the simulation and prints the adapter's
    ///         reading on the live feeds, each feed's answer and age, and the two providers' disagreement per asset.
    ///         Never broadcast it: it is meant to fail if run with `--broadcast` (no signer is authorized).
    function liveReading() external {
        (Net memory n, Params memory p) = _config();
        _preflight(n);
        console2.log("CONFIG HASH");
        console2.logBytes32(configHash(n, p));
        n = _deployDemoTokens(n, demoSpec(), address(0xdead)); // simulation only; the recipient is irrelevant
        IMarketRiskAdapter a = IMarketRiskAdapter(_create(A_ADAPTER, _adapterArgs(n)));
        IMarketRiskAdapter.Reading memory r = a.currentReference();
        console2.log("block, timestamp", block.number, block.timestamp);
        console2.log("adapter liveSources", r.liveSources);
        console2.log("adapter uncertaintyPips (hook cap)", r.uncertaintyPips, p.maxUncertaintyPips);
        console2.log("adapter valid for s", r.validUntil - block.timestamp);
        console2.log("adapter priceX96 (currency1 per currency0, raw)", r.priceX96);
        console2.log("pUSD is currency0", n.usdc < n.weth);
        (int256 cu, uint256 au) = _feedNow("chainlink USDC/USD", n.s0u);
        (int256 cw, uint256 aw) = _feedNow("chainlink ETH/USD", n.s0w);
        (int256 ru, uint256 bu) = _feedNow("redstone USDC/USD", n.s1u);
        (int256 rw, uint256 bw) = _feedNow("redstone ETH/USD", n.s1w);
        console2.log("USDC/USD disagreement pips (1e6 = 100%)", _gapPips(cu, ru, n.s0u.feed, n.s1u.feed));
        console2.log("ETH/USD disagreement pips", _gapPips(cw, rw, n.s0w.feed, n.s1w.feed));
        console2.log("ages s (cl usd, cl eth, rs usd, rs eth)", au, aw, bu);
        console2.log("                                       ", bw);
    }

    function _feedNow(string memory what, Feed memory f) internal view returns (int256 a, uint256 age) {
        uint256 t;
        (, a,, t,) = IAggregatorV3(f.feed).latestRoundData();
        age = block.timestamp - t;
        console2.log(what, uint256(a), IAggregatorV3(f.feed).decimals());
        console2.log("   age s, max age s, deviation pips", age, f.maxAge, f.deviationPips);
    }

    /// @dev |x - y| / min(x, y) in pips after scaling both answers to 18 decimals.
    function _gapPips(int256 x, int256 y, address fx, address fy) internal view returns (uint256) {
        uint256 a = uint256(x) * 10 ** (18 - IAggregatorV3(fx).decimals());
        uint256 b = uint256(y) * 10 ** (18 - IAggregatorV3(fy).decimals());
        (uint256 hi, uint256 lo) = a > b ? (a, b) : (b, a);
        return (hi - lo) * 1e6 / lo;
    }

    // ------------------------------------------------------------------ deployer stages
    /// @notice pUSD and pETH, each with its whole fixed supply to the deployer. Skips a token the ledger records.
    function stageTokens() external {
        (,, address s, string memory j) = _deployerStage();
        DemoSpec memory sp = demoSpec();
        if (!_has(j, "pUSD")) {
            _announceCreate("pUSD", s);
            vm.startBroadcast(s);
            _create(A_TOKEN, abi.encode(sp.usdName, sp.usdSymbol, uint8(6), sp.usdSupply, s));
            vm.stopBroadcast();
        }
        if (!_has(j, "pETH")) {
            _announceCreate("pETH", s);
            vm.startBroadcast(s);
            _create(A_TOKEN, abi.encode(sp.ethName, sp.ethSymbol, uint8(18), sp.ethSupply, s));
            vm.stopBroadcast();
        }
        _done("tokens");
    }

    /// @notice Shard implementation, sleeve implementation and factory. The implementations take the factory's
    ///         address as a constructor argument, predicted from the deployer's nonce, so the three are coupled.
    /// @dev See `corePlan`. Implementations left behind by a superseded attempt are announced as orphans; they hold
    ///      nothing and nothing refers to them.
    function stageCore() external {
        (Net memory n, Params memory p, address s, string memory j) = _deployerStage();
        n = _ledgerAssets(n, j);
        uint256 nonce = vm.getNonce(s);
        address shardImpl = _has(j, "shardImplementation") ? _at(j, "shardImplementation") : address(0);
        address sleeveImpl = _has(j, "sleeveImplementation") ? _at(j, "sleeveImplementation") : address(0);
        CorePlan plan = corePlan(
            _has(j, "shardFactory"),
            shardImpl == address(0) ? address(0) : _implFactory(shardImpl),
            sleeveImpl == address(0) ? address(0) : _implFactory(sleeveImpl),
            vm.computeCreateAddress(s, nonce),
            vm.computeCreateAddress(s, nonce + 1)
        );
        console2.log("core plan (0 full, 1 sleeve+factory, 2 factory, 3 done)", uint256(plan));
        if (plan == CorePlan.Done) return _done("core");
        (Currency cu, Currency cw) = (Currency.wrap(n.usdc), Currency.wrap(n.weth));
        address predicted = plan == CorePlan.Full ? vm.computeCreateAddress(s, nonce + 2) : _implFactory(shardImpl);
        if (plan == CorePlan.Full) {
            if (shardImpl != address(0)) _note("superseded", "shardImplementation", shardImpl);
            if (sleeveImpl != address(0)) _note("superseded", "sleeveImplementation", sleeveImpl);
            _announceCreate("shardImplementation", s);
            vm.startBroadcast(s);
            shardImpl = _create(A_SHARD, abi.encode(n.manager, predicted, cu.toId(), cw.toId(), p.pendCap, p.minValue));
            vm.stopBroadcast();
        }
        if (plan != CorePlan.FactoryOnly) {
            _announceCreate("sleeveImplementation", s);
            vm.startBroadcast(s);
            sleeveImpl = _create(A_SLEEVE, abi.encode(n.manager, predicted, cu));
            vm.stopBroadcast();
        }
        _announceCreate("shardFactory", s);
        vm.startBroadcast(s);
        address f = _create(A_FACTORY, abi.encode(n.manager, n.usdc, shardImpl, sleeveImpl));
        vm.stopBroadcast();
        if (f != predicted) revert Mismatch("factory address");
        _done("core");
    }

    /// @notice Decides what `stageCore` sends, from what the ledger records and the deployer's next CREATE addresses.
    /// @param hasFactory The ledger records the factory.
    /// @param shardImplFactory The factory address the recorded shard implementation names (zero if none recorded).
    /// @param sleeveImplFactory The factory address the recorded sleeve implementation names (zero if none recorded).
    /// @param next0 The deployer's next CREATE address (current nonce).
    /// @param next1 The CREATE address after it (nonce + 1).
    /// @return plan Done if the factory exists. FactoryOnly if both implementations exist, name the same factory, and
    ///         that factory is exactly the next CREATE address. SleeveAndFactory if only the shard implementation
    ///         exists and its factory is the address after the next one (the sleeve takes the next). Otherwise Full:
    ///         the recorded implementations can no longer be paired with a factory and are superseded.
    function corePlan(
        bool hasFactory,
        address shardImplFactory,
        address sleeveImplFactory,
        address next0,
        address next1
    ) public pure returns (CorePlan plan) {
        if (hasFactory) return CorePlan.Done;
        if (shardImplFactory == address(0)) return CorePlan.Full;
        if (sleeveImplFactory != address(0)) {
            return
                sleeveImplFactory == shardImplFactory && shardImplFactory == next0
                    ? CorePlan.FactoryOnly
                    : CorePlan.Full;
        }
        return shardImplFactory == next1 ? CorePlan.SleeveAndFactory : CorePlan.Full;
    }

    /// @notice Router, price adapter (its constructor reads the feeds' decimals) and claim gateway; each skipped if
    ///         the ledger records it.
    function stagePeriphery() external {
        (Net memory n, Params memory p, address s, string memory j) = _deployerStage();
        n = _ledgerAssets(n, j);
        address f = _at(j, "shardFactory");
        if (!_has(j, "fairRouter")) {
            _announceCreate("fairRouter", s);
            vm.startBroadcast(s);
            _create(A_ROUTER, abi.encode(f, p.routerDepth, p.minWeight));
            vm.stopBroadcast();
        }
        if (!_has(j, "priceRiskAdapter")) {
            _announceCreate("priceRiskAdapter", s);
            vm.startBroadcast(s);
            _create(A_ADAPTER, _adapterArgs(n));
            vm.stopBroadcast();
        }
        if (!_has(j, "claimGateway")) {
            _announceCreate("claimGateway", s);
            vm.startBroadcast(s);
            _create(A_GATEWAY, abi.encode(n.manager));
            vm.stopBroadcast();
        }
        _done("periphery");
    }

    /// @notice Hooks A and B through the CREATE2 deployer. The salt and address are mined from the bytecode and the
    ///         constructor arguments alone (`mineHook`), so a re-run finds the same address and skips a hook whose code
    ///         is already there.
    /// @dev Anyone can submit the same init code to the CREATE2 deployer; that yields the identical contract at the
    ///      same address, which `finalize` verifies like any other. Such a hook is announced as `found`.
    function stageHooks() external {
        (Net memory n, Params memory p, address s, string memory j) = _deployerStage();
        n = _ledgerAssets(n, j);
        Deployed memory d = _ledgerDeployed(j, false);
        _hook(s, j, "hookA_FairShardHook", A_HOOK_A, _hookAArgs(n, p, d));
        _hook(s, j, "hookB_ImpactShardHook", A_HOOK_B, _hookBArgs(n, p, d));
        _done("hooks");
    }

    /// @notice Registers hook A (id 1) and hook B (id 2) with the factory, each only if not yet registered.
    function stageRegister() external {
        (,, address s, string memory j) = _deployerStage();
        Deployed memory d = _ledgerDeployed(j, false);
        ILiveFactory f = ILiveFactory(d.factory);
        bool a = f.hookIdOf(d.hookA) != 0;
        bool b = f.hookIdOf(d.hookB) != 0;
        if (!a && b) revert Mismatch("hook B registered before hook A");
        if (!a) {
            _announceCall("registerHook:A", d.factory, address(0));
            vm.broadcast(s);
            f.registerHook(d.hookA);
        }
        if (!b) {
            _announceCall("registerHook:B", d.factory, address(0));
            vm.broadcast(s);
            f.registerHook(d.hookB);
        }
        if (f.hookIdOf(d.hookA) != 1 || f.hookIdOf(d.hookB) != 2) revert Mismatch("hook ids");
        _done("register");
    }

    /// @notice Initializes the two pools (fee 0, tick spacing 60, price 1), each only if uninitialized.
    /// @dev The hooks refuse liquidity and price every swap themselves, so a pool initialized by someone else at
    ///      another price behaves the same; only initialization itself is checked.
    function stagePools() external {
        (Net memory n,, address s, string memory j) = _deployerStage();
        n = _ledgerAssets(n, j);
        Deployed memory d = _ledgerDeployed(j, false);
        for (uint256 i; i < 2; ++i) {
            address h = i == 0 ? d.hookA : d.hookB;
            (uint160 sp,,,) = IPoolManager(n.manager).getSlot0(_key(n, h).toId());
            if (sp != 0) continue;
            _announceCall(i == 0 ? "initialize:A" : "initialize:B", n.manager, address(0));
            vm.broadcast(s);
            IPoolManager(n.manager).initialize(_key(n, h), SQRT_PRICE_1_1);
        }
        _done("pools");
    }

    /// @notice Creates the demo shard (32 LP slots, accepts every registered hook), unless the deployer already
    ///         created one in this factory.
    /// @dev Shards are clones at CREATE2 addresses salted with (creator, creator's shard count), so the deployer's
    ///      first shard has a fixed address whoever else creates shards: `_firstShard`.
    function stageShard() external {
        (,, address s, string memory j) = _deployerStage();
        Deployed memory d = _ledgerDeployed(j, false);
        Params memory p = rc2Params();
        address want = _firstShard(d, s);
        if (IFactoryView(d.factory).nonceOf(s) != 0) {
            _note("found", "shard", want);
            return _done("shard");
        }
        _announceCall("shard", d.factory, want);
        vm.broadcast(s);
        address shard = ILiveFactory(d.factory).createShard(p.lpCap, true, 0);
        if (shard != want) revert Mismatch("shard address");
        _done("shard");
    }

    /// @notice Read-only: verifies the deployment the ledger describes (demo tokens, every runtime against a twin or
    ///         its masked artifact, bindings, hook bits and ids, pools, shard) and writes the manifest core.
    /// @dev Run without `--broadcast` (verification creates twins in the simulation). The ledger tool turns the core
    ///      into the receipt-backed manifest.
    function finalize() external {
        (Net memory n, Params memory p) = _config();
        string memory j = _ledger();
        _checkLedgerHeader(j, n, p);
        n = _ledgerAssets(n, j);
        Deployed memory d = _ledgerDeployed(j, true);
        _verifyDemoTokens(n, demoSpec());
        _verify(n, p, d);
        _writeManifest(
            vm.envString("LIVE02_MANIFEST_CORE"),
            vm.envString("LIVE01_ENV"),
            n,
            p,
            d,
            vm.parseJsonUint(j, ".startBlock"),
            true
        );
        // The configured (hash-covered) external contracts a client needs to trade: `ledger.py manifest` re-reads
        // their code and adds them to the receipt-backed manifest.
        console2.log(string.concat("LIVE02 EXTERNAL universalRouter ", vm.toString(n.universalRouter)));
        console2.log(string.concat("LIVE02 EXTERNAL permit2 ", vm.toString(n.permit2)));
        console2.log("LIVE02 VERIFIED", n.name);
    }

    // ------------------------------------------------------------------ idempotent operator stages
    /// @notice The treasury tops `to` up to `usd` raw pUSD and `eth` raw pETH by ordinary transfers; sends nothing
    ///         for an asset already at or above its target, so a re-run after a partial failure sends only the rest.
    function fund(address to, uint256 usd, uint256 eth) external {
        (Net memory n,,, address s) = _opContext();
        if (!n.demo) revert NotApproved("fund is for demo assets only");
        uint256 bu = IERC20View(n.usdc).balanceOf(to);
        uint256 be = IERC20View(n.weth).balanceOf(to);
        if (bu < usd) _ok(_tx(s, n.usdc, abi.encodeCall(IERC20Min.transfer, (to, usd - bu))));
        if (be < eth) _ok(_tx(s, n.weth, abi.encodeCall(IERC20Min.transfer, (to, eth - be))));
        console2.log("LIVE02 FUNDED pUSD, pETH", IERC20View(n.usdc).balanceOf(to), IERC20View(n.weth).balanceOf(to));
    }

    /// @notice Deposits `a0` raw pUSD for the signer, resuming a partial attempt: claims already minted are used,
    ///         approvals already sufficient are not re-sent. Refuses if the signer already has an account in the
    ///         shard and no minted claims are waiting (the deposit was made), unless LIVE02_ALLOW_REPEAT=true.
    function lpDepositR(uint256 a0) external {
        (Net memory n,, Deployed memory d, address s) = _opContext();
        uint256 id0 = uint256(uint160(n.usdc));
        uint256 c = IERC6909Claims(n.manager).balanceOf(s, id0);
        if (IShardView(d.shard).idxOfLp(s) != 0 && c < a0 && !vm.envOr("LIVE02_ALLOW_REPEAT", false)) {
            revert NotApproved("LP already deposited; set LIVE02_ALLOW_REPEAT=true for another deposit");
        }
        if (c < a0) {
            uint256 need = a0 - c;
            if (IERC20View(n.usdc).allowance(s, d.gateway) < need) {
                _ok(_tx(s, n.usdc, abi.encodeCall(IERC20Min.approve, (d.gateway, need))));
            }
            _tx(s, d.gateway, abi.encodeCall(IGatewayMin.mintClaims, (Currency.wrap(n.usdc), need, s)));
        }
        if (IERC6909Claims(n.manager).allowance(s, d.shard, id0) < a0) {
            _tx(s, n.manager, abi.encodeCall(IERC6909Claims.approve, (d.shard, id0, a0)));
        }
        _tx(s, d.shard, abi.encodeCall(IShardMin.deposit, (a0, 0)));
    }

    /// @notice Adds the shard to the router if it is not a member; re-activates it (`poke`) if it is dormant.
    function joinIfNeeded() external {
        (,, Deployed memory d, address s) = _opContext();
        IRouterView r = IRouterView(d.router);
        if (r.posOf(d.shard) == 0) {
            _tx(s, d.router, abi.encodeWithSignature("join(address)", d.shard));
        } else if (!r.isActive(d.shard)) {
            _tx(s, d.router, abi.encodeWithSignature("poke(address)", d.shard));
        }
        console2.log("LIVE02 ROUTER active", r.isActive(d.shard));
    }

    /// @notice Exits `frac` ppm of the signer's unlocked tokens and turns every claim the signer holds into tokens.
    ///         If claims are already waiting (an earlier attempt redeemed from the shard but did not finish), only
    ///         the claims are converted. A further exit needs a new stage label.
    /// @dev `RuleXShard.redeem` is not idempotent: each call exits `frac` of what is left. Claims alone cannot tell
    ///      "not yet redeemed" from "redeemed and already converted", so the ledger decides: `stage.sh` and
    ///      `calldata.sh` set LIVE02_REDEEM_RECORDED=true when this stage label already holds a successful `redeem`
    ///      receipt, and the redeem is then refused. Their `ledger.py check` refuses first if the signer has any mined
    ///      transaction the ledger does not hold, so an unrecorded redeem cannot slip past this check.
    function lpRedeemR(uint256 frac) external {
        (Net memory n,, Deployed memory d, address s) = _opContext();
        uint256 id0 = uint256(uint160(n.usdc));
        uint256 id1 = uint256(uint160(n.weth));
        IERC6909Claims pm = IERC6909Claims(n.manager);
        if (pm.balanceOf(s, id0) == 0 && pm.balanceOf(s, id1) == 0) {
            if (vm.envOr("LIVE02_REDEEM_RECORDED", false)) {
                revert NotApproved("this stage already redeemed and its claims are converted; use a new stage label");
            }
            _tx(s, d.shard, abi.encodeCall(IShardMin.redeem, (frac)));
        }
        uint256 c0 = pm.balanceOf(s, id0);
        uint256 c1 = pm.balanceOf(s, id1);
        if (c0 != 0) {
            if (pm.allowance(s, d.gateway, id0) < c0) {
                _tx(s, n.manager, abi.encodeCall(IERC6909Claims.approve, (d.gateway, id0, c0)));
            }
            _tx(s, d.gateway, abi.encodeCall(IGatewayMin.redeemClaims, (Currency.wrap(n.usdc), c0, s)));
        }
        if (c1 != 0) {
            if (pm.allowance(s, d.gateway, id1) < c1) {
                _tx(s, n.manager, abi.encodeCall(IERC6909Claims.approve, (d.gateway, id1, c1)));
            }
            _tx(s, d.gateway, abi.encodeCall(IGatewayMin.redeemClaims, (Currency.wrap(n.weth), c1, s)));
        }
        console2.log("LIVE02 REDEEMED pUSD, pETH", c0, c1);
    }

    /// @notice Settles hook `which`'s quote k in kind if it is filled and past its deadline; does nothing if it was
    ///         already recycled or recovered.
    function recoverDue(uint256 which, uint256 k) external {
        (,, Deployed memory d, address s) = _opContext();
        address hook = which == 0 ? d.hookA : d.hookB;
        (uint8 st,,,,, uint256 dl) = IShardMin(d.shard).commitmentOf(hook, k);
        console2.log("LIVE02 QUOTE state, deadline, now", st, dl, block.timestamp);
        if (st == 0) return;
        if (block.timestamp <= dl) revert NotApproved("quote not yet past its deadline");
        _tx(s, d.shard, abi.encodeCall(IShardMin.recover, (hook, k)));
    }

    // ------------------------------------------------------------------ internals
    /// @dev Common gate of the deployer stages: the configuration and broadcast approvals (`_authorize`), the
    ///      network checks (`_preflight`), a ledger for this network, configuration and deployer, and the resume
    ///      guard (the deployer's nonce equals the ledger's, so the ledger holds every mined deployer transaction).
    function _deployerStage() internal returns (Net memory n, Params memory p, address s, string memory j) {
        (n, p) = _config();
        s = _authorize(n, p);
        _preflight(n);
        j = _ledger();
        _checkLedgerHeader(j, n, p);
        if (vm.parseJsonAddress(j, ".accounts.deployer") != s) {
            revert NotApproved("signer is not the ledger's deployer");
        }
        uint256 want = vm.parseJsonUint(j, ".nonces.deployer");
        if (vm.getNonce(s) != want) {
            console2.log("deployer nonce on chain, in ledger", vm.getNonce(s), want);
            revert NotApproved("ledger out of sync with the deployer nonce: run ledger.py sync / add first");
        }
    }

    function _checkLedgerHeader(string memory j, Net memory n, Params memory p) internal pure {
        if (keccak256(bytes(vm.parseJsonString(j, ".network"))) != keccak256(bytes(n.name))) {
            revert NotApproved("ledger network");
        }
        if (vm.parseJsonUint(j, ".chainId") != n.chainId) revert NotApproved("ledger chain");
        if (vm.parseJsonBytes32(j, ".configHash") != configHash(n, p)) revert NotApproved("ledger config hash");
    }

    function _ledger() internal view returns (string memory) {
        return vm.readFile(vm.envString("LIVE02_LEDGER"));
    }

    function _has(string memory j, string memory name) internal view returns (bool) {
        return vm.keyExistsJson(j, string.concat(".contracts.", name));
    }

    function _at(string memory j, string memory name) internal view returns (address a) {
        a = vm.parseJsonAddress(j, string.concat(".contracts.", name, ".address"));
        if (a.code.length == 0) revert Mismatch(string.concat("no code at the ledger's ", name));
    }

    function _ledgerAssets(Net memory n, string memory j) internal view returns (Net memory) {
        n.usdc = _at(j, "pUSD");
        n.weth = _at(j, "pETH");
        return n;
    }

    /// @dev The deployment as far as the ledger records it; hooks and shard are required only when `complete`.
    function _ledgerDeployed(string memory j, bool complete) internal view returns (Deployed memory d) {
        d.shardImpl = _at(j, "shardImplementation");
        d.sleeveImpl = _at(j, "sleeveImplementation");
        d.factory = _at(j, "shardFactory");
        d.router = _at(j, "fairRouter");
        d.adapter = _at(j, "priceRiskAdapter");
        d.gateway = _at(j, "claimGateway");
        if (_has(j, "hookA_FairShardHook")) {
            d.hookA = _at(j, "hookA_FairShardHook");
            d.saltA = vm.parseJsonBytes32(j, ".contracts.hookA_FairShardHook.salt");
        }
        if (_has(j, "hookB_ImpactShardHook")) {
            d.hookB = _at(j, "hookB_ImpactShardHook");
            d.saltB = vm.parseJsonBytes32(j, ".contracts.hookB_ImpactShardHook.salt");
        }
        if (_has(j, "shard")) d.shard = _at(j, "shard");
        if (complete && (d.hookA == address(0) || d.hookB == address(0) || d.shard == address(0))) {
            revert Mismatch("ledger incomplete");
        }
    }

    function _implFactory(address impl) internal view returns (address) {
        return ILiveShardImpl(impl).factory();
    }

    function _hook(address s, string memory j, string memory label, string memory artifact, bytes memory args)
        internal
    {
        bytes memory init = abi.encodePacked(vm.getCode(artifact), args);
        (address hook, bytes32 salt) = mineHook(init);
        console2.log(string.concat("LIVE02 SALT ", label, " ", vm.toString(salt)));
        if (_has(j, label) && _at(j, label) != hook) revert Mismatch(string.concat("ledger ", label, " differs"));
        if (hook.code.length != 0) {
            _note("found", label, hook);
            return;
        }
        _announceTx(label, "create2", CREATE2_DEPLOYER, hook);
        vm.broadcast(s);
        (bool ok, bytes memory ret) = CREATE2_DEPLOYER.call(abi.encodePacked(salt, init));
        if (!ok || ret.length != 20 || address(bytes20(ret)) != hook) revert Mismatch("CREATE2 hook");
    }

    /// @notice The first salt whose CREATE2 address (canonical deployer, this init code) carries exactly the hooks'
    ///         permission bits, whether or not code is already there.
    /// @dev v4-periphery's `HookMiner.find` skips addresses that already hold code, so after a partial deployment it
    ///      returns a new salt and a re-run would deploy a second copy of a hook that exists. Ignoring code makes the
    ///      result a function of the init code alone: on a fresh chain it equals `HookMiner.find`'s; afterwards it
    ///      still names the hook that was deployed. Code at a CREATE2 address can only come from this init code.
    /// @param init Creation code with ABI-encoded constructor arguments.
    /// @return hook The hook's address.
    /// @return salt Its salt.
    function mineHook(bytes memory init) public pure returns (address hook, bytes32 salt) {
        bytes32 h = keccak256(init);
        for (uint256 i; i < 160_444; ++i) {
            hook = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), CREATE2_DEPLOYER, i, h)))));
            if (uint160(hook) & Hooks.ALL_HOOK_MASK == HOOK_FLAGS) return (hook, bytes32(i));
        }
        revert Mismatch("no hook salt");
    }

    /// @dev The deployer's first shard: the factory's clone of the implementation salted with (deployer, 0).
    function _firstShard(Deployed memory d, address s) internal pure returns (address) {
        return Clones.predictDeterministicAddress(d.shardImpl, keccak256(abi.encode(s, uint256(0))), d.factory);
    }

    function _announceCreate(string memory label, address s) internal view {
        _announceTx(label, "create", address(0), vm.computeCreateAddress(s, vm.getNonce(s)));
    }

    function _announceCall(string memory label, address to, address creates) internal pure {
        _announceTx(label, "call", to, creates);
    }

    function _announceTx(string memory label, string memory kind, address to, address creates) internal pure {
        console2.log(string.concat("LIVE02 TX ", label, " ", kind, " ", vm.toString(to), " ", vm.toString(creates)));
    }

    function _note(string memory what, string memory label, address a) internal pure {
        console2.log(string.concat("LIVE02 NOTE ", what, " ", label, " ", vm.toString(a)));
    }

    function _done(string memory stage) internal pure {
        console2.log(string.concat("LIVE02 STAGE ", stage, " simulated"));
    }
}

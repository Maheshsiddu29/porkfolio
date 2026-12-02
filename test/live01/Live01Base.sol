// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockV4Router} from "@uniswap/v4-periphery/test/mocks/MockV4Router.sol";
import {Rc2Base} from "../rc2/Rc2Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {FairShardHook} from "../../src/rc2/FairShardHook.sol";
import {ImpactShardHook} from "../../src/rc2/ImpactShardHook.sol";
import {ClaimGateway} from "../../src/periphery/ClaimGateway.sol";
import {IMarketRiskAdapter} from "../../src/interfaces/IMarketRiskAdapter.sol";

/// @notice Two-hook setup on the RC2 network (`Rc2Base`: real PoolManager, factory, shards, `FairRouter`, the unmodified
///         `PriceRiskAdapter` over mock feeds). Hook A is `FairShardHook` (exact-input sells, flat edge); hook B is
///         `ImpactShardHook` (exact-output sells, size-dependent edge, in-hook trader limits). Both are registered in
///         the same factory, attached to two distinct pools of the same (U, W) pair and routed by the same router.
///         LPs reach the shards through `ClaimGateway` (ERC-20 to ERC-6909 claims and back).
///         The feeds are mocks: this setup is for local unit and adversarial tests only; the fork suites
///         (test/live01/fork) use the real feeds and tokens.
abstract contract Live01Base is Rc2Base {
    uint256 internal constant EDGE_A = 10; // pips
    uint256 internal constant B_BASE = 10; // pips
    uint256 internal constant B_IMPACT = 40; // pips per B_SIZE
    uint256 internal constant B_SIZE = 10_000e6; // raw USDC
    uint256 internal constant B_MAX = 200; // pips: quotes up to 47,500 USDC

    FairShardHook internal hookA;
    ImpactShardHook internal hookB;
    PoolKey internal keyA;
    PoolKey internal keyB;
    ClaimGateway internal gateway;
    MockV4Router internal v4r;

    function _setUpLive() internal {
        _setUpRc2();
        hookA = _addFairHook(8, 12, padapter, EDGE_A);
        keyA = fkeys[0];
        (hookB, keyB) = _addImpactHook(padapter);
        gateway = new ClaimGateway(manager);
        v4r = new MockV4Router(manager);
    }

    function _addImpactHook(IMarketRiskAdapter adapter) internal returns (ImpactShardHook h, PoolKey memory k) {
        h = _deployImpactHook(adapter);
        factory.registerHook(address(h));
        k = _poolOf(address(h));
        manager.initialize(k, SQRT_PRICE_1_1);
    }

    /// @dev Deploys hook B at a flag-valid address without registering it.
    function _deployImpactHook(IMarketRiskAdapter adapter) internal returns (ImpactShardHook h) {
        address addr = address(uint160(HOOK_FLAGS) | (uint160(++hookSalt) << 120));
        uint256[3] memory limits = [uint256(8), 12, MAX_U];
        uint256[4] memory edge = [B_BASE, B_IMPACT, B_SIZE, B_MAX];
        deployCodeTo(
            "src/rc2/ImpactShardHook.sol:ImpactShardHook",
            abi.encode(manager, address(factory), frouter, adapter, limits, edge, cU, cW),
            addr
        );
        h = ImpactShardHook(addr);
    }

    function _poolOf(address hook) internal view returns (PoolKey memory) {
        (Currency c0, Currency c1) = uIs0 ? (cU, cW) : (cW, cU);
        return PoolKey(c0, c1, 0, 60, IHooks(hook));
    }

    // ------------------------------------------------------------------ LPs through the gateway
    /// @dev An LP with real token balances: mints the tokens, converts them to claims through the gateway (exact
    ///      ERC-20 allowance), approves the shard for exactly the deposit and deposits.
    function _lpDeposit(RuleXShard s, address lp, uint256 a0, uint256 a1) internal {
        _mintTokens(lp, a0, a1);
        vm.startPrank(lp);
        if (a0 != 0) {
            IERC20(address(tU)).approve(address(gateway), a0);
            gateway.mintClaims(cU, a0, lp);
            manager.approve(address(s), idU, a0);
        }
        if (a1 != 0) {
            IERC20(address(tW)).approve(address(gateway), a1);
            gateway.mintClaims(cW, a1, lp);
            manager.approve(address(s), idW, a1);
        }
        s.deposit(a0, a1);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ swaps through PoolSwapTest
    function _swapB(bool inputIsW, int256 amountSpecified, bytes memory data) internal view returns (bytes memory) {
        return abi.encodeCall(
            PoolSwapTest.swap,
            (keyB, _swapParams(inputIsW, amountSpecified), PoolSwapTest.TestSettings(false, false), data)
        );
    }

    /// @dev Hook B sell of exactly q raw USDC, paying at most `maxIn` W, by `deadline`.
    function _sellBCall(uint256 q, uint256 maxIn, uint256 deadline) internal view returns (bytes memory) {
        return _swapB(true, int256(q), abi.encode(uint256(10), maxIn, deadline));
    }

    function _recycleBCall(uint256 k, address[] memory shards, uint256 aOut, uint256 maxIn, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        return _swapB(false, int256(aOut), abi.encode(uint256(11), k, shards, maxIn, deadline));
    }

    /// @dev Raw W held by hook `hook`'s quote k in `shards`.
    function _aOutOfHook(address hook, uint256 k, address[] memory shards) internal view returns (uint256 a) {
        for (uint256 i; i < shards.length; ++i) {
            (,,, uint256 p1,,) = RuleXShard(shards[i]).commitmentOf(hook, k);
            a += p1;
        }
    }

    // ------------------------------------------------------------------ independent Rule-X re-derivation
    /// @dev The funder parts exact Rule X assigns to q over `lps` (admission order = tie order), recomputed here from
    ///      the accounts' public state: w_i = max(0, floor((0.9 un_i - 0.1 E_i))) with un_i = free0 - lock0; parts
    ///      floor(q w_i / sum w) plus one unit each to the largest remainders, ties to the earlier-admitted LP. Valid
    ///      when no LP has a pending (not yet active) tranche.
    function _expectedParts(RuleXShard s, address[] memory lps, uint256 q) internal view returns (uint256[] memory x) {
        uint256 n = lps.length;
        uint256[] memory w = new uint256[](n);
        uint256 sum;
        for (uint256 i; i < n; ++i) {
            (uint256 f0,, uint256 l0,, uint256 e,) = s.lpState(lps[i]);
            uint256 un = f0 - l0;
            uint256 pos = 900_000 * un;
            uint256 neg = 100_000 * e;
            w[i] = pos > neg ? (pos - neg) / 1e6 : 0;
            sum += w[i];
        }
        x = new uint256[](n);
        uint256[] memory r = new uint256[](n);
        uint256 tot;
        for (uint256 i; i < n; ++i) {
            x[i] = q * w[i] / sum;
            r[i] = q * w[i] % sum;
            tot += x[i];
        }
        for (uint256 left = q - tot; left > 0; --left) {
            uint256 best = type(uint256).max;
            for (uint256 i; i < n; ++i) {
                if (w[i] == 0 || r[i] == type(uint256).max) continue;
                if (best == type(uint256).max || r[i] > r[best]) best = i;
            }
            r[best] = type(uint256).max;
            ++x[best];
        }
    }

    /// @dev Per-funder bound the ledger promises: E_i <= 0.9 (un_i + E_i) for every LP.
    function _assertExposureBound(RuleXShard s, address[] memory lps) internal view {
        for (uint256 i; i < lps.length; ++i) {
            (uint256 f0,, uint256 l0,, uint256 e,) = s.lpState(lps[i]);
            assertLe(e * 1e6, 900_000 * (f0 - l0 + e), "E above 0.9 of the LP's USDC");
        }
    }
}

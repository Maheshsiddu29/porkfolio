// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RcBase} from "./RcBase.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {ShardFactory} from "../../src/rc/ShardFactory.sol";
import {RoutedShardHook} from "../../src/rc/RoutedShardHook.sol";
import {MockLendingVault} from "./mocks/MockLendingVault.sol";

/// @notice Drives random interleavings of LP deposits and exits, routed swaps through two hooks across two lending
///         shards, buy-backs, lends, recalls, own exits, simulated vault income and loss, vault illiquidity and clock
///         moves. Every call either succeeds or fails with a revert the handler expects (counted per kind); any other
///         revert is re-raised so that `fail_on_revert` reports it.
contract RcHandler is Test {
    IPoolManager internal manager;
    PoolSwapTest internal swapRouter;
    RuleXShard[2] internal shards;
    LendingSleeve[2] internal sleeves;
    RoutedShardHook[2] internal hooks;
    PoolKey[2] internal keys;
    MockLendingVault internal vault;
    address internal controller;
    uint256 internal idU;
    bool internal uIs0;
    address[] public lps;

    mapping(bytes32 => uint256) internal callsOf;

    function calls(bytes32 k) external view returns (uint256) {
        return callsOf[k];
    }
    /// @dev Open filled quotes (hook index, k) that a buy-back may settle.
    uint256[2][] internal open;

    constructor(
        IPoolManager m,
        PoolSwapTest sr,
        RuleXShard[2] memory s,
        LendingSleeve[2] memory l,
        RoutedShardHook[2] memory h,
        PoolKey[2] memory k,
        MockLendingVault v,
        address c,
        uint256 idU_,
        bool uIs0_
    ) {
        manager = m;
        swapRouter = sr;
        shards = s;
        sleeves = l;
        hooks = h;
        keys = k;
        vault = v;
        controller = c;
        idU = idU_;
        uIs0 = uIs0_;
        for (uint256 i; i < 8; ++i) {
            lps.push(address(uint160(0x7000 + i)));
        }
    }

    function approveAll(IERC20 u, IERC20 w) external {
        u.approve(address(swapRouter), type(uint256).max);
        w.approve(address(swapRouter), type(uint256).max);
    }

    function _expected(bytes memory reason, bytes4[] memory ok) internal pure {
        bytes4 sel = reason.length >= 4 ? bytes4(reason) : bytes4(0);
        for (uint256 i; i < ok.length; ++i) {
            if (sel == ok[i]) return;
        }
        assembly ("memory-safe") {
            revert(add(reason, 32), mload(reason))
        }
    }

    function _contains(bytes memory data, bytes4 sel) internal pure returns (bool) {
        for (uint256 i; i + 4 <= data.length; ++i) {
            if (data[i] == sel[0] && data[i + 1] == sel[1] && data[i + 2] == sel[2] && data[i + 3] == sel[3]) {
                return true;
            }
        }
        return false;
    }

    function shardCount() external pure returns (uint256) {
        return 2;
    }

    function lpCount() external view returns (uint256) {
        return lps.length;
    }

    // ------------------------------------------------------------------ LP actions
    function deposit(uint256 who, uint256 si, uint256 amt) external {
        address lp = lps[who % lps.length];
        RuleXShard s = shards[si % 2];
        amt = bound(amt, 1000e6, 60_000e6);
        manager.transfer(lp, idU, amt);
        vm.startPrank(lp);
        manager.approve(address(s), idU, amt);
        try s.deposit(amt, 0) {
            ++callsOf[keccak256("deposit")];
        } catch (bytes memory r) {
            bytes4[] memory ok = new bytes4[](3);
            ok[0] = bytes4(keccak256("ShardFull()"));
            ok[1] = bytes4(keccak256("PendingCap()"));
            ok[2] = bytes4(keccak256("LotCap()"));
            _expected(r, ok);
            manager.transfer(address(this), idU, amt);
            ++callsOf[keccak256("deposit-refused")];
        }
        vm.stopPrank();
    }

    /// @dev The first handler LP at or after `who` that is an account of shard s (address(0) if none), so that exit
    ///      actions are not wasted on non-accounts.
    function _accountOf(RuleXShard s, uint256 who) internal view returns (address) {
        for (uint256 i; i < lps.length; ++i) {
            address lp = lps[(who % lps.length + i) % lps.length];
            if (s.idxOfLp(lp) != 0) return lp;
        }
        return address(0);
    }

    function _holderOf(LendingSleeve l, uint256 who) internal view returns (address) {
        for (uint256 i; i < lps.length; ++i) {
            address lp = lps[(who % lps.length + i) % lps.length];
            if (l.sharesOf(lp) != 0) return lp;
        }
        return address(0);
    }

    function redeem(uint256 who, uint256 si, uint256 frac) external {
        RuleXShard s = shards[si % 2];
        address lp = _accountOf(s, who);
        if (lp == address(0)) return;
        vm.prank(lp);
        s.redeem(bound(frac, 1, 1_000_000));
        ++callsOf[keccak256("redeem")];
    }

    function requestAndComplete(uint256 who, uint256 si, uint256 frac) external {
        RuleXShard s = shards[si % 2];
        address lp = _accountOf(s, who);
        if (lp == address(0)) return;
        vm.prank(lp);
        (uint256 rid,,) = s.request(bound(frac, 1, 1_000_000));
        if (rid == 0) return;
        vm.warp(vm.getBlockTimestamp() + 3600);
        s.complete(rid);
        ++callsOf[keccak256("request")];
    }

    // ------------------------------------------------------------------ swaps
    function routedSell(uint256 hi, uint256 q) external {
        hi %= 2;
        q = bound(q, 1, 60_000) * 3e6;
        address[] memory cands = new address[](2);
        cands[0] = address(shards[0]);
        cands[1] = address(shards[1]);
        bool zeroForOne = !uIs0;
        SwapParams memory p = SwapParams(
            zeroForOne,
            -int256(q * 1e18 / 3000e6),
            zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        );
        try swapRouter.swap(keys[hi], p, PoolSwapTest.TestSettings(false, false), abi.encode(uint256(3), cands)) {
            open.push([hi, hooks[hi].nonce()]);
            ++callsOf[keccak256("sell")];
        } catch (bytes memory r) {
            // the PoolManager wraps the hook's revert; only a refusal for lack of capacity is expected
            if (!_contains(r, bytes4(keccak256("Fragmented(uint256,uint256)")))) {
                assembly ("memory-safe") {
                    revert(add(r, 32), mload(r))
                }
            }
            ++callsOf[keccak256("sell-refused")];
        }
    }

    function buyBack(uint256 j) external {
        if (open.length == 0) return;
        j %= open.length;
        (uint256 hi, uint256 k) = (open[j][0], open[j][1]);
        open[j] = open[open.length - 1];
        open.pop();
        uint256 n;
        address[] memory sh = new address[](2);
        uint256 aOut;
        for (uint256 i; i < 2; ++i) {
            (uint8 st,,, uint256 p1,,) = shards[i].commitmentOf(address(hooks[hi]), k);
            if (st == 2) {
                sh[n++] = address(shards[i]);
                aOut += p1;
            }
        }
        if (n == 0) return;
        assembly ("memory-safe") {
            mstore(sh, n)
        }
        bool zeroForOne = uIs0;
        SwapParams memory p = SwapParams(
            zeroForOne, int256(aOut), zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        );
        swapRouter.swap(keys[hi], p, PoolSwapTest.TestSettings(false, false), abi.encode(uint256(1), k, sh));
        ++callsOf[keccak256("buyBack")];
    }

    function recoverExpired(uint256 j) external {
        if (open.length == 0) return;
        j %= open.length;
        (uint256 hi, uint256 k) = (open[j][0], open[j][1]);
        open[j] = open[open.length - 1];
        open.pop();
        vm.warp(vm.getBlockTimestamp() + 601);
        for (uint256 i; i < 2; ++i) {
            (uint8 st,,,,,) = shards[i].commitmentOf(address(hooks[hi]), k);
            if (st == 2) shards[i].recover(address(hooks[hi]), k);
        }
        ++callsOf[keccak256("recover")];
    }

    // ------------------------------------------------------------------ lending
    function lend(uint256 si, uint256 x) external {
        LendingSleeve l = sleeves[si % 2];
        RuleXShard s = shards[si % 2];
        uint256 U = s.lendable();
        uint256 P = l.totalPrincipal();
        uint256 room = (U + P) / 2 > P ? (U + P) / 2 - P : 0;
        if (room < 1e6) return;
        vm.prank(controller);
        try l.lend(bound(x, 1e6, room), 1) {
            ++callsOf[keccak256("lend")];
        } catch (bytes memory r) {
            bytes4[] memory ok = new bytes4[](2);
            ok[0] = LendingSleeve.OverLimit.selector; // maxDeposit 0 while deposits are paused
            ok[1] = LendingSleeve.CoarseShares.selector; // spec A-2: emptied vault holding income or donations
            _expected(r, ok);
            ++callsOf[keccak256("lend-refused")];
        }
    }

    function recall(uint256 si, uint256 r) external {
        LendingSleeve l = sleeves[si % 2];
        uint256 S = l.totalShares();
        if (S == 0) return;
        vm.prank(controller);
        try l.recall(bound(r, 1, S), 0) {
            ++callsOf[keccak256("recall")];
        } catch (bytes memory rr) {
            bytes4[] memory ok = new bytes4[](2);
            ok[0] = LendingSleeve.Illiquid.selector;
            ok[1] = MockLendingVault.Suspended.selector;
            _expected(rr, ok);
            ++callsOf[keccak256("recall-refused")];
        }
    }

    function exitOwn(uint256 who, uint256 si, uint256 r) external {
        LendingSleeve l = sleeves[si % 2];
        address lp = _holderOf(l, who);
        if (lp == address(0)) return;
        uint256 own = l.sharesOf(lp);
        vm.prank(lp);
        try l.exit(bound(r, 1, own), 0) {
            ++callsOf[keccak256("exit")];
        } catch (bytes memory rr) {
            bytes4[] memory ok = new bytes4[](3);
            ok[0] = LendingSleeve.Illiquid.selector;
            ok[1] = MockLendingVault.Suspended.selector;
            ok[2] = bytes4(keccak256("PendingCap()"));
            _expected(rr, ok);
            ++callsOf[keccak256("exit-refused")];
        }
    }

    // ------------------------------------------------------------------ environment
    function vaultIncome(uint256 amt) external {
        vault.accrue(bound(amt, 0, 5000e6));
        ++callsOf[keccak256("income")];
    }

    function vaultLoss(uint256 amt) external {
        uint256 bal = IERC20(vault.asset()).balanceOf(address(vault));
        if (bal == 0) return;
        vault.lose(bound(amt, 0, bal / 10));
        ++callsOf[keccak256("loss")];
    }

    function vaultLiquidity(uint256 l) external {
        uint256 k = l % 3;
        vault.setLiquidity(k == 0 ? type(uint256).max : (k == 1 ? 0 : bound(l, 1e6, 50_000e6)));
        vault.setDepositsPaused(l % 7 == 0);
    }

    function warp(uint256 dt) external {
        vm.warp(vm.getBlockTimestamp() + bound(dt, 1, 2 days));
    }
}

/// @notice Invariants of two lending shards and their sleeves under the handler's random interleavings
///         (docs/release/RC1_LENDING_ACCOUNTING_SPEC.md section 8, L1 to L7, and the shard's backing rule).
contract RcInvariantTest is RcBase {
    RcHandler internal handler;
    RuleXShard[2] internal sh;
    LendingSleeve[2] internal sl;

    function setUp() public {
        _setUpNetwork();
        _addHook(1);
        _addHook(1);
        (sh[0], sl[0]) = _lendingShard(8, 500_000);
        (sh[1], sl[1]) = _lendingShard(8, 500_000);
        RoutedShardHook[2] memory hs = [hookList[0], hookList[1]];
        PoolKey[2] memory ks = [keys[0], keys[1]];
        handler = new RcHandler(manager, swapRouter, sh, sl, hs, ks, vault, controller, idU, uIs0);
        manager.transfer(address(handler), idU, 1e30);
        _mintTokens(address(handler), 1e30, 1e40);
        handler.approveAll(IERC20(address(tU)), IERC20(address(tW)));
        for (uint256 i; i < 2; ++i) {
            _addLp(sh[i], 20_000e6, 0);
            router.join(address(sh[i]));
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        targetContract(address(handler));
        bytes4[] memory sel = new bytes4[](14);
        sel[0] = RcHandler.deposit.selector;
        sel[1] = RcHandler.redeem.selector;
        sel[2] = RcHandler.requestAndComplete.selector;
        sel[3] = RcHandler.routedSell.selector;
        sel[4] = RcHandler.buyBack.selector;
        sel[5] = RcHandler.recoverExpired.selector;
        sel[6] = RcHandler.lend.selector;
        sel[7] = RcHandler.recall.selector;
        sel[8] = RcHandler.exitOwn.selector;
        sel[9] = RcHandler.vaultIncome.selector;
        sel[10] = RcHandler.vaultLoss.selector;
        sel[11] = RcHandler.vaultLiquidity.selector;
        sel[12] = RcHandler.warp.selector;
        sel[13] = RcHandler.routedSell.selector; // swaps twice as often
        targetSelector(FuzzSelector({addr: address(handler), selectors: sel}));
    }

    /// @dev L3 plus the account identity: every raw unit of a shard's USDC backing belongs to an account's free balance
    ///      or to an unfilled pool, and physical claims cover backing plus owed, per asset.
    function invariant_shardBackingAndAccountIdentity() public view {
        for (uint256 i; i < 2; ++i) {
            RuleXShard s = sh[i];
            _assertBacked(s);
            (uint256[2] memory b, uint256[2] memory p,,,) = s.totals();
            uint256 sumFree;
            for (uint256 j; j < handler.lpCount(); ++j) {
                sumFree += _free0(s, handler.lps(j));
            }
            sumFree += _free0(s, address(uint160(0x10000000 + i + 1))); // the seed LP of shard i
            assertEq(sumFree + p[0], b[0], "free + pools != backing");
        }
    }

    /// @dev L1, L2 (no USDC at rest in a sleeve between transactions), L7 (vault-wide exposure equals the sum of the two
    ///      sleeves' principal) and L5's ownership side: every holder is a live account of its shard.
    function invariant_sleeveLedger() public view {
        uint256 P;
        for (uint256 i; i < 2; ++i) {
            _assertSleeve(sl[i], 0);
            P += sl[i].totalPrincipal();
            address[] memory h = sl[i].holderList();
            for (uint256 j; j < h.length; ++j) {
                assertGt(sh[i].idxOfLp(h[j]), 0, "holder is not an account of its shard");
            }
        }
        assertEq(factory.exposure(address(vault)), P, "L7 exposure");
    }

    /// @dev Lent USDC is never execution backing: a shard's accounted USDC never includes sleeve principal, so its
    ///      physical claims plus its sleeve's outstanding principal is at least backing + owed + principal.
    function invariant_lentNotBacking() public view {
        for (uint256 i; i < 2; ++i) {
            (uint256[2] memory b,, uint256[2] memory owed,,) = sh[i].totals();
            assertGe(manager.balanceOf(address(sh[i]), idU), b[0] + owed[0]);
            assertLe(sh[i].fundable(), sh[i].lendable(), "capacity above unlocked in-shard USDC");
        }
    }

    function afterInvariant() external view {
        string[16] memory k = [
            "deposit",
            "deposit-refused",
            "redeem",
            "request",
            "sell",
            "sell-refused",
            "buyBack",
            "recover",
            "lend",
            "lend-refused",
            "recall",
            "recall-refused",
            "exit",
            "exit-refused",
            "income",
            "loss"
        ];
        for (uint256 i; i < k.length; ++i) {
            console2.log(string.concat("RCINV|", k[i], "|", vm.toString(handler.calls(keccak256(bytes(k[i]))))));
        }
    }
}

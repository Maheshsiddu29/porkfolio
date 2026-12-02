// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Rc2Base} from "./Rc2Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {ShardFactory} from "../../src/rc/ShardFactory.sol";
import {FairRouter} from "../../src/rc2/FairRouter.sol";
import {FairShardHook} from "../../src/rc2/FairShardHook.sol";

/// @notice Random interleavings of LP deposits, instant and queued exits, routed sells through two hooks (8 and 4
///         legs) over six shards of 1 to 12 LPs, buy-backs, expiry recovery, curator pauses, permissionless joins and
///         evictions, and clock moves. The handler is the curator of every shard. Every call succeeds or fails with a
///         revert it expects (counted); anything else is re-raised for `fail_on_revert`.
/// @dev Ghost state for the fairness bound: `fresh[s]` is true when s joined at the then-minimum pass V. A routed sell is
///      only sent after every deposit has activated (the handler moves the clock 13 s first if needed), so no selected
///      shard can deliver less than min(rem, w): the precondition of the bound in `FairRouter`.
contract Rc2Handler is Test {
    IPoolManager internal manager;
    PoolSwapTest internal swapRouter;
    ShardFactory internal factory;
    FairRouter internal frouter;
    FairShardHook[2] internal hooks;
    PoolKey[2] internal keys;
    uint256 internal idU;
    bool internal uIs0;
    RuleXShard[] public shards;
    address[] public lps;
    mapping(address => bool) public fresh;
    uint256 public lastDeposit;
    uint256 public failedSellChecks;

    mapping(bytes32 => uint256) internal callsOf;
    /// @dev Open quotes (hook index, k).
    uint256[2][] internal open;

    function calls(bytes32 k) external view returns (uint256) {
        return callsOf[k];
    }

    function shardCount() external view returns (uint256) {
        return shards.length;
    }

    constructor(
        IPoolManager m,
        PoolSwapTest sr,
        ShardFactory f,
        FairRouter r,
        FairShardHook[2] memory h,
        PoolKey[2] memory k,
        uint256 idU_,
        bool uIs0_
    ) {
        (manager, swapRouter, factory, frouter, hooks, keys, idU, uIs0) = (m, sr, f, r, h, k, idU_, uIs0_);
        for (uint256 i; i < 12; ++i) {
            lps.push(address(uint160(0x9000 + i)));
        }
    }

    /// @dev Creates the shards (this handler is their curator) and seeds them: shard i gets 1 + 2i LPs of 10,000 USDC.
    function init(IERC20 u, IERC20 w) external {
        u.approve(address(swapRouter), type(uint256).max);
        w.approve(address(swapRouter), type(uint256).max);
        for (uint256 i; i < 6; ++i) {
            RuleXShard s = RuleXShard(factory.createShard(16, true, 0));
            shards.push(s);
            for (uint256 j; j < 1 + 2 * i; ++j) {
                _dep(s, lps[j], 10_000e6);
            }
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        for (uint256 i; i < 6; ++i) {
            frouter.join(address(shards[i]));
            fresh[address(shards[i])] = true;
        }
    }

    function _dep(RuleXShard s, address lp, uint256 a) internal {
        manager.transfer(lp, idU, a);
        vm.startPrank(lp);
        manager.approve(address(s), idU, a);
        s.deposit(a, 0);
        vm.stopPrank();
        lastDeposit = vm.getBlockTimestamp();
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

    // ------------------------------------------------------------------ actions
    function deposit(uint256 si, uint256 li, uint256 amt) external {
        RuleXShard s = shards[si % shards.length];
        address lp = lps[li % lps.length];
        amt = bound(amt, 1000e6, 30_000e6);
        manager.transfer(lp, idU, amt);
        vm.startPrank(lp);
        manager.approve(address(s), idU, amt);
        try s.deposit(amt, 0) {
            lastDeposit = vm.getBlockTimestamp();
            ++callsOf[keccak256("deposit")];
        } catch (bytes memory r) {
            bytes4[] memory ok = new bytes4[](3);
            (ok[0], ok[1], ok[2]) =
            (bytes4(keccak256("ShardFull()")), bytes4(keccak256("PendingCap()")), bytes4(keccak256("LotCap()")));
            _expected(r, ok);
            manager.approve(address(s), idU, 0);
            ++callsOf[keccak256("deposit-refused")];
        }
        vm.stopPrank();
    }

    function redeem(uint256 si, uint256 li, uint256 frac) external {
        RuleXShard s = shards[si % shards.length];
        address lp = lps[li % lps.length];
        if (s.idxOfLp(lp) == 0) return;
        vm.prank(lp);
        s.redeem(bound(frac, 1, 1_000_000));
        ++callsOf[keccak256("redeem")];
    }

    function request(uint256 si, uint256 li, uint256 frac) external {
        RuleXShard s = shards[si % shards.length];
        address lp = lps[li % lps.length];
        if (s.idxOfLp(lp) == 0) return;
        vm.prank(lp);
        s.request(bound(frac, 1, 1_000_000));
        ++callsOf[keccak256("request")];
    }

    /// @dev A routed sell of a random size (300 to 45,000 USDC) through a random hook. On success the quote is kept
    ///      for a buy-back; on `Fragmented` every member's pass and leaf must be unchanged.
    function routedSell(uint256 hi, uint256 size) external {
        if (vm.getBlockTimestamp() < lastDeposit + 13) vm.warp(lastDeposit + 13);
        uint256 h = hi % 2;
        uint256 aIn = bound(size, 0.1 ether, 15 ether);
        uint256[] memory before = _passes();
        uint256 k = hooks[h].nonce() + 1;
        SwapParams memory p = _params(true, -int256(aIn));
        try swapRouter.swap(keys[h], p, PoolSwapTest.TestSettings(false, false), abi.encode(uint256(3))) {
            open.push([h, k]);
            ++callsOf[keccak256("sell")];
        } catch (bytes memory r) {
            if (!_contains(r, FairShardHook.Fragmented.selector)) {
                assembly ("memory-safe") {
                    revert(add(r, 32), mload(r))
                }
            }
            uint256[] memory afterP = _passes();
            for (uint256 i; i < afterP.length; ++i) {
                require(afterP[i] == before[i], "failed sell changed a pass");
            }
            ++failedSellChecks;
            ++callsOf[keccak256("sell-refused")];
        }
    }

    function buyBack(uint256 oi) external {
        if (open.length == 0) return;
        uint256 j = oi % open.length;
        (uint256 h, uint256 k) = (open[j][0], open[j][1]);
        address[] memory used = _legs(h, k);
        open[j] = open[open.length - 1];
        open.pop();
        if (used.length == 0) return; // lapsed or recovered meanwhile
        uint256 aOut;
        for (uint256 i; i < used.length; ++i) {
            (,,, uint256 p1,,) = RuleXShard(used[i]).commitmentOf(address(hooks[h]), k);
            aOut += p1;
        }
        swapRouter.swap(
            keys[h],
            _params(false, int256(aOut)),
            PoolSwapTest.TestSettings(false, false),
            abi.encode(uint256(1), k, used)
        );
        ++callsOf[keccak256("buyBack")];
    }

    function recoverExpired(uint256 oi) external {
        if (open.length == 0) return;
        uint256 j = oi % open.length;
        (uint256 h, uint256 k) = (open[j][0], open[j][1]);
        vm.warp(vm.getBlockTimestamp() + 601);
        address[] memory used = _legs(h, k);
        for (uint256 i; i < used.length; ++i) {
            RuleXShard(used[i]).recover(address(hooks[h]), k);
        }
        open[j] = open[open.length - 1];
        open.pop();
        ++callsOf[keccak256("recover")];
    }

    function pause(uint256 si, bool p) external {
        shards[si % shards.length].setPaused(p);
        ++callsOf[keccak256("pause")];
    }

    /// @dev Anyone may join an eligible non-member, poke a dormant member back, or evict an ineligible member.
    ///      `fresh` records whether a joiner's pass was set to the current minimum V (a woken member's pass is
    ///      max(its pass, V), within one unit of V by the bound, so waking keeps the flag).
    function joinOrEvict(uint256 si) external {
        RuleXShard s = shards[si % shards.length];
        if (frouter.posOf(address(s)) == 0) {
            if (s.routerWeight() < frouter.minWeight()) return;
            uint256 v = frouter.minPass();
            frouter.join(address(s));
            fresh[address(s)] = frouter.passOf(address(s)) == v || frouter.members() == 1;
            ++callsOf[keccak256("join")];
        } else if (s.routerWeight() < frouter.minWeight()) {
            frouter.evict(address(s));
            fresh[address(s)] = false;
            ++callsOf[keccak256("evict")];
        } else if (!frouter.isActive(address(s))) {
            if (frouter.poke(address(s))) ++callsOf[keccak256("poke")];
        }
    }

    function warp(uint256 dt) external {
        vm.warp(vm.getBlockTimestamp() + bound(dt, 1, 3600));
    }

    // ------------------------------------------------------------------ helpers
    function _params(bool inputIsW, int256 amount) internal view returns (SwapParams memory p) {
        bool zeroForOne = inputIsW ? !uIs0 : uIs0;
        p = SwapParams(zeroForOne, amount, zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1);
    }

    function _legs(uint256 h, uint256 k) internal view returns (address[] memory out) {
        uint256 n;
        address[] memory t = new address[](shards.length);
        for (uint256 i; i < shards.length; ++i) {
            (uint8 st,,,,,) = shards[i].commitmentOf(address(hooks[h]), k);
            if (st == 2) t[n++] = address(shards[i]);
        }
        out = new address[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = t[i];
        }
    }

    function _passes() internal view returns (uint256[] memory p) {
        p = new uint256[](shards.length * 2);
        for (uint256 i; i < shards.length; ++i) {
            p[2 * i] = frouter.passOf(address(shards[i]));
            uint256 pos = frouter.posOf(address(shards[i]));
            p[2 * i + 1] = pos == 0 ? 0 : frouter.leafKey(pos);
        }
    }
}

contract Rc2InvariantTest is Rc2Base {
    Rc2Handler internal handler;

    function setUp() public {
        _setUpRc2();
        _addFairHook(8, 12, madapter, 0);
        _addFairHook(4, 8, madapter, 0);
        handler = new Rc2Handler(
            manager, swapRouter, factory, frouter, [fhooks[0], fhooks[1]], [fkeys[0], fkeys[1]], idU, uIs0
        );
        manager.transfer(address(handler), idU, 2 ** 90);
        tU.mint(address(handler), 2 ** 100);
        tW.mint(address(handler), 2 ** 100);
        handler.init(IERC20(address(tU)), IERC20(address(tW)));
        targetContract(address(handler));
        bytes4[] memory sel = new bytes4[](11);
        sel[0] = Rc2Handler.deposit.selector;
        sel[1] = Rc2Handler.redeem.selector;
        sel[2] = Rc2Handler.request.selector;
        sel[3] = Rc2Handler.routedSell.selector;
        sel[4] = Rc2Handler.routedSell.selector;
        sel[5] = Rc2Handler.buyBack.selector;
        sel[6] = Rc2Handler.recoverExpired.selector;
        sel[7] = Rc2Handler.pause.selector;
        sel[8] = Rc2Handler.joinOrEvict.selector;
        sel[9] = Rc2Handler.warp.selector;
        sel[10] = Rc2Handler.buyBack.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: sel}));
    }

    /// @dev Physical claims cover backing plus owed in every shard after every call.
    function invariant_backing() public view {
        for (uint256 i; i < handler.shardCount(); ++i) {
            _assertBacked(RuleXShard(handler.shards(i)));
        }
    }

    /// @dev The tree is exact: an active member's leaf key is pass << 16 | pos, a dormant member's leaf is empty, no
    ///      non-member holds a position, and the root (peek) is the active member with the smallest key.
    function invariant_treeConsistent() public view {
        uint256 best = type(uint256).max;
        address bestS;
        uint256 n;
        for (uint256 i; i < handler.shardCount(); ++i) {
            address s = address(handler.shards(i));
            uint256 pos = frouter.posOf(s);
            if (pos == 0) continue;
            ++n;
            assertEq(frouter.shardAt(pos), s, "position map");
            if (!frouter.isActive(s)) {
                assertEq(frouter.leafKey(pos), 0, "dormant leaf empty");
                continue;
            }
            uint256 key = (frouter.passOf(s) << 16) | pos;
            assertEq(frouter.leafKey(pos), key, "leaf key");
            if (key < best) (best, bestS) = (key, s);
        }
        assertEq(frouter.members(), n, "member count");
        assertEq(frouter.peek(), bestS, "root is the minimum");
    }

    /// @dev C-F: no active member's pass exceeds the minimum active pass by more than one full capacity (1e6). (The
    ///      ghost `fresh` flag is kept for the diagnostic only: with V the running maximum of the minimum active pass,
    ///      the bound holds for every active member, including members that re-joined or woke at their own pass.)
    function invariant_passSpreadBound() public view {
        uint256 minP = type(uint256).max;
        uint256 maxFresh;
        for (uint256 i; i < handler.shardCount(); ++i) {
            address s = address(handler.shards(i));
            if (!frouter.isActive(s)) continue;
            uint256 p = frouter.passOf(s);
            if (p < minP) minP = p;
            if (p > maxFresh) maxFresh = p;
        }
        if (minP == type(uint256).max) return;
        if (maxFresh > minP + 1e6) {
            for (uint256 i; i < handler.shardCount(); ++i) {
                address s = address(handler.shards(i));
                console2.log(
                    string.concat(
                        "DIAG|",
                        vm.toString(i),
                        "|pos=",
                        vm.toString(frouter.posOf(s)),
                        "|active=",
                        frouter.isActive(s) ? "1" : "0",
                        "|fresh=",
                        handler.fresh(s) ? "1" : "0",
                        "|pass=",
                        vm.toString(frouter.passOf(s)),
                        "|w=",
                        vm.toString(RuleXShard(s).routerWeight()),
                        "|fundable=",
                        vm.toString(RuleXShard(s).fundable())
                    )
                );
            }
        }
        assertLe(maxFresh, minP + 1e6, "C-F spread bound");
        assertGe(minP, frouter.vFloor(), "active pass below the virtual time");
        assertLe(maxFresh, frouter.vFloor() + 1e6, "active pass above virtual time + one unit");
    }

    function afterInvariant() external view {
        string[12] memory k = [
            "deposit",
            "deposit-refused",
            "redeem",
            "request",
            "sell",
            "sell-refused",
            "buyBack",
            "recover",
            "pause",
            "join",
            "evict",
            "poke"
        ];
        for (uint256 i; i < k.length; ++i) {
            console2.log(string.concat("RC2INV|", k[i], "|", vm.toString(handler.calls(keccak256(bytes(k[i]))))));
        }
        console2.log(string.concat("RC2INV|failed-sell-atomicity-checks|", vm.toString(handler.failedSellChecks())));
    }
}

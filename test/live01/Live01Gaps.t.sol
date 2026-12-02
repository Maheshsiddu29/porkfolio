// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Live01Base} from "./Live01Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {ImpactShardHook} from "../../src/rc2/ImpactShardHook.sol";
import {ClaimGateway} from "../../src/periphery/ClaimGateway.sol";
import {IMarketRiskAdapter} from "../../src/interfaces/IMarketRiskAdapter.sol";

/// @notice Tests added after the first LIVE-01 mutation run (data/live01/mutants_live01.json): each pins a behaviour
///         that a surviving mutant changed without any test failing. Hook B's charges are recomputed here from the
///         adapter reading with the formula stated in its NatSpec, so a dropped term or a rounding direction flip is
///         visible; the other tests assert the exact refusal, not just "it reverted".
contract Live01GapsTest is Live01Base {
    uint256 internal constant P = 1_000_000;
    RuleXShard internal S;
    RuleXShard internal T;
    address internal lpS;

    function setUp() public {
        _setUpLive();
        S = _shard(8);
        T = _shard(8);
        lpS = _newLp();
        _lpDeposit(S, lpS, 30_000e6, 0);
        _lpDeposit(T, _newLp(), 30_000e6, 0);
        vm.warp(block.timestamp + 13);
        _setFeeds(3000e8);
        frouter.join(address(S));
        frouter.join(address(T));
    }

    // ------------------------------------------------------------------ exact pricing (B06, B07, B11)
    /// @notice The W charged for q USDC equals ceil(ceil(W per U at the mid, q) (1 + u)(1 + e(q))) recomputed from the
    ///         adapter, for sizes where both roundings matter, and the trader is charged exactly that.
    function test_B_sellChargeEqualsTheStatedFormula() public {
        uint256[4] memory qs = [uint256(1_234_567_891), 7_777_777_777, 19_999_999_999, 40_000_000_001];
        for (uint256 i; i < qs.length; ++i) {
            uint256 want = _expectedSell(qs[i]);
            assertEq(hookB.sellQuote(qs[i]), want, "quote = formula");
        }
        uint256 w0 = tW.balanceOf(address(this));
        _mustCall(_sellBCall(qs[0], type(uint256).max, block.timestamp));
        assertEq(w0 - tW.balanceOf(address(this)), _expectedSell(qs[0]), "charged = formula");
    }

    /// @notice A recycle charges each leg ceil(ceil(U per W at the mid, leg W) (1 + u)(1 + e(q_ref))) with q_ref the
    ///         legs' original funded USDC, and the buyer pays exactly the sum.
    function test_B_recycleChargeUsesEdgeAtOriginalSize() public {
        uint256 q = 45_000e6; // two legs
        _mustCall(_sellBCall(q, type(uint256).max, block.timestamp));
        address[] memory sh = _list2(address(S), address(T));
        (uint256 m, uint256 u) = _reading();
        (uint256 e,) = hookB.edgeOf(q);
        assertGt(e, B_BASE, "size term is non-zero at this size");
        uint256 f = (P + u) * (P + e);
        uint256 want;
        uint256 aOut;
        for (uint256 i; i < 2; ++i) {
            (,,, uint256 p1,,) = RuleXShard(sh[i]).commitmentOf(address(hookB), 1);
            aOut += p1;
            uint256 atMid = uIs0 ? FullMath.mulDivRoundingUp(p1, Q96, m) : FullMath.mulDivRoundingUp(p1, m, Q96);
            want += FullMath.mulDivRoundingUp(atMid, f, P * P);
        }
        uint256 u0 = tU.balanceOf(address(this));
        _mustCall(_recycleBCall(1, sh, aOut, type(uint256).max, block.timestamp));
        assertEq(u0 - tU.balanceOf(address(this)), want, "buy-back = formula at q_ref");
    }

    // ------------------------------------------------------------------ exact refusals (B09, B12, B13)
    function test_B_sellModeRefusesUsdcInput() public {
        (bool ok, bytes memory ret) =
            _call(_swapB(false, int256(1e17), abi.encode(uint256(10), type(uint256).max, block.timestamp)));
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.BadData.selector), "BadData");
    }

    function test_B_recycleRefusesDuplicateAndNonFactoryShards() public {
        _mustCall(_sellBCall(45_000e6, type(uint256).max, block.timestamp));
        uint256 aOut = _aOutOfHook(address(hookB), 1, _list1(address(S)));
        (bool ok, bytes memory ret) =
            _call(_recycleBCall(1, _list2(address(S), address(S)), 2 * aOut, type(uint256).max, block.timestamp));
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.BadLegs.selector), "duplicate: BadLegs");
        (ok, ret) = _call(_recycleBCall(1, _list1(address(0xdead)), 1, type(uint256).max, block.timestamp));
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.BadLegs.selector), "non-factory: BadLegs");
    }

    /// @notice A recycle whose exact output differs from the legs' W is refused: the hook never leaves part of the
    ///         specified amount to the pool's (empty) curve.
    function test_B_recycleOutputMustEqualTheLegs() public {
        _mustCall(_sellBCall(3000e6, type(uint256).max, block.timestamp));
        address leg = _aOutOfHook(address(hookB), 1, _list1(address(S))) != 0 ? address(S) : address(T);
        uint256 aOut = _aOutOfHook(address(hookB), 1, _list1(leg));
        (bool ok, bytes memory ret) = _call(_recycleBCall(1, _list1(leg), aOut + 1, type(uint256).max, block.timestamp));
        assertFalse(ok);
        assertTrue(_contains(ret, ImpactShardHook.BadAmount.selector), "BadAmount");
    }

    // ------------------------------------------------------------------ gas cannot skip a shard (B14)
    /// @notice Gas limits from 100k to 1.5M either revert or are served by the minimum-pass shard: an out-of-gas
    ///         inside the selected shard is never turned into a skip to another shard.
    function test_B_gasLimitCannotSkipTheMinimumPassShard() public {
        _mustCall(_sellBCall(3000e6, type(uint256).max, block.timestamp)); // first shard's pass rises
        address expect = frouter.peek();
        address other = expect == address(S) ? address(T) : address(S);
        uint256 k = hookB.nonce() + 1;
        uint256 served;
        uint256 reverted;
        for (uint256 g = 100_000; g <= 1_500_000; g += 20_000) {
            uint256 snap = vm.snapshotState();
            (bool ok,) = address(swapRouter).call{gas: g}(_sellBCall(3000e6, type(uint256).max, block.timestamp));
            if (ok) {
                ++served;
                (, uint256 qe,,,,) = RuleXShard(expect).commitmentOf(address(hookB), k);
                (, uint256 qo,,,,) = RuleXShard(other).commitmentOf(address(hookB), k);
                assertGt(qe, 0, "served by the minimum-pass shard");
                assertEq(qo, 0, "never by the other shard");
            } else {
                ++reverted;
            }
            vm.revertToState(snap);
        }
        assertGt(served, 0);
        assertGt(reverted, 0);
    }

    // ------------------------------------------------------------------ recycle wakes dormant shards (B19)
    /// @notice A shard emptied below the router's minimum weight becomes dormant; recycling its leg through hook B
    ///         frees the capacity and re-activates it in the same transaction.
    function test_B_recyclePokesDormantShard() public {
        _mustCall(_sellBCall(45_000e6, type(uint256).max, block.timestamp)); // first leg takes a whole shard
        address full = S.fundable() < MIN_WEIGHT ? address(S) : address(T);
        assertFalse(frouter.isActive(full), "dormant after the sale");
        address[] memory sh = _list2(address(S), address(T));
        _mustCall(_recycleBCall(1, sh, _aOutOfHook(address(hookB), 1, sh), type(uint256).max, block.timestamp));
        assertTrue(frouter.isActive(full), "woken by the recycle");
    }

    // ------------------------------------------------------------------ gateway recipients (G02, G03, G04)
    function test_gatewayHonoursRecipientsAndRefusesZero() public {
        address payer = address(0xA11CE);
        address dest = address(0xB0B);
        _mintTokens(payer, 3000e6, 0);
        vm.startPrank(payer);
        IERC20(address(tU)).approve(address(gateway), 3000e6);
        gateway.mintClaims(cU, 3000e6, dest);
        vm.stopPrank();
        assertEq(manager.balanceOf(dest, idU), 3000e6, "claims to the named recipient");
        assertEq(manager.balanceOf(payer, idU), 0, "not to the payer");
        address sink = address(0xC0FFEE);
        vm.startPrank(dest);
        manager.approve(address(gateway), idU, 1000e6);
        gateway.redeemClaims(cU, 1000e6, sink);
        vm.stopPrank();
        assertEq(tU.balanceOf(sink), 1000e6, "tokens to the named recipient");
        assertEq(tU.balanceOf(dest), 0, "not to the owner");
        assertEq(manager.balanceOf(dest, idU), 2000e6);
        vm.prank(dest);
        vm.expectRevert(ClaimGateway.ZeroRecipient.selector);
        gateway.redeemClaims(cU, 1, address(0));
        vm.expectRevert(ClaimGateway.ZeroRecipient.selector);
        gateway.mintClaims(cU, 1, address(0));
    }

    // ------------------------------------------------------------------ helpers
    function _reading() internal view returns (uint256 m, uint256 u) {
        IMarketRiskAdapter.Reading memory r = padapter.currentReference();
        (m, u) = (r.priceX96, r.uncertaintyPips);
    }

    function _expectedSell(uint256 q) internal view returns (uint256) {
        (uint256 m, uint256 u) = _reading();
        (uint256 e,) = hookB.edgeOf(q);
        uint256 atMid = uIs0 ? FullMath.mulDivRoundingUp(q, m, Q96) : FullMath.mulDivRoundingUp(q, Q96, m);
        return FullMath.mulDivRoundingUp(atMid, (P + u) * (P + e), P * P);
    }
}

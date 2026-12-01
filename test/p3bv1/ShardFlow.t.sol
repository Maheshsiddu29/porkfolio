// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {P3BV1Base} from "./P3BV1Base.sol";
import {RuleXShard} from "./RuleXShard.sol";
import {ShardHook} from "./ShardHook.sol";

/// @notice End-to-end flows on a real PoolManager: deposit, sell through the hook (fund + fill in the swap), recycle by
///         a reverse swap, recovery after the deadline, reservations, exits. Each checks ownership and backing.
contract ShardFlowTest is P3BV1Base {
    RuleXShard internal s;
    address internal a;
    address internal b;

    function setUp() public {
        _setUpNetwork();
        _addHook();
        s = _shard(16);
        a = _addLp(s, 10_000e6, 0);
        b = _addLp(s, 30_000e6, 0);
        vm.warp(block.timestamp + 100);
    }

    function test_sellRecycleSettlesToFunders() public {
        uint256 q = 3000e6;
        uint256 aIn = _wFor(q);
        uint256 u0 = tU.balanceOf(address(this));
        _sell(0, _legs1(address(s), q), aIn);
        assertEq(tU.balanceOf(address(this)) - u0, q, "swapper received q");
        // funded 1:3 by capacity
        assertEq(s.partOf(address(hookList[0]), 1, a), 750e6);
        assertEq(s.partOf(address(hookList[0]), 1, b), 2250e6);
        _assertBacked(s);
        // a late LP joins after funding: it owns nothing of quote 1
        address c = _addLp(s, 50_000e6, 0);
        assertEq(s.partOf(address(hookList[0]), 1, c), 0);
        // price rises 10%: the recycle buys the W back for more U
        hookList[0].setPrice(PRICE_NUM * 11 / 10, PRICE_DEN);
        (bool ok,) = address(swapRouter)
            .call(_swapCall(0, false, int256(aIn), abi.encode(uint256(1), uint256(1), _one(address(s)))));
        assertTrue(ok, "recycle swap");
        (uint256 fa,,,,,) = s.lpState(a);
        (uint256 fb,,,,,) = s.lpState(b);
        (uint256 fc,,,,,) = s.lpState(c);
        assertEq(fa, 10_000e6 + 75e6, "a gains 10% of its part");
        assertEq(fb, 30_000e6 + 225e6, "b gains 10% of its part");
        assertEq(fc, 50_000e6, "c gains nothing");
        _assertBacked(s);
    }

    function test_recoverAfterDeadlineInKind() public {
        uint256 q = 3000e6;
        _sell(0, _legs1(address(s), q), _wFor(q));
        vm.expectRevert(RuleXShard.Deadline.selector);
        s.recover(address(hookList[0]), 1);
        vm.warp(block.timestamp + 601);
        s.recover(address(hookList[0]), 1);
        (, uint256 wa,,,,) = s.lpState(a);
        (, uint256 wb,,,,) = s.lpState(b);
        assertEq(wa + wb, _wFor(q), "the bought W belongs to the funders");
        assertEq(wa * 3, wb);
        _assertBacked(s);
    }

    function test_reservationFillAndLapse() public {
        ShardHook h = hookList[0];
        uint256 k = h.reserve(_legs1(address(s), 2000e6));
        (uint8 st, uint256 q,,,,) = s.commitmentOf(address(h), k);
        assertEq(st, 1);
        assertEq(q, 2000e6);
        // fill by exact-output swap of U
        (bool ok,) =
            address(swapRouter).call(_swapCall(0, true, int256(2000e6), abi.encode(uint256(2), k, _one(address(s)))));
        assertTrue(ok, "fill reserved");
        (st,,,,,) = s.commitmentOf(address(h), k);
        assertEq(st, 2);
        // a second reservation lapses after its deadline and returns the USDC to its funders
        uint256 k2 = h.reserve(_legs1(address(s), 1000e6));
        (uint256 fa0,,,,,) = s.lpState(a);
        vm.warp(block.timestamp + 601);
        s.lapse(address(h), k2);
        (uint256 fa1,,,,,) = s.lpState(a);
        assertEq(fa1 - fa0, 250e6);
        _assertBacked(s);
    }

    function test_exitsAndLotFloor() public {
        // a's deposit is 100 s old: its lot binds, nothing can leave yet
        vm.prank(a);
        (uint256 p0,) = s.redeem(1_000_000);
        assertEq(p0, 0, "lot floor binds");
        vm.warp(block.timestamp + 86_400);
        vm.prank(a);
        (p0,) = s.redeem(500_000);
        assertEq(p0, 5000e6);
        assertEq(manager.balanceOf(a, idU), 5000e6);
        vm.prank(b);
        (uint256 rid,,) = s.request(1_000_000);
        vm.warp(block.timestamp + 3600);
        s.complete(rid);
        assertEq(manager.balanceOf(b, idU), 30_000e6);
        _assertBacked(s);
    }

    function _one(address x) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = x;
    }
}

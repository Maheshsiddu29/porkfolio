// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";
import {FairRouter} from "../../src/rc2/FairRouter.sol";
import {Rc2Handler} from "../rc2/Rc2Invariant.t.sol";
import {LegacyScanBase} from "./LegacyScanRouter.t.sol";

contract LegacyScanInvariantTest is LegacyScanBase {
    Rc2Handler internal handler;

    function setUp() public {
        _setUpRc2();
        _install(8, madapter);
        frouter = FairRouter(address(scan));
        _addFairHook(4, 8, madapter, 0);
        handler =
            new Rc2Handler(manager, swapRouter, factory, frouter, [newA, fhooks[1]], [newKeyA, fkeys[1]], idU, uIs0);
        manager.transfer(address(handler), idU, 2 ** 90);
        tU.mint(address(handler), 2 ** 100);
        tW.mint(address(handler), 2 ** 100);
        handler.init(IERC20(address(tU)), IERC20(address(tW)));
        targetContract(address(handler));
        // Match the existing RC2 campaign and keep the one-time fixture initializer outside the action set.
        bytes4[] memory actions = new bytes4[](11);
        actions[0] = Rc2Handler.deposit.selector;
        actions[1] = Rc2Handler.redeem.selector;
        actions[2] = Rc2Handler.request.selector;
        actions[3] = Rc2Handler.routedSell.selector;
        actions[4] = Rc2Handler.routedSell.selector;
        actions[5] = Rc2Handler.buyBack.selector;
        actions[6] = Rc2Handler.recoverExpired.selector;
        actions[7] = Rc2Handler.pause.selector;
        actions[8] = Rc2Handler.joinOrEvict.selector;
        actions[9] = Rc2Handler.warp.selector;
        actions[10] = Rc2Handler.buyBack.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: actions}));
    }

    /// @dev Reconcile real claims and independently calculate the minimum from the live set of stored leaves.
    ///      The existing handler activates all pending funding before each sell, as required by the pass bound.
    function invariant_backingOrderAndPassSpread() public view {
        uint256 best = type(uint256).max;
        address head;
        uint256 members;
        for (uint256 i; i < handler.shardCount(); ++i) {
            RuleXShard shard = handler.shards(i);
            _assertBacking(shard);
            address shardAddress = address(shard);
            uint256 pos = scan.posOf(shardAddress);
            if (pos == 0) continue;
            ++members;
            assertEq(scan.shardAt(pos), shardAddress);
            uint256 leaf = scan.leafKey(pos);
            if (!scan.isActive(shardAddress)) {
                assertEq(leaf, 0);
                continue;
            }
            uint256 pass = scan.passOf(shardAddress);
            assertEq(leaf, (pass << 16) | pos);
            assertGe(pass, scan.vFloor());
            assertLe(pass, scan.vFloor() + 1e6);
            if (leaf < best) (best, head) = (leaf, shardAddress);
        }
        assertEq(scan.members(), members);
        assertEq(scan.peek(), head);
    }
}

contract LegacyScanSettlementTest is LegacyScanBase {
    function setUp() public {
        _setUpRc2();
        _install(8, madapter);
    }

    function test_exactOutputRecycleWakesOriginalFunder() public {
        (RuleXShard shard, address lp) = _member(4000e6);
        vm.warp(vm.getBlockTimestamp() + 12);
        (bytes memory sell,) = _sellData(true, 3600e6);
        _trade(sell);
        assertFalse(scan.isActive(address(shard)));
        assertEq(shard.partOf(address(newB), 1, lp), 3600e6);
        (,,, uint256 output,,) = shard.commitmentOf(address(newB), 1);
        uint256 input = newB.recycleQuote(output, 3600e6);
        keyB = newKeyB;
        uint256 gasUsed = _trade(_recycleBCall(1, _list1(address(shard)), output, input, vm.getBlockTimestamp()));
        emit log_named_uint("Hook B recycle gas", gasUsed);
        assertTrue(scan.isActive(address(shard)));
        (uint8 state,,,,,) = shard.commitmentOf(address(newB), 1);
        assertEq(state, 0);
        (uint256 free,,,, uint256 exposure,) = shard.lpState(lp);
        assertEq(free, 400e6 + input);
        assertEq(exposure, 0);
        _assertBacking(shard);
    }

    function test_lentCapacityIsSkippedAndRecallRestoresEligibility() public {
        (RuleXShard sleeveShard, LendingSleeve sleeve) = _lendingShard(1, 500_000);
        address lp = _addLp(sleeveShard, 2000e6, 0);
        scan.join(address(sleeveShard));
        (RuleXShard liquid,) = _member(4000e6);
        vm.warp(vm.getBlockTimestamp() + 12);
        uint256 shares = _lend(sleeve, 1000e6);
        assertEq(sleeve.principalOf(lp), 1000e6);
        assertEq(sleeveShard.routerWeight(), 900e6);

        (bytes memory sell,) = _sellData(true, 1500e6);
        vm.recordLogs();
        _trade(sell);
        _assertCounts(true, 1, 1);
        (uint8 state,,,,,) = sleeveShard.commitmentOf(address(newB), 1);
        assertEq(state, 0);
        assertFalse(scan.isActive(address(sleeveShard)));
        (, uint256 recalled) = _recall(sleeve, shares);
        assertEq(recalled, 1000e6);
        assertEq(sleeve.principalOf(lp), 0);
        assertEq(sleeveShard.routerWeight(), 1800e6);
        assertTrue(scan.poke(address(sleeveShard)));
        _assertSleeve(sleeve, 0);
        _assertBacking(sleeveShard);
        _assertBacking(liquid);
    }
}

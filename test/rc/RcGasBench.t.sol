// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {RcBase} from "./RcBase.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";

/// @notice RC1 gas and accessible-capital benchmark. Opt-in (RC1_BENCH=true); run with `--isolate` so that every
///         measured call is its own transaction with cold storage:
///           RC1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh script/rc/test_rc.sh --match-contract RcGasBench --isolate -vv
///         Rows `RC1GAS|section|label|x|gas` are the caller-side gas of one top-level call (gasleft difference), which
///         excludes the 21,000 intrinsic gas and calldata cost of a real transaction; the demo receipts
///         (data/rc1/demo/demo_run.json) give complete-transaction gasUsed for comparison. Swap rows are
///         `PoolSwapTest.swap`: router -> PoolManager.unlock -> hook -> capital router and shards -> settlement.
///         W1 reproduces the P3B-V1.1 workload: R-H routed sell, one funded leg, P LPs all funding, every LP holding
///         31 unexpired lots and 2 pending tranches, first quote on the shard, router depth 12 with 63 other members.
///         Accessible capital is measured separately (rows `RC1CAP`): it does not depend on gas.
contract RcGasBenchTest is RcBase {
    uint256 internal constant BASE = 10_000e6;
    uint256 internal constant TOP = 1000e6;

    function _benchOnly() internal {
        if (!vm.envOr("RC1_BENCH", false)) vm.skip(true);
    }

    function _m(address target, bytes memory call) internal returns (uint256 gas) {
        uint256 before = gasleft();
        (bool ok, bytes memory ret) = target.call(call);
        gas = before - gasleft();
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _row(string memory section, string memory label, uint256 x, uint256 gas) internal pure {
        console2.log(string.concat("RC1GAS|", section, "|", label, "|", vm.toString(x), "|", vm.toString(gas)));
    }

    function _aim(address s) internal {
        for (uint256 i = 1; i < 100_000; ++i) {
            vm.prevrandao(bytes32(i * 7919));
            if (router.peek() == s) return;
        }
        revert("no seed");
    }

    function _fillers(uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            RuleXShard f = _shard(1);
            _addLp(f, 1200e6, 0);
            router.join(address(f));
        }
    }

    /// @dev P LPs of BASE each, then 30 further deposit rounds at distinct times: 31 lots and 2 pending tranches per LP.
    function _w1Shard(uint256 p, bool lending) internal returns (RuleXShard s, LendingSleeve l, address[] memory lps) {
        if (lending) (s, l) = _lendingShard(p, 500_000);
        else s = _shard(p);
        lps = new address[](p);
        for (uint256 i; i < p; ++i) {
            lps[i] = _addLp(s, BASE, 0);
        }
        for (uint256 j; j < 29; ++j) {
            vm.warp(vm.getBlockTimestamp() + 13);
            for (uint256 i; i < p; ++i) {
                _deposit(s, lps[i], TOP, 0);
            }
        }
        vm.warp(vm.getBlockTimestamp() + 1);
        for (uint256 i; i < p; ++i) {
            _deposit(s, lps[i], TOP, 0);
        }
        for (uint256 i; i < p; ++i) {
            require(s.pendingTranches(lps[i]) == 2, "w1 state: pending");
            require(s.lotFloor(lps[i]) == (BASE + 30 * TOP) * 1e18, "w1 state: 31 unexpired lots");
        }
    }

    function test_W1_routedSell() public {
        _benchOnly();
        uint256[2] memory ps = [uint256(16), 32];
        for (uint256 v; v < 2; ++v) {
            for (uint256 lendingFlag; lendingFlag < 2; ++lendingFlag) {
                _setUpNetwork();
                _addHook(1);
                (RuleXShard s, LendingSleeve l,) = _w1Shard(ps[v], lendingFlag == 1);
                if (lendingFlag == 1) {
                    uint256 x = s.lendable() / 4; // a sleeve holding 25% of idle USDC
                    vm.prank(controller);
                    l.lend(x, 1);
                }
                router.join(address(s));
                _fillers(63);
                uint256 q = s.fundable() / 3 * 3;
                _aim(address(s));
                uint256 g = _m(address(swapRouter), _routedCall(0, _none(), q));
                _row(
                    "W1",
                    string.concat(
                        "routed sell, 1 leg, P=",
                        vm.toString(ps[v]),
                        lendingFlag == 1 ? ", lending shard" : ", plain shard"
                    ),
                    ps[v],
                    g
                );
            }
        }
    }

    /// @dev Lend, pro-rata recall and one LP's exit with P holders, each LP at the W1 state (31 lots, 2 pending).
    function test_lendingOps() public {
        _benchOnly();
        uint256[3] memory ps = [uint256(3), 16, 32];
        for (uint256 v; v < 3; ++v) {
            _setUpNetwork();
            _addHook(1);
            (RuleXShard s, LendingSleeve l, address[] memory lps) = _w1Shard(ps[v], true);
            vm.warp(vm.getBlockTimestamp() + 13);
            uint256 x = s.lendable() / 4;
            uint256 g = _m(address(l), abi.encodeCall(LendingSleeve.lend, (x, 1)), controller);
            _row("lend", "lend 25% of idle USDC, first lend", ps[v], g);
            vault.accrue(x / 100);
            g = _m(address(l), abi.encodeCall(LendingSleeve.recall, (l.totalShares() / 2, 0)), controller);
            _row("recall", "pro-rata recall of half the shares", ps[v], g);
            vm.warp(vm.getBlockTimestamp() + 13);
            uint256 own = l.sharesOf(lps[0]);
            g = _m(address(l), abi.encodeCall(LendingSleeve.exit, (own, 0)), lps[0]);
            _row("exit", "one LP exits its own shares (pending credit)", ps[v], g);
            g = _m(address(l), abi.encodeCall(LendingSleeve.recall, (type(uint256).max, 0)), controller);
            _row("recall", "pro-rata recall of all remaining shares", ps[v], g);
        }
    }

    function _m(address target, bytes memory call, address from) internal returns (uint256 gas) {
        vm.prank(from);
        uint256 before = gasleft();
        (bool ok, bytes memory ret) = target.call(call);
        gas = before - gasleft();
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    /// @dev Unrelated LPs, shards and a lending sleeve elsewhere must not change a routed swap's gas (independence).
    function test_independence() public {
        _benchOnly();
        _setUpNetwork();
        _addHook(1);
        (RuleXShard s,) = _lendingShard(16, 500_000);
        for (uint256 i; i < 8; ++i) {
            _addLp(s, BASE, 0);
        }
        router.join(address(s));
        _fillers(15);
        vm.warp(vm.getBlockTimestamp() + 13);
        uint256 snap = vm.snapshotState();
        _aim(address(s));
        uint256 g0 = _m(address(swapRouter), _routedCall(0, _none(), 3000e6));
        vm.revertToState(snap);
        for (uint256 k; k < 10; ++k) {
            (RuleXShard o, LendingSleeve ol) = _lendingShard(16, 500_000);
            for (uint256 i; i < 16; ++i) {
                _addLp(o, BASE, 0);
            }
            vm.warp(vm.getBlockTimestamp() + 13);
            vm.prank(controller);
            ol.lend(40_000e6, 1);
        }
        _addHook(1);
        _aim(address(s));
        uint256 g1 = _m(address(swapRouter), _routedCall(0, _none(), 3000e6));
        _row("independence", "routed sell, 8 LPs, before", 0, g0);
        _row("independence", "same, after +160 LPs in 10 lending shards (sleeves holding shares) and +1 hook", 0, g1);
    }

    /// @dev Accessible capital per quote: at most 4 funded legs, so one quote reaches at most the 4 largest shards'
    ///      active capacity, whatever the number of LPs registered; lending reduces it by u times the lent amount.
    function test_accessibleCapital() public {
        _benchOnly();
        uint256[3] memory lent = [uint256(0), 200_000, 400_000];
        for (uint256 v; v < 3; ++v) {
            _setUpNetwork();
            _addHook(1);
            RuleXShard[] memory sh = new RuleXShard[](4);
            for (uint256 k; k < 4; ++k) {
                LendingSleeve l;
                (sh[k], l) = _lendingShard(16, 500_000);
                for (uint256 i; i < 16; ++i) {
                    _addLp(sh[k], BASE, 0);
                }
                vm.warp(vm.getBlockTimestamp() + 13);
                if (lent[v] != 0) {
                    uint256 x = sh[k].lendable() * lent[v] / 1_000_000;
                    vm.prank(controller);
                    l.lend(x, 1);
                }
                router.join(address(sh[k]));
            }
            uint256 reach;
            for (uint256 k; k < 4; ++k) {
                reach += sh[k].fundable();
            }
            console2.log(
                string.concat(
                    "RC1CAP|4 shards x 16 LPs x 10,000 USDC|lent ppm ", vm.toString(lent[v]), "|", vm.toString(reach)
                )
            );
            address[] memory c = new address[](3);
            c[0] = address(sh[1]);
            c[1] = address(sh[2]);
            c[2] = address(sh[3]);
            _aim(address(sh[0]));
            uint256 q = reach / 3 * 3;
            uint256 g = _m(address(swapRouter), _routedCall(0, c, q));
            _row("reach", string.concat("routed sell over 4 legs of 16 LPs, lent ppm ", vm.toString(lent[v])), q, g);
        }
    }
}

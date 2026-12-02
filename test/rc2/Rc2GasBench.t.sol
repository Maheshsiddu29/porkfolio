// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {console2} from "forge-std/console2.sol";
import {Rc2Base} from "./Rc2Base.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {IMarketRiskAdapter} from "../../src/interfaces/IMarketRiskAdapter.sol";

/// @notice RC2 gas benchmark (preregistration sections 5 GAS and 6.5). Opt-in (RC2_BENCH=true); run with `--isolate` so
///         that every measured call is its own transaction with cold storage:
///           RC2_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh script/rc2/test_rc2.sh --match-contract Rc2GasBench --isolate -vv
///         Rows `RC2GAS|section|design|P|legs|gas` are the call-frame gas of one `PoolSwapTest.swap` (router ->
///         PoolManager.unlock -> hook -> router(s) and shards -> settlement), the RC1 method: 21,000 intrinsic gas and
///         calldata are excluded. RC1-RH (RC1's own `CapitalRouter` and `RoutedShardHook`) and RC2-FP are measured in
///         the same harness on the same shard states.
///         Shard state ("W1 state"): P LPs, each with a 10,000 USDC base deposit and 30 more deposits of 1,000 USDC at
///         distinct times, so 31 unexpired lots and 2 pending tranches per LP. The builder asserts this by reading the
///         lot ring from storage (`vm.load`): 31 lots, 31 distinct expiries, each = its deposit time + 86,400 > now.
///         Router: depth 12 with 63 other members. First quote on the shard.
contract Rc2GasBenchTest is Rc2Base {
    uint256 internal constant BASE = 10_000e6;
    uint256 internal constant TOP = 1000e6;
    uint256 internal constant SLOT_ACCT2 = 1;
    uint256 internal constant SLOT_LOTS = 4;

    function _benchOnly() internal {
        if (!vm.envOr("RC2_BENCH", false)) vm.skip(true);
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

    function _row(string memory section, string memory design, uint256 p, uint256 l, uint256 gas) internal pure {
        console2.log(
            string.concat(
                "RC2GAS|", section, "|", design, "|", vm.toString(p), "|", vm.toString(l), "|", vm.toString(gas)
            )
        );
    }

    /// @dev Unexpired lots of `lp` in shard `s` at time t, read from storage: count, distinct expiries, and whether
    ///      every expiry lies in (t, t + 86,400]. GAS-01 layout: the lot cursors are bits 192..197 (head) and 198..203
    ///      (length) of the second account word (`acct2`, slot 1), ring positions mod 64, ring slot = position mod 32.
    function lotAudit(address s, address lp, uint256 t)
        public
        view
        returns (uint256 n, uint256 distinct, bool inWindow)
    {
        uint256 idx = RuleXShard(s).idxOfLp(lp);
        uint256 b = uint256(vm.load(s, keccak256(abi.encode(idx, SLOT_ACCT2))));
        uint256 head = (b >> 192) & 63;
        uint256 len = (b >> 198) & 63;
        bytes32 base = keccak256(abi.encode(idx, SLOT_LOTS));
        uint256 prev;
        inWindow = true;
        unchecked {
            for (uint256 k = head; k != len; k = (k + 1) & 63) {
                uint256 e = uint256(vm.load(s, keccak256(abi.encode(k & 31, base))));
                uint256 exp = e >> 192;
                if (exp <= t) continue;
                ++n;
                if (exp != prev) ++distinct;
                prev = exp;
                if (exp > t + 86_400) inWindow = false;
            }
        }
    }

    /// @dev P LPs of BASE, then 29 rounds of TOP 13 s apart, then one more TOP 1 s later: 31 lots, 2 pending tranches.
    function _w1Shard(uint256 p) internal returns (RuleXShard s) {
        s = _shard(32);
        address[] memory lps = new address[](p);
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
        uint256 t = vm.getBlockTimestamp();
        for (uint256 i; i < p; ++i) {
            require(s.pendingTranches(lps[i]) == 2, "w1: 2 pending");
            (uint256 n, uint256 d, bool w) = this.lotAudit(address(s), lps[i], t);
            require(n == 31 && d == 31 && w, "w1: 31 unexpired lots with distinct expiries");
        }
    }

    /// @dev Builds 63 one-LP fillers (matured), then `legs` W1 shards of P LPs (their newest tranches still pending at
    ///      the swap); the W1 shards join both routers first, then the fillers. In the RC2 router every member then has
    ///      pass 0 and ties go to the lower position, so the W1 shards are the legs; in the RC1 router the draw is aimed
    ///      at the first W1 shard. The same joining order as RC1's own bench.
    function _cellW1(uint256 p, uint256 legs, uint256) internal returns (RuleXShard[] memory sh, uint256 q) {
        RuleXShard[] memory fl = new RuleXShard[](63);
        for (uint256 i; i < 63; ++i) {
            fl[i] = _shard(1);
            _addLp(fl[i], 1200e6, 0);
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        sh = new RuleXShard[](legs);
        for (uint256 i; i < legs; ++i) {
            sh[i] = _w1Shard(p);
            q += sh[i].fundable();
        }
        _setFeeds(3000e8);
        for (uint256 i; i < legs; ++i) {
            router.join(address(sh[i]));
            frouter.join(address(sh[i]));
        }
        for (uint256 i; i < 63; ++i) {
            router.join(address(fl[i]));
            frouter.join(address(fl[i]));
        }
        q = q / 3 * 3;
    }

    function _aimRc1(address s) internal {
        for (uint256 i = 1; i < 100_000; ++i) {
            vm.prevrandao(bytes32(i * 7919));
            if (router.peek() == s) return;
        }
        revert("no seed");
    }

    /// @notice RC1-RH cells in this harness (RC1 router and hook, unchanged): legs 1, 2, 4 at P = 16, 32. The 1-leg
    ///         P = 16 cell is RC1's W1.
    function test_rc1Cells() public {
        _benchOnly();
        uint256[2] memory ps = [uint256(16), 32];
        uint256[3] memory ls = [uint256(1), 2, 4];
        for (uint256 a; a < 2; ++a) {
            for (uint256 b; b < 3; ++b) {
                _setUpRc2();
                _addHook(1);
                _addFairHook(8, 12, madapter, 0);
                (RuleXShard[] memory sh, uint256 q) = _cellW1(ps[a], ls[b], 0);
                address[] memory c = new address[](ls[b] - 1);
                for (uint256 i = 1; i < ls[b]; ++i) {
                    c[i - 1] = address(sh[i]);
                }
                _aimRc1(address(sh[0]));
                uint256 g = _m(address(swapRouter), _routedCall(0, c, q));
                _row(ls[b] == 1 && ps[a] == 16 ? "W1" : "E2", "RC1-RH", ps[a], ls[b], g);
            }
        }
    }

    /// @notice RC2-FP cells: legs 1, 2, 4, 8 at P = 16, 32, with the fixed-price adapter (router and hook only) and with
    ///         the G04 adapter on mock feeds (two sources, sequencer feed; every feed cold). The 1-leg P = 16 cells are
    ///         W1.
    function test_rc2Cells() public {
        _benchOnly();
        uint256[2] memory ps = [uint256(16), 32];
        uint256[4] memory ls = [uint256(1), 2, 4, 8];
        for (uint256 ad; ad < 2; ++ad) {
            for (uint256 a; a < 2; ++a) {
                for (uint256 b; b < 4; ++b) {
                    if (ad == 0 && ls[b] > 1) continue; // fixed-price rows: W1 only
                    _setUpRc2();
                    IMarketRiskAdapter adp = ad == 0 ? IMarketRiskAdapter(address(madapter)) : padapter;
                    _addFairHook(8, 12, adp, 0);
                    (RuleXShard[] memory sh, uint256 q) = _cellW1(ps[a], ls[b], 0);
                    (uint256 aIn, uint256 qq) = _aInFor(0, q);
                    uint256 k = fhooks[0].nonce() + 1;
                    uint256 g = _m(address(swapRouter), _fairSellCall(0, aIn));
                    uint256 used;
                    for (uint256 i; i < sh.length; ++i) {
                        (, uint256 f,,,,) = sh[i].commitmentOf(address(fhooks[0]), k);
                        if (f != 0) ++used;
                    }
                    require(used == ls[b], "legs");
                    qq;
                    _row(
                        ls[b] == 1 && ps[a] == 16 ? "W1" : "E2",
                        ad == 0 ? "RC2-FP fixed price" : "RC2-FP G04 adapter",
                        ps[a],
                        ls[b],
                        g
                    );
                }
            }
        }
    }

    /// @notice Buy-back of an 8-leg RC2 quote over P = 16 shards (complete settlement of every leg's 16 funders).
    function test_rc2Recycle8() public {
        _benchOnly();
        _setUpRc2();
        _addFairHook(8, 12, padapter, 0);
        (RuleXShard[] memory sh, uint256 q) = _cellW1(16, 8, 0);
        (uint256 aIn,) = _aInFor(0, q);
        uint256 k = fhooks[0].nonce() + 1;
        _mustCall(_fairSellCall(0, aIn));
        address[] memory a = new address[](8);
        for (uint256 i; i < 8; ++i) {
            a[i] = address(sh[i]);
        }
        uint256 aOut = _aOutOf(0, k, a);
        uint256 g = _m(address(swapRouter), _fairRecycleCall(0, k, a, aOut));
        _row("E2", "RC2-FP recycle", 16, 8, g);
    }

    /// @notice Independence (RC1's definition): an RC2 routed sell costs the same before and after adding 160 LPs in
    ///         10 other shards that are not router members, and another hook.
    function test_rc2Independence() public {
        _benchOnly();
        _setUpRc2();
        _addFairHook(8, 12, padapter, 0);
        RuleXShard s = _shard(16);
        for (uint256 i; i < 8; ++i) {
            _addLp(s, BASE, 0);
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        _setFeeds(3000e8);
        frouter.join(address(s));
        (uint256 aIn,) = _aInFor(0, 3000e6);
        uint256 snap = vm.snapshotState();
        uint256 g0 = _m(address(swapRouter), _fairSellCall(0, aIn));
        vm.revertToState(snap);
        for (uint256 k; k < 10; ++k) {
            RuleXShard o = _shard(16);
            for (uint256 i; i < 16; ++i) {
                _addLp(o, BASE, 0);
            }
        }
        vm.warp(vm.getBlockTimestamp() + 13);
        _addFairHook(4, 8, padapter, 0);
        _setFeeds(3000e8);
        uint256 g1 = _m(address(swapRouter), _fairSellCall(0, aIn));
        _row("independence", "RC2-FP before", 8, 1, g0);
        _row("independence", "RC2-FP after +160 LPs in 10 non-member shards and +1 hook", 8, 1, g1);
    }

    /// @notice Router occupancy (not part of a verdict): the same 1-leg sell (8 LPs) with 1, 2, 64 and 1,024 members.
    ///         The selected leaf's path rewrites up to depth slots; whether a slot changes between zero and non-zero
    ///         depends on how full the tree is, so gas depends (boundedly) on the number of members.
    function test_rc2Occupancy() public {
        _benchOnly();
        uint256[4] memory ms = [uint256(1), 2, 64, 1024];
        for (uint256 v; v < 4; ++v) {
            _setUpRc2();
            _addFairHook(8, 12, padapter, 0);
            RuleXShard s = _shard(16);
            for (uint256 i; i < 8; ++i) {
                _addLp(s, BASE, 0);
            }
            RuleXShard[] memory fl = new RuleXShard[](ms[v] - 1);
            for (uint256 i; i + 1 < ms[v]; ++i) {
                fl[i] = _shard(1);
                _addLp(fl[i], 1200e6, 0);
            }
            vm.warp(vm.getBlockTimestamp() + 13);
            _setFeeds(3000e8);
            frouter.join(address(s));
            for (uint256 i; i + 1 < ms[v]; ++i) {
                frouter.join(address(fl[i]));
            }
            (uint256 aIn,) = _aInFor(0, 3000e6);
            uint256 g = _m(address(swapRouter), _fairSellCall(0, aIn));
            _row("occupancy", "RC2-FP members", ms[v], 1, g);
        }
    }
}

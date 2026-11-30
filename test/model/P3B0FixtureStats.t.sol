// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {ClaimsBookModel} from "./ClaimsBookModel.sol";

/// @notice P3B-0 measurement: how often the inspected val3 book exercises each part of rule X that an index cannot
///         treat linearly, and how large the quantities that bound an indexed design are. Measurement only: the
///         replay applies the logged inputs to `ClaimsBookModel` and does not re-check outputs (the P3A differential
///         test does that on the same files).
/// @dev Quantities, per replay:
///   - open quotes (reserved or filled) at any time: m, the dimension of an LP's state in an exact rational index;
///   - funders per quote, and alpha = q / fundable (ppm) at each funding;
///   - LP events while a quote is open: each starts a new checkpoint class (an LP whose state can no longer be
///     derived from the same index as the others);
///   - at each settlement, the funders that are outside the linear regime: leavers (paid out), LPs in the 12 s
///     activation window, and clipped LPs (capacity <= 0 after their own exit); and how many clipped funders cross
///     back to positive capacity at that settlement (the case that needs per-funder work in any exact design);
///   - distinct checkpoint classes among a settling quote's funders (what a per-class exact index must update);
///   - backlog: number of fundings plus settlements between an LP's consecutive own events (what a replay-based
///     realization must process), including every LP's backlog at the end of the log.
/// Committed prefix (17,635 records) always; the full log (60,148) when P3A_FULL_FIXTURE=1 (see ClaimsBookDifferential).
contract P3B0FixtureStatsTest is Test {
    uint8 internal constant SEED = 1;
    uint8 internal constant DEP = 2;
    uint8 internal constant EXIT = 3;
    uint8 internal constant LOCK = 4;
    uint8 internal constant COMPLETE = 5;
    uint8 internal constant XFER = 6;
    uint8 internal constant FUND = 7;
    uint8 internal constant NOFUND = 9;
    uint8 internal constant FILL = 10;
    uint8 internal constant RECYCLE = 11;
    uint8 internal constant LAPSE = 14;
    uint8 internal constant RECOVER = 15;
    uint8 internal constant RELEASE = 16;

    struct Stats {
        uint256 records;
        uint256 funds;
        uint256 settles;
        uint256 maxOpen;
        uint256 maxFunders;
        uint256 sumFunders;
        uint256 maxAlphaPpm;
        uint256 sumAlphaPpm;
        uint256 lpEvents;
        uint256 lpEventsWhileOpen;
        uint256 leaverVisits;
        uint256 windowVisits;
        uint256 clippedVisits;
        uint256 crossings;
        uint256 maxDetachedPerSettle;
        uint256 settlesWithDetached;
        uint256 maxClassesPerSettle;
        uint256 maxBacklog;
        uint256 maxFinalBacklog;
        uint256 maps;
        uint256 fundsAtFullAlpha;
    }

    mapping(uint32 => bool) internal seen;
    uint32[] internal ids;
    mapping(uint32 => uint256) internal lastClass;
    mapping(uint32 => uint256) internal lastMap;

    function test_statsCommittedPrefix() public {
        Stats memory s = _run(vm.readFileBinary("test/fixtures/p3a/claims_val3_corr05_ttl12_s0.bin"));
        _log("committed prefix", s);
        assertEq(s.records, 17_635);
    }

    function test_statsFullLog() public {
        if (!vm.envOr("P3A_FULL_FIXTURE", false)) {
            vm.skip(true);
            return;
        }
        Stats memory s = _run(vm.readFileBinary("cache/p3a/claims_full.bin"));
        _log("full log", s);
    }

    function _own(Stats memory s, ClaimsBookModel m, uint32 o) internal {
        if (!seen[o]) {
            seen[o] = true;
            ids.push(o);
        }
        uint256 back = s.maps - lastMap[o];
        if (back > s.maxBacklog) s.maxBacklog = back;
        lastMap[o] = s.maps;
        lastClass[o] = s.funds;
        ++s.lpEvents;
        if (m.openCommitments() > 0) ++s.lpEventsWhileOpen;
    }

    function _run(bytes memory data) internal returns (Stats memory s) {
        vm.pauseGasMetering();
        ClaimsBookModel m = new ClaimsBookModel(900_000, 12, 86_400);
        uint256 n = data.length / 128;
        for (uint256 i; i < n; ++i) {
            uint256 fmp;
            assembly {
                fmp := mload(0x40)
            }
            (uint8 op, uint256 t, uint256 a, uint256 e, uint256 b, uint256 c, uint256 d) = _rec(data, i);
            uint32 o = uint32(a);
            if (op == SEED) {
                m.seed(o, [b, c]);
                _own(s, m, o);
            } else if (op == DEP) {
                m.deposit(o, [b, c], t, e);
                _own(s, m, o);
            } else if (op == EXIT) {
                m.redeem(o, e, t);
                _own(s, m, o);
            } else if (op == LOCK) {
                m.request(o, e, t);
                _own(s, m, o);
            } else if (op == COMPLETE) {
                (uint32 who,) = m.complete(a, t);
                _own(s, m, who);
            } else if (op == XFER) {
                m.transfer(o, uint32(d), e, t);
                _own(s, m, o);
                _own(s, m, uint32(d));
            } else if (op == FUND) {
                uint256 A = m.fundable(t);
                m.fund(a, b, t);
                ++s.funds;
                ++s.maps;
                uint256 alpha = b * 1e6 / A;
                if (alpha > s.maxAlphaPpm) s.maxAlphaPpm = alpha;
                if (b == A) ++s.fundsAtFullAlpha;
                s.sumAlphaPpm += alpha;
                uint256 nf = m.fundersOf(a).length;
                if (nf > s.maxFunders) s.maxFunders = nf;
                s.sumFunders += nf;
                if (m.openCommitments() > s.maxOpen) s.maxOpen = m.openCommitments();
            } else if (op == NOFUND) {
                // refused quote: no state change
            } else if (op == FILL) {
                m.fill(a, b);
            } else if (op == RECYCLE || op == LAPSE || op == RECOVER) {
                _settle(s, m, op, a, b, t);
                ++i; // the SETTLE record that follows carries outputs only
            } else if (op == RELEASE) {
                m.release(a, uint32(d));
                _own(s, m, uint32(d));
            } else {
                revert("unknown op");
            }
            assembly {
                mstore(0x40, fmp)
            }
        }
        for (uint256 j; j < ids.length; ++j) {
            uint256 back = s.maps - lastMap[ids[j]];
            if (back > s.maxFinalBacklog) s.maxFinalBacklog = back;
        }
        s.records = n;
        vm.resumeGasMetering();
    }

    function _settle(Stats memory s, ClaimsBookModel m, uint8 op, uint256 k, uint256 back, uint256 t) internal {
        uint32[] memory fs = m.fundersOf(k);
        bool[] memory clipped = new bool[](fs.length);
        uint256 detached;
        uint256 classes;
        for (uint256 j; j < fs.length; ++j) {
            uint32 o = fs[j];
            if (m.leaving(o)) {
                ++s.leaverVisits;
                ++detached;
            } else if (m.pendingOf(o, t) > 0) {
                ++s.windowVisits;
                ++detached;
            } else {
                (uint256 ac, uint256 pc) = m.caps(o, t);
                if (ac == 0 && pc == 0) {
                    clipped[j] = true;
                    ++s.clippedVisits;
                    ++detached;
                }
            }
            bool fresh = true;
            for (uint256 x; x < j; ++x) {
                if (lastClass[fs[x]] == lastClass[o]) fresh = false;
            }
            if (fresh) ++classes;
        }
        if (detached > s.maxDetachedPerSettle) s.maxDetachedPerSettle = detached;
        if (detached > 0) ++s.settlesWithDetached;
        if (classes > s.maxClassesPerSettle) s.maxClassesPerSettle = classes;
        if (op == RECYCLE) m.recycle(k, back);
        else if (op == LAPSE) m.lapse(k);
        else m.recover(k);
        ++s.settles;
        ++s.maps;
        for (uint256 j; j < fs.length; ++j) {
            if (!clipped[j]) continue;
            (uint256 ac, uint256 pc) = m.caps(fs[j], t);
            if (ac + pc > 0) ++s.crossings;
        }
    }

    function _rec(bytes memory data, uint256 i)
        internal
        pure
        returns (uint8 op, uint256 t, uint256 a, uint256 e, uint256 b, uint256 c, uint256 d)
    {
        uint256 w0;
        uint256 w1;
        uint256 w2;
        assembly ("memory-safe") {
            let p := add(add(data, 32), mul(i, 128))
            w0 := mload(p)
            w1 := mload(add(p, 32))
            w2 := mload(add(p, 64))
        }
        op = uint8(w0 >> 248);
        t = (w0 >> 200) & ((1 << 48) - 1);
        a = (w0 >> 168) & ((1 << 32) - 1);
        e = (w0 >> 104) & ((1 << 64) - 1);
        b = w1 >> 128;
        c = w1 & ((1 << 128) - 1);
        d = w2 >> 128;
    }

    function _log(string memory what, Stats memory s) internal pure {
        console2.log(what, "records", s.records);
        console2.log("fundings, settlements", s.funds, s.settles);
        console2.log("max open quotes (m)", s.maxOpen);
        console2.log("funders per quote: max, mean x1000", s.maxFunders, s.sumFunders * 1000 / s.funds);
        console2.log("alpha ppm: max, mean", s.maxAlphaPpm, s.sumAlphaPpm / s.funds);
        console2.log("fundings with q = fundable (alpha = 1)", s.fundsAtFullAlpha);
        console2.log("LP events, of which while a quote was open", s.lpEvents, s.lpEventsWhileOpen);
        console2.log("settlement visits: leaver, window, clipped", s.leaverVisits, s.windowVisits, s.clippedVisits);
        console2.log("clipped funders crossing to positive capacity", s.crossings);
        console2.log(
            "settlements with any detached funder; max per settlement", s.settlesWithDetached, s.maxDetachedPerSettle
        );
        console2.log("max distinct checkpoint classes among a quote's funders", s.maxClassesPerSettle);
        console2.log("max backlog (maps between own events); at end of log", s.maxBacklog, s.maxFinalBacklog);
    }
}

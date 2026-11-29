// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {ClaimsBookModel} from "./ClaimsBookModel.sol";

/// @notice Differential test: the Solidity model of the evaluated LP entitlement replays an inspected research book log
///         and must reproduce every output of the frozen Python book exactly.
/// @dev Fixture: `test/fixtures/p3a/claims_val3_corr05_ttl12_s0.bin`, written by
///      `simulations/p3a/export_claims_fixture.py` from the V4SIM freeze 2778d87 (code hash 47ee1e645325...): the
///      claims-book log of P2-5B val3 CORR rho 0.5 TTL 12 seed 0 with the frozen D3, rule X, the 86,400 s holding
///      period, the 25 new-LP cohorts and the M30 attacker. That world was inspected in P2-5B (it is one of the seven
///      val3 tail worlds); no evaluation or holdout data is used.
///
/// What is compared. Inputs are only the exogenous values of each event (deposit amounts, exit and lock fractions,
/// quote sizes, fill and recycle amounts, lapses, recoveries, which leaver is released). Everything the book decides is
/// recomputed by the model and checked: exit, lock, completion, transfer and release amounts; every funding split
/// (sha256 over (owner id, amount) in id order, and the funder count); every settlement split and which parts were
/// paid out to leavers (sha256 over (id, asset0, asset1, paid)); every funding refusal (the quote exceeded the active
/// capacity). Conservation is checked after every record.
///
/// Records are 128 bytes: w0 = op << 248 | t << 200 | a << 168 | e << 104; w1 = b << 128 | c; w2 = d << 128;
/// w3 = digest. Fields: SEED a=owner b,c=amounts | DEP a=owner b,c=amounts e=explicit expiry or 0 | EXIT a=owner
/// e=ppm b,c=paid | LOCK a=owner e=ppm b,c=locked d=request id | COMPLETE a=request id b,c=paid | XFER a=from d=to
/// e=ppm b,c=moved | FUND a=key b=q d=funders w3 | NOFUND b=q | FILL a=key b=counter asset bought | RECYCLE a=key
/// b=USDC back | SETTLE a=key d=parts w3 | LAPSE, RECOVER a=key | RELEASE a=key d=owner b,c=paid.
///
/// The committed fixture is the first 19,000 events (17,635 records). The full log, which also contains the two
/// leaver releases at the end of the horizon, is generated into cache/p3a/claims_full.bin by the same script and
/// replayed by `test_replayFullLog` when the environment variable P3A_FULL_FIXTURE=1 is set.
contract ClaimsBookDifferentialTest is Test {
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
    uint8 internal constant SETTLE = 12;
    uint8 internal constant LAPSE = 14;
    uint8 internal constant RECOVER = 15;
    uint8 internal constant RELEASE = 16;

    string internal constant FIXTURE = "test/fixtures/p3a/claims_val3_corr05_ttl12_s0.bin";
    string internal constant FULL = "cache/p3a/claims_full.bin";
    bytes32 internal constant FIXTURE_SHA256 = 0x8b8d25712227bf2f964167ec8aee33112d4b783bea1c31667e060d44dccf59c3;

    struct Rec {
        uint8 op;
        uint256 t;
        uint256 a;
        uint256 e;
        uint256 b;
        uint256 c;
        uint256 d;
        bytes32 h;
    }

    struct Tally {
        uint256 records;
        uint256 funds;
        uint256 nofunds;
        uint256 settles;
        uint256 exits;
        uint256 locks;
        uint256 limitedExits;
        uint256 releases;
        // counterfactual price-free per-asset floor (AD-5), measured on every exit and lock; not part of the replay
        uint256 perAssetChecked;
        uint256 perAssetShort;
        uint256 perAssetShortValue;
        uint256 paidValue;
    }

    function test_replayCommittedPrefix() public {
        bytes memory data = vm.readFileBinary(FIXTURE);
        assertEq(sha256(data), FIXTURE_SHA256, "fixture differs from its recorded sha256");
        Tally memory s = _replay(data);
        _logCounterfactual(s);
        assertEq(s.records, 17_635);
        assertGt(s.funds, 5000);
        assertGt(s.settles, 5000);
        assertGt(s.exits, 10);
        assertGt(s.locks, 0);
    }

    /// Negative controls: the replay is sensitive enough to catch a one-unit change in a recorded exit, and the fixture
    /// exercises the rules that matter: without the holding period, or without the activation delay, the model
    /// diverges from the research book.
    function test_replayDetectsTamperedRecordAndRuleChanges() public {
        bytes memory data = vm.readFileBinary(FIXTURE);
        bytes memory bad = bytes.concat(data);
        uint256 n = bad.length / 128;
        uint256 at = type(uint256).max;
        for (uint256 i; i < n; ++i) {
            Rec memory r = _rec(bad, i);
            if (r.op == EXIT && r.b > 0) {
                at = i;
                break;
            }
        }
        assertLt(at, n, "fixture has a paid exit");
        // b sits in the high 128 bits of word 1: add one raw unit to the recorded asset0 payment
        assembly {
            let p := add(add(add(bad, 32), mul(at, 128)), 32)
            mstore(p, add(mload(p), shl(128, 1)))
        }
        vm.expectRevert(
            bytes(
                string.concat(
                    "exit asset0: ",
                    vm.toString(_rec(data, at).b),
                    " != ",
                    vm.toString(_rec(data, at).b + 1),
                    " at record ",
                    vm.toString(at)
                )
            )
        );
        this.replayWith(bad, 12, 86_400);
        vm.expectRevert();
        this.replayWith(data, 12, 0);
        vm.expectRevert();
        this.replayWith(data, 0, 86_400);
    }

    function test_replayFullLog() public {
        if (!vm.envOr("P3A_FULL_FIXTURE", false)) {
            vm.skip(true);
            return;
        }
        string memory path = vm.envOr("P3A_FULL_PATH", string(FULL));
        Tally memory s = _replay(vm.readFileBinary(path));
        _logCounterfactual(s);
        if (keccak256(bytes(path)) == keccak256(bytes(FULL))) {
            assertEq(s.releases, 2, "the full log has two leaver releases");
        }
    }

    function _logCounterfactual(Tally memory s) internal pure {
        console2.log("exits+locks checked", s.perAssetChecked, "per-asset floor pays less in", s.perAssetShort);
        console2.log("value paid by the evaluated rule (USD)", s.paidValue / 1e24);
        console2.log("value the per-asset floor would withhold (USD)", s.perAssetShortValue / 1e24);
    }

    function _rec(bytes memory data, uint256 i) internal pure returns (Rec memory r) {
        uint256 w0;
        uint256 w1;
        uint256 w2;
        bytes32 w3;
        assembly ("memory-safe") {
            let p := add(add(data, 32), mul(i, 128))
            w0 := mload(p)
            w1 := mload(add(p, 32))
            w2 := mload(add(p, 64))
            w3 := mload(add(p, 96))
        }
        r.op = uint8(w0 >> 248);
        r.t = (w0 >> 200) & ((1 << 48) - 1);
        r.a = (w0 >> 168) & ((1 << 32) - 1);
        r.e = (w0 >> 104) & ((1 << 64) - 1);
        r.b = w1 >> 128;
        r.c = w1 & ((1 << 128) - 1);
        r.d = w2 >> 128;
        r.h = w3;
    }

    function _replay(bytes memory data) internal returns (Tally memory) {
        return _replayWith(data, 12, 86_400);
    }

    /// @dev External entry for the negative controls (expectRevert needs an external call).
    function replayWith(bytes memory data, uint256 actDelay, uint256 tenure) external returns (Tally memory) {
        return _replayWith(data, actDelay, tenure);
    }

    function _replayWith(bytes memory data, uint256 actDelay, uint256 tenure) internal returns (Tally memory s) {
        vm.pauseGasMetering();
        require(data.length % 128 == 0, "record size");
        ClaimsBookModel m = new ClaimsBookModel(900_000, actDelay, tenure);
        uint256 n = data.length / 128;
        for (uint256 i; i < n; ++i) {
            // Everything allocated while one record is processed is dead afterwards; resetting the free memory pointer
            // keeps a 60,000-record replay inside the memory limit.
            uint256 fmp;
            assembly {
                fmp := mload(0x40)
            }
            Rec memory r = _rec(data, i);
            uint32 o = uint32(r.a);
            if (r.op == SEED) {
                m.seed(o, [r.b, r.c]);
            } else if (r.op == DEP) {
                m.deposit(o, [r.b, r.c], r.t, r.e);
            } else if (r.op == EXIT) {
                uint256[2] memory want = m.unlocked(o);
                _counterfactual(m, s, o, r, want);
                uint256[2] memory got = m.redeem(o, r.e, r.t);
                _eq2(got, r.b, r.c, i, "exit");
                if (got[0] + got[1] > 0 && (got[0] < want[0] || got[1] < want[1]) && r.e >= 1_000_000) {
                    ++s.limitedExits;
                }
                ++s.exits;
            } else if (r.op == LOCK) {
                _counterfactual(m, s, o, r, m.unlocked(o));
                (uint256 rid, uint256[2] memory got) = m.request(o, r.e, r.t);
                _eq2(got, r.b, r.c, i, "lock");
                _eq(rid, r.d, "lock id", i);
                ++s.locks;
            } else if (r.op == COMPLETE) {
                (, uint256[2] memory got) = m.complete(r.a, r.t);
                _eq2(got, r.b, r.c, i, "complete");
            } else if (r.op == XFER) {
                _eq2(m.transfer(o, uint32(r.d), r.e, r.t), r.b, r.c, i, "transfer");
            } else if (r.op == FUND) {
                m.fund(r.a, r.b, r.t);
                (bytes32 h, uint256 cnt) = _fundDigest(m, r.a);
                _eq(cnt, r.d, "funder count", i);
                _eq(h, r.h, "funding split", i);
                ++s.funds;
            } else if (r.op == NOFUND) {
                if (r.b <= m.fundable(r.t)) _fail("refused quote was fundable", i);
                ++s.nofunds;
            } else if (r.op == FILL) {
                m.fill(r.a, r.b);
            } else if (r.op == RECYCLE || r.op == LAPSE || r.op == RECOVER) {
                (uint32[] memory os, uint256[2][] memory p, bool[] memory paid) =
                    r.op == RECYCLE ? m.recycle(r.a, r.b) : (r.op == LAPSE ? m.lapse(r.a) : m.recover(r.a));
                Rec memory st = _rec(data, ++i);
                if (st.op != SETTLE) _fail("settle record expected", i);
                assertEq(st.a, r.a);
                (bytes32 h, uint256 cnt) = _settleDigest(os, p, paid);
                _eq(cnt, st.d, "settled parts", i);
                _eq(h, st.h, "settlement split", i);
                ++s.settles;
            } else if (r.op == RELEASE) {
                _eq2(m.release(r.a, uint32(r.d)), r.b, r.c, i, "release");
                ++s.releases;
            } else {
                _fail("unknown op", i);
            }
            m.check();
            assembly {
                mstore(0x40, fmp)
            }
        }
        s.records = n;
        vm.resumeGasMetering();
    }

    /// @dev What the price-free per-asset floor (AD-5) would have paid for the same request in the same state, compared
    ///      with what the evaluated value floor paid (the recorded amounts). Measurement only.
    function _counterfactual(ClaimsBookModel m, Tally memory s, uint32 o, Rec memory r, uint256[2] memory un)
        internal
        view
    {
        uint256[2] memory want = r.e >= 1_000_000 ? un : [un[0] * r.e / 1_000_000, un[1] * r.e / 1_000_000];
        uint256[2] memory alt = m.perAssetPay(o, want, r.t);
        uint256 v = m.V([r.b, r.c]);
        uint256 va = m.V(alt);
        ++s.perAssetChecked;
        s.paidValue += v;
        if (va < v) {
            ++s.perAssetShort;
            s.perAssetShortValue += v - va;
        }
    }

    /// @dev Messages are built only on failure: building one per record would grow memory with the log length.
    function _eq2(uint256[2] memory got, uint256 b, uint256 c, uint256 i, string memory what) internal pure {
        if (got[0] != b) _fail(string.concat(what, " asset0: ", vm.toString(got[0]), " != ", vm.toString(b)), i);
        if (got[1] != c) _fail(string.concat(what, " asset1: ", vm.toString(got[1]), " != ", vm.toString(c)), i);
    }

    function _eq(uint256 got, uint256 want, string memory what, uint256 i) internal pure {
        if (got != want) _fail(string.concat(what, ": ", vm.toString(got), " != ", vm.toString(want)), i);
    }

    function _eq(bytes32 got, bytes32 want, string memory what, uint256 i) internal pure {
        if (got != want) _fail(what, i);
    }

    function _fail(string memory what, uint256 i) internal pure {
        revert(string.concat(what, " at record ", vm.toString(i)));
    }

    function _fundDigest(ClaimsBookModel m, uint256 k) internal view returns (bytes32, uint256) {
        uint32[] memory os = m.fundersOf(k);
        _sort(os);
        bytes memory buf;
        for (uint256 i; i < os.length; ++i) {
            buf = bytes.concat(buf, abi.encodePacked(os[i], uint128(m.fundOf(k, os[i]))));
        }
        return (sha256(buf), os.length);
    }

    function _settleDigest(uint32[] memory os, uint256[2][] memory p, bool[] memory paid)
        internal
        pure
        returns (bytes32, uint256 cnt)
    {
        uint256 n = os.length;
        uint32[] memory idx = new uint32[](n);
        for (uint256 i; i < n; ++i) {
            idx[i] = uint32(i);
        }
        // sort positions by owner id
        for (uint256 i = 1; i < n; ++i) {
            uint32 x = idx[i];
            uint256 j = i;
            while (j > 0 && os[idx[j - 1]] > os[x]) {
                idx[j] = idx[j - 1];
                --j;
            }
            idx[j] = x;
        }
        bytes memory buf;
        for (uint256 i; i < n; ++i) {
            uint256 k = idx[i];
            if (p[k][0] == 0 && p[k][1] == 0) continue;
            buf = bytes.concat(buf, abi.encodePacked(os[k], uint128(p[k][0]), uint128(p[k][1]), paid[k] ? uint8(1) : 0));
            ++cnt;
        }
        return (sha256(buf), cnt);
    }

    function _sort(uint32[] memory a) internal pure {
        for (uint256 i = 1; i < a.length; ++i) {
            uint32 x = a[i];
            uint256 j = i;
            while (j > 0 && a[j - 1] > x) {
                a[j] = a[j - 1];
                --j;
            }
            a[j] = x;
        }
    }
}

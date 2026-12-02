// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {ClaimsBookModel} from "../model/ClaimsBookModel.sol";
import {RcLedgerHarness} from "./RcLedgerHarness.sol";
import {RuleXLedger} from "../../src/rc/RuleXLedger.sol";

/// @notice Exactness of the release-candidate shard ledger (`src/rc/RuleXLedger.sol`, a copy of the P3B-V1.1 ledger plus
///         lending entry points that no model operation calls; same-second merges, the pending-tranche cap, the
///         maintained capacity sum and fund-up-to). It must equal the frozen Rule-X model (`ClaimsBookModel`, itself
///         replayed exactly against the research book in P3A) on (1) the committed research fixture, checking every
///         recorded output, and (2) randomized sequences, checking every output and the whole state after every
///         operation. The admission rules may only refuse deposits: a refused deposit is then not applied to the model,
///         and nothing else may differ.
/// @dev The fixture is the P3A one (P2-5B val3 CORR rho 0.5 TTL 12 seed 0, inspected, not evaluation data). It uses
///      seeding, 31 deposits, 5,401 fundings, exits, locks and completions, and never more than 3 unexpired lots per
///      owner, so it lies inside the shard's admission rules.
contract RcLedgerModelDifferentialTest is Test {
    /// @dev The provisional pending-tranche cap of the architecture (K = 2).
    uint256 internal constant PEND_CAP = 2;
    string internal constant FIXTURE = "test/fixtures/p3a/claims_val3_corr05_ttl12_s0.bin";

    ClaimsBookModel internal m;
    RcLedgerHarness internal h;
    uint32[] internal ids;
    mapping(uint32 => bool) internal seen;

    function _rec(bytes memory data, uint256 i)
        internal
        pure
        returns (uint8 op, uint256 t, uint256 a, uint256 e, uint256 b, uint256 c, uint256 d, bytes32 hh)
    {
        uint256 w0;
        uint256 w1;
        uint256 w2;
        assembly ("memory-safe") {
            let p := add(add(data, 32), mul(i, 128))
            w0 := mload(p)
            w1 := mload(add(p, 32))
            w2 := mload(add(p, 64))
            hh := mload(add(p, 96))
        }
        op = uint8(w0 >> 248);
        t = (w0 >> 200) & ((1 << 48) - 1);
        a = (w0 >> 168) & ((1 << 32) - 1);
        e = (w0 >> 104) & ((1 << 64) - 1);
        b = w1 >> 128;
        c = w1 & ((1 << 128) - 1);
        d = w2 >> 128;
    }

    function _see(uint32 o) internal {
        if (!seen[o]) {
            seen[o] = true;
            ids.push(o);
        }
    }

    /// Replays all 17,635 records of the committed research fixture through the shard ledger and checks every
    /// recorded output (the same digests P3A checks for the model). The model runs alongside, and the full state of
    /// both is compared every 250 records and at the end.
    function test_replayResearchFixture() public {
        if (_variant()) vm.skip(true);
        vm.pauseGasMetering();
        bytes memory data = vm.readFileBinary(FIXTURE);
        m = new ClaimsBookModel(900_000, 12, 86_400);
        h = new RcLedgerHarness(128, PEND_CAP);
        uint256 n = data.length / 128;
        uint256 funds;
        uint256 settles;
        uint256 full;
        for (uint256 i; i < n; ++i) {
            uint256 fmp;
            assembly {
                fmp := mload(0x40)
            }
            (uint8 op, uint256 t, uint256 a, uint256 e, uint256 b, uint256 c, uint256 d, bytes32 hh) = _rec(data, i);
            uint32 o = uint32(a);
            if (op == 1) {
                _see(o);
                m.seed(o, [b, c]);
                h.seed(o, b, c);
            } else if (op == 2) {
                _see(o);
                require(e == 0, "explicit expiry");
                m.deposit(o, [b, c], t, 0);
                h.deposit(o, b, c, t);
            } else if (op == 3) {
                (uint256 p0, uint256 p1) = h.redeem(o, e, t);
                m.redeem(o, e, t);
                _eq(p0, b, "exit0", i);
                _eq(p1, c, "exit1", i);
            } else if (op == 4) {
                (uint256 rid, uint256 p0, uint256 p1) = h.request(o, e, t);
                m.request(o, e, t);
                _eq(p0, b, "lock0", i);
                _eq(p1, c, "lock1", i);
                _eq(rid, d, "rid", i);
            } else if (op == 5) {
                (, uint256 p0, uint256 p1) = h.complete(a, t);
                m.complete(a, t);
                _eq(p0, b, "complete0", i);
                _eq(p1, c, "complete1", i);
            } else if (op == 7) {
                h.fund(a, b, t);
                m.fund(a, b, t);
                (bytes32 dg, uint256 cnt) = _fundDigest(a);
                _eq(cnt, d, "funders", i);
                if (dg != hh) _fail("funding split", i);
                ++funds;
            } else if (op == 9) {
                if (b <= h.fundable(t)) _fail("refused quote fundable", i);
            } else if (op == 10) {
                h.fill(a, b);
                m.fill(a, b);
            } else if (op == 11 || op == 14 || op == 15) {
                if (op == 11) {
                    h.recycle(a, b);
                    m.recycle(a, b);
                } else if (op == 14) {
                    h.lapse(a);
                    m.lapse(a);
                } else {
                    h.recover(a);
                    m.recover(a);
                }
                (,,,,,, uint256 d2, bytes32 h2) = _rec(data, ++i);
                (bytes32 dg, uint256 cnt) = _settleDigest();
                _eq(cnt, d2, "settled parts", i);
                if (dg != h2) _fail("settlement split", i);
                ++settles;
            } else if (op == 16) {
                (uint256 p0, uint256 p1) = h.release(a, uint32(d));
                m.release(a, uint32(d));
                _eq(p0, b, "release0", i);
                _eq(p1, c, "release1", i);
            } else {
                _fail("unsupported op", i);
            }
            if (i % 250 == 0 || i + 1 == n) {
                _compareState(t, i);
                ++full;
            }
            assembly {
                mstore(0x40, fmp)
            }
        }
        console2.log("records", n);
        console2.log("fundings, settlements, full-state comparisons", funds, settles, full);
        assertEq(n, 17_635);
        vm.resumeGasMetering();
    }

    /// Negative control: a one-unit change to a recorded exit is caught by the shard ledger's replay.
    function test_replayDetectsOneUnitChange() public {
        if (_variant()) vm.skip(true);
        bytes memory data = vm.readFileBinary(FIXTURE);
        bytes memory bad = bytes.concat(data);
        uint256 n = bad.length / 128;
        uint256 at = type(uint256).max;
        for (uint256 i; i < n; ++i) {
            (uint8 op,,,, uint256 b,,,) = _rec(bad, i);
            if (op == 3 && b > 0) {
                at = i;
                break;
            }
        }
        assertLt(at, n);
        assembly {
            let p := add(add(add(bad, 32), mul(at, 128)), 32)
            mstore(p, add(mload(p), shl(128, 1)))
        }
        vm.expectRevert();
        this.replayExternal(bad);
    }

    function replayExternal(bytes memory data) external {
        // same as the committed replay, against tampered data; stops at the first mismatch
        vm.pauseGasMetering();
        h = new RcLedgerHarness(128, PEND_CAP);
        uint256 n = data.length / 128;
        for (uint256 i; i < n; ++i) {
            (uint8 op, uint256 t, uint256 a, uint256 e, uint256 b, uint256 c,,) = _rec(data, i);
            uint32 o = uint32(a);
            if (op == 1) {
                h.seed(o, b, c);
            } else if (op == 2) {
                h.deposit(o, b, c, t);
            } else if (op == 3) {
                (uint256 p0, uint256 p1) = h.redeem(o, e, t);
                _eq(p0, b, "exit0", i);
                _eq(p1, c, "exit1", i);
                return;
            } else if (op == 4) {
                h.request(o, e, t);
            } else if (op == 5) {
                h.complete(a, t);
            } else if (op == 7) {
                h.fund(a, b, t);
            } else if (op == 10) {
                h.fill(a, b);
            } else if (op == 11) {
                h.recycle(a, b);
                ++i;
            } else if (op == 14) {
                h.lapse(a);
                ++i;
            } else if (op == 15) {
                h.recover(a);
                ++i;
            }
        }
    }

    // ------------------------------------------------------------------ randomized differential
    uint256 internal rng;
    uint256 internal pendCapOf;
    uint256 internal pendRefusedTotal;
    uint256 internal upToTotal;

    function _r(uint256 mod) internal returns (uint256) {
        rng = uint256(keccak256(abi.encode(rng)));
        return mod == 0 ? 0 : rng % mod;
    }

    struct Ctx {
        uint256 t;
        uint256 nextK;
        uint256[] reserved;
        uint256[] filled;
        uint256[] rids;
        uint256 ops;
        uint256 okOps;
        uint256 lotRefused;
        uint256 vacated;
        uint256 pendRefused;
        uint256 upTo;
        uint256 tooLarge;
    }

    /// 60 sequences of 250 operations over up to 10 LPs, with pending caps 1, 2 and 32 in rotation: deposits (1 raw to
    /// 1e9 raw, counter asset optional; same-second bursts that merge, 1 s bursts that reach the pending cap, 13 s
    /// bursts that reach the 32-lot cap), exits, locks, completions, fundings (exact, and fund-up-to against the
    /// model's fund(min(q, fundable))), fills, recycles, lapses, recoveries, leaver releases, vacating and readmitting,
    /// and time jumps from 1 s to 2 days. Every operation is attempted on both; they must both succeed with equal
    /// outputs or both revert. The only allowed asymmetry is a deposit refused by the lot cap or the pending cap (the
    /// model's deposit is then not applied). After every operation the maintained capacity sum must equal its
    /// recomputation and the model's fundable capacity 12 s later.
    function test_randomizedDifferential() public {
        vm.pauseGasMetering();
        uint256 total;
        uint256 okTotal;
        uint256 lotRef;
        uint256 vac;
        for (uint256 s; s < 60; ++s) {
            (uint256 o1, uint256 o2, uint256 o3, uint256 o4) = _sequence(s);
            total += o1;
            okTotal += o2;
            lotRef += o3;
            vac += o4;
        }
        console2.log("operations, succeeded, lot-cap refusals, vacates", total, okTotal, lotRef);
        console2.log("vacated accounts", vac);
        console2.log("pending-cap refusals, fund-up-to calls", pendRefusedTotal, upToTotal);
        assertGt(okTotal, 8000);
        assertGt(lotRef, 0);
        assertGt(pendRefusedTotal, 0);
        assertGt(upToTotal, 0);
        if (!_variant()) assertGt(vac, 0);
        vm.resumeGasMetering();
    }

    /// @dev GAS-01 variants (test/gas01/Gas01Differential.t.sol) scale USDC deposits, so that quotes reach every entry
    ///      packing, or start from an exhausted parts-slot range. The defaults leave this test exactly as in RC2.
    function _scale() internal view virtual returns (uint256) {
        return 1;
    }

    function _newHarness(uint256 cap, uint256 pc) internal virtual returns (RcLedgerHarness) {
        return new RcLedgerHarness(cap, pc);
    }

    function _variant() internal view virtual returns (bool) {
        return false;
    }

    function _sequence(uint256 s) internal returns (uint256, uint256, uint256, uint256) {
        rng = uint256(keccak256(abi.encode("p3bv11", s)));
        m = new ClaimsBookModel(900_000, 12, 86_400);
        pendCapOf = s % 3 == 0 ? 1 : (s % 3 == 1 ? 2 : 32);
        h = _newHarness(16, pendCapOf);
        delete ids;
        Ctx memory x;
        x.t = 100_000;
        x.nextK = 1;
        x.reserved = new uint256[](0);
        uint256 nLp = 2 + _r(9);
        for (uint32 o = 1; o <= nLp; ++o) {
            seen[o] = false;
        }
        for (uint256 step; step < 250; ++step) {
            _step(x, nLp);
            _compareState(x.t, step);
        }
        pendRefusedTotal += x.pendRefused;
        upToTotal += x.upTo;
        return (x.ops, x.okOps, x.lotRefused, x.vacated);
    }

    function _step(Ctx memory x, uint256 nLp) internal {
        uint256 r = _r(100);
        uint32 o = uint32(1 + _r(nLp));
        ++x.ops;
        if (r < 18) {
            uint256 a0 = (_r(4) == 0 ? 1 + _r(10) : 1 + _r(1e9)) * _scale();
            uint256 a1 = _r(3) == 0 ? _r(1e18) : 0;
            // burst kinds: same second (merges into one lot and tranche), 1 s apart (reaches the pending cap) and 13 s
            // apart (each tranche activates before the next; reaches the 32-lot cap)
            uint256 kind = _r(30);
            uint256 burst = kind < 27 ? 1 : 40;
            uint256 gap = kind == 28 ? 1 : (kind == 29 ? 13 : 0);
            for (uint256 j; j < burst; ++j) {
                if (j > 0) x.t += gap;
                (bool okH, bytes memory err) = address(h).call(abi.encodeCall(h.deposit, (o, a0, a1, x.t)));
                if (!okH) {
                    bytes4 sel = bytes4(err);
                    if (sel == RuleXLedger.LotCap.selector) {
                        ++x.lotRefused;
                    } else if (sel == RuleXLedger.PendingCap.selector) {
                        ++x.pendRefused;
                    } else if (sel == RuleXLedger.TooLarge.selector && _scale() != 1) {
                        // scaled GAS-01 variants only: the 2^96 packed-storage bound (the model has none)
                        ++x.tooLarge;
                    } else {
                        revert("unexpected deposit refusal");
                    }
                    continue;
                }
                _see(o);
                m.deposit(o, [a0, a1], x.t, 0);
                ++x.okOps;
            }
        } else if (r < 26) {
            uint256 frac = _r(3) == 0 ? 1_000_000 : 1 + _r(1_000_000);
            (bool okH, bytes memory rh) = address(h).call(abi.encodeCall(h.redeem, (o, frac, x.t)));
            (bool okM, bytes memory rm) = address(m).call(abi.encodeCall(m.redeem, (o, frac, x.t)));
            _same(okH, okM, rh, rm, true);
        } else if (r < 32) {
            uint256 frac = _r(3) == 0 ? 1_000_000 : 1 + _r(1_000_000);
            (bool okH, bytes memory rh) = address(h).call(abi.encodeCall(h.request, (o, frac, x.t)));
            (bool okM, bytes memory rm) = address(m).call(abi.encodeCall(m.request, (o, frac, x.t)));
            assertEq(okH, okM, "request status");
            if (okH) {
                (uint256 rid, uint256 p0, uint256 p1) = abi.decode(rh, (uint256, uint256, uint256));
                (uint256 ridM, uint256[2] memory pm) = abi.decode(rm, (uint256, uint256[2]));
                assertEq(rid, ridM, "rid");
                assertEq(p0, pm[0], "lock0");
                assertEq(p1, pm[1], "lock1");
                if (rid != 0) x.rids = _push(x.rids, rid);
                ++x.okOps;
            }
        } else if (r < 36) {
            if (x.rids.length == 0) return;
            uint256 j = _r(x.rids.length);
            (bool okH, bytes memory rh) = address(h).call(abi.encodeCall(h.complete, (x.rids[j], x.t)));
            (bool okM, bytes memory rm) = address(m).call(abi.encodeCall(m.complete, (x.rids[j], x.t)));
            assertEq(okH, okM, "complete status");
            if (okH) {
                (, uint256 p0, uint256 p1) = abi.decode(rh, (uint32, uint256, uint256));
                (, uint256[2] memory pm) = abi.decode(rm, (uint32, uint256[2]));
                assertEq(p0, pm[0]);
                assertEq(p1, pm[1]);
                x.rids = _drop(x.rids, j);
                ++x.okOps;
            }
        } else if (r < 58) {
            uint256 A = h.fundable(x.t);
            assertEq(A, m.fundable(x.t), "fundable");
            uint256 q = _r(5) == 0 ? A + 1 : (A == 0 ? 1 : 1 + _r(A));
            if (_r(8) == 0) q = 1 + _r(3);
            uint256 k = x.nextK++;
            bool okH;
            bool okM;
            if (_r(2) == 0) {
                // fund-up-to must equal the model's fund(min(qMax, fundable)), and fund nothing when that is 0
                uint256 got = h.fundUpTo(k, q, x.t);
                uint256 want = q < A ? q : A;
                assertEq(got, want, "fund up to");
                okH = got != 0;
                okM = want != 0 && _try(abi.encodeCall(m.fund, (k, want, x.t)), address(m));
                ++x.upTo;
            } else {
                okH = _try(abi.encodeCall(h.fund, (k, q, x.t)), address(h));
                okM = _try(abi.encodeCall(m.fund, (k, q, x.t)), address(m));
            }
            assertEq(okH, okM, "fund status");
            if (okH) {
                x.reserved = _push(x.reserved, k);
                for (uint256 i; i < ids.length; ++i) {
                    assertEq(h.fundOf(k, ids[i]), m.fundOf(k, ids[i]), "part");
                }
                ++x.okOps;
            }
        } else if (r < 70) {
            if (x.reserved.length == 0) return;
            uint256 j = _r(x.reserved.length);
            uint256 k = x.reserved[j];
            (, uint256 q,) = m.poolOf(k);
            uint256 a = _r(6) == 0 ? 0 : q * (1 + _r(5e8)) / 1000;
            // scaled variants only (q below 2^96 / 5e5 without scaling): keep the counter asset below 2^96
            if (a >> 96 != 0) a >>= 32;
            h.fill(k, a);
            m.fill(k, a);
            x.reserved = _drop(x.reserved, j);
            x.filled = _push(x.filled, k);
            ++x.okOps;
        } else if (r < 80) {
            if (x.filled.length == 0) return;
            uint256 j = _r(x.filled.length);
            uint256 k = x.filled[j];
            (uint256[2] memory pl,,) = m.poolOf(k);
            uint256 back = pl[1] * (_r(2_000_000)) / 3e11 / 1e6 * 3;
            if (_r(4) == 0) back = _r(1e10);
            h.recycle(k, back);
            (uint32[] memory os, uint256[2][] memory p, bool[] memory paid) = m.recycle(k, back);
            _compareSettle(os, p, paid);
            x.filled = _drop(x.filled, j);
            ++x.okOps;
        } else if (r < 85) {
            if (x.reserved.length == 0) return;
            uint256 j = _r(x.reserved.length);
            h.lapse(x.reserved[j]);
            (uint32[] memory os, uint256[2][] memory p, bool[] memory paid) = m.lapse(x.reserved[j]);
            _compareSettle(os, p, paid);
            x.reserved = _drop(x.reserved, j);
            ++x.okOps;
        } else if (r < 88) {
            if (x.filled.length == 0) return;
            uint256 j = _r(x.filled.length);
            h.recover(x.filled[j]);
            (uint32[] memory os, uint256[2][] memory p, bool[] memory paid) = m.recover(x.filled[j]);
            _compareSettle(os, p, paid);
            x.filled = _drop(x.filled, j);
            ++x.okOps;
        } else if (r < 92) {
            if (x.filled.length == 0) return;
            uint256 j = _r(x.filled.length);
            uint256 k = x.filled[j];
            (bool okH, bytes memory rh) = address(h).call(abi.encodeCall(h.release, (k, o)));
            (bool okM, bytes memory rm) = address(m).call(abi.encodeCall(m.release, (k, o)));
            assertEq(okH, okM, "release status");
            if (okH) {
                (uint256 p0, uint256 p1) = abi.decode(rh, (uint256, uint256));
                uint256[2] memory pm = abi.decode(rm, (uint256[2]));
                assertEq(p0, pm[0], "release0");
                assertEq(p1, pm[1], "release1");
                (,, uint8 st) = m.poolOf(k);
                if (st == 0) x.filled = _drop(x.filled, j);
                ++x.okOps;
            }
        } else if (r < 95) {
            // vacate: allowed only when the model's account is empty too
            if (_try(abi.encodeCall(h.vacate, (o, x.t)), address(h))) {
                uint256[2] memory f = m.freeOf(o);
                assertEq(f[0] + f[1] + m.E(o), 0, "vacated a non-empty account");
                ++x.vacated;
                ++x.okOps;
            }
        } else {
            x.t += _r(3) == 0 ? 1 + _r(20) : (_r(2) == 0 ? 1 + _r(7200) : 1 + _r(172_800));
        }
    }

    function _same(bool okH, bool okM, bytes memory rh, bytes memory rm, bool isRedeem) internal {
        assertEq(okH, okM, "status");
        if (okH && isRedeem) {
            (uint256 p0, uint256 p1) = abi.decode(rh, (uint256, uint256));
            uint256[2] memory pm = abi.decode(rm, (uint256[2]));
            assertEq(p0, pm[0], "exit0");
            assertEq(p1, pm[1], "exit1");
        }
    }

    function _compareSettle(uint32[] memory os, uint256[2][] memory p, bool[] memory paid) internal view {
        RcLedgerHarness.Part[] memory hp = h.settledParts();
        assertEq(hp.length, os.length, "settled count");
        for (uint256 i; i < os.length; ++i) {
            bool found;
            for (uint256 j; j < hp.length; ++j) {
                if (hp[j].id == os[i]) {
                    assertEq(hp[j].p0, p[i][0], "settle0");
                    assertEq(hp[j].p1, p[i][1], "settle1");
                    assertEq(hp[j].paid, paid[i], "paid");
                    found = true;
                }
            }
            assertTrue(found, "funder missing");
        }
    }

    function _compareState(uint256 t, uint256 i) internal view {
        for (uint256 j; j < ids.length; ++j) {
            uint32 o = ids[j];
            (uint256 f0, uint256 f1, uint256 l0, uint256 l1, uint256 e, bool lv) = h.lp(o);
            uint256[2] memory mf = m.freeOf(o);
            uint256[2] memory mu = m.unlocked(o);
            if (f0 != mf[0] || f1 != mf[1] || l0 != mf[0] - mu[0] || l1 != mf[1] - mu[1] || e != m.E(o)) {
                _fail(string.concat("state of owner ", vm.toString(o)), i);
            }
            if (lv != m.leaving(o) && f0 + f1 + e + l0 + l1 > 0) _fail("leaving flag", i);
            if (h.floorValue(o, t) != m.floorValue(o, t) && f0 + f1 + e > 0) _fail("floor value", i);
            (uint256 ac, uint256 pc) = h.caps(o, t);
            (uint256 mac, uint256 mpc) = m.caps(o, t);
            if (ac != mac || pc != mpc) _fail("caps", i);
        }
        (uint256 cm, uint256 cr) = h.capSums();
        if (cm != cr) _fail("capSum maintained != recomputed", i);
        if (cm != m.fundable(t + 12)) _fail("capSum != model fundable 12 s later", i);
        (uint256[2] memory b, uint256[2] memory ps, uint256 open) = h.totals();
        if (b[0] != m.backing(0) || b[1] != m.backing(1)) _fail("backing", i);
        if (ps[0] != m.poolSum(0) || ps[1] != m.poolSum(1)) _fail("pool sum", i);
        if (open != m.openCommitments()) _fail("open commitments", i);
    }

    function _fundDigest(uint256 k) internal view returns (bytes32, uint256 cnt) {
        uint32[] memory os = _sorted();
        bytes memory buf;
        for (uint256 i; i < os.length; ++i) {
            uint256 f = h.fundOf(k, os[i]);
            if (f == 0) continue;
            buf = bytes.concat(buf, abi.encodePacked(os[i], uint128(f)));
            ++cnt;
        }
        return (sha256(buf), cnt);
    }

    function _settleDigest() internal view returns (bytes32, uint256 cnt) {
        RcLedgerHarness.Part[] memory p = h.settledParts();
        for (uint256 i = 1; i < p.length; ++i) {
            RcLedgerHarness.Part memory x = p[i];
            uint256 j = i;
            while (j > 0 && p[j - 1].id > x.id) {
                p[j] = p[j - 1];
                --j;
            }
            p[j] = x;
        }
        bytes memory buf;
        for (uint256 i; i < p.length; ++i) {
            if (p[i].p0 == 0 && p[i].p1 == 0) continue;
            buf = bytes.concat(
                buf, abi.encodePacked(p[i].id, uint128(p[i].p0), uint128(p[i].p1), p[i].paid ? uint8(1) : 0)
            );
            ++cnt;
        }
        return (sha256(buf), cnt);
    }

    function _sorted() internal view returns (uint32[] memory a) {
        a = ids;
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

    function _try(bytes memory call, address target) internal returns (bool ok) {
        (ok,) = target.call(call);
    }

    function _push(uint256[] memory a, uint256 v) internal pure returns (uint256[] memory b) {
        b = new uint256[](a.length + 1);
        for (uint256 i; i < a.length; ++i) {
            b[i] = a[i];
        }
        b[a.length] = v;
    }

    function _drop(uint256[] memory a, uint256 j) internal pure returns (uint256[] memory b) {
        b = new uint256[](a.length - 1);
        uint256 w;
        for (uint256 i; i < a.length; ++i) {
            if (i != j) b[w++] = a[i];
        }
    }

    function _eq(uint256 got, uint256 want, string memory what, uint256 i) internal pure {
        if (got != want) _fail(string.concat(what, ": ", vm.toString(got), " != ", vm.toString(want)), i);
    }

    function _fail(string memory what, uint256 i) internal pure {
        revert(string.concat(what, " at record ", vm.toString(i)));
    }
}

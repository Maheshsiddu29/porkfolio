// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, stdError} from "forge-std/Test.sol";
import {ClaimsBookModel} from "../model/ClaimsBookModel.sol";
import {RcLedgerHarness} from "../rc/RcLedgerHarness.sol";

/// @notice Exposes the GAS-01 tranche-bound float for property tests.
contract PbProbe is RcLedgerHarness {
    constructor() RcLedgerHarness(32, 2) {}

    function enc(uint256 x) external pure returns (uint256) {
        return _pbEnc(x);
    }

    function dec(uint256 p) external pure returns (uint256) {
        return _pbDec(p);
    }
}

/// @notice GAS-01 targeted checks of the funding fast path (pending tranches skipped when the rounded-up ring bound
///         pb shows they cannot bind) against the frozen model, at and around the boundary where they start to bind,
///         and of the bound's encoding. The randomized model differential (`RcLedgerModelDifferential`) does not reach
///         the boundary within the float's rounding, so these tests are what kills a round-down mutant of `_pbEnc`.
contract Gas01LedgerTest is Test {
    PbProbe internal p;

    function setUp() public {
        p = new PbProbe();
    }

    /// dec(enc(x)) is the smallest representable value >= x, within 1/256 of x (relative) above 511.
    function testFuzz_pbEncIsTightUpperBound(uint256 x) public view {
        x = bound(x, 0, 1 << 133);
        uint256 e = p.enc(x);
        assertLt(e, 1 << 16, "16 bits");
        uint256 d = p.dec(e);
        assertGe(d, x, "upper bound");
        if (x < 512) assertEq(d, x, "exact below 512");
        else assertLe(d - x, x >> 8, "within 1/256");
        // monotone: enc of a smaller value never decodes above
        if (x > 0) assertLe(p.dec(p.enc(x - 1)), d, "monotone");
    }

    function _pair(uint256 cap) internal returns (RcLedgerHarness h, ClaimsBookModel m) {
        h = new RcLedgerHarness(cap, 2);
        m = new ClaimsBookModel(900_000, 12, 86_400);
    }

    /// The boundary case of the notes: un = 5,120, E = 0, so cap = 4,608 = un - 512; one pending tranche of 513 binds by
    /// one unit (active capacity 4,607). pb = enc(513) = 514 > 512 takes the exact path; a rounded-down bound (512)
    /// would wrongly report 4,608.
    function test_boundary_pendingBindsByOneUnit() public {
        (RcLedgerHarness h, ClaimsBookModel m) = _pair(4);
        uint256 t = 1_000_000;
        h.deposit(1, 4607, 0, t);
        m.deposit(1, [uint256(4607), 0], t, 0);
        t += 13;
        h.deposit(1, 513, 0, t);
        m.deposit(1, [uint256(513), 0], t, 0);
        assertEq(m.fundable(t), 4607, "model");
        assertEq(h.fundUpTo(1, type(uint96).max, t), 4607, "ledger fund-up-to");
        assertEq(h.fundOf(1, 1), 4607);
    }

    /// Fuzzed two-account states with one or two pending tranches of arbitrary size, an older active base and optional
    /// committed USDC (from an earlier filled quote), funded at 0..12 s after the last tranche: fund-up-to must equal
    /// the model's fundable, and every part the model's part.
    function testFuzz_fastPathMatchesModel(
        uint256 base1,
        uint256 tr1,
        uint256 tr1b,
        uint256 base2,
        uint256 tr2,
        uint256 preQ,
        uint256 dt,
        uint256 qFrac
    ) public {
        (RcLedgerHarness h, ClaimsBookModel m) = _pair(4);
        base1 = bound(base1, 1, 1e15);
        base2 = bound(base2, 0, 1e15);
        tr1 = bound(tr1, 0, 1e15);
        tr1b = bound(tr1b, 0, 1e13);
        tr2 = bound(tr2, 0, 1e15);
        dt = bound(dt, 0, 12);
        uint256 t = 1_000_000;
        h.deposit(1, base1, 0, t);
        m.deposit(1, [base1, 0], t, 0);
        if (base2 != 0) {
            h.deposit(2, base2, 0, t);
            m.deposit(2, [base2, 0], t, 0);
        }
        t += 13;
        // optional committed USDC: fund and fill a first quote now that the bases are active
        uint256 A0 = m.fundable(t);
        preQ = A0 == 0 ? 0 : bound(preQ, 0, A0);
        if (preQ != 0) {
            h.fund(100, preQ, t);
            m.fund(100, preQ, t);
            h.fill(100, 1e18);
            m.fill(100, 1e18);
        }
        if (tr1 != 0) {
            h.deposit(1, tr1, 0, t);
            m.deposit(1, [tr1, 0], t, 0);
        }
        if (tr1b != 0) {
            h.deposit(1, tr1b, 0, t + 1);
            m.deposit(1, [tr1b, 0], t + 1, 0);
        }
        if (tr2 != 0) {
            h.deposit(2, tr2, 0, t);
            m.deposit(2, [tr2, 0], t, 0);
        }
        t += 1 + dt;
        uint256 A = m.fundable(t);
        assertEq(h.fundable(t), A, "exact view");
        if (A == 0) {
            assertEq(h.fundUpTo(1, type(uint96).max, t), 0);
            return;
        }
        uint256 q = qFrac % 2 == 0 ? A : bound(qFrac, 1, A);
        assertEq(h.fundUpTo(1, q, t), q, "fund up to");
        m.fund(1, q, t);
        for (uint32 o = 1; o <= 2; ++o) {
            assertEq(h.fundOf(1, o), m.fundOf(1, o), "part");
        }
        (uint256 cm, uint256 cr) = h.capSums();
        assertEq(cm, cr, "capSum");
    }

    /// Near the boundary: a single LP with base B and one pending tranche T within a few units of the binding point
    /// T = (B + T) / 10 (E = 0), where a bound rounded the wrong way by one unit would change the active capacity.
    function testFuzz_nearBoundary(uint256 B, int256 d) public {
        B = bound(B, 4000, 1e15);
        d = bound(d, -700, 700);
        int256 T0 = int256(B / 9) + d;
        if (T0 <= 0) return;
        uint256 T = uint256(T0);
        (RcLedgerHarness h, ClaimsBookModel m) = _pair(4);
        uint256 t = 1_000_000;
        h.deposit(1, B, 0, t);
        m.deposit(1, [B, 0], t, 0);
        t += 13;
        h.deposit(1, T, 0, t);
        m.deposit(1, [T, 0], t, 0);
        uint256 A = m.fundable(t);
        assertEq(h.fundUpTo(1, type(uint96).max, t), A, "fund up to");
    }

    /// RC2 parity at the 2^96 packed-storage bound: a settlement that would take free0 = un + lock0 to 2^96 or above
    /// reverts with Panic(0x11), as RC2's checked uint96 `free0 += s0` did, also when part of free0 is locked (the
    /// account word holds only un, so the ledger must read lock0 for this check).
    function test_settleOverflowParityWithLockedUsdc() public {
        RcLedgerHarness h = new RcLedgerHarness(4, 2);
        uint256 t = 1_000_000;
        uint256 D = (1 << 96) - 1e6;
        h.deposit(1, D, 0, t);
        t += 86_401; // lot expired: exits allowed
        (, uint256 l0,) = h.request(1, 500_000, t);
        assertGt(l0, 0);
        uint256 q = h.fundUpTo(1, type(uint96).max, t);
        assertGt(q, 0);
        h.fill(1, 1e18);
        // free0 = D - q (un + lock0); back = q + 2e6 takes it above 2^96 - 1
        vm.expectRevert(stdError.arithmeticError);
        h.recycle(1, q + 2e6);
        // just below the bound succeeds
        h.recycle(1, q + 1e6 - 1);
        (uint256 f0,,,,,) = h.lp(1);
        assertEq(f0, (1 << 96) - 1);
    }
}

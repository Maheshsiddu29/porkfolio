// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title RuleXLedger
/// @notice Exact Rule X for one bounded shard: proportional funding by remaining risk capacity, per-quote funder parts,
///         86,400-second deposit lots, plus the debit and credit of idle USDC lent through the shard's lending sleeve.
///         Release-candidate code for local testing; not audited and not deployed.
/// @dev Semantics are those of `test/model/ClaimsBookModel.sol`, the line-by-line port of the frozen research book;
///      `test/p3bv11/RuleXLedger11.t.sol` replays randomized sequences and the research fixture against the model, and
///      `test/rc/RcLedgerDifferential.t.sol` checks that this copy behaves identically to `test/p3bv11/RuleXLedger11.sol`
///      on every operation the model defines. Differences from the model, none of which changes the outcome of an
///      operation the model accepts:
///      - Accounts are slots 1..lpCap (lpCap <= 32), reusable once empty. Largest-remainder ties go to the smaller
///        admission sequence `seq` (the model: the smaller owner id).
///      - Lots and pending tranches live in 32-entry rings. A deposit in the same second as the newest lot (tranche)
///        is added to it: lot expiry and tranche activation depend only on the deposit time, so every sum the model
///        computes is unchanged.
///      - Admission rules: a deposit is refused if it would create a 33rd unexpired lot (`LotCap`) or a pending
///        tranche beyond `pendCap` (`PendingCap`). With at most `pendCap` tranche entries in the ring, a funding reads
///        at most pendCap + 1 tranche slots per account, whatever an LP does.
///      - Raw amounts are below 2^96 (packed storage).
///      - `capSum` is maintained in O(1) per touched account: the sum over accounts of
///        cap_i = max(0, floor((u * un_i - (1 - u) * E_i) / 1e6)), which equals the fundable capacity 12 s later if
///        nothing else happens (every pending tranche has activated by then). Routers read it as a weight.
///      Lending (not in the model; rules in docs/release/RC1_LENDING_ACCOUNTING_SPEC.md): `_lendDebit` removes idle USDC
///      from accounts in proportion to their unlocked free USDC, and `_lendCredit` returns recalled USDC to one account.
///      Lent USDC is outside `backing`, every account's capacity and `capSum` until it is credited back.
///      Units: raw token units (index 0: funded asset, index 1: counter asset); value units 1e-24 USD at the research's
///      constant reference price (PX0, PX1); capacity shares in ppm; times in seconds.
///
///      GAS-01 storage layout (same values as RC2; only where they are stored changed). A funding and a settlement read
///      and write exactly one word per account (`acct`), written once:
///        acct[idx]  bits   0.. 95 un = free0 - lock0 (unlocked free USDC; free0 itself is un + lock0)
///                   bits  96..191 E (committed USDC)
///                   bits 192..223 seq
///                   bits 224..239 pb: a rounded-up upper bound on the USDC in the tranche ring (16-bit float,
///                                 mantissa bits 0..8, exponent bits 9..15; see `_pbEnc`)
///                   bits 240..245 trHead, 246..251 trLen (ring positions mod 64; ring slot = position mod 32)
///                   bit 252 live, bit 253 leaving, bit 254 mayLock (set whenever lock0 may be non-zero)
///        acct2[idx] bits   0.. 95 lock0, 96..191 free1, 192..197 lotHead, 198..203 lotLen
///        com[key]   bits 0..1 state (0 none, 1 reserved, 2 filled), 2..3 parts packing pk, 4..11 n (funder entries),
///                   12..51 deadline (< 2^40), 52..147 q, 148..243 counter asset of a filled pool (the RC2 pool's p1;
///                   its p0 is q while reserved and 0 once filled), 244..255 parts slot sid (0: entries stored by key)
///      Funder entries are idx << b | part, packed 4 (q < 2^56, b = 56), 3 (q < 2^77, b = 77) or 2 (b = 96) per word, in
///      a parts slot reused after settlement (free list in `cq`; 4,095 slots, then entries are stored by key).
///      Pending tranches limit a funding only when pend > un - cap. Since pend <= pb, a funding reads the tranche ring
///      only when pb > un - cap; otherwise the active capacity is cap exactly, as the model computes it.
abstract contract RuleXLedger {
    uint256 internal constant PPM = 1_000_000;
    uint256 internal constant U_PPM = 900_000;
    uint256 internal constant PX0 = 1e18;
    uint256 internal constant PX1 = 3e9;
    uint256 internal constant ACT_DELAY = 12;
    uint256 internal constant TENURE = 86_400;
    uint256 internal constant EXIT_MATURITY = 3600;
    uint256 internal constant RING = 32;
    uint256 internal constant MAX_LPS = 32;
    uint256 internal constant LIM = 1 << 96;
    uint256 internal constant M96 = LIM - 1;

    // acct word fields
    uint256 internal constant A_E = 96;
    uint256 internal constant A_SEQ = 192;
    uint256 internal constant A_PB = 224;
    uint256 internal constant A_TRH = 240;
    uint256 internal constant A_TRL = 246;
    uint256 internal constant A_LIVE = 1 << 252;
    uint256 internal constant A_LEAVING = 1 << 253;
    uint256 internal constant A_MAYLOCK = 1 << 254;
    /// @dev Bits 0..191 (un, E).
    uint256 internal constant A_UNE = (1 << 192) - 1;
    // com word fields
    uint256 internal constant C_PK = 2;
    uint256 internal constant C_N = 4;
    uint256 internal constant C_DL = 12;
    uint256 internal constant C_Q = 52;
    uint256 internal constant C_AMT = 148;
    uint256 internal constant C_SID = 244;
    uint256 internal constant MAX_SID = 4095;
    // acct2 word fields
    uint256 internal constant B_F1 = 96;
    uint256 internal constant B_LOH = 192;
    uint256 internal constant B_LOL = 198;

    /// @dev Maximum pending (not yet active) tranches per account; 1 to 32.
    uint256 internal immutable pendCap;

    /// @dev Hot account word (layout in the contract notes).
    mapping(uint256 => uint256) internal acct;
    /// @dev Second account word (layout in the contract notes).
    mapping(uint256 => uint256) internal acct2;
    mapping(uint256 => uint256) internal lock1Of;
    /// @dev (idx, position mod 32) -> t << 96 | usdc
    mapping(uint256 => mapping(uint256 => uint256)) internal trRing;
    /// @dev (idx, position mod 32) -> expiry << 192 | a0 << 96 | a1
    mapping(uint256 => mapping(uint256 => uint256)) internal lotRing;
    /// @dev Commitment word (layout in the contract notes).
    mapping(bytes32 => uint256) internal com;
    /// @dev Funder entries of a commitment without a parts slot (sid 0), by key and word index.
    mapping(bytes32 => mapping(uint256 => uint256)) internal parts;
    /// @dev Funder entries of a commitment with parts slot sid: word w at key sid << 8 | w. A free slot's word 0 holds
    ///      1 << 255 | next free slot.
    mapping(uint256 => uint256) internal sparts;
    /// @dev rid -> idx << 160 | maturity << 96 | a0, and rid -> a1
    mapping(uint256 => uint256) internal reqA;
    mapping(uint256 => uint256) internal reqB;

    /// @dev Highest slot ever used; slots above are untouched.
    uint256 internal hiIdx;
    uint256 internal lpCap;
    uint256 internal liveCount;
    uint256[] internal vacant;
    uint256 internal ridCounter;
    uint256[2] internal backing;
    /// @dev Open-commitment word: bits 0..63 open commitments, 64..75 free parts-slot list head, 76..87 parts slots
    ///      ever allocated, 128..255 USDC in pools (the RC2 poolSum[0]).
    uint256 internal cq;
    /// @dev Counter asset in pools (the RC2 poolSum[1]).
    uint256 internal poolSum1;
    /// @dev Sum of every live account's capacity ignoring pending tranches (raw USDC); see the contract notes.
    uint256 internal capSum;

    error Infeasible();
    error BadState();
    error LotCap();
    error PendingCap();
    error ShardFull();
    error TooLarge();
    error NotEmpty();

    constructor(uint256 pendCap_) {
        if (pendCap_ == 0 || pendCap_ > RING) revert PendingCap();
        pendCap = pendCap_;
    }

    // ------------------------------------------------------------------ account words
    function _trH(uint256 a) internal pure returns (uint256) {
        return (a >> A_TRH) & 63;
    }

    function _trL(uint256 a) internal pure returns (uint256) {
        return (a >> A_TRL) & 63;
    }

    function _withTr(uint256 a, uint256 h, uint256 l) internal pure returns (uint256) {
        return (a & ~(uint256(4095) << A_TRH)) | (h << A_TRH) | (l << A_TRL);
    }

    function _withPb(uint256 a, uint256 bound) internal pure returns (uint256) {
        return (a & ~(uint256(0xffff) << A_PB)) | (_pbEnc(bound) << A_PB);
    }

    /// @dev Smallest 16-bit float m << e (m < 512, e < 128) that is >= x. x < 2^133 here (at most 32 ring entries
    ///      below 2^96 each, plus one more amount below 2^96).
    function _pbEnc(uint256 x) internal pure returns (uint256) {
        if (x < 512) return x;
        uint256 e;
        uint256 y = x;
        unchecked {
            if (y >> 128 != 0) {
                y >>= 128;
                e += 128;
            }
            if (y >> 64 != 0) {
                y >>= 64;
                e += 64;
            }
            if (y >> 32 != 0) {
                y >>= 32;
                e += 32;
            }
            if (y >> 16 != 0) {
                y >>= 16;
                e += 16;
            }
            if (y >> 8 != 0) {
                y >>= 8;
                e += 8;
            }
            if (y >> 4 != 0) {
                y >>= 4;
                e += 4;
            }
            if (y >> 2 != 0) {
                y >>= 2;
                e += 2;
            }
            if (y >> 1 != 0) e += 1;
            // e = floor(log2 x) >= 9; keep 9 significant bits, rounded up
            e -= 8;
            uint256 m = x >> e;
            if (m << e != x) {
                ++m;
                if (m == 512) {
                    m = 256;
                    ++e;
                }
            }
            return (e << 9) | m;
        }
    }

    function _pbDec(uint256 p) internal pure returns (uint256) {
        return (p & 511) << (p >> 9);
    }

    function _pb(uint256 a) internal pure returns (uint256) {
        return _pbDec((a >> A_PB) & 0xffff);
    }

    function _isLive(uint256 idx) internal view returns (bool) {
        return acct[idx] & A_LIVE != 0;
    }

    // ------------------------------------------------------------------ admission
    /// @dev Assigns a slot (a vacated one first, else the next unused one up to lpCap) with tie-break sequence `seq`.
    function _admit(uint32 seq) internal returns (uint256 idx) {
        uint256 v = vacant.length;
        if (v > 0) {
            idx = vacant[v - 1];
            vacant.pop();
        } else {
            idx = hiIdx + 1;
            // packed funder entries hold idx in 8 bits
            if (idx > lpCap || idx > 255) revert ShardFull();
            hiIdx = idx;
        }
        acct[idx] = (uint256(seq) << A_SEQ) | A_LIVE;
        acct2[idx] = 0;
        ++liveCount;
    }

    /// @dev Frees an account with no tokens, no commitments, no locks and no unexpired lot, so that nothing it could
    ///      ever be owed or limited by is lost. A returning LP is admitted as a new account (new seq, fresh lots).
    function _vacate(uint256 idx, uint256 t) internal {
        uint256 a = acct[idx];
        uint256 b = acct2[idx];
        if (
            a & A_LIVE == 0 || a & A_UNE != 0 || b & ((1 << 192) - 1) != 0 || lock1Of[idx] != 0
                || _floorValue(idx, t) != 0
        ) {
            revert NotEmpty();
        }
        acct[idx] = a & ~A_LIVE;
        vacant.push(idx);
        --liveCount;
    }

    // ------------------------------------------------------------------ capacity bookkeeping
    /// @dev Capacity of an account ignoring pending tranches: max(0, floor((u un - (1 - u) E) / 1e6)), raw USDC. The
    ///      same expression `_caps` then limits to the active part. un, E < 2^96, so u un < 2^116: no overflow.
    function _ecap(uint256 un, uint256 E) internal pure returns (uint256) {
        uint256 pos = U_PPM * un;
        uint256 neg = (PPM - U_PPM) * E;
        return pos > neg ? (pos - neg) / PPM : 0;
    }

    /// @dev capSum += cap(after) - cap(before) for one account. capSum >= cap(before) because it contains it.
    function _adj(uint256 un0, uint256 e0, uint256 un1, uint256 e1) internal {
        uint256 c0 = _ecap(un0, e0);
        uint256 c1 = _ecap(un1, e1);
        if (c1 != c0) capSum = capSum + c1 - c0;
    }

    // ------------------------------------------------------------------ views
    function _V(uint256 a0, uint256 a1) internal pure returns (uint256) {
        return a0 * PX0 + a1 * PX1;
    }

    /// @dev Unexpired lot value at t (expiry > t), the model's floorValue.
    function _floorValue(uint256 idx, uint256 t) internal view returns (uint256 v) {
        uint256 b = acct2[idx];
        uint256 l = (b >> B_LOL) & 63;
        unchecked {
            for (uint256 k = (b >> B_LOH) & 63; k != l; k = (k + 1) & 63) {
                uint256 e = lotRing[idx][k & 31];
                if ((e >> 192) > t) v += _V((e >> 96) & M96, e & M96);
            }
        }
    }

    /// @dev Pending (not yet active) USDC at t: tranches younger than ACT_DELAY.
    function _pending(uint256 idx, uint256 a, uint256 t) internal view returns (uint256 p) {
        uint256 l = _trL(a);
        unchecked {
            for (uint256 k = _trH(a); k != l; k = (k + 1) & 63) {
                uint256 e = trRing[idx][k & 31];
                if ((e >> 96) + ACT_DELAY > t) p += e & M96;
            }
        }
    }

    /// @dev Active and pending capacity (the model's caps): a = floor((u un - (1 - u) E) / 1e6), active part limited by
    ///      the active (non-pending) unlocked USDC.
    function _caps(uint256 idx, uint256 a, uint256 t) internal view returns (uint256 ac, uint256 pc) {
        uint256 un = a & M96;
        if (un == 0) return (0, 0);
        uint256 cap = _ecap(un, (a >> A_E) & M96);
        if (cap == 0) return (0, 0);
        uint256 pend = _min(_pending(idx, a, t), un);
        ac = _min(cap, un - pend);
        pc = _min(cap - ac, pend);
    }

    function _headroom(uint256 idx, uint256 t) internal view returns (int256) {
        uint256 a = acct[idx];
        uint256 u0 = a & M96;
        uint256 u1 = ((acct2[idx] >> B_F1) & M96) - lock1Of[idx];
        return int256(_V(u0, u1) + ((a >> A_E) & M96) * PX0) - int256(_floorValue(idx, t));
    }

    /// @dev Total active capacity (the model's fundable): O(slots). For off-chain previews and tests only.
    function _fundable(uint256 t) internal view returns (uint256 A) {
        for (uint256 i = 1; i <= hiIdx; ++i) {
            uint256 a = acct[i];
            if (a & A_LIVE == 0) continue;
            (uint256 ac,) = _caps(i, a, t);
            A += ac;
        }
    }

    /// @dev An account as the RC2 ledger exposed it: free and locked balances, committed USDC, leaver status.
    function _lpView(uint256 idx)
        internal
        view
        returns (uint256 free0, uint256 free1, uint256 lock0, uint256 lock1, uint256 E, bool leaving)
    {
        uint256 a = acct[idx];
        uint256 b = acct2[idx];
        lock0 = b & M96;
        free0 = (a & M96) + lock0;
        free1 = (b >> B_F1) & M96;
        lock1 = lock1Of[idx];
        E = (a >> A_E) & M96;
        leaving = a & A_LEAVING != 0;
    }

    /// @dev Pending tranche entries of an account at t (after dropping activated ones).
    function _pendingCount(uint256 idx, uint256 t) internal view returns (uint256) {
        (uint256 a,) = _pruneTr(idx, acct[idx], t);
        return (_trL(a) - _trH(a)) & 63;
    }

    /// @dev A commitment as the RC2 ledger exposed it (`Com` and `Pool`).
    function _comView(bytes32 key)
        internal
        view
        returns (uint256 state, uint256 q, uint256 p0, uint256 p1, uint256 n, uint256 deadline)
    {
        uint256 c = com[key];
        state = c & 3;
        q = (c >> C_Q) & M96;
        p0 = state == 1 ? q : 0;
        p1 = state == 2 ? (c >> C_AMT) & M96 : 0;
        n = (c >> C_N) & 255;
        deadline = (c >> C_DL) & ((1 << 40) - 1);
    }

    /// @dev Part of account idx in a commitment (0 if none).
    function _partOf(bytes32 key, uint256 idx) internal view returns (uint256) {
        uint256 c = com[key];
        uint256 n = (c >> C_N) & 255;
        for (uint256 j; j < n; ++j) {
            (uint256 i, uint256 f) = _entry(key, c, j);
            if (i == idx) return f;
        }
        return 0;
    }

    function _deadlineOf(bytes32 key) internal view returns (uint256) {
        return (com[key] >> C_DL) & ((1 << 40) - 1);
    }

    function _poolSums() internal view returns (uint256[2] memory) {
        return [cq >> 128, poolSum1];
    }

    function _openCount() internal view returns (uint256) {
        return cq & type(uint64).max;
    }

    // ------------------------------------------------------------------ LP flows
    /// @dev Adds a deposit: tokens, a pending tranche for USDC, a lot of exactly TENURE seconds, ends leaver status.
    ///      A deposit in the same second as the newest lot or tranche is added to that entry (exact; see the contract
    ///      notes). Otherwise a new lot needs fewer than 32 unexpired lots, and a new tranche fewer than pendCap pending
    ///      tranches (both counted after dropping expired lots and activated tranches from the ring heads).
    function _deposit(uint256 idx, uint256 a0, uint256 a1, uint256 t) internal {
        if (a0 >= LIM || a1 >= LIM) revert TooLarge();
        uint256 b = _pruneLots(idx, acct2[idx], t);
        (uint256 a, uint256 bound) = _pruneTr(idx, acct[idx], t);
        uint256 un0 = a & M96;
        uint256 lock0 = b & M96;
        if (a0 != 0 || a1 != 0) {
            unchecked {
                uint256 lh = (b >> B_LOH) & 63;
                uint256 ll = (b >> B_LOL) & 63;
                uint256 last = ll != lh ? lotRing[idx][(ll + 63) & 31] : 0;
                if (last != 0 && (last >> 192) == t + TENURE) {
                    uint256 l0 = ((last >> 96) & M96) + a0;
                    uint256 l1 = (last & M96) + a1;
                    if (l0 >= LIM || l1 >= LIM) revert TooLarge();
                    lotRing[idx][(ll + 63) & 31] = ((t + TENURE) << 192) | (l0 << 96) | l1;
                } else {
                    if (((ll - lh) & 63) >= RING) revert LotCap();
                    lotRing[idx][ll & 31] = ((t + TENURE) << 192) | (a0 << 96) | a1;
                    b = (b & ~(uint256(63) << B_LOL)) | (((ll + 1) & 63) << B_LOL);
                }
            }
        }
        if (a0 != 0) a = _addTranche(idx, a, bound, a0, t);
        uint256 f0 = un0 + lock0 + a0;
        uint256 f1 = ((b >> B_F1) & M96) + a1;
        if (f0 >= LIM || f1 >= LIM) revert TooLarge();
        uint256 E = (a >> A_E) & M96;
        a = (a & ~(A_LEAVING | A_MAYLOCK | M96)) | (un0 + a0);
        if (lock0 != 0) a |= A_MAYLOCK;
        acct[idx] = a;
        acct2[idx] = (b & ~(M96 << B_F1)) | (f1 << B_F1);
        backing[0] += a0;
        backing[1] += a1;
        _adj(un0, E, un0 + a0, E);
    }

    /// @dev Appends x USDC as a tranche at t (or adds it to a tranche of the same second); `bound` is an upper bound on
    ///      the ring's USDC before the change (0 for an empty ring). Reverts `TooLarge` or `PendingCap` as a deposit.
    function _addTranche(uint256 idx, uint256 a, uint256 bound, uint256 x, uint256 t) internal returns (uint256) {
        unchecked {
            uint256 h = _trH(a);
            uint256 l = _trL(a);
            uint256 last = l != h ? trRing[idx][(l + 63) & 31] : 0;
            if (last != 0 && (last >> 96) == t) {
                uint256 s = (last & M96) + x;
                if (s >= LIM) revert TooLarge();
                trRing[idx][(l + 63) & 31] = (t << 96) | s;
            } else {
                if (((l - h) & 63) >= pendCap) revert PendingCap();
                trRing[idx][l & 31] = (t << 96) | x;
                a = _withTr(a, h, (l + 1) & 63);
            }
            return _withPb(a, bound + x);
        }
    }

    /// @dev Research seeding (genesis capital without a lot or tranche). Used only by the replay harness.
    function _seed(uint256 idx, uint256 a0, uint256 a1) internal {
        uint256 a = acct[idx];
        uint256 b = acct2[idx];
        uint256 lock0 = b & M96;
        uint256 un0 = a & M96;
        uint256 f0 = uint96(un0 + lock0 + a0);
        uint256 f1 = uint96(((b >> B_F1) & M96) + a1);
        acct[idx] = (a & ~M96) | (f0 - lock0);
        acct2[idx] = (b & ~(M96 << B_F1)) | (f1 << B_F1);
        backing[0] += a0;
        backing[1] += a1;
        uint256 e = (a >> A_E) & M96;
        _adj(un0, e, un0 + a0, e);
    }

    function _want(uint256 idx, uint256 frac) internal view returns (uint256 w0, uint256 w1, uint256 u0) {
        u0 = acct[idx] & M96;
        uint256 u1 = ((acct2[idx] >> B_F1) & M96) - lock1Of[idx];
        (w0, w1) = frac >= PPM ? (u0, u1) : (u0 * frac / PPM, u1 * frac / PPM);
    }

    /// @dev Instant exit of frac ppm of the unlocked tokens, limited by the holding-period floor (model `redeem`).
    function _redeem(uint256 idx, uint256 frac, uint256 t) internal returns (uint256 p0, uint256 p1) {
        _pruneLotsStore(idx, t);
        (uint256 w0, uint256 w1, uint256 u0) = _want(idx, frac);
        (p0, p1) = _limit(idx, w0, w1, t);
        if (p0 == 0 && p1 == 0) return (0, 0);
        if (p1 != 0) acct2[idx] -= p1 << B_F1;
        backing[0] -= p0;
        backing[1] -= p1;
        _exitTail(idx, u0, p0, frac, t);
    }

    /// @dev Queued exit: locks the limited amounts now; `_complete` pays exactly them from maturity (model `request`).
    function _request(uint256 idx, uint256 frac, uint256 t) internal returns (uint256 rid, uint256 p0, uint256 p1) {
        _pruneLotsStore(idx, t);
        (uint256 w0, uint256 w1, uint256 u0) = _want(idx, frac);
        (p0, p1) = _limit(idx, w0, w1, t);
        if (p0 == 0 && p1 == 0) return (0, 0, 0);
        rid = ++ridCounter;
        reqA[rid] = (idx << 160) | ((t + EXIT_MATURITY) << 96) | p0;
        reqB[rid] = p1;
        // lock0 + p0 <= free0 < 2^96: no carry into free1
        if (p0 != 0) acct2[idx] += p0;
        lock1Of[idx] += p1;
        if (p0 != 0) acct[idx] |= A_MAYLOCK;
        _exitTail(idx, u0, p0, frac, t);
    }

    /// @dev Shared end of an exit: unlocked USDC u0 falls by p0, capSum follows, pending tranches are trimmed newest
    ///      first to the new unlocked USDC, and a full exit with no unexpired lot makes the account a leaver.
    function _exitTail(uint256 idx, uint256 u0, uint256 p0, uint256 frac, uint256 t) internal {
        uint256 a = acct[idx];
        uint256 e = (a >> A_E) & M96;
        a -= p0;
        _adj(u0, e, u0 - p0, e);
        a = _shrinkPending(idx, a, u0 - p0, t);
        if (frac >= PPM && _floorValue(idx, t) == 0) a |= A_LEAVING;
        acct[idx] = a;
    }

    /// @dev Pays a matured request. Locked and free USDC fall together, so unlocked USDC and capSum are unchanged.
    function _complete(uint256 rid, uint256 t) internal returns (uint256 idx, uint256 p0, uint256 p1) {
        uint256 ra = reqA[rid];
        uint256 maturity = (ra >> 96) & type(uint64).max;
        if (maturity == 0 || t < maturity) revert BadState();
        idx = ra >> 160;
        p0 = ra & M96;
        p1 = reqB[rid];
        delete reqA[rid];
        delete reqB[rid];
        // lock0 >= p0 and free1 >= lock1 >= p1
        acct2[idx] -= p0 | (p1 << B_F1);
        lock1Of[idx] -= p1;
        backing[0] -= p0;
        backing[1] -= p1;
    }

    // ------------------------------------------------------------------ lending
    /// @dev Removes x raw USDC from the live accounts for lending, split in proportion to each account's unlocked free
    ///      USDC un_i = free0_i - lock0_i (floor plus largest remainder; ties to the smaller slot index), so the parts
    ///      sum to x exactly. Committed (E), locked and owed USDC are never touched: a part is at most un_i, because
    ///      x <= sum(un) and floor(x un_i / sum) + 1 <= un_i whenever the floor has a remainder. Each lender's capacity
    ///      falls (un down), its pending tranches are trimmed newest first as in an exit, and backing[0] falls by x.
    ///      Reverts `Infeasible` if x is 0 or above sum(un).
    /// @return idxs Slots that lent, in slot order.
    /// @return xs Raw USDC lent by each slot in `idxs`.
    function _lendDebit(uint256 x, uint256 t) internal returns (uint256[] memory idxs, uint256[] memory xs) {
        uint256 n = hiIdx;
        uint256[] memory w = new uint256[](n);
        uint256[] memory order = new uint256[](n);
        uint256 W;
        for (uint256 i; i < n; ++i) {
            order[i] = i + 1;
            uint256 a = acct[i + 1];
            if (a & A_LIVE == 0) continue;
            w[i] = a & M96;
            W += w[i];
        }
        if (x == 0 || x > W) revert Infeasible();
        uint256[] memory part = _lr(x, w, order);
        uint256 m;
        for (uint256 i; i < n; ++i) {
            if (part[i] != 0) ++m;
        }
        idxs = new uint256[](m);
        xs = new uint256[](m);
        m = 0;
        for (uint256 i; i < n; ++i) {
            uint256 xi = part[i];
            if (xi == 0) continue;
            uint256 idx = i + 1;
            if (xi > w[i]) revert Infeasible();
            uint256 a = acct[idx];
            uint256 e = (a >> A_E) & M96;
            a -= xi;
            _adj(w[i], e, w[i] - xi, e);
            acct[idx] = _shrinkPending(idx, a, w[i] - xi, t);
            idxs[m] = idx;
            xs[m++] = xi;
        }
        backing[0] -= x;
    }

    /// @dev Returns x raw USDC of recalled lending to account idx. With `pending`, the amount enters as a pending
    ///      tranche (ACT_DELAY seconds before it can fund, as a deposit; same-second credits merge; reverts `PendingCap`
    ///      at the cap). Without it, the amount is active at once. No lot is created: the USDC is the account's own,
    ///      already deposited capital, and the lots of the original deposit still bound instant exits. Clears `leaving`,
    ///      as a deposit does, so the account's later settlements return to its free balance.
    function _lendCredit(uint256 idx, uint256 x, bool pending, uint256 t) internal {
        uint256 a = acct[idx];
        uint256 lock0 = acct2[idx] & M96;
        uint256 un0 = a & M96;
        uint256 f0 = un0 + lock0 + x;
        if (f0 >= LIM) revert TooLarge();
        if (pending) {
            uint256 bound;
            (a, bound) = _pruneTr(idx, a, t);
            a = _addTranche(idx, a, bound, x, t);
        }
        uint256 E = (a >> A_E) & M96;
        a = (a & ~(A_LEAVING | A_MAYLOCK | M96)) | (un0 + x);
        if (lock0 != 0) a |= A_MAYLOCK;
        acct[idx] = a;
        backing[0] += x;
        _adj(un0, E, un0 + x, E);
    }

    /// @dev Sum of unlocked free USDC over live accounts (raw): the most `_lendDebit` can take.
    function _lendableSum() internal view returns (uint256 U) {
        for (uint256 i = 1; i <= hiIdx; ++i) {
            uint256 a = acct[i];
            if (a & A_LIVE != 0) U += a & M96;
        }
    }

    // ------------------------------------------------------------------ commitments
    /// @dev Proportional funding (model `fund`) of exactly q: reverts `Infeasible` if q is 0 or above the active
    ///      capacity A.
    function _fund(bytes32 key, uint256 q, uint256 t, uint256 deadline) internal {
        _fundCore(key, q, false, t, deadline);
    }

    /// @dev Funds min(qMax, A) in one pass and returns it (0: nothing changes). Funding exactly A is feasible: every part
    ///      then equals the account's active capacity with no remainder, and capacity already satisfies the exposure
    ///      and unlocked bounds. The result equals the model's `fund(min(qMax, fundable))`.
    function _fundUpTo(bytes32 key, uint256 qMax, uint256 t, uint256 deadline) internal returns (uint256) {
        return _fundCore(key, qMax, true, t, deadline);
    }

    /// @dev Active capacity of account word `a` (un > 0) whose pending tranches may bind: the model's caps, read from
    ///      the ring. Returns the word with activated tranches dropped and pb set to the remaining ring USDC, and
    ///      whether the tranche cursor moved.
    function _acSlow(uint256 idx, uint256 a, uint256 un, uint256 cap, uint256 t)
        internal
        view
        returns (uint256 ac, uint256 a2, bool moved)
    {
        uint256 h0 = _trH(a);
        (a2,) = _pruneTr(idx, a, t);
        moved = _trH(a2) != h0;
        uint256 l = _trL(a2);
        uint256 pend;
        uint256 tot;
        unchecked {
            for (uint256 k = _trH(a2); k != l; k = (k + 1) & 63) {
                uint256 e = trRing[idx][k & 31];
                tot += e & M96;
                if ((e >> 96) + ACT_DELAY > t) pend += e & M96;
            }
        }
        a2 = _withPb(a2, tot);
        if (pend > un) pend = un;
        ac = _min(cap, un - pend);
    }

    /// @dev Shared funding loop. q split over every live account's active capacity w_i, floor plus largest remainder;
    ///      rejected unless every part fits the account's unlocked USDC and E + f <= u (un + E). With `upTo`, q is first
    ///      lowered to A. capSum changes by the sum of the funders' capacity changes, written once. Each account word
    ///      is read once and each funder's word written once.
    function _fundCore(bytes32 key, uint256 q, bool upTo, uint256 t, uint256 deadline) internal returns (uint256) {
        if (com[key] & 3 != 0) revert BadState();
        if (q >= LIM) revert TooLarge();
        uint256 n = hiIdx;
        uint256[] memory w = new uint256[](n);
        uint256[] memory seqs = new uint256[](n);
        uint256[] memory aw = new uint256[](n);
        uint256 A;
        for (uint256 i; i < n; ++i) {
            uint256 a = acct[i + 1];
            uint256 un = a & M96;
            // un = 0 for every vacated or never-used slot: no capacity
            if (un == 0) continue;
            uint256 cap = _ecap(un, (a >> A_E) & M96);
            if (cap == 0) continue;
            uint256 ub = _pb(a);
            if (ub > un || cap > un - ub) {
                bool moved;
                (cap, a, moved) = _acSlow(i + 1, a, un, cap, t);
                // Bit 255 marks a moved tranche cursor, persisted below if the account does not fund.
                if (moved) a |= 1 << 255;
            }
            aw[i] = a;
            if (cap == 0) continue;
            w[i] = cap;
            seqs[i] = (a >> A_SEQ) & 0xffffffff;
            A += cap;
        }
        if (upTo && q > A) q = A;
        if (q == 0 && upTo) return 0;
        if (q == 0 || q > A) revert Infeasible();
        if (deadline >> 40 != 0) revert TooLarge();
        uint256[] memory x = _lr(q, w, seqs);
        // Parts slot: the newest freed one, else a new one, else none (entries by key).
        uint256 Q = cq;
        uint256 sid = (Q >> 64) & MAX_SID;
        if (sid != 0) {
            Q = (Q & ~(MAX_SID << 64)) | ((sparts[sid << 8] & MAX_SID) << 64);
        } else {
            sid = (Q >> 76) & MAX_SID;
            if (sid < MAX_SID) {
                ++sid;
                Q = (Q & ~(MAX_SID << 76)) | (sid << 76);
            } else {
                sid = 0;
            }
        }
        (uint256 pk, uint256 per, uint256 pb) = _packing(q);
        uint256 m;
        uint256 word;
        uint256 capOld;
        uint256 capNew;
        for (uint256 i; i < n; ++i) {
            uint256 xi = x[i];
            uint256 a = aw[i];
            if (xi == 0) {
                // Persist the advanced tranche cursor of an account that did not fund. The cursor changes no result
                // (pending is computed with the age condition), but leaving it behind would make every later funding
                // re-read the same activated tranches.
                if (a >> 255 != 0) acct[i + 1] = a & ((1 << 255) - 1);
                continue;
            }
            uint256 un = a & M96;
            uint256 E = (a >> A_E) & M96;
            if (xi > un || (E + xi) * PPM > U_PPM * (un + E)) revert Infeasible();
            capOld += _ecap(un, E);
            // E + xi < 2^96 (checked like the RC2 uint96 field)
            uint256 e1 = _add96(E, xi);
            capNew += _ecap(un - xi, e1);
            acct[i + 1] = (a & ~((1 << 255) | A_UNE)) | (e1 << A_E) | (un - xi);
            uint256 r = m % per;
            word |= (((i + 1) << pb) | xi) << (r * (256 / per));
            if (r == per - 1) {
                _putWord(key, sid, m / per, word);
                word = 0;
            }
            ++m;
        }
        if (m % per != 0) _putWord(key, sid, m / per, word);
        // Each funder's capacity falls (un down, E up), so capNew <= capOld <= capSum.
        capSum = capSum + capNew - capOld;
        com[key] = 1 | (pk << C_PK) | (m << C_N) | (deadline << C_DL) | (q << C_Q) | (sid << C_SID);
        // open + 1 and pool USDC + q (both far below their fields: q < 2^96 per open commitment, at most the
        // committed USDC of the accounts, below 2^101)
        cq = Q + 1 + (q << 128);
        return q;
    }

    /// @dev Entry packing for a commitment of q: pk, entries per word, part bits (every part is at most q).
    function _packing(uint256 q) internal pure returns (uint256 pk, uint256 per, uint256 pb) {
        if (q >> 56 == 0) return (2, 4, 56);
        if (q >> 77 == 0) return (1, 3, 77);
        return (0, 2, 96);
    }

    function _putWord(bytes32 key, uint256 sid, uint256 wi, uint256 word) internal {
        if (sid != 0) sparts[(sid << 8) | wi] = word;
        else parts[key][wi] = word;
    }

    function _getWord(bytes32 key, uint256 sid, uint256 wi) internal view returns (uint256) {
        return sid != 0 ? sparts[(sid << 8) | wi] : parts[key][wi];
    }

    /// @dev Entry j of commitment word c: (idx, part).
    function _entry(bytes32 key, uint256 c, uint256 j) internal view returns (uint256 idx, uint256 f) {
        uint256 pk = (c >> C_PK) & 3;
        uint256 per = 2 + pk;
        uint256 pb = pk == 2 ? 56 : (pk == 1 ? 77 : 96);
        uint256 e = _getWord(key, c >> C_SID, j / per) >> ((j % per) * (256 / per));
        e &= (1 << (256 / per)) - 1;
        return (e >> pb, e & ((1 << pb) - 1));
    }

    /// @dev Sets entry j of commitment word c to (idx, part).
    function _setEntry(bytes32 key, uint256 c, uint256 j, uint256 idx, uint256 f) internal {
        uint256 pk = (c >> C_PK) & 3;
        uint256 per = 2 + pk;
        uint256 pb = pk == 2 ? 56 : (pk == 1 ? 77 : 96);
        uint256 sid = c >> C_SID;
        uint256 sh = (j % per) * (256 / per);
        uint256 wd = _getWord(key, sid, j / per);
        wd = (wd & ~(((1 << (256 / per)) - 1) << sh)) | (((idx << pb) | f) << sh);
        _putWord(key, sid, j / per, wd);
    }

    /// @dev Returns parts slot sid to the free list held in the open-commitment word Q (returned updated).
    function _freeSid(uint256 Q, uint256 sid) internal returns (uint256) {
        if (sid == 0) return Q;
        sparts[sid << 8] = (1 << 255) | ((Q >> 64) & MAX_SID);
        return (Q & ~(MAX_SID << 64)) | (sid << 64);
    }

    /// @dev The fill turns the pool's USDC into `a` of the counter asset (fully filled).
    function _fill(bytes32 key, uint256 a) internal {
        uint256 c = com[key];
        if (c & 3 != 1) revert BadState();
        if (a >= LIM) revert TooLarge();
        uint256 q = (c >> C_Q) & M96;
        backing[0] -= q;
        backing[1] += a;
        cq -= q << 128;
        poolSum1 += a;
        com[key] = (c & ~(uint256(3) | (M96 << C_AMT))) | 2 | (a << C_AMT);
    }

    /// @dev Sells exactly the pool's counter asset for `back` USDC, then settles to the funders.
    function _recycle(bytes32 key, uint256 back) internal returns (uint256 sold) {
        uint256 c = com[key];
        if (c & 3 != 2) revert BadState();
        if (back >= LIM) revert TooLarge();
        sold = (c >> C_AMT) & M96;
        backing[1] -= sold;
        backing[0] += back;
        // The pool becomes (back, 0) and is settled at once: the pool sums return to their values without it.
        poolSum1 -= sold;
        _settle(key, c, back, 0);
    }

    function _lapse(bytes32 key) internal {
        uint256 c = com[key];
        if (c & 3 != 1) revert BadState();
        cq -= ((c >> C_Q) & M96) << 128;
        _settle(key, c, (c >> C_Q) & M96, 0);
    }

    function _recover(bytes32 key) internal {
        uint256 c = com[key];
        if (c & 3 != 2) revert BadState();
        uint256 p1 = (c >> C_AMT) & M96;
        poolSum1 -= p1;
        _settle(key, c, 0, p1);
    }

    /// @dev Leaver release (model `release`): idx, which left entirely, takes floor(pool_i f / q) of a filled pool now;
    ///      its funding leaves the commitment and the floor remainders stay with the others. A filled pool holds no
    ///      USDC, so only the counter asset is paid (the RC2 r0 = 0 * f / q).
    function _release(bytes32 key, uint256 idx) internal returns (uint256 r0, uint256 r1) {
        uint256 c = com[key];
        uint256 a = acct[idx];
        if (c & 3 != 2 || a & A_LEAVING == 0) revert BadState();
        uint256 n = (c >> C_N) & 255;
        uint256 pos = type(uint256).max;
        uint256 f;
        for (uint256 j; j < n; ++j) {
            (uint256 i, uint256 fj) = _entry(key, c, j);
            if (i == idx) {
                pos = j;
                f = fj;
                break;
            }
        }
        if (pos == type(uint256).max || f == 0) revert BadState();
        uint256 q = (c >> C_Q) & M96;
        uint256 p1 = (c >> C_AMT) & M96;
        r1 = p1 * f / q;
        p1 -= r1;
        poolSum1 -= r1;
        (uint256 li, uint256 lf) = _entry(key, c, n - 1);
        _setEntry(key, c, pos, li, lf);
        _setEntry(key, c, n - 1, 0, 0);
        q -= f;
        --n;
        uint256 e0 = (a >> A_E) & M96;
        uint256 un = a & M96;
        acct[idx] = a - (f << A_E);
        _adj(un, e0, un, e0 - f);
        backing[1] -= r1;
        _payLeaver(idx, r0, r1);
        // q, n and the pool shrink in place (pk is unchanged: every remaining part is still below the original q)
        c = (c & ~((uint256(255) << C_N) | (M96 << C_Q) | (M96 << C_AMT))) | (n << C_N) | (q << C_Q) | (p1 << C_AMT);
        if (n == 0) {
            if (p1 != 0 || q != 0) revert BadState();
            // state 0; the deadline stays (as in RC2); the parts slot is freed
            cq = _freeSid(cq, c >> C_SID) - 1;
            c &= ~(uint256(3) | (MAX_SID << C_SID));
        }
        com[key] = c;
    }

    /// @dev Splits the pool (p0, p1) over the recorded funders by their parts (largest remainder, ties to the smaller
    ///      seq). A leaver's part leaves the vault (`_payLeaver`); everyone else's returns to its free tokens. capSum
    ///      changes by the sum of the funders' capacity changes (each rises: E falls, free USDC may rise), written once.
    ///      Each funder's account word is read once and written once. The callers have already removed the pool from
    ///      the pool sums.
    function _settle(bytes32 key, uint256 c, uint256 p0, uint256 p1) internal {
        uint256 n = (c >> C_N) & 255;
        uint256[] memory idxs = new uint256[](n);
        uint256[] memory f = new uint256[](n);
        uint256[] memory seqs = new uint256[](n);
        uint256[] memory aw = new uint256[](n);
        {
            uint256 per = 2 + ((c >> C_PK) & 3);
            uint256 pb = per == 4 ? 56 : (per == 3 ? 77 : 96);
            uint256 wbits = 256 / per;
            uint256 sid = c >> C_SID;
            uint256 wd;
            for (uint256 j; j < n; ++j) {
                uint256 r = j % per;
                if (r == 0) wd = _getWord(key, sid, j / per);
                uint256 e = (wd >> (r * wbits)) & ((1 << wbits) - 1);
                idxs[j] = e >> pb;
                f[j] = e & ((1 << pb) - 1);
                uint256 a = acct[idxs[j]];
                aw[j] = a;
                seqs[j] = (a >> A_SEQ) & 0xffffffff;
            }
        }
        uint256[] memory s0 = _lr(p0, f, seqs);
        uint256[] memory s1 = _lr(p1, f, seqs);
        uint256 capOld;
        uint256 capNew;
        for (uint256 j; j < n; ++j) {
            uint256 idx = idxs[j];
            uint256 a = aw[j];
            uint256 un = a & M96;
            uint256 E = (a >> A_E) & M96;
            capOld += _ecap(un, E);
            E -= f[j];
            a = (a & ~(M96 << A_E)) | (E << A_E);
            if (s0[j] == 0 && s1[j] == 0) {
                acct[idx] = a;
                capNew += _ecap(un, E);
                _settled(idx, 0, 0, false);
                continue;
            }
            if (a & A_LEAVING != 0) {
                acct[idx] = a;
                capNew += _ecap(un, E);
                backing[0] -= s0[j];
                backing[1] -= s1[j];
                _payLeaver(idx, s0[j], s1[j]);
                _settled(idx, s0[j], s1[j], true);
            } else {
                if (s0[j] != 0) {
                    // free0 + s0 < 2^96, checked like the RC2 uint96 field (free0 = un + lock0)
                    uint256 lock0 = a & A_MAYLOCK != 0 ? acct2[idx] & M96 : 0;
                    _add96(un + lock0, s0[j]);
                    a += s0[j];
                }
                acct[idx] = a;
                capNew += _ecap(un + s0[j], E);
                if (s1[j] != 0) {
                    uint256 b = acct2[idx];
                    uint256 f1 = _add96((b >> B_F1) & M96, s1[j]);
                    acct2[idx] = (b & ~(M96 << B_F1)) | (f1 << B_F1);
                }
                _settled(idx, s0[j], s1[j], false);
            }
        }
        if (capNew != capOld) capSum = capSum + capNew - capOld;
        cq = _freeSid(cq, c >> C_SID) - 1;
        com[key] = 0;
    }

    /// @dev Called with every leaver payment; the shard credits the leaver's claimable balance.
    function _payLeaver(uint256 idx, uint256 p0, uint256 p1) internal virtual;

    /// @dev Called once per funder at settlement; the replay harness records the split. No-op in the shard.
    function _settled(uint256 idx, uint256 p0, uint256 p1, bool paid) internal virtual {}

    // ------------------------------------------------------------------ internals
    /// @dev Model `_limit`: the request in full if its value fits the headroom, nothing if headroom <= 0, else each
    ///      asset scaled by headroom / value(want), rounded down (keeps the floor; favours the remaining LPs' backing).
    function _limit(uint256 idx, uint256 w0, uint256 w1, uint256 t) internal view returns (uint256, uint256) {
        uint256 need = _V(w0, w1);
        int256 h = _headroom(idx, t);
        if (int256(need) <= h) return (w0, w1);
        if (h <= 0) return (0, 0);
        return (w0 * uint256(h) / need, w1 * uint256(h) / need);
    }

    /// @dev Drops activated tranches from the ring head of account word `a`; returns the new word (pb lowered by the
    ///      dropped USDC, or 0 for an empty ring) and that upper bound on the remaining ring USDC.
    function _pruneTr(uint256 idx, uint256 a, uint256 t) internal view returns (uint256, uint256 bound) {
        uint256 h = _trH(a);
        uint256 l = _trL(a);
        if (h == l) return (a, 0);
        uint256 dropped;
        unchecked {
            while (h != l) {
                uint256 e = trRing[idx][h & 31];
                if ((e >> 96) + ACT_DELAY > t) break;
                dropped += e & M96;
                h = (h + 1) & 63;
            }
        }
        if (dropped == 0) return (a, _pb(a));
        uint256 pb = _pb(a);
        bound = h == l ? 0 : (pb > dropped ? pb - dropped : 0);
        return (_withPb(_withTr(a, h, l), bound), bound);
    }

    /// @dev Drops expired lots from the ring head of account word `b`.
    function _pruneLots(uint256 idx, uint256 b, uint256 t) internal view returns (uint256) {
        uint256 h = (b >> B_LOH) & 63;
        uint256 l = (b >> B_LOL) & 63;
        unchecked {
            while (h != l && (lotRing[idx][h & 31] >> 192) <= t) {
                h = (h + 1) & 63;
            }
        }
        return (b & ~(uint256(63) << B_LOH)) | (h << B_LOH);
    }

    function _pruneLotsStore(uint256 idx, uint256 t) internal {
        uint256 b = acct2[idx];
        uint256 b2 = _pruneLots(idx, b, t);
        if (b2 != b) acct2[idx] = b2;
    }

    /// @dev Model `_shrink_pending`: after unlocked USDC fell to `keep`, pending tranches are trimmed newest first.
    ///      Takes and returns the account word (cursors and pb, which becomes the exact remaining ring USDC).
    function _shrinkPending(uint256 idx, uint256 a, uint256 keep, uint256 t) internal returns (uint256) {
        (a,) = _pruneTr(idx, a, t);
        uint256 h = _trH(a);
        uint256 l = _trL(a);
        uint256 tot;
        unchecked {
            for (uint256 k = h; k != l; k = (k + 1) & 63) {
                tot += trRing[idx][k & 31] & M96;
            }
        }
        if (tot > keep) {
            uint256 over = tot - keep;
            unchecked {
                while (over > 0 && l != h) {
                    uint256 slot = (l + 63) & 31;
                    uint256 e = trRing[idx][slot];
                    uint256 amt = e & M96;
                    uint256 take = _min(over, amt);
                    amt -= take;
                    over -= take;
                    if (amt == 0) {
                        delete trRing[idx][slot];
                        l = (l + 63) & 63;
                    } else {
                        trRing[idx][slot] = ((e >> 96) << 96) | amt;
                    }
                }
            }
            tot = keep;
        }
        return _withPb(_withTr(a, h, l), h == l ? 0 : tot);
    }

    /// @dev Largest-remainder split (model `_splitIdx`): floor(x w_i / W), then +1 to the `short` largest remainders,
    ///      ties to the smaller seq. Parts sum to x exactly when W > 0. Selection by a binary max-heap over the
    ///      positive remainders. Key = rem << 64 | ~seq << 32 | i, so a larger key is a larger remainder, then a
    ///      smaller seq; rem < W < 2^104, key < 2^168.
    function _lr(uint256 x, uint256[] memory w, uint256[] memory seqs) internal pure returns (uint256[] memory out) {
        uint256 n = w.length;
        out = new uint256[](n);
        uint256 W;
        for (uint256 i; i < n; ++i) {
            W += w[i];
        }
        if (x == 0 || W == 0) return out;
        uint256[] memory h = new uint256[](n);
        uint256 m;
        uint256 tot;
        for (uint256 i; i < n; ++i) {
            if (w[i] == 0) continue;
            uint256 pr = x * w[i];
            out[i] = pr / W;
            tot += out[i];
            uint256 rem = pr % W;
            if (rem != 0) h[m++] = (rem << 64) | ((0xffffffff - seqs[i]) << 32) | i;
        }
        uint256 short = x - tot;
        if (short == 0) return out;
        for (uint256 s = m / 2; s > 0; --s) {
            _sift(h, s - 1, m);
        }
        for (uint256 k; k < short; ++k) {
            ++out[h[0] & 0xffffffff];
            h[0] = h[--m];
            _sift(h, 0, m);
        }
    }

    function _sift(uint256[] memory h, uint256 i, uint256 m) internal pure {
        while (true) {
            uint256 l = 2 * i + 1;
            if (l >= m) return;
            uint256 c = l;
            if (l + 1 < m && h[l + 1] > h[l]) c = l + 1;
            if (h[i] >= h[c]) return;
            (h[i], h[c]) = (h[c], h[i]);
            i = c;
        }
    }

    /// @dev x + y for x, y < 2^96, reverting with Panic(0x11) at 2^96 or above exactly like the RC2 ledger's checked
    ///      uint96 fields.
    function _add96(uint256 x, uint256 y) internal pure returns (uint256 z) {
        z = x + y;
        if (z > M96) {
            assembly ("memory-safe") {
                mstore(0x00, shl(224, 0x4e487b71))
                mstore(0x04, 0x11)
                revert(0x00, 0x24)
            }
        }
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }
}

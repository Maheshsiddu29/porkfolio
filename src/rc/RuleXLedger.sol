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

    /// @dev Maximum pending (not yet active) tranches per account; 1 to 32.
    uint256 internal immutable pendCap;

    /// @dev Hot account word, read by every funding: free and committed USDC and the ring cursors (uint16 counters;
    ///      only their difference, at most 32, is used, so wrapping is harmless).
    struct Acct {
        uint96 free0;
        uint96 E;
        uint16 trHead;
        uint16 trLen;
        uint16 lotHead;
        uint16 lotLen;
    }

    /// @dev Second account word: locked USDC, free counter asset, tie-break sequence, flags.
    struct Acct2 {
        uint96 lock0;
        uint96 free1;
        uint32 seq;
        bool leaving;
        bool live;
    }

    /// @dev state 0 none, 1 reserved, 2 filled. n = number of funder entries; entries are packed two per slot as
    ///      (idx << 96 | part) in 128 bits.
    struct Com {
        uint8 state;
        uint64 deadline;
        uint96 q;
        uint16 n;
    }

    struct Pool {
        uint96 p0;
        uint96 p1;
    }

    mapping(uint256 => Acct) internal acct;
    mapping(uint256 => Acct2) internal acct2;
    mapping(uint256 => uint256) internal lock1Of;
    /// @dev (idx, position mod 32) -> t << 96 | usdc
    mapping(uint256 => mapping(uint256 => uint256)) internal trRing;
    /// @dev (idx, position mod 32) -> expiry << 192 | a0 << 96 | a1
    mapping(uint256 => mapping(uint256 => uint256)) internal lotRing;
    mapping(bytes32 => Com) internal com;
    mapping(bytes32 => Pool) internal pool;
    mapping(bytes32 => mapping(uint256 => uint256)) internal parts;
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
    uint256[2] internal poolSum;
    uint256 internal openCommitments;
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

    // ------------------------------------------------------------------ admission
    /// @dev Assigns a slot (a vacated one first, else the next unused one up to lpCap) with tie-break sequence `seq`.
    function _admit(uint32 seq) internal returns (uint256 idx) {
        uint256 v = vacant.length;
        if (v > 0) {
            idx = vacant[v - 1];
            vacant.pop();
        } else {
            idx = hiIdx + 1;
            if (idx > lpCap) revert ShardFull();
            hiIdx = idx;
        }
        delete acct[idx];
        acct2[idx] = Acct2(0, 0, seq, false, true);
        ++liveCount;
    }

    /// @dev Frees an account with no tokens, no commitments, no locks and no unexpired lot, so that nothing it could
    ///      ever be owed or limited by is lost. A returning LP is admitted as a new account (new seq, fresh lots).
    function _vacate(uint256 idx, uint256 t) internal {
        Acct memory a = acct[idx];
        Acct2 memory b = acct2[idx];
        if (
            !b.live || a.free0 != 0 || a.E != 0 || b.free1 != 0 || b.lock0 != 0 || lock1Of[idx] != 0
                || _floorValue(idx, t) != 0
        ) {
            revert NotEmpty();
        }
        acct2[idx].live = false;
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
        Acct memory a = acct[idx];
        unchecked {
            for (uint16 k = a.lotHead; k != a.lotLen; ++k) {
                uint256 e = lotRing[idx][k % RING];
                if ((e >> 192) > t) v += _V((e >> 96) & (LIM - 1), e & (LIM - 1));
            }
        }
    }

    /// @dev Pending (not yet active) USDC at t: tranches younger than ACT_DELAY.
    function _pending(uint256 idx, Acct memory a, uint256 t) internal view returns (uint256 p) {
        unchecked {
            for (uint16 k = a.trHead; k != a.trLen; ++k) {
                uint256 e = trRing[idx][k % RING];
                if ((e >> 96) + ACT_DELAY > t) p += e & (LIM - 1);
            }
        }
    }

    /// @dev Active and pending capacity (the model's caps): a = floor((u un - (1 - u) E) / 1e6), active part limited by
    ///      the active (non-pending) unlocked USDC.
    function _caps(uint256 idx, Acct memory a, uint256 lock0, uint256 t)
        internal
        view
        returns (uint256 ac, uint256 pc)
    {
        uint256 un = a.free0 - lock0;
        if (un == 0) return (0, 0);
        int256 num = int256(U_PPM * un) - int256((PPM - U_PPM) * uint256(a.E));
        if (num <= 0) return (0, 0);
        uint256 cap = uint256(num) / PPM;
        if (cap == 0) return (0, 0);
        uint256 pend = _min(_pending(idx, a, t), un);
        ac = _min(cap, un - pend);
        pc = _min(cap - ac, pend);
    }

    function _headroom(uint256 idx, uint256 t) internal view returns (int256) {
        Acct memory a = acct[idx];
        Acct2 memory b = acct2[idx];
        uint256 u0 = a.free0 - b.lock0;
        uint256 u1 = b.free1 - lock1Of[idx];
        return int256(_V(u0, u1) + uint256(a.E) * PX0) - int256(_floorValue(idx, t));
    }

    /// @dev Total active capacity (the model's fundable): O(slots). For off-chain previews and tests only.
    function _fundable(uint256 t) internal view returns (uint256 A) {
        for (uint256 i = 1; i <= hiIdx; ++i) {
            Acct2 memory b = acct2[i];
            if (!b.live) continue;
            Acct memory a = acct[i];
            (uint256 ac,) = _caps(i, a, b.lock0, t);
            A += ac;
        }
    }

    // ------------------------------------------------------------------ LP flows
    /// @dev Adds a deposit: tokens, a pending tranche for USDC, a lot of exactly TENURE seconds, ends leaver status.
    ///      A deposit in the same second as the newest lot or tranche is added to that entry (exact; see the contract
    ///      notes). Otherwise a new lot needs fewer than 32 unexpired lots, and a new tranche fewer than pendCap pending
    ///      tranches (both counted after dropping expired lots and activated tranches from the ring heads).
    function _deposit(uint256 idx, uint256 a0, uint256 a1, uint256 t) internal {
        if (a0 >= LIM || a1 >= LIM) revert TooLarge();
        Acct memory a = acct[idx];
        Acct2 storage b = acct2[idx];
        uint256 un0 = uint256(a.free0) - b.lock0;
        _pruneTr(idx, a, t);
        _pruneLots(idx, a, t);
        if (a0 != 0 || a1 != 0) {
            unchecked {
                uint256 last = a.lotLen != a.lotHead ? lotRing[idx][uint16(a.lotLen - 1) % RING] : 0;
                if (last != 0 && (last >> 192) == t + TENURE) {
                    uint256 l0 = ((last >> 96) & (LIM - 1)) + a0;
                    uint256 l1 = (last & (LIM - 1)) + a1;
                    if (l0 >= LIM || l1 >= LIM) revert TooLarge();
                    lotRing[idx][uint16(a.lotLen - 1) % RING] = ((t + TENURE) << 192) | (l0 << 96) | l1;
                } else {
                    if (uint16(a.lotLen - a.lotHead) >= RING) revert LotCap();
                    lotRing[idx][a.lotLen % RING] = ((t + TENURE) << 192) | (a0 << 96) | a1;
                    ++a.lotLen;
                }
            }
        }
        if (a0 != 0) {
            unchecked {
                uint256 last = a.trLen != a.trHead ? trRing[idx][uint16(a.trLen - 1) % RING] : 0;
                if (last != 0 && (last >> 96) == t) {
                    uint256 s = (last & (LIM - 1)) + a0;
                    if (s >= LIM) revert TooLarge();
                    trRing[idx][uint16(a.trLen - 1) % RING] = (t << 96) | s;
                } else {
                    if (uint16(a.trLen - a.trHead) >= pendCap) revert PendingCap();
                    trRing[idx][a.trLen % RING] = (t << 96) | a0;
                    ++a.trLen;
                }
            }
        }
        uint256 f0 = uint256(a.free0) + a0;
        uint256 f1 = uint256(b.free1) + a1;
        if (f0 >= LIM || f1 >= LIM) revert TooLarge();
        a.free0 = uint96(f0);
        acct[idx] = a;
        b.free1 = uint96(f1);
        b.leaving = false;
        backing[0] += a0;
        backing[1] += a1;
        _adj(un0, a.E, un0 + a0, a.E);
    }

    /// @dev Research seeding (genesis capital without a lot or tranche). Used only by the replay harness.
    function _seed(uint256 idx, uint256 a0, uint256 a1) internal {
        Acct storage a = acct[idx];
        Acct2 storage b = acct2[idx];
        uint256 un0 = uint256(a.free0) - b.lock0;
        a.free0 = uint96(uint256(a.free0) + a0);
        b.free1 = uint96(uint256(b.free1) + a1);
        backing[0] += a0;
        backing[1] += a1;
        _adj(un0, a.E, un0 + a0, a.E);
    }

    function _want(uint256 idx, uint256 frac) internal view returns (uint256 w0, uint256 w1, uint256 u0) {
        u0 = acct[idx].free0 - acct2[idx].lock0;
        uint256 u1 = acct2[idx].free1 - lock1Of[idx];
        (w0, w1) = frac >= PPM ? (u0, u1) : (u0 * frac / PPM, u1 * frac / PPM);
    }

    /// @dev Instant exit of frac ppm of the unlocked tokens, limited by the holding-period floor (model `redeem`).
    function _redeem(uint256 idx, uint256 frac, uint256 t) internal returns (uint256 p0, uint256 p1) {
        _pruneLotsStore(idx, t);
        (uint256 w0, uint256 w1, uint256 u0) = _want(idx, frac);
        (p0, p1) = _limit(idx, w0, w1, t);
        if (p0 == 0 && p1 == 0) return (0, 0);
        acct[idx].free0 -= uint96(p0);
        acct2[idx].free1 -= uint96(p1);
        backing[0] -= p0;
        backing[1] -= p1;
        uint256 e = acct[idx].E;
        _adj(u0, e, u0 - p0, e);
        _shrinkPending(idx, u0 - p0, t);
        if (frac >= PPM && _floorValue(idx, t) == 0) acct2[idx].leaving = true;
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
        acct2[idx].lock0 += uint96(p0);
        lock1Of[idx] += p1;
        uint256 e = acct[idx].E;
        _adj(u0, e, u0 - p0, e);
        _shrinkPending(idx, u0 - p0, t);
        if (frac >= PPM && _floorValue(idx, t) == 0) acct2[idx].leaving = true;
    }

    /// @dev Pays a matured request. Locked and free USDC fall together, so unlocked USDC and capSum are unchanged.
    function _complete(uint256 rid, uint256 t) internal returns (uint256 idx, uint256 p0, uint256 p1) {
        uint256 ra = reqA[rid];
        uint256 maturity = (ra >> 96) & type(uint64).max;
        if (maturity == 0 || t < maturity) revert BadState();
        idx = ra >> 160;
        p0 = ra & (LIM - 1);
        p1 = reqB[rid];
        delete reqA[rid];
        delete reqB[rid];
        acct2[idx].lock0 -= uint96(p0);
        lock1Of[idx] -= p1;
        acct[idx].free0 -= uint96(p0);
        acct2[idx].free1 -= uint96(p1);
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
            Acct2 memory b = acct2[i + 1];
            if (!b.live) continue;
            w[i] = uint256(acct[i + 1].free0) - b.lock0;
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
            uint256 e = acct[idx].E;
            acct[idx].free0 -= uint96(xi);
            _adj(w[i], e, w[i] - xi, e);
            _shrinkPending(idx, w[i] - xi, t);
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
        Acct memory a = acct[idx];
        Acct2 storage b = acct2[idx];
        uint256 un0 = uint256(a.free0) - b.lock0;
        uint256 f0 = uint256(a.free0) + x;
        if (f0 >= LIM) revert TooLarge();
        if (pending) {
            _pruneTr(idx, a, t);
            unchecked {
                uint256 last = a.trLen != a.trHead ? trRing[idx][uint16(a.trLen - 1) % RING] : 0;
                if (last != 0 && (last >> 96) == t) {
                    uint256 s = (last & (LIM - 1)) + x;
                    if (s >= LIM) revert TooLarge();
                    trRing[idx][uint16(a.trLen - 1) % RING] = (t << 96) | s;
                } else {
                    if (uint16(a.trLen - a.trHead) >= pendCap) revert PendingCap();
                    trRing[idx][a.trLen % RING] = (t << 96) | x;
                    ++a.trLen;
                }
            }
        }
        a.free0 = uint96(f0);
        acct[idx] = a;
        b.leaving = false;
        backing[0] += x;
        _adj(un0, a.E, un0 + x, a.E);
    }

    /// @dev Sum of unlocked free USDC over live accounts (raw): the most `_lendDebit` can take.
    function _lendableSum() internal view returns (uint256 U) {
        for (uint256 i = 1; i <= hiIdx; ++i) {
            Acct2 memory b = acct2[i];
            if (b.live) U += uint256(acct[i].free0) - b.lock0;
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

    /// @dev Shared funding loop. q split over every live account's active capacity w_i, floor plus largest remainder;
    ///      rejected unless every part fits the account's unlocked USDC and E + f <= u (un + E). With `upTo`, q is first
    ///      lowered to A. capSum changes by the sum of the funders' capacity changes, written once.
    function _fundCore(bytes32 key, uint256 q, bool upTo, uint256 t, uint256 deadline) internal returns (uint256) {
        Com storage c = com[key];
        if (c.state != 0) revert BadState();
        if (q >= LIM) revert TooLarge();
        uint256 n = hiIdx;
        uint256[] memory w = new uint256[](n);
        uint256[] memory seqs = new uint256[](n);
        uint256[] memory un = new uint256[](n);
        Acct[] memory as_ = new Acct[](n);
        uint16[] memory head0 = new uint16[](n);
        uint256 A;
        for (uint256 i; i < n; ++i) {
            uint256 idx = i + 1;
            Acct2 memory b = acct2[idx];
            if (!b.live) continue;
            Acct memory a = acct[idx];
            head0[i] = a.trHead;
            _pruneTr(idx, a, t);
            (w[i],) = _caps(idx, a, b.lock0, t);
            A += w[i];
            seqs[i] = b.seq;
            un[i] = a.free0 - b.lock0;
            as_[i] = a;
        }
        if (upTo && q > A) q = A;
        if (q == 0 && upTo) return 0;
        if (q == 0 || q > A) revert Infeasible();
        uint256[] memory x = _lr(q, w, seqs);
        uint256 m;
        uint256 word;
        uint256 capOld;
        uint256 capNew;
        for (uint256 i; i < n; ++i) {
            uint256 xi = x[i];
            if (xi == 0) continue;
            Acct memory a = as_[i];
            if (xi > un[i] || (uint256(a.E) + xi) * PPM > U_PPM * (un[i] + a.E)) revert Infeasible();
            capOld += _ecap(un[i], a.E);
            capNew += _ecap(un[i] - xi, uint256(a.E) + xi);
            a.free0 -= uint96(xi);
            a.E += uint96(xi);
            acct[i + 1] = a;
            uint256 entry = ((i + 1) << 96) | xi;
            if (m & 1 == 0) {
                word = entry;
            } else {
                parts[key][m >> 1] = word | (entry << 128);
            }
            ++m;
        }
        if (m & 1 == 1) parts[key][m >> 1] = word;
        // Persist the advanced tranche cursor of accounts that did not fund (funders' words were written above). The
        // cursor changes no result (pending is computed with the age condition), but leaving it behind would make every
        // later funding re-read the same activated tranches.
        for (uint256 i; i < n; ++i) {
            if (x[i] == 0 && as_[i].trHead != head0[i]) acct[i + 1].trHead = as_[i].trHead;
        }
        // Each funder's capacity falls (un down, E up), so capNew <= capOld <= capSum.
        capSum = capSum + capNew - capOld;
        com[key] = Com(1, uint64(deadline), uint96(q), uint16(m));
        pool[key] = Pool(uint96(q), 0);
        poolSum[0] += q;
        ++openCommitments;
        return q;
    }

    /// @dev The fill turns the pool's USDC into `a` of the counter asset (fully filled).
    function _fill(bytes32 key, uint256 a) internal {
        Com storage c = com[key];
        if (c.state != 1) revert BadState();
        if (a >= LIM) revert TooLarge();
        Pool memory p = pool[key];
        backing[0] -= p.p0;
        backing[1] += a;
        poolSum[0] -= p.p0;
        poolSum[1] += a;
        pool[key] = Pool(0, uint96(a));
        c.state = 2;
    }

    /// @dev Sells exactly the pool's counter asset for `back` USDC, then settles to the funders.
    function _recycle(bytes32 key, uint256 back) internal returns (uint256 sold) {
        Com storage c = com[key];
        if (c.state != 2) revert BadState();
        if (back >= LIM) revert TooLarge();
        sold = pool[key].p1;
        backing[1] -= sold;
        backing[0] += back;
        poolSum[1] -= sold;
        poolSum[0] += back;
        pool[key] = Pool(uint96(back), 0);
        _settle(key);
    }

    function _lapse(bytes32 key) internal {
        if (com[key].state != 1) revert BadState();
        _settle(key);
    }

    function _recover(bytes32 key) internal {
        if (com[key].state != 2) revert BadState();
        _settle(key);
    }

    /// @dev Leaver release (model `release`): idx, which left entirely, takes floor(pool_i f / q) of a filled pool now;
    ///      its funding leaves the commitment and the floor remainders stay with the others.
    function _release(bytes32 key, uint256 idx) internal returns (uint256 r0, uint256 r1) {
        Com memory c = com[key];
        if (c.state != 2 || !acct2[idx].leaving) revert BadState();
        uint256 n = c.n;
        uint256 pos = type(uint256).max;
        uint256 f;
        for (uint256 j; j < n; ++j) {
            uint256 e = _entry(key, j);
            if (e >> 96 == idx) {
                pos = j;
                f = e & (LIM - 1);
                break;
            }
        }
        if (pos == type(uint256).max || f == 0) revert BadState();
        Pool memory p = pool[key];
        r0 = uint256(p.p0) * f / c.q;
        r1 = uint256(p.p1) * f / c.q;
        p.p0 -= uint96(r0);
        p.p1 -= uint96(r1);
        pool[key] = p;
        poolSum[0] -= r0;
        poolSum[1] -= r1;
        _setEntry(key, pos, _entry(key, n - 1));
        _setEntry(key, n - 1, 0);
        c.q -= uint96(f);
        c.n = uint16(n - 1);
        uint256 e0 = acct[idx].E;
        uint256 un = uint256(acct[idx].free0) - acct2[idx].lock0;
        acct[idx].E -= uint96(f);
        _adj(un, e0, un, e0 - f);
        backing[0] -= r0;
        backing[1] -= r1;
        _payLeaver(idx, r0, r1);
        if (c.n == 0) {
            if (p.p0 != 0 || p.p1 != 0 || c.q != 0) revert BadState();
            c.state = 0;
            --openCommitments;
        }
        com[key] = c;
    }

    /// @dev Splits the pool over the recorded funders by their parts (largest remainder, ties to the smaller seq). A
    ///      leaver's part leaves the vault (`_payLeaver`); everyone else's returns to its free tokens. capSum changes by
    ///      the sum of the funders' capacity changes (each rises: E falls, free USDC may rise), written once.
    function _settle(bytes32 key) internal {
        Com memory c = com[key];
        Pool memory p = pool[key];
        uint256 n = c.n;
        uint256[] memory idxs = new uint256[](n);
        uint256[] memory f = new uint256[](n);
        uint256[] memory seqs = new uint256[](n);
        for (uint256 j; j < n; ++j) {
            uint256 e = _entry(key, j);
            idxs[j] = e >> 96;
            f[j] = e & (LIM - 1);
            seqs[j] = acct2[idxs[j]].seq;
        }
        uint256[] memory s0 = _lr(p.p0, f, seqs);
        uint256[] memory s1 = _lr(p.p1, f, seqs);
        uint256 capOld;
        uint256 capNew;
        for (uint256 j; j < n; ++j) {
            uint256 idx = idxs[j];
            Acct memory a = acct[idx];
            Acct2 storage b = acct2[idx];
            uint256 un = uint256(a.free0) - b.lock0;
            capOld += _ecap(un, a.E);
            a.E -= uint96(f[j]);
            if (s0[j] == 0 && s1[j] == 0) {
                acct[idx] = a;
                capNew += _ecap(un, a.E);
                _settled(idx, 0, 0, false);
                continue;
            }
            if (b.leaving) {
                acct[idx] = a;
                capNew += _ecap(un, a.E);
                backing[0] -= s0[j];
                backing[1] -= s1[j];
                _payLeaver(idx, s0[j], s1[j]);
                _settled(idx, s0[j], s1[j], true);
            } else {
                a.free0 += uint96(s0[j]);
                acct[idx] = a;
                capNew += _ecap(un + s0[j], a.E);
                if (s1[j] != 0) b.free1 += uint96(s1[j]);
                _settled(idx, s0[j], s1[j], false);
            }
        }
        if (capNew != capOld) capSum = capSum + capNew - capOld;
        poolSum[0] -= p.p0;
        poolSum[1] -= p.p1;
        delete pool[key];
        com[key] = Com(0, 0, 0, 0);
        --openCommitments;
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

    function _pruneTr(uint256 idx, Acct memory a, uint256 t) internal view {
        unchecked {
            while (a.trHead != a.trLen && (trRing[idx][a.trHead % RING] >> 96) + ACT_DELAY <= t) {
                ++a.trHead;
            }
        }
    }

    function _pruneLots(uint256 idx, Acct memory a, uint256 t) internal view {
        unchecked {
            while (a.lotHead != a.lotLen && (lotRing[idx][a.lotHead % RING] >> 192) <= t) {
                ++a.lotHead;
            }
        }
    }

    function _pruneLotsStore(uint256 idx, uint256 t) internal {
        Acct memory a = acct[idx];
        uint16 h = a.lotHead;
        _pruneLots(idx, a, t);
        if (a.lotHead != h) acct[idx].lotHead = a.lotHead;
    }

    /// @dev Model `_shrink_pending`: after unlocked USDC fell to `keep`, pending tranches are trimmed newest first.
    function _shrinkPending(uint256 idx, uint256 keep, uint256 t) internal {
        Acct memory a = acct[idx];
        _pruneTr(idx, a, t);
        uint256 tot;
        unchecked {
            for (uint16 k = a.trHead; k != a.trLen; ++k) {
                tot += trRing[idx][k % RING] & (LIM - 1);
            }
        }
        if (tot > keep) {
            uint256 over = tot - keep;
            unchecked {
                while (over > 0 && a.trLen != a.trHead) {
                    uint256 slot = uint16(a.trLen - 1) % RING;
                    uint256 e = trRing[idx][slot];
                    uint256 amt = e & (LIM - 1);
                    uint256 take = _min(over, amt);
                    amt -= take;
                    over -= take;
                    if (amt == 0) {
                        delete trRing[idx][slot];
                        --a.trLen;
                    } else {
                        trRing[idx][slot] = ((e >> 96) << 96) | amt;
                    }
                }
            }
        }
        Acct storage s = acct[idx];
        if (s.trHead != a.trHead) s.trHead = a.trHead;
        if (s.trLen != a.trLen) s.trLen = a.trLen;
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

    function _entry(bytes32 key, uint256 j) internal view returns (uint256) {
        uint256 wd = parts[key][j >> 1];
        return j & 1 == 0 ? wd & type(uint128).max : wd >> 128;
    }

    function _setEntry(bytes32 key, uint256 j, uint256 e) internal {
        uint256 wd = parts[key][j >> 1];
        wd = j & 1 == 0 ? (wd & ~uint256(type(uint128).max)) | e : (wd & type(uint128).max) | (e << 128);
        parts[key][j >> 1] = wd;
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }
}

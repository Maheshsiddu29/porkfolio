// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title ClaimsBookModel
/// @notice Executable Solidity specification of the LP entitlement that the V4SIM P2-6 evaluation accepted (rule X with
///         the 86,400-second deposit-lot holding period). Test-only: it holds no tokens, has no access control and is
///         not part of any deployment. It exists so that a production design can be checked against the evaluated
///         rule, operation by operation, before any vault storage is changed.
/// @dev
/// Source. A line-by-line port of `simulations/v4sim/p2/claims.py` (`ClaimsBook`) at the P2-5B freeze 2778d87,
/// funding rule "proportional" (D2-39), committed-capital lock and leaver release (D2-40), holding period (D2-45).
/// `ClaimsBookModel.t.sol` replays an inspected research book log against it and requires every output to be equal.
///
/// Units. Token amounts are raw units (index 0: the funded asset, USDC with 6 decimals in the research; index 1: the
/// counter asset, WETH with 18). Values are value units of 1e-24 USD at a constant reference price
/// (`PX0` = 1e18 per raw USDC, `PX1` = 3e9 per raw WETH, i.e. $1 and $3,000), as in the research. Times are seconds.
/// Shares of capacity are ppm.
///
/// State per owner o (an integer id; a smaller id wins rounding ties, matching the research order of owner names):
///   free[o]   tokens not committed to any quote, including those locked by o's queued exits
///   lockOf[o] the part of free[o] locked by o's queued exits
///   E[o]      USDC o funded into open commitments, at cost
///   lots[o]   deposit lots (expiry, value): every deposit and every transfer received
///   tr[o]     pending tranches (time, USDC): deposits younger than `actDelay` are not active and cannot fund
/// State per commitment k: pool (both assets), q (USDC still funded), the funding map, state.
/// Conservation, checked by `check`: sum of free over owners + sum of pools = backing, per asset.
///
/// What this model deliberately does not do: hold or move tokens, authorize callers, bound loops (every function is
/// O(owners) or O(lots); see the P3A implementation plan for why production cannot be), or decide admission. Fills,
/// recycles and lapses are inputs, as they are in the research book.
contract ClaimsBookModel {
    uint256 internal constant PPM = 1_000_000;
    uint256 internal constant PX0 = 1e18;
    uint256 internal constant PX1 = 3e9;
    uint256 internal constant EXIT_MATURITY = 3600;

    /// @dev u_max, ppm (research: 900,000).
    uint256 public immutable uPpm;
    /// @dev Activation delay, seconds (research: 12). Not a block interval; see the P3A plan.
    uint256 public immutable actDelay;
    /// @dev Holding period per lot, seconds (research: 86,400). Zero turns the rule off.
    uint256 public immutable tenure;

    struct Lot {
        uint64 expiry;
        uint256 value;
        uint256[2] amts;
    }

    struct Tranche {
        uint64 t;
        uint256 usdc;
    }

    struct Commitment {
        uint8 state; // 0 none, 1 reserved, 2 filled
        uint256 q;
        uint256[2] pool;
        uint32[] funders;
        mapping(uint32 => uint256) fund;
    }

    struct Request {
        uint32 owner;
        uint256[2] amts;
        uint64 maturity;
    }

    uint32[] public owners;
    mapping(uint32 => bool) public known;
    mapping(uint32 => uint256[2]) internal free;
    mapping(uint32 => uint256[2]) internal lockOf;
    mapping(uint32 => uint256) public E;
    mapping(uint32 => Lot[]) internal lots;
    mapping(uint32 => Tranche[]) internal tr;
    mapping(uint32 => uint256) internal trHead;
    mapping(uint32 => bool) public leaving;
    mapping(uint256 => Commitment) internal com;
    mapping(uint256 => Request) internal req;
    uint256 public nextRid = 1;
    uint256[2] public backing;
    /// @dev Sum of the open commitments' pools, per asset.
    uint256[2] public poolSum;
    uint256 public openCommitments;

    error Infeasible();
    error BadState();

    constructor(uint256 uPpm_, uint256 actDelay_, uint256 tenure_) {
        uPpm = uPpm_;
        actDelay = actDelay_;
        tenure = tenure_;
    }

    // ------------------------------------------------------------------ views
    function V(uint256[2] memory a) public pure returns (uint256) {
        return a[0] * PX0 + a[1] * PX1;
    }

    function freeOf(uint32 o) external view returns (uint256[2] memory) {
        return free[o];
    }

    function unlocked(uint32 o) public view returns (uint256[2] memory u) {
        u[0] = free[o][0] - lockOf[o][0];
        u[1] = free[o][1] - lockOf[o][1];
    }

    function lotCount(uint32 o) external view returns (uint256) {
        return lots[o].length;
    }

    function poolOf(uint256 k) external view returns (uint256[2] memory pool, uint256 q, uint8 state) {
        Commitment storage c = com[k];
        return (c.pool, c.q, c.state);
    }

    function fundOf(uint256 k, uint32 o) external view returns (uint256) {
        return com[k].fund[o];
    }

    function fundersOf(uint256 k) external view returns (uint32[] memory) {
        return com[k].funders;
    }

    /// @notice T_o(t): value of o's lots that have not expired at t (expiry > t), 0 with the rule off.
    function floorValue(uint32 o, uint256 t) public view returns (uint256 v) {
        Lot[] storage l = lots[o];
        for (uint256 i; i < l.length; ++i) {
            if (l[i].expiry > t) v += l[i].value;
        }
    }

    /// @notice Counterfactual only (P3A decision AD-5; never used by the rule above): what a price-free per-asset floor
    ///         would pay for requested amounts `want`. Each asset separately: pay at most unlocked_i + committed_i -
    ///         unexpired lot amounts_i, where committed capital counts at cost in the funded asset (index 0). Any
    ///         payment it allows also satisfies the value floor at every positive price, so it never pays more value
    ///         than the evaluated rule at the reference price.
    function perAssetPay(uint32 o, uint256[2] memory want, uint256 t) external view returns (uint256[2] memory pay) {
        uint256[2] memory un = unlocked(o);
        uint256[2] memory lot;
        Lot[] storage l = lots[o];
        for (uint256 i; i < l.length; ++i) {
            if (l[i].expiry > t) {
                lot[0] += l[i].amts[0];
                lot[1] += l[i].amts[1];
            }
        }
        uint256 h0 = un[0] + E[o];
        uint256 room0 = h0 > lot[0] ? h0 - lot[0] : 0;
        uint256 room1 = un[1] > lot[1] ? un[1] - lot[1] : 0;
        pay = [_min(want[0], room0), _min(want[1], room1)];
    }

    /// @notice h_o(t) = V(unlocked) + V(E at cost) - T_o(t): the most an exit, lock or transfer out may pay (signed).
    function headroom(uint32 o, uint256 t) public view returns (int256) {
        return int256(V(unlocked(o)) + E[o] * PX0) - int256(floorValue(o, t));
    }

    /// @dev Pending (not yet active) USDC of o at t: tranches younger than actDelay. Pure read; `_prune` drops the
    ///      matured ones, which the research does inside the same call (no observable difference).
    function pendingOf(uint32 o, uint256 t) public view returns (uint256 p) {
        Tranche[] storage a = tr[o];
        for (uint256 i = trHead[o]; i < a.length; ++i) {
            if (uint256(a[i].t) + actDelay > t) p += a[i].usdc;
        }
    }

    /// @notice Active and pending risk capacity of o at t (research `caps`). a_o = floor((u un - (1 - u) E) / 1e6).
    function caps(uint32 o, uint256 t) public view returns (uint256 ac, uint256 pc) {
        uint256 un = free[o][0] - lockOf[o][0];
        if (un == 0) return (0, 0);
        int256 num = int256(uPpm * un) - int256((PPM - uPpm) * E[o]);
        if (num <= 0) return (0, 0);
        uint256 a = uint256(num) / PPM;
        if (a == 0) return (0, 0);
        uint256 pend = actDelay == 0 ? 0 : _min(pendingOf(o, t), un);
        ac = _min(a, un - pend);
        pc = _min(a - ac, pend);
    }

    function fundable(uint256 t) public view returns (uint256 A) {
        for (uint256 i; i < owners.length; ++i) {
            (uint256 ac,) = caps(owners[i], t);
            A += ac;
        }
    }

    // ------------------------------------------------------------------ LP flows
    function seed(uint32 o, uint256[2] calldata amts) external {
        _know(o);
        free[o][0] += amts[0];
        free[o][1] += amts[1];
        backing[0] += amts[0];
        backing[1] += amts[1];
    }

    /// @notice Adds amts to o's free tokens as a new lot expiring at t + tenure (or at `expiry` when nonzero: the
    ///         research harness's matched-control lots). Ends leaver status.
    function deposit(uint32 o, uint256[2] calldata amts, uint256 t, uint256 expiry) external {
        _know(o);
        free[o][0] += amts[0];
        free[o][1] += amts[1];
        backing[0] += amts[0];
        backing[1] += amts[1];
        if (actDelay != 0 && amts[0] != 0) tr[o].push(Tranche(uint64(t), amts[0]));
        if (tenure != 0 && (amts[0] != 0 || amts[1] != 0)) {
            lots[o].push(Lot(uint64(expiry == 0 ? t + tenure : expiry), V(amts), amts));
        }
        leaving[o] = false;
    }

    /// @notice Instant exit of frac ppm of o's unlocked free tokens, limited by the holding-period floor.
    function redeem(uint32 o, uint256 frac, uint256 t) external returns (uint256[2] memory amts) {
        uint256[2] memory un = unlocked(o);
        uint256[2] memory want = frac >= PPM ? un : [un[0] * frac / PPM, un[1] * frac / PPM];
        amts = _limit(o, want, t);
        if (amts[0] == 0 && amts[1] == 0) return amts;
        free[o][0] -= amts[0];
        free[o][1] -= amts[1];
        backing[0] -= amts[0];
        backing[1] -= amts[1];
        _shrinkPending(o, un[0] - amts[0], t);
        if (_mayLeave(o, frac, t)) leaving[o] = true;
    }

    /// @notice Queued exit: locks the limited amounts now; `complete` pays exactly them from maturity.
    function request(uint32 o, uint256 frac, uint256 t) external returns (uint256 rid, uint256[2] memory amts) {
        uint256[2] memory un = unlocked(o);
        uint256[2] memory want = frac >= PPM ? un : [un[0] * frac / PPM, un[1] * frac / PPM];
        amts = _limit(o, want, t);
        if (amts[0] == 0 && amts[1] == 0) return (0, amts);
        rid = nextRid++;
        req[rid] = Request(o, amts, uint64(t + EXIT_MATURITY));
        lockOf[o][0] += amts[0];
        lockOf[o][1] += amts[1];
        _shrinkPending(o, un[0] - amts[0], t);
        if (_mayLeave(o, frac, t)) leaving[o] = true;
    }

    function complete(uint256 rid, uint256 t) external returns (uint32 o, uint256[2] memory amts) {
        Request storage r = req[rid];
        if (r.maturity == 0 || t < r.maturity) revert BadState();
        o = r.owner;
        amts = r.amts;
        delete req[rid];
        lockOf[o][0] -= amts[0];
        lockOf[o][1] -= amts[1];
        free[o][0] -= amts[0];
        free[o][1] -= amts[1];
        backing[0] -= amts[0];
        backing[1] -= amts[1];
    }

    /// @notice Moves frac ppm of o's unlocked free tokens to o2. The sender is limited like an exit; the receiver gets
    ///         the tokens as a new lot and as pending capital, and stops being a leaver. Open stakes never move.
    function transfer(uint32 o, uint32 o2, uint256 frac, uint256 t) external returns (uint256[2] memory amts) {
        require(o != o2, "self");
        _know(o2);
        uint256[2] memory un = unlocked(o);
        uint256[2] memory want = frac >= PPM ? un : [un[0] * frac / PPM, un[1] * frac / PPM];
        amts = _limit(o, want, t);
        if (amts[0] == 0 && amts[1] == 0) return amts;
        free[o][0] -= amts[0];
        free[o][1] -= amts[1];
        free[o2][0] += amts[0];
        free[o2][1] += amts[1];
        _shrinkPending(o, un[0] - amts[0], t);
        if (actDelay != 0 && amts[0] != 0) tr[o2].push(Tranche(uint64(t), amts[0]));
        if (tenure != 0) lots[o2].push(Lot(uint64(t + tenure), V(amts), amts));
        leaving[o2] = false;
    }

    // ------------------------------------------------------------------ commitments
    /// @notice Funds commitment k of q USDC at t by the proportional rule (D2-39): q is split over every owner's
    ///         active capacity, floor plus largest remainder, and accepted only if every part fits the owner's
    ///         unlocked USDC and its individual limit E + f <= u (un + E). Reverts `Infeasible` otherwise.
    function fund(uint256 k, uint256 q, uint256 t) external {
        Commitment storage c = com[k];
        if (c.state != 0) revert BadState();
        uint256 n = owners.length;
        uint256[] memory w = new uint256[](n);
        uint256 A;
        for (uint256 i; i < n; ++i) {
            _prune(owners[i], t);
            (w[i],) = caps(owners[i], t);
            A += w[i];
        }
        if (q == 0 || q > A) revert Infeasible();
        uint256[] memory parts = _split(q, w);
        for (uint256 i; i < n; ++i) {
            uint256 x = parts[i];
            if (x == 0) continue;
            uint32 o = owners[i];
            uint256 un = free[o][0] - lockOf[o][0];
            if (x > un || (E[o] + x) * PPM > uPpm * (un + E[o])) revert Infeasible();
        }
        for (uint256 i; i < n; ++i) {
            uint256 x = parts[i];
            if (x == 0) continue;
            uint32 o = owners[i];
            free[o][0] -= x;
            E[o] += x;
            c.funders.push(o);
            c.fund[o] = x;
        }
        c.state = 1;
        c.q = q;
        c.pool = [q, 0];
        poolSum[0] += q;
        ++openCommitments;
    }

    /// @notice The fill turns the pool's q USDC into `a` of the counter asset (the quote is fully filled).
    function fill(uint256 k, uint256 a) external {
        Commitment storage c = com[k];
        if (c.state != 1) revert BadState();
        backing[0] -= c.pool[0];
        backing[1] += a;
        poolSum[0] -= c.pool[0];
        poolSum[1] += a;
        c.pool = [uint256(0), a];
        c.state = 2;
    }

    /// @notice The recycle sells exactly the pool's counter asset for `back` USDC, then settles to the funders.
    function recycle(uint256 k, uint256 back)
        external
        returns (uint32[] memory os, uint256[2][] memory p, bool[] memory paid)
    {
        Commitment storage c = com[k];
        if (c.state != 2) revert BadState();
        backing[1] -= c.pool[1];
        backing[0] += back;
        poolSum[1] -= c.pool[1];
        poolSum[0] += back;
        c.pool = [back, 0];
        return _settle(k);
    }

    /// @notice An unfilled reservation lapses: its USDC returns to the funders (or is paid out to leavers).
    function lapse(uint256 k) external returns (uint32[] memory, uint256[2][] memory, bool[] memory) {
        if (com[k].state != 1) revert BadState();
        return _settle(k);
    }

    /// @notice Terminal recovery: a filled pool still open at its deadline is settled in kind, nothing sold.
    function recover(uint256 k) external returns (uint32[] memory, uint256[2][] memory, bool[] memory) {
        if (com[k].state != 2) revert BadState();
        return _settle(k);
    }

    /// @notice Leaver release: o, which left entirely, is paid floor(pool_i f_o / q) of a still-filled pool now; its
    ///         funding leaves the commitment and the floor remainders stay with the others.
    function release(uint256 k, uint32 o) external returns (uint256[2] memory part) {
        Commitment storage c = com[k];
        if (c.state != 2 || c.fund[o] == 0 || !leaving[o]) revert BadState();
        uint256 f = c.fund[o];
        part = [c.pool[0] * f / c.q, c.pool[1] * f / c.q];
        c.pool[0] -= part[0];
        c.pool[1] -= part[1];
        poolSum[0] -= part[0];
        poolSum[1] -= part[1];
        c.q -= f;
        c.fund[o] = 0;
        _dropFunder(c, o);
        E[o] -= f;
        backing[0] -= part[0];
        backing[1] -= part[1];
        if (c.funders.length == 0) {
            if (c.pool[0] != 0 || c.pool[1] != 0 || c.q != 0) revert BadState();
            c.state = 0;
            --openCommitments;
        }
    }

    // ------------------------------------------------------------------ checks
    /// @notice Conservation and representation checks; reverts on any violation.
    function check() external view {
        uint256[2] memory sum;
        for (uint256 i; i < owners.length; ++i) {
            uint32 o = owners[i];
            require(free[o][0] >= lockOf[o][0] && free[o][1] >= lockOf[o][1], "free/locked");
            sum[0] += free[o][0];
            sum[1] += free[o][1];
        }
        require(sum[0] + poolSum[0] == backing[0] && sum[1] + poolSum[1] == backing[1], "book != backing");
    }

    // ------------------------------------------------------------------ internals
    function _settle(uint256 k) internal returns (uint32[] memory os, uint256[2][] memory p, bool[] memory paid) {
        Commitment storage c = com[k];
        uint256 n = c.funders.length;
        os = c.funders;
        uint256[] memory w = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            w[i] = c.fund[os[i]];
        }
        uint256[] memory p0 = _splitIdx(c.pool[0], w, os);
        uint256[] memory p1 = _splitIdx(c.pool[1], w, os);
        p = new uint256[2][](n);
        paid = new bool[](n);
        for (uint256 i; i < n; ++i) {
            uint32 o = os[i];
            E[o] -= c.fund[o];
            c.fund[o] = 0;
            p[i] = [p0[i], p1[i]];
            if (p0[i] == 0 && p1[i] == 0) continue;
            if (leaving[o]) {
                paid[i] = true;
                backing[0] -= p0[i];
                backing[1] -= p1[i];
            } else {
                free[o][0] += p0[i];
                free[o][1] += p1[i];
            }
        }
        delete c.funders;
        poolSum[0] -= c.pool[0];
        poolSum[1] -= c.pool[1];
        c.pool = [uint256(0), 0];
        c.q = 0;
        c.state = 0;
        --openCommitments;
    }

    /// @dev Research `_limit`: requested amounts paid in full if their value fits the headroom, nothing if the headroom
    ///      is <= 0, else each asset scaled by headroom / value(want), rounded down (keeps the floor).
    function _limit(uint32 o, uint256[2] memory want, uint256 t) internal view returns (uint256[2] memory) {
        if (tenure == 0) return want;
        uint256 need = V(want);
        int256 h = headroom(o, t);
        if (int256(need) <= h) return want;
        if (h <= 0) return [uint256(0), 0];
        return [want[0] * uint256(h) / need, want[1] * uint256(h) / need];
    }

    function _mayLeave(uint32 o, uint256 frac, uint256 t) internal view returns (bool) {
        return frac >= PPM && (tenure == 0 || floorValue(o, t) == 0);
    }

    function _prune(uint32 o, uint256 t) internal {
        Tranche[] storage a = tr[o];
        uint256 h = trHead[o];
        while (h < a.length && uint256(a[h].t) + actDelay <= t) ++h;
        trHead[o] = h;
    }

    /// @dev Research `_shrink_pending`: after o's unlocked USDC fell to keep, its pending tranches are trimmed newest
    ///      first so that they never exceed it.
    function _shrinkPending(uint32 o, uint256 keep, uint256 t) internal {
        _prune(o, t);
        Tranche[] storage a = tr[o];
        uint256 h = trHead[o];
        uint256 tot;
        for (uint256 i = h; i < a.length; ++i) {
            tot += a[i].usdc;
        }
        if (tot <= keep) return;
        uint256 over = tot - keep;
        while (over > 0 && a.length > h) {
            Tranche storage last = a[a.length - 1];
            uint256 take = _min(over, last.usdc);
            last.usdc -= take;
            over -= take;
            if (last.usdc == 0) a.pop();
        }
    }

    /// @dev Research `split_exact` over the owner list: floor(x w_i / W), then +1 to the largest remainders, ties to the
    ///      smaller owner id. Parts sum to x exactly when W > 0.
    function _split(uint256 x, uint256[] memory w) internal view returns (uint256[] memory) {
        uint32[] memory ids = new uint32[](w.length);
        for (uint256 i; i < w.length; ++i) {
            ids[i] = owners[i];
        }
        return _splitIdx(x, w, ids);
    }

    function _splitIdx(uint256 x, uint256[] memory w, uint32[] memory ids)
        internal
        pure
        returns (uint256[] memory out)
    {
        uint256 n = w.length;
        out = new uint256[](n);
        uint256 W;
        for (uint256 i; i < n; ++i) {
            W += w[i];
        }
        if (x == 0 || W == 0) return out;
        uint256[] memory rem = new uint256[](n);
        uint256 tot;
        for (uint256 i; i < n; ++i) {
            if (w[i] == 0) continue;
            out[i] = x * w[i] / W;
            rem[i] = x * w[i] % W;
            tot += out[i];
        }
        uint256 short = x - tot;
        // short < number of positive remainders; pick the largest remainder, ties to the smaller id, short times
        bool[] memory used = new bool[](n);
        for (uint256 s; s < short; ++s) {
            uint256 best = type(uint256).max;
            for (uint256 i; i < n; ++i) {
                if (used[i] || rem[i] == 0) continue;
                if (best == type(uint256).max || rem[i] > rem[best] || (rem[i] == rem[best] && ids[i] < ids[best])) {
                    best = i;
                }
            }
            used[best] = true;
            ++out[best];
        }
    }

    function _dropFunder(Commitment storage c, uint32 o) internal {
        uint32[] storage f = c.funders;
        for (uint256 i; i < f.length; ++i) {
            if (f[i] == o) {
                f[i] = f[f.length - 1];
                f.pop();
                return;
            }
        }
    }

    function _know(uint32 o) internal {
        if (!known[o]) {
            known[o] = true;
            owners.push(o);
        }
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }
}

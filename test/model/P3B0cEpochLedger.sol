// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

/// @title P3B0cEpochLedger
/// @notice Test-only prototype of B-E version 2 (docs/engineering/P3B0C_SPEC_V2.md with amendments 1 and 2). Not
///         production code: no tokens, no access control, no hook interface. It measures whether exits, realization
///         and rollover can run with bounded work while funding and settlement never visit LPs.
/// @dev
/// Port of `simulations/p3b0c/be2_lazy.py`; `P3B0cEpochLedger.t.sol` requires equal outputs on fixtures that model
/// writes. The Python model sums prefixes directly; this contract keeps, per cohort that has ranges:
///   - versioned Fenwick trees over funding index for settled rho0, rho1 and sigma (current and as-of-boundary
///     prefix sums, O(log m) and O(log m log h));
///   - plain Fenwick trees for filled-open values v, reserved and open counts (release checks and payouts);
///   - suffix trees over range limits j for rolling range bases (capacity credits) and released bases.
/// Cohorts without ranges use none of them (a cohort becomes "ranged" when its first range is created while it is
/// the current epoch; every quote settled before that has an index below every later j).
///
/// Realization walks active boundaries using per-epoch lists of changed and matured cohorts, keeps the LP's
/// positions in memory with running sums of its floor and ceil terms, and writes them back once per call.
///
/// Arithmetic: products that the specification divides are taken in 512 bits (FullMath); sums are checked int256.
/// Enforced bounds (spec v2 section 1, amendment 2): raw amounts < 2^96, sigma <= P, per-unit capacity at funding
/// <= 2^40 P, quotes per cohort < 2^32, recycle result per unit < 2^200.
contract P3B0cEpochLedger {
    error Refused();
    error Bad();

    int256 internal constant PPM = 1e6;
    int256 internal constant U = 900_000;
    int256 internal constant T = 1e18;
    int256 internal constant P = 1e27;
    uint256 internal constant TP = 1e45;
    int256 internal constant D = 1e33; // PPM * P
    int256 internal constant JUNIT = 9e17;
    uint256 internal constant DELAY = 12;
    uint256 internal constant TENURE = 86_400;
    uint256 internal constant EXIT_MATURITY = 3600;
    uint256 internal constant RELEASE_AFTER = 3600;
    uint256 internal constant PX0 = 1e18;
    uint256 internal constant PX1 = 3e9;
    uint256 internal constant RAW_MAX = 2 ** 96;
    int256 internal constant I_MAX = 2 ** 40 * 1e27;
    uint256 internal constant QUOTES_MAX = 2 ** 32;
    int256 internal constant RHO_MAX = 2 ** 200;
    uint256 internal constant LOT_CAP = 32;

    // Fenwick tree ids
    uint8 internal constant VR0 = 0;
    uint8 internal constant VR1 = 1;
    uint8 internal constant VSS = 2;
    uint8 internal constant VO = 3;
    uint8 internal constant RES = 4;
    uint8 internal constant OPN = 5;
    uint8 internal constant DR = 6;
    uint8 internal constant REL = 7;

    enum St {
        Idle,
        Member,
        Detached,
        Joining,
        Clipped,
        Leaver
    }

    struct Cohort {
        int256 Blo;
        int256 Bhi;
        uint256 n;
        int256 dU;
        int256 dW;
        int256 Eg;
        int256 Rlo;
        int256 Rhi;
        uint256 C;
        uint256 next;
        bool ended;
        bool matured;
        bool ranged;
        uint256 nq; // quotes funded
        uint256[] open;
        int256[] sigCum; // prefix sums of sigma by funding index
        int256 voTot; // sum of v over filled open quotes
        uint256 resCount; // reserved quotes
        // snapshot at the first range: settled sums and counts before it (all at indexes below any later j)
        int256 sR0;
        int256 sR1;
        int256 sSS;
        int256 sVO;
        int256 sRES;
        int256 sOPN;
    }

    struct Quote {
        uint8 state; // 0 none, 1 reserved, 2 filled, 3 settled
        uint256 g;
        uint256 idx;
        uint256 openIdx;
        int256 sigma;
        uint256 q;
        int256 Bhi;
        uint256 a;
        int256 v;
        uint256[2] pool;
        int256[2] rho;
        uint256 settledEp;
    }

    struct Pos {
        uint256 g;
        int256 b;
        int256 dU;
        int256 dW;
        int256 Eg;
    }

    struct Rng {
        uint256 g;
        int256 b;
        uint256 j;
    }

    struct Pend {
        uint256 act;
        uint256 raw;
    }

    struct Lot {
        uint256 expiry;
        uint256 value;
    }

    struct JEnt {
        uint256 a;
        int256 lo;
        int256 hi;
        uint256 cnt;
    }

    struct LP {
        bool exists;
        St status;
        int256[2] own;
        uint256[2] lock;
        int256 base;
        uint256 joinAt;
        bool hasPr;
        int256 prLo;
        int256 prHi;
        uint256 ckpt;
        uint256 leftAt;
        uint256[2] paid;
        uint256 credEp;
        int256 credQ; // credits removed this epoch: credQ + credR / D
        int256 credR;
        uint256 adjEp;
        int256 adj; // exit adjustments this epoch (amendment 1)
        uint256 lotHead;
        Pos[] pos; // ascending g
        Rng[] rng; // ascending g
        Pend[] pend;
        Lot[] lots;
        JEnt[] jmap;
    }

    struct JBucket {
        int256 lo;
        int256 hi;
        uint256 cnt;
        bool listed;
    }

    struct Req {
        uint32 o;
        uint256[2] amts;
        uint256 maturity;
    }

    struct Hist {
        uint256 ep;
        int256 val;
    }

    uint256 public immutable E;
    uint256 public cur;
    mapping(uint256 => Cohort) internal ep;
    mapping(uint256 => mapping(uint256 => int256[3])) internal dV;
    mapping(uint256 => uint256[]) internal chg; // epoch -> cohorts whose vector changed in it
    mapping(uint256 => mapping(uint256 => bool)) internal chgSeen;
    mapping(uint256 => uint256[]) internal mat; // epoch -> cohorts that matured in it
    int256 public NLo;
    int256 public NHi;
    int256 public PRlo;
    int256 public PRhi;
    uint256 public nDet;
    mapping(uint256 => JBucket) internal J;
    uint256[] internal jKeys;
    mapping(uint256 => Quote) internal quotes;
    uint256 public openCohorts;
    uint256[2] public holdings;
    mapping(uint32 => LP) internal lps;
    uint32[] public lpIds;
    mapping(uint256 => Req) internal reqs;
    uint256 public nextRid = 1;
    mapping(bytes32 => int256) internal fw; // plain Fenwick nodes
    mapping(bytes32 => Hist[]) internal vfw; // versioned Fenwick nodes

    constructor(uint256 epochSeconds) {
        E = epochSeconds;
        ep[0].C = 1;
    }

    // ================================================================== arithmetic
    function _fdiv(int256 a, int256 b) internal pure returns (int256 q) {
        q = a / b;
        if ((a % b != 0) && ((a < 0) != (b < 0))) --q;
    }

    function _cdiv(int256 a, int256 b) internal pure returns (int256) {
        return -_fdiv(-a, b);
    }

    function _fmd(int256 a, int256 b, int256 c) internal pure returns (int256) {
        bool neg = (a < 0) != (b < 0);
        uint256 ua = uint256(a < 0 ? -a : a);
        uint256 ub = uint256(b < 0 ? -b : b);
        if (!neg) return int256(FullMath.mulDiv(ua, ub, uint256(c)));
        return -int256(FullMath.mulDivRoundingUp(ua, ub, uint256(c)));
    }

    function _cmd(int256 a, int256 b, int256 c) internal pure returns (int256) {
        return -_fmd(-a, b, c);
    }

    function _V(uint256[2] memory a) internal pure returns (uint256) {
        return a[0] * PX0 + a[1] * PX1;
    }

    /// @dev a * b = q * D + r with 0 <= r < D, for a, b >= 0 (512-bit product).
    function _qr(int256 a, int256 b) internal pure returns (int256 q, int256 r) {
        q = int256(FullMath.mulDiv(uint256(a), uint256(b), uint256(D)));
        r = int256(mulmod(uint256(a), uint256(b), uint256(D)));
    }

    // ================================================================== Fenwick trees
    function _k(uint256 g, uint8 tr, uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode(g, tr, i));
    }

    // Growing Fenwick trees: a power-of-two node p stores only (p/2, p]; its full prefix [1, p] is the sum of the
    // power-of-two nodes p, p/2, ..., 1. An update walks the usual path and stops at the first power of two, so it
    // costs O(log i) for index i whatever the cohort's final size; a prefix query is O(log j).
    function _pow2(uint256 x) internal pure returns (bool) {
        return x & (x - 1) == 0;
    }

    function _fwAdd(uint256 g, uint8 tr, uint256 i, int256 d) internal {
        while (true) {
            fw[_k(g, tr, i)] += d;
            if (_pow2(i)) return;
            i += i & (~i + 1);
        }
    }

    function _fwSum(uint256 g, uint8 tr, uint256 j) internal view returns (int256 s) {
        while (j > 0) {
            if (_pow2(j)) {
                for (uint256 p = j; p > 0; p >>= 1) {
                    s += fw[_k(g, tr, p)];
                }
                return s;
            }
            s += fw[_k(g, tr, j)];
            j -= j & (~j + 1);
        }
    }

    function _vfAdd(uint256 g, uint8 tr, uint256 i, int256 d) internal {
        while (true) {
            Hist[] storage h = vfw[_k(g, tr, i)];
            uint256 n = h.length;
            if (n > 0 && h[n - 1].ep == cur) {
                h[n - 1].val += d;
            } else {
                h.push(Hist(cur, (n > 0 ? h[n - 1].val : int256(0)) + d));
            }
            if (_pow2(i)) return;
            i += i & (~i + 1);
        }
    }

    /// @dev Value of one versioned node: current, or as of the boundary asOf (only updates in epochs < asOf).
    function _vfNode(bytes32 key, uint256 asOf) internal view returns (int256) {
        Hist[] storage h = vfw[key];
        uint256 n = h.length;
        if (n == 0) return 0;
        if (asOf == type(uint256).max || h[n - 1].ep < asOf) return h[n - 1].val;
        uint256 lo = 0;
        uint256 hi = n;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            if (h[mid].ep < asOf) lo = mid + 1;
            else hi = mid;
        }
        return lo > 0 ? h[lo - 1].val : int256(0);
    }

    /// @dev Prefix over indexes 1..j; asOf == type(uint256).max: current, else only updates in epochs < asOf.
    function _vfSum(uint256 g, uint8 tr, uint256 j, uint256 asOf) internal view returns (int256 s) {
        while (j > 0) {
            if (_pow2(j)) {
                for (uint256 p = j; p > 0; p >>= 1) {
                    s += _vfNode(_k(g, tr, p), asOf);
                }
                return s;
            }
            s += _vfNode(_k(g, tr, j), asOf);
            j -= j & (~j + 1);
        }
    }

    /// @dev Suffix sum over indexes > i of a tree whose indexes are range limits j (1 .. nq): total minus prefix(i).
    function _fwSuffix(uint256 g, uint8 tr, uint256 i) internal view returns (int256) {
        uint256 top = ep[g].nq;
        return _fwSum(g, tr, top) - _fwSum(g, tr, i);
    }

    // ================================================================== rollover
    function roll(uint256 t) public {
        uint256 en = t / E;
        if (en <= cur) return;
        Cohort storage c = ep[cur];
        uint256 Cn = 4 * openCohorts + 5;
        int256 num = U * c.dU - (PPM - U) * c.Eg;
        int256 Ilo = P + _fdiv(num, PPM);
        int256 Ihi = P + _cdiv(num, PPM);
        int256 jlo;
        int256 jhi;
        uint256 jc;
        uint256 i;
        while (i < jKeys.length) {
            uint256 a = jKeys[i];
            if (a <= en) {
                JBucket storage jb = J[a];
                jlo += jb.lo;
                jhi += jb.hi;
                jc += jb.cnt;
                delete J[a];
                jKeys[i] = jKeys[jKeys.length - 1];
                jKeys.pop();
            } else {
                ++i;
            }
        }
        int256 Slo = _fmd(c.Blo, Ilo, P) + NLo + PRlo + jlo;
        int256 Shi = _cmd(c.Bhi, Ihi, P) + int256(c.n * c.C) + NHi + PRhi + jhi;
        uint256 nn = c.n + nDet + jc;
        Cohort storage nc = ep[en];
        nc.Blo = Slo - int256(nn * Cn);
        nc.Bhi = Shi;
        nc.n = nn;
        nc.C = Cn;
        c.ended = true;
        c.Rlo = c.Blo;
        c.Rhi = c.Bhi;
        if (c.open.length == 0) {
            c.matured = true;
            mat[cur].push(cur);
        }
        c.next = en;
        cur = en;
        NLo = 0;
        NHi = 0;
        PRlo = 0;
        PRhi = 0;
        nDet = 0;
    }

    function _touch(uint256 g) internal {
        if (!chgSeen[g][cur]) {
            chgSeen[g][cur] = true;
            chg[cur].push(g);
        }
    }

    // ================================================================== hot path
    function fund(uint256 t, uint256 k, uint256 q) external returns (int256 sigma) {
        if (q == 0 || q >= RAW_MAX) revert Bad();
        roll(t);
        Quote storage qt = quotes[k];
        if (qt.state != 0) revert Bad();
        Cohort storage c = ep[cur];
        if (c.n == 0 || c.Blo <= 0 || c.nq >= QUOTES_MAX) revert Refused();
        sigma = int256(FullMath.mulDivRoundingUp(q, TP, uint256(c.Blo)));
        int256 Ilo = P + _fdiv(U * c.dU - (PPM - U) * c.Eg, PPM);
        if (sigma > P || Ilo > I_MAX || sigma > Ilo) revert Refused();
        c.dU -= sigma;
        c.Eg += sigma;
        int256[3] storage d = dV[cur][cur];
        d[0] -= sigma;
        d[2] += sigma;
        _touch(cur);
        uint256 idx = c.nq++;
        c.sigCum.push((idx == 0 ? int256(0) : c.sigCum[idx - 1]) + sigma);
        qt.state = 1;
        qt.g = cur;
        qt.idx = idx;
        qt.sigma = sigma;
        qt.q = q;
        qt.Bhi = c.Bhi;
        qt.pool = [q, 0];
        qt.openIdx = c.open.length;
        c.open.push(k);
        if (c.open.length == 1) ++openCohorts;
        ++c.resCount;
        if (c.ranged) {
            _fwAdd(cur, RES, idx + 1, 1);
            _fwAdd(cur, OPN, idx + 1, 1);
        }
    }

    function fill(uint256 t, uint256 k, uint256 a) external {
        if (a >= RAW_MAX) revert Bad();
        roll(t);
        Quote storage qt = quotes[k];
        if (qt.state != 1) revert Bad();
        holdings[0] -= qt.q;
        holdings[1] += a;
        qt.pool = [uint256(0), a];
        qt.a = a;
        qt.v = int256(FullMath.mulDiv(a, TP, uint256(qt.Bhi)));
        qt.state = 2;
        Cohort storage c = ep[qt.g];
        --c.resCount;
        c.voTot += qt.v;
        if (c.ranged) {
            _fwAdd(qt.g, RES, qt.idx + 1, -1);
            _fwAdd(qt.g, VO, qt.idx + 1, qt.v);
        }
    }

    /// @dev Released base of quote qt: released ranges with j > idx.
    function _rel(Quote storage qt) internal view returns (int256 r) {
        if (ep[qt.g].ranged) r = _fwSuffix(qt.g, REL, qt.idx);
    }

    /// @notice kind 0 recycle (pool = [back, 0]), 1 lapse, 2 terminal recovery in kind. Returns rho per asset.
    function settle(uint256 t, uint256 k, uint8 kind, uint256 back) external returns (int256[2] memory rho) {
        if (kind == 0 && back >= RAW_MAX) revert Bad();
        roll(t);
        Quote storage qt = quotes[k];
        if (qt.state == 0 || qt.state == 3) revert Bad();
        if ((kind == 1) != (qt.state == 1)) revert Bad();
        int256 rel = _rel(qt);
        int256 Bk = qt.Bhi - rel;
        uint256[2] memory pool = qt.pool;
        uint256 aRem;
        if (kind != 1) {
            aRem = qt.a - uint256(_cmd(rel, qt.v, int256(TP)));
            pool = kind == 0 ? [back, 0] : [uint256(0), aRem];
        }
        if (Bk > 0) {
            rho[0] = int256(FullMath.mulDiv(pool[0], TP, uint256(Bk)));
            rho[1] = int256(FullMath.mulDiv(pool[1], TP, uint256(Bk)));
        }
        if (kind == 0) {
            if (rho[0] >= RHO_MAX) revert Bad();
            holdings[1] -= aRem;
            holdings[0] += back;
        }
        uint256 g = qt.g;
        Cohort storage cg = ep[g];
        cg.dU += rho[0];
        cg.dW += rho[1];
        cg.Eg -= qt.sigma;
        int256[3] storage d = dV[g][cur];
        d[0] += rho[0];
        d[1] += rho[1];
        d[2] -= qt.sigma;
        _touch(g);
        int256 num = U * rho[0] + (PPM - U) * qt.sigma;
        if (g < cur) {
            NLo += _fmd(cg.Rlo, num, D);
            NHi += _cmd(cg.Rhi, num, D);
        }
        if (qt.state == 1) --cg.resCount;
        else cg.voTot -= qt.v;
        if (cg.ranged) {
            int256 Dk = _fwSuffix(g, DR, qt.idx); // rolling ranges with j > idx
            if (Dk != 0) {
                NLo += _fmd(Dk, num, D);
                NHi += _cmd(Dk, num, D);
            }
            _vfAdd(g, VR0, qt.idx + 1, rho[0]);
            _vfAdd(g, VR1, qt.idx + 1, rho[1]);
            _vfAdd(g, VSS, qt.idx + 1, qt.sigma);
            _fwAdd(g, OPN, qt.idx + 1, -1);
            if (qt.state == 1) _fwAdd(g, RES, qt.idx + 1, -1);
            else _fwAdd(g, VO, qt.idx + 1, -qt.v);
        }
        qt.rho = rho;
        qt.state = 3;
        qt.settledEp = cur;
        qt.pool = [uint256(0), 0];
        uint256[] storage op = cg.open;
        uint256 at = qt.openIdx;
        uint256 last = op[op.length - 1];
        op[at] = last;
        quotes[last].openIdx = at;
        op.pop();
        if (op.length == 0) {
            --openCohorts;
            if (cg.ended) {
                cg.matured = true;
                mat[cur].push(g);
            }
        }
    }

    // ================================================================== valuation
    /// @dev Per-unit (usdc, weth, E) of the first j quotes of ranged cohort g; asOf as in _vfSum.
    function _rangeVec(uint256 g, uint256 j, uint256 asOf) internal view returns (int256 vU, int256 vW, int256 vE) {
        if (j == 0) return (0, 0, 0);
        Cohort storage c = ep[g];
        int256 sig = c.sigCum[j - 1];
        int256 r0 = c.sR0 + _vfSum(g, VR0, j, asOf);
        int256 r1 = c.sR1 + _vfSum(g, VR1, j, asOf);
        int256 ss = c.sSS + _vfSum(g, VSS, j, asOf);
        return (r0 - sig, r1, sig - ss);
    }

    function _posVecNow(LP storage lp, Pos storage p) internal view returns (int256, int256, int256) {
        if (lp.ckpt != cur) return (p.dU, p.dW, p.Eg);
        int256[3] storage d = dV[p.g][cur];
        return (p.dU + d[0], p.dW + d[1], p.Eg + d[2]);
    }

    function _value(LP storage lp) internal view returns (int256 u, int256 w, int256 Ev, int256 c) {
        u = lp.own[0];
        w = lp.own[1];
        for (uint256 i; i < lp.pos.length; ++i) {
            Pos storage p = lp.pos[i];
            (int256 dU, int256 dW, int256 Eg) = _posVecNow(lp, p);
            u += _fmd(p.b, dU, P);
            w += _fmd(p.b, dW, P);
            Ev += _cmd(p.b, Eg, P);
        }
        for (uint256 i; i < lp.rng.length; ++i) {
            Rng storage r = lp.rng[i];
            (int256 vU, int256 vW, int256 vE) = _rangeVec(r.g, r.j, type(uint256).max);
            u += _fmd(r.b, vU, P);
            w += _fmd(r.b, vW, P);
            Ev += _cmd(r.b, vE, P);
        }
        c = int256(2 * (lp.pos.length + lp.rng.length) + 1);
    }

    function _pendingAfter(LP storage lp, uint256 e) internal view returns (uint256 s) {
        for (uint256 i; i < lp.pend.length; ++i) {
            if (lp.pend[i].act > e) s += lp.pend[i].raw;
        }
    }

    function _F(LP storage lp, uint256 at) internal view returns (int256 f, int256 c) {
        (int256 u,, int256 Ev, int256 cc) = _value(lp);
        int256 un = u - int256(lp.lock[0]) * T - int256(_pendingAfter(lp, at)) * T;
        f = _fdiv(U * un - (PPM - U) * Ev, PPM);
        c = cc;
    }

    // ================================================================== realization
    function _lp(uint32 o) internal returns (LP storage lp) {
        lp = lps[o];
        if (!lp.exists) {
            lp.exists = true;
            lp.ckpt = cur;
            lpIds.push(o);
        }
    }

    struct MPos {
        uint256 g;
        int256 b;
        int256 dU;
        int256 dW;
        int256 Eg;
        bool alive;
        bool isRange;
        uint256 j;
        int256 tU; // current floor/ceil terms
        int256 tW;
        int256 tE;
    }

    function _bsearch(MPos[] memory m, uint256 n, uint256 g, bool isRange) internal pure returns (uint256) {
        uint256 lo = 0;
        uint256 hi = n;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            if (m[mid].g < g || (m[mid].g == g && !m[mid].isRange && isRange)) lo = mid + 1;
            else hi = mid;
        }
        if (lo < n && m[lo].g == g && m[lo].isRange == isRange && m[lo].alive) return lo;
        return type(uint256).max;
    }

    /// @notice Permissionless and resumable: advances LP o's checkpoint by at most maxSteps active boundaries. Returns
    ///         true when the LP is up to date. Changes no entitlement.
    function realize(uint32 o, uint256 maxSteps) public returns (bool done) {
        LP storage lp = _lp(o);
        if (lp.ckpt == cur) return true;
        uint256 steps = maxSteps < 1 << 20 ? maxSteps : 1 << 20;
        // load positions and ranges into one memory array ordered by (g, range after position)
        uint256 np = lp.pos.length;
        uint256 nr = lp.rng.length;
        uint256 capN = np + nr + 8; // grows on demand (memory cost is quadratic in size)
        MPos[] memory m = new MPos[](capN);
        uint256 n;
        {
            uint256 a;
            uint256 b;
            while (a < np || b < nr) {
                if (b >= nr || (a < np && lp.pos[a].g <= lp.rng[b].g)) {
                    Pos storage p = lp.pos[a++];
                    m[n++] = MPos(p.g, p.b, p.dU, p.dW, p.Eg, true, false, 0, 0, 0, 0);
                } else {
                    Rng storage r = lp.rng[b++];
                    m[n++] = MPos(r.g, r.b, 0, 0, 0, true, true, r.j, 0, 0, 0);
                }
            }
        }
        int256 own0 = lp.own[0];
        int256 own1 = lp.own[1];
        int256 sU;
        int256 sW;
        int256 sE;
        uint256 e0 = lp.ckpt;
        for (uint256 i; i < n; ++i) {
            _setTerms(m[i], e0);
            sU += m[i].tU;
            sW += m[i].tW;
            sE += m[i].tE;
        }
        uint256 done_;
        while (e0 != cur && done_ < steps) {
            uint256 en = ep[e0].next;
            // vectors that changed in epoch e0
            uint256[] storage ch = chg[e0];
            for (uint256 x; x < ch.length; ++x) {
                uint256 g = ch[x];
                uint256 ip = _bsearch(m, n, g, false);
                if (ip != type(uint256).max) {
                    int256[3] storage d = dV[g][e0];
                    m[ip].dU += d[0];
                    m[ip].dW += d[1];
                    m[ip].Eg += d[2];
                    (sU, sW, sE) = _retermed(m[ip], en, sU, sW, sE);
                }
                uint256 ir = _bsearch(m, n, g, true);
                if (ir != type(uint256).max) (sU, sW, sE) = _retermed(m[ir], en, sU, sW, sE);
            }
            // cohorts matured in e0: their terms move into own balances
            uint256[] storage mt = mat[e0];
            for (uint256 x; x < mt.length; ++x) {
                for (uint256 pass; pass < 2; ++pass) {
                    uint256 im = _bsearch(m, n, mt[x], pass == 1);
                    if (im == type(uint256).max) continue;
                    own0 += m[im].tU;
                    own1 += m[im].tW;
                    sU -= m[im].tU;
                    sW -= m[im].tW;
                    sE -= m[im].tE;
                    m[im].alive = false;
                }
            }
            // compact dead entries (matured cohorts) so that memory stays proportional to live positions
            {
                uint256 w;
                for (uint256 r; r < n; ++r) {
                    if (m[r].alive) m[w++] = m[r];
                }
                n = w;
            }
            e0 = en;
            if (lp.status == St.Member || lp.status == St.Detached || (lp.status == St.Joining && lp.joinAt <= en)) {
                int256 un = own0 + sU - int256(lp.lock[0]) * T - int256(_pendingAfter(lp, en)) * T;
                int256 f = _fdiv(U * un - (PPM - U) * sE, PPM);
                int256 b = f > 0 ? f : int256(0);
                lp.base = b;
                lp.status = St.Member;
                lp.hasPr = false;
                lp.joinAt = 0;
                if (b > 0) {
                    if (n == m.length) m = _grow(m);
                    m[n++] = MPos(en, b, 0, 0, 0, true, false, 0, 0, 0, 0);
                }
            }
            ++done_;
        }
        // write back
        lp.own[0] = own0;
        lp.own[1] = own1;
        lp.ckpt = e0;
        delete lp.pos;
        delete lp.rng;
        for (uint256 i; i < n; ++i) {
            if (!m[i].alive) continue;
            if (m[i].isRange) lp.rng.push(Rng(m[i].g, m[i].b, m[i].j));
            else lp.pos.push(Pos(m[i].g, m[i].b, m[i].dU, m[i].dW, m[i].Eg));
        }
        uint256 k;
        while (k < lp.pend.length) {
            if (lp.pend[k].act <= e0) _removePendAt(lp, k);
            else ++k;
        }
        k = 0;
        while (k < lp.jmap.length) {
            if (lp.jmap[k].a <= e0) {
                lp.jmap[k] = lp.jmap[lp.jmap.length - 1];
                lp.jmap.pop();
            } else {
                ++k;
            }
        }
        return e0 == cur;
    }

    function _grow(MPos[] memory m) internal pure returns (MPos[] memory r) {
        r = new MPos[](m.length * 2 + 1);
        for (uint256 i; i < m.length; ++i) {
            r[i] = m[i];
        }
    }

    /// @dev Floor/ceil terms of one position or range as of the boundary of epoch e.
    function _setTerms(MPos memory x, uint256 e) internal view {
        int256 vU;
        int256 vW;
        int256 vE;
        if (x.isRange) (vU, vW, vE) = _rangeVec(x.g, x.j, e);
        else (vU, vW, vE) = (x.dU, x.dW, x.Eg);
        x.tU = _fmd(x.b, vU, P);
        x.tW = _fmd(x.b, vW, P);
        x.tE = _cmd(x.b, vE, P);
    }

    function _retermed(MPos memory x, uint256 e, int256 sU, int256 sW, int256 sE)
        internal
        view
        returns (int256, int256, int256)
    {
        sU -= x.tU;
        sW -= x.tW;
        sE -= x.tE;
        _setTerms(x, e);
        return (sU + x.tU, sW + x.tW, sE + x.tE);
    }

    function _removePendAt(LP storage lp, uint256 j) internal {
        for (uint256 i = j; i + 1 < lp.pend.length; ++i) {
            lp.pend[i] = lp.pend[i + 1];
        }
        lp.pend.pop();
    }

    // ================================================================== next-boundary contributions
    /// @dev Credits o received this epoch through R (older positions) and its ranges, as Q + R / D (exact).
    function _credits(LP storage lp) internal view returns (int256 Q, int256 Rm) {
        if (lp.status != St.Member && lp.status != St.Detached) return (0, 0);
        for (uint256 i; i < lp.pos.length; ++i) {
            Pos storage p = lp.pos[i];
            if (p.g < cur) {
                int256[3] storage d = dV[p.g][cur];
                (int256 q, int256 r) = _qr(p.b, U * d[0] - (PPM - U) * d[2]);
                Q += q;
                Rm += r;
            }
        }
        for (uint256 i; i < lp.rng.length; ++i) {
            Rng storage rg = lp.rng[i];
            if (rg.j == 0) continue;
            int256 r0 = _vfSum(rg.g, VR0, rg.j, type(uint256).max) - _vfSum(rg.g, VR0, rg.j, cur);
            int256 ss = _vfSum(rg.g, VSS, rg.j, type(uint256).max) - _vfSum(rg.g, VSS, rg.j, cur);
            (int256 q, int256 r) = _qr(rg.b, U * r0 + (PPM - U) * ss);
            Q += q;
            Rm += r;
        }
        Q += Rm / D;
        Rm %= D;
    }

    function _remove(LP storage lp) internal returns (St st) {
        st = lp.status;
        Cohort storage c = ep[cur];
        if (st == St.Member) {
            c.Blo -= lp.base;
            c.Bhi -= lp.base;
            c.n -= 1;
            if (lp.adjEp == cur) {
                NLo += lp.adj;
                NHi += lp.adj;
            }
            lp.adjEp = 0;
            lp.adj = 0;
        }
        if (st == St.Member || st == St.Detached) {
            (int256 tq, int256 tr) = _credits(lp);
            int256 xq = tq;
            int256 xr = tr;
            if (lp.credEp == cur) {
                xq -= lp.credQ;
                xr -= lp.credR;
            }
            // x = xq + xr / D with |xr| < D: NLo -= ceil(x), NHi -= floor(x)
            int256 fl = xq + _fdiv(xr, D);
            int256 ce = xq + _cdiv(xr, D);
            NLo -= ce;
            NHi -= fl;
            lp.credEp = cur;
            lp.credQ = tq;
            lp.credR = tr;
        }
        if (st == St.Detached) {
            PRlo -= lp.prLo;
            PRhi -= lp.prHi;
            nDet -= 1;
            lp.hasPr = false;
        }
        _dropJ(lp);
    }

    function _dropJ(LP storage lp) internal {
        for (uint256 i; i < lp.jmap.length; ++i) {
            JEnt storage je = lp.jmap[i];
            JBucket storage jb = J[je.a];
            jb.lo -= je.lo;
            jb.hi -= je.hi;
            jb.cnt -= je.cnt;
        }
        delete lp.jmap;
    }

    function _setRolling(LP storage lp, bool on) internal {
        int256 s = on ? int256(1) : int256(-1);
        for (uint256 i; i < lp.pos.length; ++i) {
            Pos storage p = lp.pos[i];
            if (p.g < cur && ep[p.g].ended) {
                ep[p.g].Rlo += s * p.b;
                ep[p.g].Rhi += s * p.b;
            }
        }
        for (uint256 i; i < lp.rng.length; ++i) {
            Rng storage r = lp.rng[i];
            if (r.j > 0) _fwAdd(r.g, DR, r.j, s * r.b);
        }
    }

    /// @dev Makes cohort cur ranged (snapshot of everything settled so far) if it is not yet.
    function _enableRanges(uint256 g) internal {
        Cohort storage c = ep[g];
        if (c.ranged) return;
        c.ranged = true;
        int256 sigAll = c.nq == 0 ? int256(0) : c.sigCum[c.nq - 1];
        c.sR0 = c.dU + sigAll;
        c.sR1 = c.dW;
        c.sSS = sigAll - c.Eg;
        c.sVO = c.voTot;
        c.sRES = int256(c.resCount);
        c.sOPN = int256(c.open.length);
    }

    /// @dev Current-epoch position -> range (g = cur, b, j = quotes funded so far): same value, no rounding.
    function _convertCurrent(LP storage lp, bool rolling) internal {
        uint256 n = lp.pos.length;
        if (n == 0 || lp.pos[n - 1].g != cur) return;
        int256 b = lp.pos[n - 1].b;
        lp.pos.pop();
        _enableRanges(cur);
        uint256 j = ep[cur].nq;
        lp.rng.push(Rng(cur, b, j));
        if (rolling && j > 0) _fwAdd(cur, DR, j, b);
    }

    /// @dev A leaver: every position (g, b) becomes the range (g, b, quotes funded in g so far), as in the model;
    ///      the same values, and release then works on ranges only. Ranges stay ordered by g.
    function _convertAllToRanges(LP storage lp) internal {
        uint256 np = lp.pos.length;
        if (np == 0) return;
        uint256 nr = lp.rng.length;
        Rng[] memory merged = new Rng[](np + nr);
        uint256 a;
        uint256 b;
        uint256 n;
        while (a < np || b < nr) {
            if (b >= nr || (a < np && lp.pos[a].g < lp.rng[b].g)) {
                Pos storage p = lp.pos[a++];
                _enableRanges(p.g);
                merged[n++] = Rng(p.g, p.b, ep[p.g].nq);
            } else {
                merged[n++] = lp.rng[b++];
            }
        }
        delete lp.pos;
        delete lp.rng;
        for (uint256 i; i < n; ++i) {
            lp.rng.push(merged[i]);
        }
    }

    function _addJ(LP storage lp, uint256 a, int256 lo, int256 hi, uint256 cnt) internal {
        JBucket storage jb = J[a];
        if (!jb.listed) {
            jb.listed = true;
            jKeys.push(a);
        }
        jb.lo += lo;
        jb.hi += hi;
        jb.cnt += cnt;
        for (uint256 i; i < lp.jmap.length; ++i) {
            if (lp.jmap[i].a == a) {
                lp.jmap[i].lo += lo;
                lp.jmap[i].hi += hi;
                lp.jmap[i].cnt += cnt;
                return;
            }
        }
        lp.jmap.push(JEnt(a, lo, hi, cnt));
    }

    function _readdPending(LP storage lp) internal {
        for (uint256 i; i < lp.pend.length; ++i) {
            int256 s = int256(lp.pend[i].raw) * JUNIT;
            _addJ(lp, lp.pend[i].act, s, s, 0);
        }
    }

    function _joinEntries(LP storage lp) internal {
        uint256 m = type(uint256).max;
        for (uint256 i; i < lp.pend.length; ++i) {
            if (lp.pend[i].act < m) m = lp.pend[i].act;
        }
        lp.joinAt = m;
        (int256 f,) = _F(lp, cur);
        _addJ(lp, m, f, f + 1, 1);
        _readdPending(lp);
    }

    function _detachPr(LP storage lp) internal {
        (int256 f, int256 c) = _F(lp, cur);
        lp.prLo = f;
        lp.prHi = f + c;
        lp.hasPr = true;
        PRlo += f;
        PRhi += f + c;
        nDet += 1;
    }

    function _hasCreditState(LP storage lp) internal view returns (bool) {
        for (uint256 i; i < lp.pos.length; ++i) {
            if (ep[lp.pos[i].g].open.length > 0) return true;
        }
        for (uint256 i; i < lp.rng.length; ++i) {
            Rng storage r = lp.rng[i];
            // only open quotes inside the range count (index < j), not later quotes of the same cohort
            if (r.j > 0 && ep[r.g].sOPN + _fwSum(r.g, OPN, r.j) > 0) return true;
        }
        return false;
    }

    function _pruneLots(LP storage lp, uint256 t) internal {
        uint256 h = lp.lotHead;
        while (h < lp.lots.length && lp.lots[h].expiry <= t) ++h;
        lp.lotHead = h;
    }

    // ================================================================== LP events
    function deposit(uint256 t, uint32 o, uint256 a0, uint256 a1) external {
        if (a0 >= RAW_MAX || a1 >= RAW_MAX) revert Bad();
        roll(t);
        if (a0 == 0 && a1 == 0) return;
        LP storage lp = _lp(o);
        if (!realize(o, type(uint256).max)) revert Bad();
        _pruneLots(lp, t);
        if (lp.lots.length - lp.lotHead >= LOT_CAP) revert Refused();
        holdings[0] += a0;
        holdings[1] += a1;
        lp.own[0] += int256(a0) * T;
        lp.own[1] += int256(a1) * T;
        lp.lots.push(Lot(t + TENURE, _V([a0, a1])));
        uint256 a = (t + DELAY + E - 1) / E;
        if (lp.status == St.Member || lp.status == St.Detached || lp.status == St.Joining) {
            if (a0 != 0) {
                lp.pend.push(Pend(a, a0));
                _addJ(lp, a, int256(a0) * JUNIT, int256(a0) * JUNIT, 0);
            }
            return;
        }
        if (lp.status == St.Leaver) {
            lp.status = St.Clipped;
            lp.leftAt = 0;
        }
        if (a0 != 0) lp.pend.push(Pend(a, a0));
        if (!_hasCreditState(lp)) {
            if (lp.pend.length > 0) {
                _remove(lp);
                lp.status = St.Joining;
                lp.hasPr = false;
                _joinEntries(lp);
            }
            return;
        }
        _tryRejoin(t, lp);
    }

    function _tryRejoin(uint256 t, LP storage lp) internal returns (bool) {
        if (t + DELAY > (cur + 1) * E) return false;
        (int256 f,) = _F(lp, cur + 1);
        if (f <= 0) return false;
        _remove(lp);
        lp.status = St.Detached;
        _setRolling(lp, true);
        lp.credEp = cur;
        (lp.credQ, lp.credR) = _credits(lp);
        _detachPr(lp);
        _readdPending(lp);
        return true;
    }

    function poke(uint256 t, uint32 o) external returns (bool) {
        roll(t);
        LP storage lp = _lp(o);
        if (!realize(o, type(uint256).max)) revert Bad();
        if (lp.status != St.Clipped) return false;
        return _tryRejoin(t, lp);
    }

    /// @notice Permissionless: drops expired lots. Returns how many.
    function prune(uint256 t, uint32 o) external returns (uint256 n) {
        LP storage lp = lps[o];
        if (!lp.exists) revert Bad();
        uint256 h0 = lp.lotHead;
        _pruneLots(lp, t);
        n = lp.lotHead - h0;
    }

    function _unlockedRaw(LP storage lp) internal view returns (uint256[2] memory un) {
        (int256 u, int256 w,,) = _value(lp);
        un[0] = uint256(_fdiv(u, T)) - lp.lock[0];
        un[1] = uint256(_fdiv(w, T)) - lp.lock[1];
    }

    function _shrinkPending(LP storage lp, uint256 keep) internal returns (uint256 removed) {
        uint256 tot;
        for (uint256 i; i < lp.pend.length; ++i) {
            tot += lp.pend[i].raw;
        }
        if (tot <= keep) return 0;
        uint256 over = tot - keep;
        removed = over;
        while (over > 0 && lp.pend.length > 0) {
            Pend storage last = lp.pend[lp.pend.length - 1];
            uint256 take = over < last.raw ? over : last.raw;
            last.raw -= take;
            over -= take;
            if (last.raw == 0) lp.pend.pop();
        }
        removed -= over;
    }

    function _withdraw(uint256 t, uint32 o, uint256 ppm, bool isLock)
        internal
        returns (uint256[2] memory pay, uint256 rid)
    {
        roll(t);
        LP storage lp = _lp(o);
        if (!realize(o, type(uint256).max)) revert Bad();
        _pruneLots(lp, t);
        uint256[2] memory un = _unlockedRaw(lp);
        uint256[2] memory want = ppm >= 1e6 ? un : [un[0] * ppm / 1e6, un[1] * ppm / 1e6];
        uint256 floorV;
        {
            (,, int256 Efp,) = _value(lp);
            for (uint256 i = lp.lotHead; i < lp.lots.length; ++i) {
                if (lp.lots[i].expiry > t) floorV += lp.lots[i].value;
            }
            int256 h = int256(_V(un)) + _fdiv(Efp, T) * int256(PX0) - int256(floorV);
            uint256 need = _V(want);
            if (int256(need) <= h) pay = want;
            else if (h > 0) pay = [want[0] * uint256(h) / need, want[1] * uint256(h) / need];
        }
        if (pay[0] == 0 && pay[1] == 0) return (pay, 0);
        St prev = lp.status;
        int256 fPre;
        if (prev == St.Member) (fPre,) = _F(lp, cur);
        if (isLock) {
            lp.lock[0] += pay[0];
            lp.lock[1] += pay[1];
            rid = nextRid++;
            reqs[rid] = Req(o, pay, t + EXIT_MATURITY);
        } else {
            lp.own[0] -= int256(pay[0]) * T;
            lp.own[1] -= int256(pay[1]) * T;
            holdings[0] -= pay[0];
            holdings[1] -= pay[1];
            lp.paid[0] += pay[0];
            lp.paid[1] += pay[1];
        }
        uint256 sp = _shrinkPending(lp, un[0] - pay[0]);
        bool leaving = ppm >= 1e6 && floorV == 0;
        if (prev == St.Member && !leaving) {
            int256 delta = U * int256(pay[0] - sp) * T / PPM;
            Cohort storage c = ep[cur];
            int256 Ihi = P + _cdiv(U * c.dU - (PPM - U) * c.Eg, PPM);
            int256 cap = _cmd(lp.base, Ihi, P);
            if (delta == 0 || fPre - delta >= cap) {
                NLo -= delta;
                NHi -= delta;
                if (lp.adjEp != cur) lp.adj = 0;
                lp.adjEp = cur;
                lp.adj += delta;
                _dropJ(lp);
                _readdPending(lp);
                return (pay, rid);
            }
        }
        _remove(lp);
        bool wasRolling = prev == St.Member || prev == St.Detached || prev == St.Joining;
        if (leaving) {
            if (wasRolling) _setRolling(lp, false);
            _convertAllToRanges(lp);
            lp.status = St.Leaver;
            lp.leftAt = t;
        } else if (prev == St.Member || prev == St.Detached) {
            (int256 f,) = _F(lp, cur + 1);
            if (f <= 0) {
                _setRolling(lp, false);
                _convertCurrent(lp, false);
                lp.status = St.Clipped;
            } else {
                _convertCurrent(lp, true);
                lp.status = St.Detached;
                lp.credEp = cur;
                (lp.credQ, lp.credR) = _credits(lp);
                _detachPr(lp);
                _readdPending(lp);
            }
        } else if (prev == St.Joining) {
            if (lp.pend.length > 0) {
                _joinEntries(lp);
            } else {
                lp.status = St.Idle;
                lp.joinAt = 0;
            }
        }
    }

    function exit(uint256 t, uint32 o, uint256 ppm) external returns (uint256[2] memory pay) {
        (pay,) = _withdraw(t, o, ppm, false);
    }

    function request(uint256 t, uint32 o, uint256 ppm) external returns (uint256[2] memory pay, uint256 rid) {
        return _withdraw(t, o, ppm, true);
    }

    function complete(uint256 t, uint256 rid) external returns (uint256[2] memory amts) {
        Req storage r = reqs[rid];
        if (r.maturity == 0 || t < r.maturity) revert Bad();
        amts = r.amts;
        LP storage lp = lps[r.o];
        delete reqs[rid];
        lp.lock[0] -= amts[0];
        lp.lock[1] -= amts[1];
        lp.own[0] -= int256(amts[0]) * T;
        lp.own[1] -= int256(amts[1]) * T;
        holdings[0] -= amts[0];
        holdings[1] -= amts[1];
        lp.paid[0] += amts[0];
        lp.paid[1] += amts[1];
    }

    /// @notice One-call leaver release of every filled commitment (spec v2 section 3).
    function release(uint256 t, uint32 o) external returns (uint256[2] memory part) {
        roll(t);
        LP storage lp = lps[o];
        if (!lp.exists) revert Bad();
        if (!realize(o, type(uint256).max)) revert Bad();
        if (lp.status != St.Leaver || t < lp.leftAt + RELEASE_AFTER) revert Bad();
        bool hasOpen;
        for (uint256 i; i < lp.rng.length; ++i) {
            Rng storage r = lp.rng[i];
            if (r.j == 0) continue;
            Cohort storage c = ep[r.g];
            if (c.sRES + _fwSum(r.g, RES, r.j) > 0) revert Bad();
            if (c.sOPN + _fwSum(r.g, OPN, r.j) > 0) hasOpen = true;
        }
        if (!hasOpen) revert Bad();
        int256 paid1;
        for (uint256 i; i < lp.rng.length; ++i) {
            Rng storage r = lp.rng[i];
            Cohort storage c = ep[r.g];
            if (r.j > 0) paid1 += _fmd(r.b, c.sVO + _fwSum(r.g, VO, r.j), int256(TP));
            (int256 vU, int256 vW,) = _rangeVec(r.g, r.j, type(uint256).max);
            lp.own[0] += _fmd(r.b, vU, P);
            lp.own[1] += _fmd(r.b, vW, P);
            if (r.j > 0) _fwAdd(r.g, REL, r.j, r.b);
        }
        delete lp.rng;
        part[1] = uint256(paid1);
        holdings[1] -= part[1];
        lp.paid[1] += part[1];
    }

    function claim(uint256 t, uint32 o) external returns (uint256[2] memory un) {
        roll(t);
        LP storage lp = lps[o];
        if (!lp.exists) revert Bad();
        if (!realize(o, type(uint256).max)) revert Bad();
        if (lp.status != St.Leaver) revert Bad();
        un = _unlockedRaw(lp);
        lp.own[0] -= int256(un[0]) * T;
        lp.own[1] -= int256(un[1]) * T;
        holdings[0] -= un[0];
        holdings[1] -= un[1];
        lp.paid[0] += un[0];
        lp.paid[1] += un[1];
    }

    // ================================================================== views (test support)
    function lpView(uint32 o)
        external
        view
        returns (uint8 status, int256 base, int256 own0, int256 own1, uint256 paid0, uint256 paid1, uint256 ckpt)
    {
        LP storage lp = lps[o];
        return (
            uint8(lp.status),
            lp.status == St.Member ? lp.base : int256(0),
            lp.own[0],
            lp.own[1],
            lp.paid[0],
            lp.paid[1],
            lp.ckpt
        );
    }

    function lpCount() external view returns (uint256) {
        return lpIds.length;
    }

    function lpSizes(uint32 o) external view returns (uint256 pos, uint256 rng, uint256 pend, uint256 liveLots) {
        LP storage lp = lps[o];
        return (lp.pos.length, lp.rng.length, lp.pend.length, lp.lots.length - lp.lotHead);
    }

    function cohort(uint256 e) external view returns (int256 Blo, int256 Bhi, uint256 n, uint256 open) {
        Cohort storage c = ep[e];
        return (c.Blo, c.Bhi, c.n, c.open.length);
    }

    /// @notice holdings x T - open pools x T - sum of LP fp balances (every LP must be realized). Test support.
    function dust() external view returns (int256[2] memory d) {
        d[0] = int256(holdings[0]) * T;
        d[1] = int256(holdings[1]) * T;
        for (uint256 i; i < lpIds.length; ++i) {
            (int256 u, int256 w,,) = _value(lps[lpIds[i]]);
            d[0] -= u;
            d[1] -= w;
        }
        uint256 e = 0;
        while (true) {
            uint256[] storage op = ep[e].open;
            for (uint256 j; j < op.length; ++j) {
                Quote storage qt = quotes[op[j]];
                if (qt.state == 1) {
                    d[0] -= int256(qt.q) * T;
                } else {
                    d[1] -= int256(qt.a - uint256(_cmd(_rel(qt), qt.v, int256(TP)))) * T;
                }
            }
            if (e == cur) break;
            e = ep[e].next;
        }
    }
}

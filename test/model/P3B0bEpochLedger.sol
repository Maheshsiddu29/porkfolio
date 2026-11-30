// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

/// @title P3B0bEpochLedger
/// @notice Test-only prototype of the B-E entitlement rule (epoch-batched compounding) of
///         docs/engineering/P3B0B_EPOCH_SPEC.md version 1 with amendment 1. Not production code: it holds no tokens,
///         has no access control and no hook interface. It exists to measure whether quote funding and settlement can
///         run without visiting LPs, and what the per-LP work moved off that path costs.
/// @dev
/// Port of `simulations/p3b0b/be_lazy.py`, operation by operation and rounding by rounding; the differential test
/// (`P3B0bEpochLedger.t.sol`) requires equal outputs on fixtures that model writes. Section numbers refer to the
/// specification.
///
/// Units: token amounts in raw units; LP entitlements in fp (1 raw = T = 1e18 fp); cohort per-unit vectors and
/// sigma / rho scaled by P = 1e36 per unit of base; bases in fp of the funded asset; times in seconds.
///
/// Hot path: `fund`, `fill` and `settle` read and write the quote, its cohort, the current cohort and a few global
/// accumulators only. No loop depends on the number of LPs. `roll` (folded into every call) is O(1) plus the activation
/// buckets it consumes.
///
/// LP work: `realize` walks the LP's active boundaries (O(boundaries x positions)); permissionless and chunkable with
/// `maxSteps`. Own events realize the LP first, then do O(positions + explicit stakes + lots + pending) work.
///
/// Arithmetic bounds: products are taken in int256 with checked arithmetic (revert on overflow) or through FullMath
/// (512-bit) where the spec divides a product; a production version would need explicit magnitude limits on bases
/// (this prototype is exercised up to 1e15 raw per LP).
contract P3B0bEpochLedger {
    error Refused();
    error Bad();

    int256 internal constant PPM = 1e6;
    int256 internal constant U = 900_000;
    int256 internal constant T = 1e18;
    int256 internal constant P = 1e36;
    int256 internal constant D = 1e42; // PPM * P: denominator of capacity credits
    int256 internal constant JUNIT = 9e17; // U * T / PPM: fp capacity per raw USDC activated
    uint256 internal constant DELAY = 12;
    uint256 internal constant TENURE = 86_400;
    uint256 internal constant EXIT_MATURITY = 3600;
    uint256 internal constant RELEASE_AFTER = 3600;
    uint256 internal constant PX0 = 1e18;
    uint256 internal constant PX1 = 3e9;

    enum St {
        Idle,
        Member,
        Detached,
        Joining,
        Clipped,
        Leaver
    }

    /// @param Blo Proven lower bound on the sum of current members' bases (fp)
    /// @param Bhi Proven upper bound (fp)
    /// @param dU Per-unit USDC returned minus contributed (P-scaled, signed)
    /// @param dW Per-unit counter asset returned (P-scaled)
    /// @param Eg Per-unit USDC committed in open quotes (P-scaled)
    /// @param Rlo Bounds on the end-of-epoch members' bases still rolling (set when the epoch ends)
    /// @param C Rounding-term bound for bases computed at this epoch's boundary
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
        uint256 maturedEp;
        uint256[] open;
    }

    struct Quote {
        uint8 state; // 0 none, 1 reserved, 2 filled, 3 settled
        uint256 g;
        int256 sigma;
        uint256 q;
        int256 Bhi;
        uint256[2] pool;
        int256 D;
        int256 rel;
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

    struct Expl {
        uint256 k;
        int256 b;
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
        int256 credNum;
        Pos[] pos;
        Expl[] expl;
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

    uint256 public immutable E;
    uint256 public cur;
    mapping(uint256 => Cohort) internal ep;
    mapping(uint256 => mapping(uint256 => int256[3])) internal dV;
    int256 public NLo;
    int256 public NHi;
    int256 public PRlo;
    int256 public PRhi;
    uint256 public nDet;
    mapping(uint256 => JBucket) internal J;
    uint256[] internal jKeys;
    mapping(uint256 => Quote) internal quotes;
    uint256 public openCohorts;
    uint256 public openQuotes;
    uint256[2] public holdings;
    mapping(uint32 => LP) internal lps;
    uint32[] public lpIds;
    mapping(uint256 => Req) internal reqs;
    uint256 public nextRid = 1;

    constructor(uint256 epochSeconds) {
        E = epochSeconds;
        ep[0].C = 1;
    }

    // ------------------------------------------------------------------ arithmetic
    function _fdiv(int256 a, int256 b) internal pure returns (int256 q) {
        q = a / b;
        if ((a % b != 0) && ((a < 0) != (b < 0))) --q;
    }

    function _cdiv(int256 a, int256 b) internal pure returns (int256) {
        return -_fdiv(-a, b);
    }

    /// @dev floor(a * b / c) for signed a, b and c > 0, through FullMath (512-bit product).
    function _fmd(int256 a, int256 b, int256 c) internal pure returns (int256) {
        bool neg = (a < 0) != (b < 0);
        uint256 ua = uint256(a < 0 ? -a : a);
        uint256 ub = uint256(b < 0 ? -b : b);
        if (!neg) return int256(FullMath.mulDiv(ua, ub, uint256(c)));
        return -int256(FullMath.mulDivRoundingUp(ua, ub, uint256(c)));
    }

    /// @dev ceil(a * b / c) for signed a, b and c > 0.
    function _cmd(int256 a, int256 b, int256 c) internal pure returns (int256) {
        return -_fmd(-a, b, c);
    }

    function _V(uint256[2] memory a) internal pure returns (uint256) {
        return a[0] * PX0 + a[1] * PX1;
    }

    // ------------------------------------------------------------------ rollover (section 9.1)
    function roll(uint256 t) public {
        uint256 en = t / E;
        if (en <= cur) return;
        Cohort storage c = ep[cur];
        uint256 Cn = 2 * (openCohorts + 1) + openQuotes + 1;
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
            c.maturedEp = cur;
        }
        c.next = en;
        cur = en;
        NLo = 0;
        NHi = 0;
        PRlo = 0;
        PRhi = 0;
        nDet = 0;
    }

    // ------------------------------------------------------------------ hot path (sections 6, 7)
    /// @notice Funds quote k of q raw at t from the current cohort. Returns sigma (P-scaled per unit of base).
    function fund(uint256 t, uint256 k, uint256 q) external returns (int256 sigma) {
        roll(t);
        Quote storage qt = quotes[k];
        if (qt.state != 0) revert Bad();
        Cohort storage c = ep[cur];
        if (c.n == 0 || c.Blo <= 0) revert Refused();
        sigma = int256(FullMath.mulDivRoundingUp(q, 1e54, uint256(c.Blo)));
        if (sigma > P + _fdiv(U * c.dU - (PPM - U) * c.Eg, PPM)) revert Refused();
        c.dU -= sigma;
        c.Eg += sigma;
        int256[3] storage d = dV[cur][cur];
        d[0] -= sigma;
        d[2] += sigma;
        qt.state = 1;
        qt.g = cur;
        qt.sigma = sigma;
        qt.q = q;
        qt.Bhi = c.Bhi;
        qt.pool = [q, 0];
        c.open.push(k);
        if (c.open.length == 1) ++openCohorts;
        ++openQuotes;
    }

    function fill(uint256 t, uint256 k, uint256 a) external {
        roll(t);
        Quote storage qt = quotes[k];
        if (qt.state != 1) revert Bad();
        holdings[0] -= qt.q;
        holdings[1] += a;
        qt.pool = [uint256(0), a];
        qt.state = 2;
    }

    /// @notice kind 0 recycle (pool = [back, 0]), 1 lapse, 2 terminal recovery in kind. Returns rho per asset.
    function settle(uint256 t, uint256 k, uint8 kind, uint256 back) external returns (int256[2] memory rho) {
        roll(t);
        Quote storage qt = quotes[k];
        if (qt.state == 0 || qt.state == 3) revert Bad();
        if (kind == 0) {
            if (qt.state != 2) revert Bad();
            holdings[1] -= qt.pool[1];
            holdings[0] += back;
            qt.pool = [back, 0];
        } else if (kind == 1) {
            if (qt.state != 1) revert Bad();
        } else {
            if (qt.state != 2) revert Bad();
        }
        int256 Bk = qt.Bhi - qt.rel;
        if (Bk > 0) {
            rho[0] = int256(FullMath.mulDiv(qt.pool[0], 1e54, uint256(Bk)));
            rho[1] = int256(FullMath.mulDiv(qt.pool[1], 1e54, uint256(Bk)));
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
        int256 num = U * rho[0] + (PPM - U) * qt.sigma;
        if (g < cur) {
            NLo += _fmd(cg.Rlo, num, D);
            NHi += _cmd(cg.Rhi, num, D);
        }
        if (qt.D != 0) {
            NLo += _fmd(qt.D, num, D);
            NHi += _cmd(qt.D, num, D);
        }
        qt.rho = rho;
        qt.state = 3;
        qt.settledEp = cur;
        qt.pool = [uint256(0), 0];
        uint256[] storage op = cg.open;
        for (uint256 i; i < op.length; ++i) {
            if (op[i] == k) {
                op[i] = op[op.length - 1];
                op.pop();
                break;
            }
        }
        --openQuotes;
        if (op.length == 0) {
            --openCohorts;
            if (cg.ended) {
                cg.matured = true;
                cg.maturedEp = cur;
            }
        }
    }

    // ------------------------------------------------------------------ valuation (section 5)
    function _vec(LP storage lp, Pos storage p, bool bnd) internal view returns (int256, int256, int256) {
        if (bnd || lp.ckpt != cur) return (p.dU, p.dW, p.Eg);
        int256[3] storage d = dV[p.g][cur];
        return (p.dU + d[0], p.dW + d[1], p.Eg + d[2]);
    }

    function _value(LP storage lp, bool bnd) internal view returns (int256 u, int256 w, int256 Ev, int256 c) {
        u = lp.own[0];
        w = lp.own[1];
        for (uint256 i; i < lp.pos.length; ++i) {
            Pos storage p = lp.pos[i];
            (int256 dU, int256 dW, int256 Eg) = _vec(lp, p, bnd);
            u += _fmd(p.b, dU, P);
            w += _fmd(p.b, dW, P);
            Ev += _cmd(p.b, Eg, P);
        }
        uint256 nopen;
        for (uint256 i; i < lp.expl.length; ++i) {
            Quote storage qt = quotes[lp.expl[i].k];
            int256 b = lp.expl[i].b;
            if (qt.state == 3 && !(bnd && qt.settledEp >= lp.ckpt)) {
                u += _fmd(b, qt.rho[0], P);
                w += _fmd(b, qt.rho[1], P);
            } else {
                ++nopen;
                Ev += _cmd(b, qt.sigma, P);
            }
        }
        c = int256(2 * lp.pos.length + nopen + 1);
    }

    function _pendingAfter(LP storage lp, uint256 e) internal view returns (uint256 s) {
        for (uint256 i; i < lp.pend.length; ++i) {
            if (lp.pend[i].act > e) s += lp.pend[i].raw;
        }
    }

    function _F(LP storage lp, uint256 at, bool bnd) internal view returns (int256 f, int256 c) {
        (int256 u,, int256 Ev, int256 cc) = _value(lp, bnd);
        int256 un = u - int256(lp.lock[0]) * T - int256(_pendingAfter(lp, at)) * T;
        f = _fdiv(U * un - (PPM - U) * Ev, PPM);
        c = cc;
    }

    // ------------------------------------------------------------------ realization (section 9.2)
    function _lp(uint32 o) internal returns (LP storage lp) {
        lp = lps[o];
        if (!lp.exists) {
            lp.exists = true;
            lp.ckpt = cur;
            lpIds.push(o);
        }
    }

    /// @notice Permissionless: advances LP o's checkpoint by at most maxSteps active boundaries. Returns true when
    ///         the LP is up to date. Changes no entitlement (invariant I-7).
    function realize(uint32 o, uint256 maxSteps) public returns (bool) {
        LP storage lp = _lp(o);
        uint256 steps;
        while (lp.ckpt != cur) {
            if (steps >= maxSteps) return false;
            uint256 e0 = lp.ckpt;
            uint256 en = ep[e0].next;
            for (uint256 i; i < lp.pos.length; ++i) {
                Pos storage p = lp.pos[i];
                int256[3] storage d = dV[p.g][e0];
                p.dU += d[0];
                p.dW += d[1];
                p.Eg += d[2];
            }
            uint256 j;
            while (j < lp.expl.length) {
                Quote storage qt = quotes[lp.expl[j].k];
                if (qt.state == 3 && qt.settledEp <= e0) {
                    int256 b = lp.expl[j].b;
                    lp.own[0] += _fmd(b, qt.rho[0], P);
                    lp.own[1] += _fmd(b, qt.rho[1], P);
                    lp.expl[j] = lp.expl[lp.expl.length - 1];
                    lp.expl.pop();
                } else {
                    ++j;
                }
            }
            j = 0;
            while (j < lp.pos.length) {
                Cohort storage cg = ep[lp.pos[j].g];
                if (cg.matured && cg.maturedEp <= e0) {
                    Pos storage p = lp.pos[j];
                    lp.own[0] += _fmd(p.b, p.dU, P);
                    lp.own[1] += _fmd(p.b, p.dW, P);
                    lp.pos[j] = lp.pos[lp.pos.length - 1];
                    lp.pos.pop();
                } else {
                    ++j;
                }
            }
            lp.ckpt = en;
            j = 0;
            while (j < lp.pend.length) {
                if (lp.pend[j].act <= en) {
                    _removePendAt(lp, j);
                } else {
                    ++j;
                }
            }
            j = 0;
            while (j < lp.jmap.length) {
                if (lp.jmap[j].a <= en) {
                    lp.jmap[j] = lp.jmap[lp.jmap.length - 1];
                    lp.jmap.pop();
                } else {
                    ++j;
                }
            }
            if (lp.status == St.Member || lp.status == St.Detached || (lp.status == St.Joining && lp.joinAt <= en)) {
                (int256 f,) = _F(lp, en, true);
                int256 b = f > 0 ? f : int256(0);
                lp.base = b;
                lp.status = St.Member;
                lp.hasPr = false;
                lp.joinAt = 0;
                if (b > 0) lp.pos.push(Pos(en, b, 0, 0, 0));
            }
            ++steps;
        }
        return true;
    }

    /// @dev Pending deposits keep their order (the shrink rule trims the newest first).
    function _removePendAt(LP storage lp, uint256 j) internal {
        for (uint256 i = j; i + 1 < lp.pend.length; ++i) {
            lp.pend[i] = lp.pend[i + 1];
        }
        lp.pend.pop();
    }

    // ------------------------------------------------------------------ contributions to the next boundary (9.3)
    /// @dev Capacity credits o received this epoch through R (older positions) and D (explicit), as a numerator over D.
    function _credits(LP storage lp) internal view returns (int256 x) {
        if (lp.status != St.Member && lp.status != St.Detached) return 0;
        for (uint256 i; i < lp.pos.length; ++i) {
            Pos storage p = lp.pos[i];
            if (p.g < cur) {
                int256[3] storage d = dV[p.g][cur];
                x += p.b * (U * d[0] - (PPM - U) * d[2]);
            }
        }
        for (uint256 i; i < lp.expl.length; ++i) {
            Quote storage qt = quotes[lp.expl[i].k];
            if (qt.state == 3 && qt.settledEp == cur) {
                x += lp.expl[i].b * (U * qt.rho[0] + (PPM - U) * qt.sigma);
            }
        }
    }

    function _remove(LP storage lp) internal returns (St st) {
        st = lp.status;
        Cohort storage c = ep[cur];
        if (st == St.Member) {
            c.Blo -= lp.base;
            c.Bhi -= lp.base;
            c.n -= 1;
        }
        if (st == St.Member || st == St.Detached) {
            int256 tot = _credits(lp);
            int256 x = tot - (lp.credEp == cur ? lp.credNum : int256(0));
            NLo -= _cdiv(x, D);
            NHi -= _fdiv(x, D);
            lp.credEp = cur;
            lp.credNum = tot;
        }
        if (st == St.Detached || (st == St.Joining && lp.hasPr)) {
            PRlo -= lp.prLo;
            PRhi -= lp.prHi;
            nDet -= 1;
            lp.hasPr = false;
        }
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
        for (uint256 i; i < lp.expl.length; ++i) {
            Quote storage qt = quotes[lp.expl[i].k];
            if (qt.state != 3) qt.D += s * lp.expl[i].b;
        }
    }

    function _convertCurrent(LP storage lp, bool rolling) internal {
        for (uint256 i; i < lp.pos.length; ++i) {
            Pos storage p = lp.pos[i];
            if (p.g != cur) continue;
            (int256 dU, int256 dW,) = _vec(lp, p, false);
            int256 b = p.b;
            lp.own[0] += _fmd(b, dU, P);
            lp.own[1] += _fmd(b, dW, P);
            lp.pos[i] = lp.pos[lp.pos.length - 1];
            lp.pos.pop();
            uint256[] storage op = ep[cur].open;
            for (uint256 j; j < op.length; ++j) {
                lp.expl.push(Expl(op[j], b));
                if (rolling) quotes[op[j]].D += b;
            }
            return;
        }
    }

    function _convertAll(LP storage lp) internal {
        while (lp.pos.length > 0) {
            Pos storage p = lp.pos[lp.pos.length - 1];
            (int256 dU, int256 dW,) = _vec(lp, p, false);
            int256 b = p.b;
            uint256 g = p.g;
            lp.own[0] += _fmd(b, dU, P);
            lp.own[1] += _fmd(b, dW, P);
            lp.pos.pop();
            uint256[] storage op = ep[g].open;
            for (uint256 j; j < op.length; ++j) {
                lp.expl.push(Expl(op[j], b));
            }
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
        (int256 f,) = _F(lp, cur, false);
        _addJ(lp, m, f, f + 1, 1);
        _readdPending(lp);
    }

    function _detachPr(LP storage lp) internal {
        (int256 f, int256 c) = _F(lp, cur, false);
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
        for (uint256 i; i < lp.expl.length; ++i) {
            if (quotes[lp.expl[i].k].state != 3) return true;
        }
        return false;
    }

    // ------------------------------------------------------------------ LP events (sections 4.1, 10)
    function deposit(uint256 t, uint32 o, uint256 a0, uint256 a1) external {
        roll(t);
        LP storage lp = _lp(o);
        realize(o, type(uint256).max);
        holdings[0] += a0;
        holdings[1] += a1;
        lp.own[0] += int256(a0) * T;
        lp.own[1] += int256(a1) * T;
        if (a0 != 0 || a1 != 0) lp.lots.push(Lot(t + TENURE, _V([a0, a1])));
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
        (int256 f,) = _F(lp, cur + 1, false);
        if (f <= 0) return false;
        _remove(lp);
        lp.status = St.Detached;
        _setRolling(lp, true);
        lp.credEp = cur;
        lp.credNum = _credits(lp);
        _detachPr(lp);
        _readdPending(lp);
        return true;
    }

    /// @notice Permissionless rejoin request for a clipped LP (section 4.1).
    function poke(uint256 t, uint32 o) external returns (bool) {
        roll(t);
        LP storage lp = _lp(o);
        realize(o, type(uint256).max);
        if (lp.status != St.Clipped) return false;
        return _tryRejoin(t, lp);
    }

    function _unlockedRaw(LP storage lp) internal view returns (uint256[2] memory un) {
        (int256 u, int256 w,,) = _value(lp, false);
        un[0] = uint256(_fdiv(u, T)) - lp.lock[0];
        un[1] = uint256(_fdiv(w, T)) - lp.lock[1];
    }

    function _shrinkPending(LP storage lp, uint256 keep) internal {
        uint256 tot;
        for (uint256 i; i < lp.pend.length; ++i) {
            tot += lp.pend[i].raw;
        }
        if (tot <= keep) return;
        uint256 over = tot - keep;
        while (over > 0 && lp.pend.length > 0) {
            Pend storage last = lp.pend[lp.pend.length - 1];
            uint256 take = over < last.raw ? over : last.raw;
            last.raw -= take;
            over -= take;
            if (last.raw == 0) lp.pend.pop();
        }
    }

    function _withdraw(uint256 t, uint32 o, uint256 ppm, bool isLock)
        internal
        returns (uint256[2] memory pay, uint256 rid)
    {
        roll(t);
        LP storage lp = _lp(o);
        realize(o, type(uint256).max);
        uint256[2] memory un = _unlockedRaw(lp);
        uint256[2] memory want = ppm >= 1e6 ? un : [un[0] * ppm / 1e6, un[1] * ppm / 1e6];
        uint256 floorV;
        {
            (,, int256 Efp,) = _value(lp, false);
            for (uint256 i; i < lp.lots.length; ++i) {
                if (lp.lots[i].expiry > t) floorV += lp.lots[i].value;
            }
            int256 h = int256(_V(un)) + _fdiv(Efp, T) * int256(PX0) - int256(floorV);
            uint256 need = _V(want);
            if (int256(need) <= h) pay = want;
            else if (h > 0) pay = [want[0] * uint256(h) / need, want[1] * uint256(h) / need];
        }
        if (pay[0] == 0 && pay[1] == 0) return (pay, 0);
        St prev = _remove(lp);
        bool wasRolling = prev == St.Member || prev == St.Detached || prev == St.Joining;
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
        _shrinkPending(lp, un[0] - pay[0]);
        if (ppm >= 1e6 && floorV == 0) {
            if (wasRolling) _setRolling(lp, false);
            _convertCurrent(lp, false);
            _convertAll(lp);
            lp.status = St.Leaver;
            lp.leftAt = t;
        } else if (prev == St.Member || prev == St.Detached) {
            (int256 f,) = _F(lp, cur + 1, false); // amendment 1
            if (f <= 0) {
                _setRolling(lp, false);
                _convertCurrent(lp, false);
                lp.status = St.Clipped;
            } else {
                _convertCurrent(lp, true);
                lp.status = St.Detached;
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

    function release(uint256 t, uint256 k, uint32 o) external returns (uint256[2] memory part) {
        LP storage lp = lps[o];
        Quote storage qt = quotes[k];
        if (!lp.exists || lp.status != St.Leaver || qt.state != 2 || t < lp.leftAt + RELEASE_AFTER) revert Bad();
        uint256 j = type(uint256).max;
        for (uint256 i; i < lp.expl.length; ++i) {
            if (lp.expl[i].k == k) {
                j = i;
                break;
            }
        }
        if (j == type(uint256).max) revert Bad();
        int256 b = lp.expl[j].b;
        lp.expl[j] = lp.expl[lp.expl.length - 1];
        lp.expl.pop();
        int256 Bk = qt.Bhi - qt.rel;
        part[0] = FullMath.mulDiv(qt.pool[0], uint256(b), uint256(Bk));
        part[1] = FullMath.mulDiv(qt.pool[1], uint256(b), uint256(Bk));
        qt.pool[0] -= part[0];
        qt.pool[1] -= part[1];
        qt.rel += b;
        holdings[0] -= part[0];
        holdings[1] -= part[1];
        lp.paid[0] += part[0];
        lp.paid[1] += part[1];
    }

    /// @notice Permissionless: pays a leaver's free balance in whole raw units.
    function claim(uint256 t, uint32 o) external returns (uint256[2] memory un) {
        roll(t);
        LP storage lp = lps[o];
        if (!lp.exists) revert Bad();
        realize(o, type(uint256).max);
        if (lp.status != St.Leaver) revert Bad();
        un = _unlockedRaw(lp);
        lp.own[0] -= int256(un[0]) * T;
        lp.own[1] -= int256(un[1]) * T;
        holdings[0] -= un[0];
        holdings[1] -= un[1];
        lp.paid[0] += un[0];
        lp.paid[1] += un[1];
    }

    // ------------------------------------------------------------------ views (test support)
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

    function lpSizes(uint32 o) external view returns (uint256 pos, uint256 expl, uint256 pend, uint256 lots) {
        LP storage lp = lps[o];
        return (lp.pos.length, lp.expl.length, lp.pend.length, lp.lots.length);
    }

    function cohort(uint256 e) external view returns (int256 Blo, int256 Bhi, uint256 n, uint256 open) {
        Cohort storage c = ep[e];
        return (c.Blo, c.Bhi, c.n, c.open.length);
    }

    /// @notice holdings x T - open pools x T - sum of LP fp balances, per asset (every LP must be realized).
    function dust() external view returns (int256[2] memory d) {
        d[0] = int256(holdings[0]) * T;
        d[1] = int256(holdings[1]) * T;
        for (uint256 i; i < lpIds.length; ++i) {
            (int256 u, int256 w,,) = _value(lps[lpIds[i]], false);
            d[0] -= u;
            d[1] -= w;
        }
        // open pools
        for (uint256 e = 0; e <= cur; e = ep[e].next == 0 ? cur + 1 : ep[e].next) {
            uint256[] storage op = ep[e].open;
            for (uint256 j; j < op.length; ++j) {
                Quote storage qt = quotes[op[j]];
                d[0] -= int256(qt.pool[0]) * T;
                d[1] -= int256(qt.pool[1]) * T;
            }
            if (e == cur) break;
        }
    }
}

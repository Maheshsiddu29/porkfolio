// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IFairRouterFactory, IFairRoutable} from "./FairRouter.sol";

/// @title LegacyScanRouter
/// @notice Selects eligible Rule-X shards in increasing pass and position order.
/// @dev Only the immutable factory's shards may enroll and only its registered hooks may route. The router
///      holds no claims and cannot pay or settle for a shard. One route per transaction can be open at a time.
///      The minimum tree orders enrolled, awake positions. Eligibility reads can reach every position before
///      giving up, independently of the funding-visit bound. The router needs no shard mutation callbacks.
///      A close commits dormancy and pass updates in the same transaction as the trade. Reverted swaps
///      leave no cleanup behind, and the bounded search on the next swap needs none.
contract LegacyScanRouter {
    uint256 internal constant UNIT = 1e6;
    // Positions are 1 through 256. A 48-bit pass and 9-bit position leave the top bit of a four-lane
    // slot free for the transient override marker, independently of the largest valid pass.
    uint256 internal constant POS_BITS = 9;
    uint256 internal constant POS_MASK = (1 << POS_BITS) - 1;
    uint256 internal constant M64 = (1 << 64) - 1;
    /// @dev Preserve the legacy pass range, about 2.8e8 full-capacity charges on one pass.
    uint256 internal constant MAX_PASS = (1 << 48) - 1;
    uint256 internal constant FLAG = 1 << 255;
    /// @notice Number of eligibility reads charged against the hook's funding-visit allowance.
    uint256 public constant MAX_PARKS = 0;
    /// @notice Maximum funding visits the ABI allows per quote, independent of eligibility reads.
    uint256 public constant MAX_TOUCH = 16;

    // Transient slots (EIP-1153) holding the open route.
    uint256 internal constant T_HOOK = 0x46a1;
    uint256 internal constant T_K = 0x46a2;
    uint256 internal constant T_REM = 0x46a3;
    uint256 internal constant T_N = 0x46a4;
    uint256 internal constant T_PENDING = 0x46a5;
    uint256 internal constant T_VISITS = 0x46a6;
    uint256 internal constant T_Q = 0x46a7;
    /// @dev Largest pass, before its charge, of a member returned for a funding visit of the open route.
    uint256 internal constant T_MAXPRE = 0x46a9;
    /// @dev T_ENT + i: pos << 192 | found-below-minimum << 191 | w (w < 2^128). T_PASS + i: the member's pass after
    ///      its charge.
    uint256 internal constant T_ENT = 0x4800;
    uint256 internal constant T_PASS = 0x4900;
    /// @dev T_TREE + slot id: transient override of a tree slot (value | FLAG).
    uint256 internal constant T_TREE = 0x5243325452454500000000000000;

    IFairRouterFactory public immutable factory;
    /// @notice log2 of the supported membership capacity (2 to 8).
    uint256 public immutable depth;
    /// @notice Number of positions, 2^depth.
    uint256 public immutable size;
    /// @notice Smallest weight (raw USDC of capacity) a member may have to join or to be routed to.
    uint256 public immutable minWeight;
    /// @dev Four-way tree height, rounded up for odd depths. The unused leaves are permanently empty.
    uint256 internal immutable levels;

    /// @dev Tree slots by id = level << 32 | index.
    mapping(uint256 => uint256) internal grp;
    mapping(uint256 => address) public shardAt;
    /// @dev Packed position and retained pass. Position 0 means unenrolled. An awake member's leaf carries its
    ///      authoritative pass, and a dormant or unenrolled member uses the pass stored here.
    mapping(address => uint256) internal info;
    uint256 public members;
    uint256 internal hiPos;
    uint256[] internal freePos;
    /// @notice Virtual time in millionths of a full-capacity charge. It tracks the highest pre-charge pass of any
    ///         member returned for a funding visit, including a visit that funded zero, and the minimum active pass
    ///         observed after close or eviction.
    /// @dev The floor never decreases, including while no member is active. A join or wake uses at least this floor.
    uint256 public vFloor;

    event Joined(address indexed shard, uint256 pos, uint256 pass);
    event Evicted(address indexed shard, uint256 pass);
    /// @notice `shard` left the selection tree with `pass`; its weight was `weight` (below `minWeight`).
    event Dormant(address indexed shard, uint256 pass, uint256 weight);
    /// @notice A dormant `shard` re-entered the selection tree at `pass`.
    event Woken(address indexed shard, uint256 pass);
    /// @notice One leg of hook `hook`'s quote `k`: `shard` funded `got` raw USDC with weight `w` and was charged `charge`.
    event Leg(address indexed hook, uint256 indexed k, address indexed shard, uint256 got, uint256 w, uint256 charge);

    error NotShard();
    error AlreadyMember();
    error BelowMinWeight();
    error RouterFull();
    error StillEligible();
    error NotHook();
    error RouteOpen();
    error NoRoute();
    error PassOverflow();
    error BadConfig();
    error BadQuote();
    error BadReservation();

    /// @notice Configures an independent router for the supplied factory.
    /// @dev Factory admission and authentication are the trust boundary. A positive floor excludes zero weights.
    /// @param factory_ Existing Rule-X shard factory.
    /// @param depth_ Log2 of the number of positions, from 2 through 8.
    /// @param minWeight_ Minimum advertised capacity in raw USDC.
    constructor(IFairRouterFactory factory_, uint256 depth_, uint256 minWeight_) {
        if (address(factory_).code.length == 0 || depth_ < 2 || depth_ > 8 || minWeight_ == 0) revert BadConfig();
        factory = factory_;
        depth = depth_;
        size = 1 << depth_;
        levels = (depth_ + 1) / 2;
        minWeight = minWeight_;
    }

    // ------------------------------------------------------------------ membership (anyone)
    /// @notice Adds a factory shard whose weight is at least `minWeight`, active.
    /// @dev Its pass becomes max(its own pass, V), V = the current minimum active pass (or `vFloor` if there is no
    ///      active member), so joining never places a shard ahead of a member that has received less per capacity.
    ///      Reuses a freed position first. Reverts while a route is open.
    /// @param shard The shard.
    /// @return pos Its position.
    function join(address shard) external returns (uint256 pos) {
        _noRoute();
        if (!factory.isShard(shard)) revert NotShard();
        uint256 inf = info[shard];
        if (inf & POS_MASK != 0) revert AlreadyMember();
        if (IFairRoutable(shard).routerWeight() < minWeight) revert BelowMinWeight();
        uint256 f = freePos.length;
        if (f > 0) {
            pos = freePos[f - 1];
            freePos.pop();
        } else {
            pos = ++hiPos;
            if (pos > size) revert RouterFull();
        }
        uint256 p = _atLeastV(inf >> POS_BITS);
        info[shard] = _key(p, pos);
        shardAt[pos] = shard;
        ++members;
        _put(pos, _key(p, pos));
        emit Joined(shard, pos, p);
    }

    /// @notice Re-activates a dormant member whose weight is again at least `minWeight`, at max(its pass, V). Does
    ///         nothing (returns false) otherwise, or while a route is open. Anyone may call; the RC2 hook calls it for
    ///         every shard it recycles.
    /// @param shard The shard.
    /// @return woken Whether it was re-activated.
    function poke(address shard) external returns (bool woken) {
        if (_tload(T_HOOK) != 0) return false;
        uint256 inf = info[shard];
        uint256 pos = inf & POS_MASK;
        if (pos == 0 || _leaf(pos) != 0 || IFairRoutable(shard).routerWeight() < minWeight) return false;
        uint256 p = _atLeastV(inf >> POS_BITS);
        info[shard] = _key(p, pos);
        _put(pos, _key(p, pos));
        emit Woken(shard, p);
        return true;
    }

    /// @notice Removes a member (active or dormant) whose weight is below `minWeight`, freeing its position. Its pass
    ///         is kept for a later `join`.
    /// @param shard The member.
    function evict(address shard) external {
        _noRoute();
        uint256 inf = info[shard];
        uint256 pos = inf & POS_MASK;
        if (pos == 0) revert NotShard();
        if (IFairRoutable(shard).routerWeight() >= minWeight) revert StillEligible();
        uint256 leaf = _leaf(pos);
        uint256 p = leaf != 0 ? leaf >> POS_BITS : inf >> POS_BITS;
        if (leaf != 0) _put(pos, 0);
        info[shard] = p << POS_BITS;
        delete shardAt[pos];
        freePos.push(pos);
        --members;
        _bumpFloor();
        emit Evicted(shard, p);
    }

    // ------------------------------------------------------------------ routing (registered hooks)
    /// @notice Starts routing a positive quote for the calling hook.
    /// @dev Only registered hooks can open a route. The operating hook supplies a fresh nonzero quote ID.
    /// @param k Hook-local quote id; the shards key the legs' commitments by (hook, k).
    /// @param q Raw USDC to fund.
    function open(uint256 k, uint256 q) external {
        if (factory.hookIdOf(msg.sender) == 0) revert NotHook();
        if (_tload(T_HOOK) != 0) revert RouteOpen();
        if (k == 0 || q == 0) revert BadQuote();
        _tstore(T_HOOK, uint256(uint160(msg.sender)));
        _tstore(T_K, k);
        _tstore(T_REM, q);
        _tstore(T_Q, q);
        _tstore(T_N, 0);
        _tstore(T_PENDING, 0);
        _tstore(T_VISITS, 0);
        _tstore(T_MAXPRE, 0);
    }

    /// @notice Returns the next eligible shard in priority order, or zero when this quote cannot use another visit.
    /// @dev Only the opening hook may advance. Each inspected leaf is hidden once for the whole route. Below-floor
    ///      positions consume only eligibility reads. A returned position consumes one visit, even if it funds zero.
    /// @return shard Factory shard to call reserveUpTo on, or the zero address.
    function next() external returns (address shard) {
        _onlyRouteHook();
        _record();
        uint256 visits = _tload(T_VISITS);
        if (_tload(T_REM) == 0 || visits == MAX_TOUCH) return address(0);

        // At most size distinct positions can be inspected over the entire route, including returned positions.
        for (uint256 n = _tload(T_N); n < size; ++n) {
            uint256 key = _min4(_rd(0));
            if (key == 0) return address(0);
            uint256 pos = key & POS_MASK;
            shard = shardAt[pos];
            uint256 w = IFairRoutable(shard).routerWeight();
            // A 32-LP Rule-X shard has weight below 2^101. Check the packing bound before writing.
            if (w > type(uint128).max) revert BadReservation();
            _hide(pos);
            _tstore(T_PASS + n, key >> POS_BITS);
            _tstore(T_N, n + 1);
            if (w < minWeight) {
                _tstore(T_ENT + n, (pos << 192) | (1 << 191) | w);
                continue;
            }
            _tstore(T_ENT + n, (pos << 192) | w);
            _tstore(T_VISITS, visits + 1);
            _tstore(T_PENDING, 1);
            return shard;
        }
        return address(0);
    }

    /// @notice Records the last leg and writes every used member back: active with its new pass if its weight is still
    ///         at least `minWeight`, else dormant (its pass, charge included, kept in `info`). Members found below
    ///         `minWeight` become dormant without a charge. Ends the route.
    /// @dev Only the opening hook may close. Updates revert with the enclosing transaction if settlement fails.
    /// @return funded Raw USDC funded over the route's legs.
    function close() external returns (uint256 funded) {
        _onlyRouteHook();
        _record();
        uint256 n = _tload(T_N);
        for (uint256 i; i < n; ++i) {
            uint256 e = _tload(T_ENT + i);
            uint256 pos = e >> 192;
            _unhide(pos);
            address s = shardAt[pos];
            uint256 p = _tload(T_PASS + i);
            uint256 w = (e >> 191) & 1 == 1 ? e & type(uint128).max : IFairRoutable(s).routerWeight();
            if (w < minWeight) {
                _put(pos, 0);
                info[s] = _key(p, pos);
                emit Dormant(s, p, w);
            } else {
                _put(pos, _key(p, pos));
            }
        }
        uint256 pre = _tload(T_MAXPRE);
        if (pre > vFloor) vFloor = pre;
        _bumpFloor();
        funded = _tload(T_Q) - _tload(T_REM);
        _tstore(T_HOOK, 0);
    }

    // ------------------------------------------------------------------ views
    /// @notice Returns the lowest stored priority member, which may be below the live weight floor.
    /// @dev Like the legacy stored tree view, this getter performs no live weight reads.
    /// @return shard Lowest stored member, or the zero address if the tree is empty.
    function peek() external view returns (address shard) {
        uint256 key = _min4(grp[0]);
        return key == 0 ? address(0) : shardAt[key & POS_MASK];
    }

    /// @notice Returns virtual time from the stored tree and floor.
    /// @dev The clock never falls below the last committed service floor.
    /// @return minimum Stored virtual time in millionths of a full-capacity charge.
    function minPass() external view returns (uint256 minimum) {
        return _minPass();
    }

    /// @notice Returns the shard's enrolled position.
    /// @dev Dormancy retains the position and eviction clears it.
    /// @param shard Shard address.
    /// @return pos One-based position, zero for a nonmember.
    function posOf(address shard) external view returns (uint256 pos) {
        return info[shard] & POS_MASK;
    }

    /// @notice Reports whether the shard has an awake leaf in the stored tree.
    /// @dev Live qualification is checked when a route reads the leaf.
    /// @param shard Shard address.
    /// @return active Whether a leaf is present.
    function isActive(address shard) external view returns (bool active) {
        uint256 pos = info[shard] & POS_MASK;
        return pos != 0 && _leaf(pos) != 0;
    }

    /// @notice Returns the pass kept for the shard.
    /// @dev Reads the current leaf when one exists, otherwise the retained value.
    /// @param shard Shard address.
    /// @return pass Pass in millionths of a full-capacity charge.
    function passOf(address shard) external view returns (uint256 pass) {
        uint256 inf = info[shard];
        uint256 pos = inf & POS_MASK;
        uint256 leaf = pos == 0 ? 0 : _leaf(pos);
        return leaf != 0 ? leaf >> POS_BITS : inf >> POS_BITS;
    }

    /// @notice Returns a position's leaf in the legacy view encoding, pass shifted left by 16 bits plus position.
    /// @dev Dormant, empty and out-of-range positions return zero.
    /// @param pos One-based member position.
    /// @return key Encoded leaf with a pass in millionths of a full-capacity charge.
    function leafKey(uint256 pos) external view returns (uint256 key) {
        if (pos == 0 || pos > size) return 0;
        key = _leaf(pos);
        return ((key >> POS_BITS) << 16) | (key & POS_MASK);
    }

    // ------------------------------------------------------------------ internals
    /// @dev Reads settlement under the opening hook and quote ID. Charge is ceil(min(rem,w) * 1e6 / w),
    ///      even if actual funding is smaller, with less than one extra pass tick against the member.
    ///      Asking for 1/3 of the member's weight costs 333,334 ticks. Actual funding reduces the remainder.
    function _record() internal {
        if (_tload(T_PENDING) == 0) return;
        uint256 i = _tload(T_N) - 1;
        uint256 e = _tload(T_ENT + i);
        uint256 w = e & type(uint128).max;
        address s = shardAt[e >> 192];
        address hook = address(uint160(_tload(T_HOOK)));
        uint256 k = _tload(T_K);
        (uint8 state, uint256 got,,,,) = IFairRoutable(s).commitmentOf(hook, k);
        uint256 rem = _tload(T_REM);
        uint256 asked = rem < w ? rem : w;
        if (got > asked || state != (got == 0 ? 0 : 1)) revert BadReservation();
        // asked <= w < 2^128 and UNIT < 2^20: no overflow; the quotient is at most UNIT. asked >= 1 since rem > 0
        // whenever a leg is pending, so the charge is >= 1.
        uint256 charge = (asked * UNIT + w - 1) / w;
        uint256 pre = _tload(T_PASS + i);
        if (pre > _tload(T_MAXPRE)) _tstore(T_MAXPRE, pre);
        uint256 p = pre + charge;
        if (p > MAX_PASS) revert PassOverflow();
        _tstore(T_PASS + i, p);
        // got <= rem: a shard funds at most the amount it was asked for.
        _tstore(T_REM, rem - got);
        _tstore(T_PENDING, 0);
        emit Leg(hook, k, s, got, w, charge);
    }

    /// @dev max(pass, V): the pass a shard joins or wakes at.
    function _atLeastV(uint256 pass) internal view returns (uint256) {
        uint256 v = _minPass();
        return pass < v ? v : pass;
    }

    /// @dev vFloor = max(vFloor, current minimum active pass). With joins and wakes at max(pass, V) this keeps the
    ///      minimum active pass non-decreasing, so every member's pass stays within one unit of V: a member's pass is
    ///      at most (the minimum when it was last charged) + 1e6, and that minimum is at most V now.
    function _bumpFloor() internal {
        uint256 key = _min4(grp[0]);
        if (key != 0 && key >> POS_BITS > vFloor) vFloor = key >> POS_BITS;
    }

    function _key(uint256 pass, uint256 pos) internal pure returns (uint256) {
        return (pass << POS_BITS) | pos;
    }

    /// @dev V: the current minimum active pass, never below vFloor (equal to vFloor while no member is active).
    function _minPass() internal view returns (uint256) {
        uint256 key = _min4(grp[0]);
        uint256 m = key >> POS_BITS;
        return key == 0 || m < vFloor ? vFloor : m;
    }

    /// @dev Persistent key of leaf `pos`.
    function _leaf(uint256 pos) internal view returns (uint256) {
        uint256 idx = pos - 1;
        return (grp[((levels - 1) << 32) | (idx >> 2)] >> (64 * (idx & 3))) & M64;
    }

    /// @dev Persistent write of leaf `pos` and of every ancestor minimum that changes.
    function _put(uint256 pos, uint256 key) internal {
        uint256 idx = pos - 1;
        uint256 g = idx >> 2;
        uint256 lane = idx & 3;
        uint256 lvl = levels - 1;
        uint256 k = key;
        while (true) {
            uint256 id = (lvl << 32) | g;
            uint256 w = grp[id];
            uint256 before = _min4(w);
            w = (w & ~(M64 << (64 * lane))) | (k << (64 * lane));
            grp[id] = w;
            k = _min4(w);
            if (k == before || lvl == 0) return;
            lane = g & 3;
            g >>= 2;
            --lvl;
        }
    }

    /// @dev Transient hide of leaf `pos` for the rest of the route: the same walk as `_put` with key 0, reading and
    ///      writing transient overrides instead of storage.
    function _hide(uint256 pos) internal {
        uint256 idx = pos - 1;
        uint256 g = idx >> 2;
        uint256 lane = idx & 3;
        uint256 lvl = levels - 1;
        uint256 k;
        while (true) {
            uint256 id = (lvl << 32) | g;
            uint256 w = _rd(id);
            uint256 before = _min4(w);
            w = w & ~(M64 << (64 * lane)) | (k << (64 * lane));
            _tstore(T_TREE + id, w | FLAG);
            k = _min4(w);
            if (k == before || lvl == 0) return;
            lane = g & 3;
            g >>= 2;
            --lvl;
        }
    }

    /// @dev Clears every transient override on leaf `pos`'s path (a superset of what `_hide` wrote).
    function _unhide(uint256 pos) internal {
        uint256 g = (pos - 1) >> 2;
        for (uint256 lvl = levels; lvl > 0; --lvl) {
            _tstore(T_TREE + (((lvl - 1) << 32) | g), 0);
            g >>= 2;
        }
    }

    /// @dev A tree slot as the open route sees it: its transient override if set, else storage.
    function _rd(uint256 id) internal view returns (uint256) {
        uint256 t = _tload(T_TREE + id);
        return t & FLAG != 0 ? t & ~FLAG : grp[id];
    }

    /// @dev Minimum non-zero 64-bit key of a slot's four lanes, 0 if all are empty.
    function _min4(uint256 w) internal pure returns (uint256 m) {
        for (uint256 lane; lane < 4; ++lane) {
            uint256 k = (w >> (64 * lane)) & M64;
            if (k != 0 && (m == 0 || k < m)) m = k;
        }
    }

    function _onlyRouteHook() internal view {
        if (_tload(T_HOOK) != uint256(uint160(msg.sender))) revert NoRoute();
    }

    function _noRoute() internal view {
        if (_tload(T_HOOK) != 0) revert RouteOpen();
    }

    function _tload(uint256 slot) internal view returns (uint256 v) {
        assembly ("memory-safe") {
            v := tload(slot)
        }
    }

    function _tstore(uint256 slot, uint256 v) internal {
        assembly ("memory-safe") {
            tstore(slot, v)
        }
    }
}

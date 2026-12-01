// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IFairRouterFactory {
    function isShard(address) external view returns (bool);
    function hookIdOf(address) external view returns (uint8);
}

interface IFairRoutable {
    function routerWeight() external view returns (uint256);
    function commitmentOf(address hook, uint256 k)
        external
        view
        returns (uint8 state, uint256 q, uint256 p0, uint256 p1, uint256 funders, uint256 deadline);
}

/// @title FairRouter
/// @notice Deterministic, permissionless placement of routed quotes over member shards: every leg of a routed quote is
///         funded by the member that has received the least routed volume per unit of its own capacity (the minimum
///         "pass"). No caller input chooses or orders shards. Release-candidate code for local testing; not audited and
///         not deployed.
/// @dev Fairness rule (minimum pass, a form of weighted fair queueing).
///      - Each member has a pass, in units of 1e6 per full capacity. When a member funds a leg of a quote whose
///        unfunded remainder was `rem`, it is charged `ceil(min(rem, w) * 1e6 / w)`, where `w` is its `routerWeight()`
///        read in the same transaction just before the leg. The charge is what the shard was asked to fund, up to its
///        weight, so a shard that delivers less than it declared is charged as if it had delivered. A charge is at
///        most 1e6 (one full capacity) and at least 1. Rounding up over-charges by less than 1e-6 of a capacity per
///        leg, against the charged shard.
///      - Legs go to members in increasing pass order (ties: lower position), skipping members already used by the
///        same quote. A member joins at V, the current minimum pass, or at its own stored pass if that is higher, so
///        neither joining, leaving nor re-joining moves a member ahead of the queue.
///      - Consequence: if every selected member delivers min(rem, w), then after every operation the pass of every
///        member that joined at V exceeds the minimum pass by at most 1e6. Hence the normalised routed volume (sum of
///        funded USDC / weight at service) of two continuously eligible members differs by at most one full capacity
///        (plus the rounding above), for every sequence of quotes, sizes, timings and submitters. Proof (induction
///        over routed quotes): let a quote's legs go to members with passes p_1 <= ... <= p_L, every other member
///        having pass >= p_L. Every leg but the last funds its whole capacity with rem > w, so it is charged exactly
///        1e6; the last is charged c <= 1e6. Afterwards the minimum is >= min(p_1 + 1e6, p_L) = p_L (as
///        p_L <= p_1 + 1e6 by the hypothesis) and the maximum over fresh members is <= max(old max, p_L + 1e6)
///        <= p_L + 1e6.
///      - What it does not prevent: selection is a function of public state, so a submitter can always predict which
///        shard its next quote reaches and choose which of its own quotes to send then. Volume shares cannot be
///        changed that way; the composition of a shard's flow can. Removing that needs randomness unknown at
///        submission, which this contract does not have.
///      Data structure: a 4-ary min tree over 2^depth positions (depth even, 2 to 16), depth / 2 levels of slots. A
///      slot holds four 64-bit keys, the minima of four sibling subtrees; a key is `pass << 16 | pos` (0 = empty), so
///      the root slot names the minimum member in one read. A persistent key change rewrites at most depth / 2 slots,
///      stopping at the first unchanged minimum. During a route, members already used are hidden by transient
///      overrides of their paths (EIP-1153), so a route never writes the tree until it closes, and a route that is
///      never closed changes nothing persistent. Nothing iterates members, LPs or hooks.
///      Trust model:
///      - Eligibility comes only from the shard: `routerWeight()` (capacity if the shard accepts every registered hook
///        and is not paused, else 0). Only factory clones may join. Weights are never stored, so stale capacity
///        cannot steer selection; a member found below `minWeight` when selected is parked (removed, pass kept).
///      - Funded amounts come only from the shard (`commitmentOf(hook, k)`), never from the hook's arguments.
///      - Only registered hooks may route, one routed quote at a time per transaction: `open(k, q)`, `next()` per
///        leg, `close()`. A hook that does not close loses the route's charges (shards it used are not charged) and
///        blocks other routes until its transaction ends; it cannot corrupt the tree.
///      - `join` and `evict` are open to anyone and refuse while a route is open.
contract FairRouter {
    uint256 internal constant UNIT = 1e6;
    uint256 internal constant POS_BITS = 16;
    uint256 internal constant POS_MASK = (1 << 16) - 1;
    uint256 internal constant M64 = (1 << 64) - 1;
    /// @dev Largest pass: key = pass << 16 | pos must fit in 64 bits. 2^48 / 1e6 is about 2.8e8 full charges.
    uint256 internal constant MAX_PASS = (1 << 48) - 1;
    uint256 internal constant FLAG = 1 << 255;
    /// @notice Most members a single routed quote may park (find below `minWeight`) before `next` gives up.
    uint256 public constant MAX_PARKS = 4;
    /// @notice Most members a single routed quote may touch (legs plus parks).
    uint256 public constant MAX_TOUCH = 24;

    // Transient slots (EIP-1153) holding the open route.
    uint256 internal constant T_HOOK = 0x46a1;
    uint256 internal constant T_K = 0x46a2;
    uint256 internal constant T_REM = 0x46a3;
    uint256 internal constant T_N = 0x46a4;
    uint256 internal constant T_PENDING = 0x46a5;
    uint256 internal constant T_PARKS = 0x46a6;
    uint256 internal constant T_Q = 0x46a7;
    uint256 internal constant T_HID = 0x46a8;
    /// @dev T_ENT + i: pos << 192 | parked << 191 | w (w < 2^128). T_PASS + i: the member's pass after its charge.
    uint256 internal constant T_ENT = 0x46b0;
    uint256 internal constant T_PASS = 0x4700;
    /// @dev T_TREE + slot id: transient override of a tree slot (value | FLAG).
    uint256 internal constant T_TREE = 0x5243325452454500000000000000;

    IFairRouterFactory public immutable factory;
    /// @notice log2 of the number of positions (even, 2 to 16).
    uint256 public immutable depth;
    /// @notice Number of positions, 2^depth.
    uint256 public immutable size;
    /// @notice Smallest weight (raw USDC of capacity) a member may have to join or to be routed to.
    uint256 public immutable minWeight;
    /// @dev depth / 2: number of slot levels; level 0 is the root slot, level `levels - 1` holds the leaves.
    uint256 internal immutable levels;

    /// @dev Tree slots by id = level << 32 | index.
    mapping(uint256 => uint256) internal grp;
    mapping(uint256 => address) public shardAt;
    mapping(address => uint256) public posOf;
    /// @dev Pass of a shard that is not a member (kept from its last membership).
    mapping(address => uint256) internal storedPass;
    uint256 public members;
    uint256 internal hiPos;
    uint256[] internal freePos;
    /// @notice V for a join while there is no member: the pass of the last member removed from an otherwise empty tree.
    uint256 public vFloor;

    event Joined(address indexed shard, uint256 pos, uint256 pass);
    event Evicted(address indexed shard, uint256 pass);
    event Parked(address indexed shard, uint256 pass, uint256 weight);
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

    /// @param factory_ Shard factory (`isShard`, `hookIdOf`).
    /// @param depth_ log2 of the number of member positions: even, 2 to 16.
    /// @param minWeight_ Smallest capacity a member may have, raw USDC.
    constructor(IFairRouterFactory factory_, uint256 depth_, uint256 minWeight_) {
        require(depth_ >= 2 && depth_ <= 16 && depth_ % 2 == 0);
        factory = factory_;
        depth = depth_;
        size = 1 << depth_;
        levels = depth_ / 2;
        minWeight = minWeight_;
    }

    // ------------------------------------------------------------------ membership (anyone)
    /// @notice Adds a factory shard whose weight is at least `minWeight`.
    /// @dev Its pass becomes max(its stored pass, V), V = the current minimum member pass (or `vFloor` if there is no
    ///      member), so joining never places a shard ahead of a member that has received less per capacity. Reuses
    ///      a freed position first. Reverts while a route is open.
    /// @param shard The shard.
    /// @return pos Its position.
    function join(address shard) external returns (uint256 pos) {
        _noRoute();
        if (!factory.isShard(shard)) revert NotShard();
        if (posOf[shard] != 0) revert AlreadyMember();
        if (IFairRoutable(shard).routerWeight() < minWeight) revert BelowMinWeight();
        uint256 f = freePos.length;
        if (f > 0) {
            pos = freePos[f - 1];
            freePos.pop();
        } else {
            pos = ++hiPos;
            if (pos > size) revert RouterFull();
        }
        uint256 v = _minPass();
        uint256 p = storedPass[shard];
        if (p < v) p = v;
        posOf[shard] = pos;
        shardAt[pos] = shard;
        ++members;
        _put(pos, _key(p, pos));
        emit Joined(shard, pos, p);
    }

    /// @notice Removes a member whose weight is below `minWeight`. Its pass is kept for a later `join`.
    /// @param shard The member.
    function evict(address shard) external {
        _noRoute();
        uint256 pos = posOf[shard];
        if (pos == 0) revert NotShard();
        if (IFairRoutable(shard).routerWeight() >= minWeight) revert StillEligible();
        uint256 p = _leaf(pos) >> POS_BITS;
        _put(pos, 0);
        _remove(shard, pos, p);
        emit Evicted(shard, p);
    }

    // ------------------------------------------------------------------ routing (registered hooks)
    /// @notice Starts routing quote `k` of `q` raw USDC for the calling hook.
    /// @dev Registered hooks only; one open route per transaction at a time.
    /// @param k Hook-local quote id; the shards key the legs' commitments by (hook, k).
    /// @param q Raw USDC to fund.
    function open(uint256 k, uint256 q) external {
        if (factory.hookIdOf(msg.sender) == 0) revert NotHook();
        if (_tload(T_HOOK) != 0) revert RouteOpen();
        _tstore(T_HOOK, uint256(uint160(msg.sender)));
        _tstore(T_K, k);
        _tstore(T_REM, q);
        _tstore(T_Q, q);
        _tstore(T_N, 0);
        _tstore(T_HID, 0);
        _tstore(T_PENDING, 0);
        _tstore(T_PARKS, 0);
    }

    /// @notice Records the previous leg and returns the next shard to fund the remainder, or address(0) if nothing
    ///         remains, no member is left, or the park limit is reached.
    /// @dev Members already used by this route are hidden first (transient overrides of their tree paths), so a quote
    ///      never uses a shard twice. A selected member whose current weight is below `minWeight` is parked: hidden
    ///      now and removed when the route closes (pass kept); the next minimum is taken; at most `MAX_PARKS` per route.
    /// @return shard The shard the hook must now call `reserveUpTo(k, remaining, deadline)` on, or address(0).
    function next() external returns (address shard) {
        _onlyRouteHook();
        _record();
        if (_tload(T_REM) == 0) return address(0);
        uint256 n = _tload(T_N);
        while (true) {
            for (uint256 i = _tload(T_HID); i < n; ++i) {
                _hide(_tload(T_ENT + i) >> 192);
            }
            _tstore(T_HID, n);
            uint256 key = _min4(_rd(0));
            if (key == 0 || n >= MAX_TOUCH) return address(0);
            uint256 pos = key & POS_MASK;
            shard = shardAt[pos];
            uint256 w = IFairRoutable(shard).routerWeight();
            if (w < minWeight) {
                _tstore(T_ENT + n, (pos << 192) | (1 << 191) | w);
                _tstore(T_N, ++n);
                uint256 parks = _tload(T_PARKS) + 1;
                _tstore(T_PARKS, parks);
                if (parks > MAX_PARKS) return address(0);
                continue;
            }
            _tstore(T_ENT + n, (pos << 192) | w);
            _tstore(T_PASS + n, key >> POS_BITS);
            _tstore(T_N, ++n);
            _tstore(T_PENDING, 1);
            return shard;
        }
    }

    /// @notice Records the last leg, writes every used member's new pass into the tree and removes parked members.
    ///         Ends the route.
    /// @return funded Raw USDC funded over the route's legs.
    function close() external returns (uint256 funded) {
        _onlyRouteHook();
        _record();
        uint256 n = _tload(T_N);
        uint256 hid = _tload(T_HID);
        for (uint256 i; i < n; ++i) {
            uint256 e = _tload(T_ENT + i);
            uint256 pos = e >> 192;
            if (i < hid) _unhide(pos);
            if ((e >> 191) & 1 == 1) {
                address s = shardAt[pos];
                uint256 p = _leaf(pos) >> POS_BITS;
                _put(pos, 0);
                _remove(s, pos, p);
                emit Parked(s, p, e & type(uint128).max);
            } else {
                _put(pos, _key(_tload(T_PASS + i), pos));
            }
        }
        funded = _tload(T_Q) - _tload(T_REM);
        _tstore(T_HOOK, 0);
        _tstore(T_N, 0);
        _tstore(T_HID, 0);
    }

    // ------------------------------------------------------------------ views
    /// @notice The member the next routed leg would go to now (anyone can compute it; selection is public).
    function peek() external view returns (address) {
        uint256 key = _min4(grp[0]);
        return key == 0 ? address(0) : shardAt[key & POS_MASK];
    }

    /// @notice Current minimum member pass, or `vFloor` if there is no member.
    function minPass() external view returns (uint256) {
        return _minPass();
    }

    /// @notice A shard's pass: its tree key's pass while a member, else its stored pass (1e6 per full capacity).
    function passOf(address shard) external view returns (uint256) {
        uint256 pos = posOf[shard];
        return pos == 0 ? storedPass[shard] : _leaf(pos) >> POS_BITS;
    }

    /// @notice Persistent tree key of a position (0 if empty): pass << 16 | pos.
    function leafKey(uint256 pos) external view returns (uint256) {
        return _leaf(pos);
    }

    // ------------------------------------------------------------------ internals
    /// @dev Charges the pending leg (if any): reads the funded amount from the shard itself, adds
    ///      ceil(min(rem, w) * 1e6 / w) to the member's route pass and lowers the remainder by the funded amount.
    function _record() internal {
        if (_tload(T_PENDING) == 0) return;
        uint256 i = _tload(T_N) - 1;
        uint256 e = _tload(T_ENT + i);
        uint256 w = e & type(uint128).max;
        address s = shardAt[e >> 192];
        address hook = address(uint160(_tload(T_HOOK)));
        uint256 k = _tload(T_K);
        (, uint256 got,,,,) = IFairRoutable(s).commitmentOf(hook, k);
        uint256 rem = _tload(T_REM);
        uint256 asked = rem < w ? rem : w;
        // asked <= w < 2^128 and UNIT < 2^20: no overflow; the quotient is at most UNIT. asked >= 1 since rem > 0
        // whenever a leg is pending, so the charge is >= 1.
        uint256 charge = (asked * UNIT + w - 1) / w;
        uint256 p = _tload(T_PASS + i) + charge;
        if (p > MAX_PASS) revert PassOverflow();
        _tstore(T_PASS + i, p);
        // got <= rem: a shard funds at most the amount it was asked for.
        _tstore(T_REM, rem - got);
        _tstore(T_PENDING, 0);
        emit Leg(hook, k, s, got, w, charge);
    }

    /// @dev Frees a member's position and keeps its pass; an emptied tree remembers it as V.
    function _remove(address shard, uint256 pos, uint256 pass) internal {
        delete posOf[shard];
        delete shardAt[pos];
        freePos.push(pos);
        storedPass[shard] = pass;
        if (--members == 0 && pass > vFloor) vFloor = pass;
    }

    function _key(uint256 pass, uint256 pos) internal pure returns (uint256) {
        return (pass << POS_BITS) | pos;
    }

    function _minPass() internal view returns (uint256) {
        uint256 key = _min4(grp[0]);
        return key == 0 ? vFloor : key >> POS_BITS;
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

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
///      - Legs go to active members in increasing pass order (ties: lower position), skipping members already used by
///        the same quote. A member is active while its weight is at least `minWeight`; below it, it is dormant: it
///        keeps its position and pass but is outside the selection tree. A member becomes dormant when a route finds
///        it below `minWeight` (no charge) or leaves it there after funding (the charge stands), or by `evict`.
///        Anyone can `poke` a dormant member back once its weight has recovered; the RC2 hook pokes every shard it
///        recycles. A member joins or wakes at V, or at its own pass if that is higher. V is the minimum active pass,
///        never below `vFloor`: the running maximum of the pre-charge pass of every funded leg and of the minimum
///        active pass (the virtual time of start-time fair queueing). V never decreases, even while no member is
///        active, so neither joining, sleeping nor waking moves a member ahead of the queue.
///      - Consequence: if every selected member delivers min(rem, w), then after every operation the pass of every
///        active member exceeds the minimum active pass by at most 1e6. Hence the normalised routed volume (sum of
///        funded USDC / weight at service) of two continuously eligible members differs by at most one full capacity
///        (plus the rounding above), for every sequence of quotes, sizes, timings and submitters. Proof (induction
///        over routed quotes): let a quote's legs go to members with passes p_1 <= ... <= p_L, every other member
///        having pass >= p_L. Every leg but the last funds its whole capacity with rem > w, so it is charged exactly
///        1e6; the last is charged c <= 1e6. Afterwards vFloor >= p_L; every active member that was not used has pass
///        >= p_L (members found below the minimum leave the active set), and every used member's pass is <= p_L +
///        1e6. A member that joins or wakes gets max(its pass, V), and its own pass is <= (the vFloor at its last
///        charge) + 1e6. So every active pass lies in [vFloor, vFloor + 1e6] after every operation.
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
///        cannot steer selection: a member found below `minWeight` when selected becomes dormant, without a charge.
///      - Funded amounts come only from the shard (`commitmentOf(hook, k)`), never from the hook's arguments.
///      - Only registered hooks may route, one routed quote at a time per transaction: `open(k, q)`, `next()` per
///        leg, `close()`. A hook that does not close loses the route's charges (shards it used are not charged) and
///        blocks other routes until its transaction ends; it cannot corrupt the tree.
///      - `join`, `poke` and `evict` are open to anyone and refuse (or, for `poke`, do nothing) while a route is open.
///        `evict` removes a member below `minWeight` entirely (its position is freed, its pass kept), so positions
///        cannot be held by empty shards.
contract FairRouter {
    uint256 internal constant UNIT = 1e6;
    uint256 internal constant POS_BITS = 16;
    uint256 internal constant POS_MASK = (1 << 16) - 1;
    uint256 internal constant M64 = (1 << 64) - 1;
    /// @dev Largest pass: key = pass << 16 | pos must fit in 64 bits. 2^48 / 1e6 is about 2.8e8 full charges.
    uint256 internal constant MAX_PASS = (1 << 48) - 1;
    uint256 internal constant FLAG = 1 << 255;
    /// @notice Most members a single routed quote may find below `minWeight` (and make dormant) before `next` gives up.
    uint256 public constant MAX_PARKS = 8;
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
    /// @dev Largest pass, before its charge, of a member that funded a leg of the open route.
    uint256 internal constant T_MAXPRE = 0x46a9;
    /// @dev T_ENT + i: pos << 192 | found-below-minimum << 191 | w (w < 2^128). T_PASS + i: the member's pass after
    ///      its charge.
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
    /// @dev pass << 16 | pos per shard: pos 0 = not a member. The pass is authoritative here for dormant members and
    ///      non-members; for an active member its leaf key holds the same pass (written together).
    mapping(address => uint256) internal info;
    uint256 public members;
    uint256 internal hiPos;
    uint256[] internal freePos;
    /// @notice Virtual time: the running maximum of (a) the pass, before its charge, of every member that funded a leg
    ///         (legs are taken in increasing pass order, so this is the "start tag" of weighted fair queueing) and
    ///         (b) the minimum active pass after every `close` and `evict`. V never decreases, including while no
    ///         member is active, so a member that wakes or joins never lands below a pass at which flow was served.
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
        _tstore(T_MAXPRE, 0);
    }

    /// @notice Records the previous leg and returns the next shard to fund the remainder, or address(0) if nothing
    ///         remains, no active member is left, or the limit on members found below `minWeight` is reached.
    /// @dev Members already used by this route are hidden first (transient overrides of their tree paths), so a quote
    ///      never uses a shard twice. A selected member whose current weight is below `minWeight` is hidden without a
    ///      charge and becomes dormant when the route closes; the next minimum is taken; at most `MAX_PARKS` per route.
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
            _tstore(T_PASS + n, key >> POS_BITS);
            if (w < minWeight) {
                _tstore(T_ENT + n, (pos << 192) | (1 << 191) | w);
                _tstore(T_N, ++n);
                uint256 parks = _tload(T_PARKS) + 1;
                _tstore(T_PARKS, parks);
                if (parks > MAX_PARKS) return address(0);
                continue;
            }
            _tstore(T_ENT + n, (pos << 192) | w);
            _tstore(T_N, ++n);
            _tstore(T_PENDING, 1);
            return shard;
        }
    }

    /// @notice Records the last leg and writes every used member back: active with its new pass if its weight is still
    ///         at least `minWeight`, else dormant (its pass, charge included, kept in `info`). Members found below
    ///         `minWeight` become dormant without a charge. Ends the route.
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
        _tstore(T_N, 0);
        _tstore(T_HID, 0);
    }

    // ------------------------------------------------------------------ views
    /// @notice The member the next routed leg would go to now (anyone can compute it; selection is public).
    function peek() external view returns (address) {
        uint256 key = _min4(grp[0]);
        return key == 0 ? address(0) : shardAt[key & POS_MASK];
    }

    /// @notice V: the current minimum active pass, never below `vFloor`.
    function minPass() external view returns (uint256) {
        return _minPass();
    }

    /// @notice A shard's position (0 if not a member).
    function posOf(address shard) external view returns (uint256) {
        return info[shard] & POS_MASK;
    }

    /// @notice Whether a member is active (in the selection tree); false for dormant members and non-members.
    function isActive(address shard) external view returns (bool) {
        uint256 pos = info[shard] & POS_MASK;
        return pos != 0 && _leaf(pos) != 0;
    }

    /// @notice A shard's pass (1e6 per full capacity): its tree key's pass while active, else the pass it keeps.
    function passOf(address shard) external view returns (uint256) {
        uint256 inf = info[shard];
        uint256 pos = inf & POS_MASK;
        uint256 leaf = pos == 0 ? 0 : _leaf(pos);
        return leaf != 0 ? leaf >> POS_BITS : inf >> POS_BITS;
    }

    /// @notice Persistent tree key of a position (0 if empty or dormant): pass << 16 | pos.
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

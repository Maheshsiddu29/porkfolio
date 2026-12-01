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
///      - Each member has a pass, in units of 1e18 per full capacity. When a member funds a leg of a quote whose
///        unfunded remainder was `rem`, it is charged `ceil(min(rem, w) * 1e18 / w)`, where `w` is its
///        `routerWeight()` read in the same transaction just before the leg. The charge is what the shard was asked
///        to fund, up to its weight, so a shard that delivers less than it declared is charged as if it had delivered.
///        A charge is at most 1e18 (one full capacity) and at least 1 unit.
///      - Legs go to members in increasing pass order (ties: lower position), skipping members already used by the
///        same quote. A member joins at V, the current minimum pass, or at its own stored pass if that is higher, so
///        neither joining, leaving nor re-joining moves a member ahead of the queue.
///      - Consequence: if every selected member delivers min(rem, w), then after every operation the pass of every
///        member that joined at V exceeds the minimum pass by at most 1e18. Hence the normalised routed volume
///        (sum of funded USDC / weight at service) of two continuously eligible members differs by at most one full
///        capacity, for every sequence of quotes, sizes, timings and submitters. Proof (induction over routed quotes):
///        let the quote's legs go to members with passes p_1 <= ... <= p_L, every other member having pass >= p_L.
///        Every leg but the last funds its whole capacity with rem > w, so it is charged exactly 1e18; the last is
///        charged c <= 1e18. Afterwards the minimum is >= min(p_1 + 1e18, p_L) = p_L (as p_L <= p_1 + 1e18 by
///        the hypothesis) and the maximum over fresh members is <= max(old max, p_L + 1e18) <= p_L + 1e18.
///      - What it does not prevent: selection is a function of public state, so a submitter can always predict which
///        shard its next quote reaches and choose which of its own quotes to send then. Volume shares cannot be
///        changed that way; the composition of a shard's flow can. Removing that needs randomness unknown at
///        submission, which this contract does not have.
///      Data structure: a min-segment tree over 2^depth positions. Node p's two children are packed in one slot
///      (`pair[p]`, low 128 bits = child 2p, high = child 2p + 1); a key is `pass << 24 | pos` (0 = empty), so the
///      root's key names the minimum member in one read. A key change rewrites at most depth slots and stops as soon
///      as a node's minimum is unchanged. Nothing iterates members, LPs or hooks.
///      Trust model:
///      - Eligibility comes only from the shard: `routerWeight()` (capacity if the shard accepts every registered hook
///        and is not paused, else 0). Only factory clones may join. Weights are never stored, so stale capacity
///        cannot steer selection; a member found below `minWeight` when selected is parked (removed, pass kept).
///      - Funded amounts come only from the shard (`commitmentOf(hook, k)`), never from the hook's arguments.
///      - Only registered hooks may route, one routed quote at a time per transaction (`open(k, q)`, then `next()` per
///        leg, then `close()`). The
///        registered hook's code is trusted to call these in order: a hook that never called `close` would leave the
///        legs it touched outside the tree until anyone calls `restore`.
///      - `join`, `evict` and `restore` are open to anyone and refuse while a route is open.
contract FairRouter {
    uint256 internal constant UNIT = 1e18;
    uint256 internal constant POS_BITS = 24;
    uint256 internal constant POS_MASK = (1 << 24) - 1;
    uint256 internal constant LO = (1 << 128) - 1;
    /// @dev Largest pass: key = pass << 24 | pos must fit in 128 bits. 2^104 / 1e18 is about 2e13 full charges.
    uint256 internal constant MAX_PASS = (1 << 104) - 1;
    /// @notice Most members a single routed quote may park (find below `minWeight`) before `next` gives up.
    uint256 public constant MAX_PARKS = 4;
    /// @notice Most members a single routed quote may touch (legs plus parks).
    uint256 public constant MAX_TOUCH = 24;

    // Transient slots (EIP-1153). They hold the open route for the duration of one routed quote.
    uint256 internal constant T_HOOK = 0x46a1;
    uint256 internal constant T_K = 0x46a2;
    uint256 internal constant T_REM = 0x46a3;
    uint256 internal constant T_N = 0x46a4;
    uint256 internal constant T_PENDING = 0x46a5;
    uint256 internal constant T_PARKS = 0x46a6;
    uint256 internal constant T_Q = 0x46a7;
    uint256 internal constant T_ENT = 0x46b0; // T_ENT + i: pos << 160 | parked << 159 | w (w < 2^128)

    IFairRouterFactory public immutable factory;
    /// @notice log2 of the number of positions (1 to 16).
    uint256 public immutable depth;
    /// @notice Number of positions, 2^depth.
    uint256 public immutable size;
    /// @notice Smallest weight (raw USDC of capacity) a member may have to join or to be routed to.
    uint256 public immutable minWeight;

    /// @dev Children of node p (1-based heap layout; leaves are nodes size .. 2 size - 1).
    mapping(uint256 => uint256) internal pair;
    mapping(uint256 => address) public shardAt;
    mapping(address => uint256) public posOf;
    /// @notice A shard's pass (1e18 per full capacity of routed volume). Kept when the shard leaves.
    mapping(address => uint256) public passOf;
    uint256 public members;
    uint256 internal hiPos;
    uint256[] internal freePos;
    /// @notice Minimum member pass when the last route closed or a member last joined; the join pass V while the tree
    ///         is empty.
    uint256 public vFloor;

    event Joined(address indexed shard, uint256 pos, uint256 pass);
    event Evicted(address indexed shard, uint256 pass);
    event Parked(address indexed shard, uint256 pass, uint256 weight);
    event Restored(address indexed shard);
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
    error NotExcluded();

    /// @param factory_ Shard factory (`isShard`, `hookIdOf`).
    /// @param depth_ log2 of the number of member positions, 1 to 16.
    /// @param minWeight_ Smallest capacity a member may have, raw USDC.
    constructor(IFairRouterFactory factory_, uint256 depth_, uint256 minWeight_) {
        require(depth_ >= 1 && depth_ <= 16);
        factory = factory_;
        depth = depth_;
        size = 1 << depth_;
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
        if (v > vFloor) vFloor = v;
        uint256 p = passOf[shard];
        if (p < vFloor) p = vFloor;
        passOf[shard] = p;
        posOf[shard] = pos;
        shardAt[pos] = shard;
        ++members;
        _setLeaf(pos, _key(p, pos));
        emit Joined(shard, pos, p);
    }

    /// @notice Removes a member whose weight is below `minWeight`. Its pass is kept for a later `join`.
    /// @param shard The member.
    function evict(address shard) external {
        _noRoute();
        uint256 pos = posOf[shard];
        if (pos == 0) revert NotShard();
        if (IFairRoutable(shard).routerWeight() >= minWeight) revert StillEligible();
        _setLeaf(pos, 0);
        _remove(shard, pos);
        emit Evicted(shard, passOf[shard]);
    }

    /// @notice Puts back a member whose leaf is empty outside a route (only possible if a registered hook opened a
    ///         route and did not close it). Anyone may call.
    /// @param shard The member.
    function restore(address shard) external {
        _noRoute();
        uint256 pos = posOf[shard];
        if (pos == 0) revert NotShard();
        if (_leaf(pos) != 0) revert NotExcluded();
        _setLeaf(pos, _key(passOf[shard], pos));
        emit Restored(shard);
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
        _tstore(T_PENDING, 0);
        _tstore(T_PARKS, 0);
    }

    /// @notice Records the previous leg and returns the next shard to fund the remainder, or address(0) if no member
    ///         is left (or the park limit is reached).
    /// @dev The selected member's leaf is emptied for the rest of the route, so a quote never uses a shard twice.
    ///      A selected member whose current weight is below `minWeight` is parked: it stays out of the tree when the
    ///      route closes (pass kept), and the next minimum is taken; at most `MAX_PARKS` per route.
    /// @return shard The shard the hook must now call `reserveUpTo(k, remaining, deadline)` on, or address(0).
    function next() external returns (address shard) {
        _onlyRouteHook();
        _record();
        if (_tload(T_REM) == 0) return address(0);
        uint256 n = _tload(T_N);
        while (true) {
            uint256 key = _rootKey();
            if (key == 0 || n >= MAX_TOUCH) return address(0);
            uint256 pos = key & POS_MASK;
            shard = shardAt[pos];
            _setLeaf(pos, 0);
            uint256 w = IFairRoutable(shard).routerWeight();
            if (w < minWeight) {
                _tstore(T_ENT + n, (pos << 160) | (1 << 159) | w);
                _tstore(T_N, ++n);
                uint256 parks = _tload(T_PARKS) + 1;
                _tstore(T_PARKS, parks);
                if (parks > MAX_PARKS) return address(0);
                continue;
            }
            _tstore(T_ENT + n, (pos << 160) | w);
            _tstore(T_N, ++n);
            _tstore(T_PENDING, 1);
            return shard;
        }
    }

    /// @notice Records the last leg and puts every used member back in the tree with its new pass; parked members are
    ///         removed. Ends the route.
    /// @return funded Raw USDC funded over the legs recorded by this route.
    function close() external returns (uint256 funded) {
        _onlyRouteHook();
        _record();
        uint256 n = _tload(T_N);
        for (uint256 i; i < n; ++i) {
            uint256 e = _tload(T_ENT + i);
            uint256 pos = e >> 160;
            address s = shardAt[pos];
            if ((e >> 159) & 1 == 1) {
                _remove(s, pos);
                emit Parked(s, passOf[s], e & LO);
            } else {
                _setLeaf(pos, _key(passOf[s], pos));
            }
        }
        uint256 v = _minPass();
        if (v > vFloor) vFloor = v;
        funded = _tload(T_Q) - _tload(T_REM);
        _tstore(T_HOOK, 0);
        _tstore(T_N, 0);
    }

    // ------------------------------------------------------------------ views
    /// @notice The member the next routed leg would go to now (anyone can compute it; selection is public).
    function peek() external view returns (address) {
        uint256 key = _rootKey();
        return key == 0 ? address(0) : shardAt[key & POS_MASK];
    }

    /// @notice Current minimum member pass, or `vFloor` if there is no member in the tree.
    function minPass() external view returns (uint256) {
        return _minPass();
    }

    /// @notice Tree key of a position (0 if empty).
    function leafKey(uint256 pos) external view returns (uint256) {
        return _leaf(pos);
    }

    // ------------------------------------------------------------------ internals
    /// @dev Charges the pending leg (if any): reads the funded amount from the shard itself, charges
    ///      ceil(min(rem, w) * 1e18 / w) to its pass and lowers the remainder by the funded amount.
    function _record() internal {
        if (_tload(T_PENDING) == 0) return;
        uint256 i = _tload(T_N) - 1;
        uint256 e = _tload(T_ENT + i);
        uint256 w = e & LO;
        address s = shardAt[e >> 160];
        address hook = address(uint160(_tload(T_HOOK)));
        uint256 k = _tload(T_K);
        (, uint256 got,,,,) = IFairRoutable(s).commitmentOf(hook, k);
        uint256 rem = _tload(T_REM);
        uint256 asked = rem < w ? rem : w;
        // asked <= w < 2^128 and UNIT < 2^60, so asked * UNIT cannot overflow; the quotient is at most UNIT.
        uint256 charge = (asked * UNIT + w - 1) / w;
        if (charge == 0) charge = 1;
        uint256 p = passOf[s] + charge;
        if (p > MAX_PASS) revert PassOverflow();
        passOf[s] = p;
        // got <= rem: the shard funds at most the amount the hook asked for.
        _tstore(T_REM, rem - got);
        _tstore(T_PENDING, 0);
        emit Leg(hook, k, s, got, w, charge);
    }

    function _remove(address shard, uint256 pos) internal {
        delete posOf[shard];
        delete shardAt[pos];
        freePos.push(pos);
        --members;
    }

    function _key(uint256 pass, uint256 pos) internal pure returns (uint256) {
        return (pass << POS_BITS) | pos;
    }

    function _rootKey() internal view returns (uint256) {
        uint256 w = pair[1];
        return _min(w & LO, w >> 128);
    }

    function _minPass() internal view returns (uint256) {
        uint256 key = _rootKey();
        return key == 0 ? vFloor : key >> POS_BITS;
    }

    function _leaf(uint256 pos) internal view returns (uint256) {
        uint256 j = size + pos - 1;
        uint256 w = pair[j >> 1];
        return j & 1 == 0 ? w & LO : w >> 128;
    }

    /// @dev Writes the key of leaf `pos` and the minimum of every ancestor, stopping at the first ancestor whose
    ///      minimum did not change (everything above it is then unchanged too).
    function _setLeaf(uint256 pos, uint256 key) internal {
        uint256 j = size + pos - 1;
        uint256 k = key;
        while (j > 1) {
            uint256 p = j >> 1;
            uint256 w = pair[p];
            uint256 before = _min(w & LO, w >> 128);
            w = j & 1 == 0 ? (w & ~LO) | k : (w & LO) | (k << 128);
            pair[p] = w;
            k = _min(w & LO, w >> 128);
            if (k == before) return;
            j = p;
        }
    }

    /// @dev Minimum of two keys, 0 meaning empty.
    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        if (a == 0) return b;
        if (b == 0) return a;
        return a < b ? a : b;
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

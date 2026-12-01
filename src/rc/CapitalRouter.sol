// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IRouterFactory {
    function isShard(address) external view returns (bool);
    function hookIdOf(address) external view returns (uint8);
}

interface IRoutable {
    function routerWeight() external view returns (uint256);
}

/// @title CapitalRouter
/// @notice Capacity-weighted sortition over member shards: a registered hook draws a shard with probability
///         proportional to the shard's last-synced router weight. Release-candidate code for local testing; not audited
///         and not deployed.
/// @dev Data structure: a Fenwick (binary indexed) tree over 2^depth member positions, so a draw reads at most depth
///      nodes and a weight change writes at most depth + 1 nodes. Nothing iterates members, LPs or hooks.
///      Trust model:
///      - Weights come only from the shard (`routerWeight`: its O(1) exact capacity sum if it accepts every hook and is
///        not paused, else 0). `sync` is permissionless and cannot set any other value.
///      - Only factory clones can join, and only with weight >= minWeight. Anyone may evict a member whose current
///        weight is below minWeight, so positions cannot be held by empty shards.
///      - Only registered hooks may draw, so the draw sequence cannot be advanced without a hook call.
///      - The draw is r = keccak(prevrandao, nonce) mod total. It is reproducible and verifiable, but it is not secret:
///        anyone can compute the next draw before submitting a transaction. This contract does not prevent a submitter
///        from choosing when to submit.
///      Staleness: weights are as of each member's last sync. A shard whose capacity fell is over-weighted until it is
///      drawn (the hook re-syncs every shard it touches) or someone syncs it; one whose capacity rose is under-weighted
///      until its LPs or anyone sync it.
contract CapitalRouter {
    IRouterFactory public immutable factory;
    /// @notice log2 of the number of positions.
    uint256 public immutable depth;
    /// @notice Number of positions, 2^depth.
    uint256 public immutable size;
    /// @notice Smallest weight that may join or stay (raw USDC of capacity).
    uint256 public immutable minWeight;

    /// @dev Fenwick nodes, 1-based: tree[i] = sum of weights at positions (i - lowbit(i), i].
    mapping(uint256 => uint256) internal tree;
    mapping(uint256 => uint256) public weightAt;
    mapping(uint256 => address) public shardAt;
    mapping(address => uint256) public posOf;
    uint256 public total;
    uint256 public members;
    uint256 internal hiPos;
    uint256[] internal freePos;
    uint256 public drawNonce;

    event Joined(address indexed shard, uint256 pos, uint256 weight);
    event Synced(address indexed shard, uint256 weight);
    event Evicted(address indexed shard);
    event Drawn(address indexed hook, uint256 indexed nonce, uint256 r, address shard);

    error NotShard();
    error AlreadyMember();
    error BelowMinWeight();
    error RouterFull();
    error StillEligible();
    error NotHook();

    /// @param depth_ log2 of the number of member positions (1 to 24).
    /// @param minWeight_ Smallest capacity (raw USDC) a member may have.
    constructor(IRouterFactory factory_, uint256 depth_, uint256 minWeight_) {
        require(depth_ >= 1 && depth_ <= 24);
        factory = factory_;
        depth = depth_;
        size = 1 << depth_;
        minWeight = minWeight_;
    }

    /// @notice Adds a shard. Anyone may call.
    /// @dev Requires a factory shard, not yet a member, with routerWeight >= minWeight. Reuses an evicted position
    ///      first. O(depth) writes.
    function join(address shard) external returns (uint256 pos) {
        if (!factory.isShard(shard)) revert NotShard();
        if (posOf[shard] != 0) revert AlreadyMember();
        uint256 w = IRoutable(shard).routerWeight();
        if (w < minWeight) revert BelowMinWeight();
        uint256 f = freePos.length;
        if (f > 0) {
            pos = freePos[f - 1];
            freePos.pop();
        } else {
            pos = ++hiPos;
            if (pos > size) revert RouterFull();
        }
        posOf[shard] = pos;
        shardAt[pos] = shard;
        ++members;
        _set(pos, w);
        emit Joined(shard, pos, w);
    }

    /// @notice Sets a member's weight to its current `routerWeight`. Anyone may call; a non-member is a no-op.
    /// @return w The weight now used (raw USDC of capacity).
    function sync(address shard) external returns (uint256 w) {
        uint256 pos = posOf[shard];
        if (pos == 0) return 0;
        w = IRoutable(shard).routerWeight();
        if (_set(pos, w)) emit Synced(shard, w);
    }

    /// @notice Removes a member whose current weight is below minWeight. Anyone may call.
    function evict(address shard) external {
        uint256 pos = posOf[shard];
        if (pos == 0) revert NotShard();
        if (IRoutable(shard).routerWeight() >= minWeight) revert StillEligible();
        _set(pos, 0);
        delete posOf[shard];
        delete shardAt[pos];
        freePos.push(pos);
        --members;
        emit Evicted(shard);
    }

    /// @notice Draws a member with probability weight / total, or address(0) if total is 0. Registered hooks only.
    /// @dev r = keccak256(prevrandao, nonce) mod total; the member is the one whose cumulative-weight interval
    ///      contains r. O(depth) reads. The modulo bias is below total / 2^256.
    function draw() external returns (address shard) {
        if (factory.hookIdOf(msg.sender) == 0) revert NotHook();
        uint256 T = total;
        if (T == 0) return address(0);
        uint256 n = drawNonce++;
        uint256 r = uint256(keccak256(abi.encode(block.prevrandao, n))) % T;
        shard = shardAt[_find(r)];
        emit Drawn(msg.sender, n, r, shard);
    }

    /// @notice The shard the next draw would return in this block (anyone can compute it; see the contract notes).
    function peek() external view returns (address) {
        uint256 T = total;
        if (T == 0) return address(0);
        uint256 r = uint256(keccak256(abi.encode(block.prevrandao, drawNonce))) % T;
        return shardAt[_find(r)];
    }

    /// @dev Writes the weight of `pos`; returns whether it changed. Adds or subtracts the change along the Fenwick
    ///      update path pos, pos + lowbit(pos), ... <= size.
    function _set(uint256 pos, uint256 w) internal returns (bool) {
        uint256 old = weightAt[pos];
        if (w == old) return false;
        weightAt[pos] = w;
        uint256 n = size;
        if (w > old) {
            uint256 d = w - old;
            total += d;
            for (uint256 i = pos; i <= n; i += i & (~i + 1)) {
                tree[i] += d;
            }
        } else {
            uint256 d = old - w;
            total -= d;
            for (uint256 i = pos; i <= n; i += i & (~i + 1)) {
                tree[i] -= d;
            }
        }
        return true;
    }

    /// @dev Smallest position whose prefix sum exceeds r (r < total), by binary descent: at each level step = 2^j,
    ///      move right past a node whose subtree sum is <= the remaining r. tree[size] = total > r is never passed, so
    ///      the descent starts at size / 2.
    function _find(uint256 r) internal view returns (uint256 pos) {
        for (uint256 step = size >> 1; step > 0; step >>= 1) {
            uint256 v = tree[pos + step];
            if (v <= r) {
                pos += step;
                r -= v;
            }
        }
        return pos + 1;
    }
}

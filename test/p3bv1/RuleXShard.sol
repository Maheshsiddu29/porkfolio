// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {RuleXLedger} from "./RuleXLedger.sol";

interface IShardFactory {
    function hookIdOf(address hook) external view returns (uint8);
}

/// @title RuleXShard
/// @notice One bounded, independently backed exact Rule-X vault. Its LPs fund quotes of registered Uniswap v4 hooks
///         that the shard accepts. Test-only research prototype; deployed as EIP-1167 clones by `ShardFactory`.
/// @dev Custody: the shard holds PoolManager ERC-6909 claims of the funded asset (id0) and the counter asset (id1).
///      After every inflow it checks physical claims >= accounted backing + leaver payments not yet claimed
///      (`Unbacked`), so an accounting entry can never stand for tokens the shard does not hold.
///      Trust model:
///      - The factory's admin registers hooks (ids 1 to 255). The shard's curator chooses which registered hooks the
///        shard accepts and may pause new commitments. The curator cannot move tokens or change any account.
///      - A hook can only fund, fill and recycle commitments under its own key (keccak(hook, k)); it receives
///        exactly the funded USDC or the pool's counter asset, after paying the other side in first.
///      - Exits, completions, settlement, lapse after the deadline, recovery after the deadline, leaver release and
///        vacating empty accounts are open to anyone and are never blocked by pause or by hook acceptance.
///      Not implemented: fees, yield, transfers of LP balances, any price source (the hook brings its own).
contract RuleXShard is RuleXLedger {
    IPoolManager public immutable manager;
    address public immutable factory;
    uint256 public immutable id0;
    uint256 public immutable id1;
    /// @notice Longest commitment lifetime a hook may request, seconds.
    uint256 public constant MAX_TTL = 1 days;

    address public curator;
    bool public initialized;
    bool public paused;
    bool public acceptAll;
    /// @notice Bit i set: registered hook id i is accepted (ignored when acceptAll).
    uint256 public acceptMask;
    uint32 internal seqCounter;
    mapping(address => uint256) public idxOfLp;
    mapping(uint256 => address) public lpOf;
    /// @notice Leaver payments not yet claimed, raw units per asset.
    mapping(address => uint256[2]) internal owedOf;
    uint256[2] public owedTotal;

    event Deposited(address indexed lp, uint256 a0, uint256 a1);
    event Exited(address indexed lp, uint256 p0, uint256 p1);
    event Funded(address indexed hook, uint256 indexed k, uint256 q, uint256 a);

    error NotFactory();
    error NotCurator();
    error HookNotAccepted();
    error Paused();
    error Unbacked();
    error Deadline();
    error NotLp();

    constructor(IPoolManager manager_, address factory_, uint256 id0_, uint256 id1_) {
        manager = manager_;
        factory = factory_;
        id0 = id0_;
        id1 = id1_;
        initialized = true; // the implementation itself can never be initialized
    }

    /// @notice Called once by the factory on a new clone.
    /// @param curator_ Account that may pause and set hook acceptance.
    /// @param cap Maximum concurrent LP accounts, 1 to 128.
    /// @param all Accept every hook the factory registers, now or later.
    /// @param mask Accepted hook ids when `all` is false.
    function initialize(address curator_, uint256 cap, bool all, uint256 mask) external {
        if (msg.sender != factory || initialized) revert NotFactory();
        if (cap == 0 || cap > MAX_LPS) revert ShardFull();
        initialized = true;
        curator = curator_;
        lpCap = cap;
        acceptAll = all;
        acceptMask = mask;
    }

    // ------------------------------------------------------------------ curator
    function setPaused(bool p) external {
        if (msg.sender != curator) revert NotCurator();
        paused = p;
    }

    function setAcceptance(bool all, uint256 mask) external {
        if (msg.sender != curator) revert NotCurator();
        acceptAll = all;
        acceptMask = mask;
    }

    // ------------------------------------------------------------------ LPs (anyone)
    /// @notice Deposits ERC-6909 claims (exact allowances to this shard required). Creates a lot of 86,400 s.
    /// @dev Admits msg.sender as a new account if needed (reverts `ShardFull` at the cap). Reverts `LotCap` at 32
    ///      unexpired lots.
    function deposit(uint256 a0, uint256 a1) external {
        uint256 idx = idxOfLp[msg.sender];
        if (idx == 0) {
            idx = _admit(++seqCounter);
            idxOfLp[msg.sender] = idx;
            lpOf[idx] = msg.sender;
        }
        if (a0 != 0) manager.transferFrom(msg.sender, address(this), id0, a0);
        if (a1 != 0) manager.transferFrom(msg.sender, address(this), id1, a1);
        _deposit(idx, a0, a1, block.timestamp);
        _reconcile();
        emit Deposited(msg.sender, a0, a1);
    }

    /// @notice Instant exit of frac ppm of the caller's unlocked tokens, limited by its unexpired lots.
    function redeem(uint256 frac) external returns (uint256 p0, uint256 p1) {
        uint256 idx = _lp(msg.sender);
        (p0, p1) = _redeem(idx, frac, block.timestamp);
        _pay(msg.sender, p0, p1);
        emit Exited(msg.sender, p0, p1);
    }

    /// @notice Queued exit: locks now, `complete` pays from maturity (3,600 s).
    function request(uint256 frac) external returns (uint256 rid, uint256 p0, uint256 p1) {
        return _request(_lp(msg.sender), frac, block.timestamp);
    }

    /// @notice Pays a matured request to its LP. Anyone may call.
    function complete(uint256 rid) external returns (uint256 p0, uint256 p1) {
        uint256 idx;
        (idx, p0, p1) = _complete(rid, block.timestamp);
        _pay(lpOf[idx], p0, p1);
    }

    /// @notice Frees the slot of an empty account (no tokens, commitments, locks or unexpired lots). Anyone may call.
    function vacate(address lp) external {
        uint256 idx = _lp(lp);
        _vacate(idx, block.timestamp);
        delete idxOfLp[lp];
        delete lpOf[idx];
    }

    /// @notice Pays the caller's leaver payments.
    function claimOwed() external returns (uint256 p0, uint256 p1) {
        uint256[2] memory o = owedOf[msg.sender];
        (p0, p1) = (o[0], o[1]);
        delete owedOf[msg.sender];
        owedTotal[0] -= p0;
        owedTotal[1] -= p1;
        _pay(msg.sender, p0, p1);
    }

    // ------------------------------------------------------------------ hooks
    /// @notice In-swap funding and fill. The hook must already have minted `a` counter-asset claims to this shard;
    ///         the shard funds q USDC by exact Rule X, fills the pool with `a`, and transfers q USDC claims to the hook.
    /// @param k Hook-local quote id; the commitment key is keccak(hook, k).
    /// @param q Funded USDC, raw.
    /// @param a Counter asset received, raw.
    /// @param deadline After it, anyone may recover the pool in kind (seconds, at most MAX_TTL ahead).
    function fundFill(uint256 k, uint256 q, uint256 a, uint256 deadline) external {
        _acceptNew();
        bytes32 key = _key(msg.sender, k);
        _checkDeadline(deadline);
        _fund(key, q, block.timestamp, deadline);
        _fill(key, a);
        manager.transfer(msg.sender, id0, q);
        _reconcile();
        emit Funded(msg.sender, k, q, a);
    }

    /// @notice Reserves q USDC for a later fill (an announced quote). No tokens move.
    function reserve(uint256 k, uint256 q, uint256 deadline) external {
        _acceptNew();
        _checkDeadline(deadline);
        _fund(_key(msg.sender, k), q, block.timestamp, deadline);
    }

    /// @notice Fills a reservation: the hook has minted `a` counter-asset claims here; receives the reserved USDC.
    function fillReserved(uint256 k, uint256 a) external returns (uint256 q) {
        _accept();
        bytes32 key = _key(msg.sender, k);
        q = pool[key].p0;
        if (block.timestamp > com[key].deadline) revert Deadline();
        _fill(key, a);
        manager.transfer(msg.sender, id0, q);
        _reconcile();
    }

    /// @notice Recycle: the hook has minted `back` USDC claims here; receives the pool's whole counter asset; the
    ///         pool is settled to its funders.
    function recycle(uint256 k, uint256 back) external returns (uint256 sold) {
        _accept();
        sold = _recycle(_key(msg.sender, k), back);
        manager.transfer(msg.sender, id1, sold);
        _reconcile();
    }

    /// @notice The hook withdraws its own unfilled reservation early.
    function cancel(uint256 k) external {
        _lapse(_key(msg.sender, k));
    }

    // ------------------------------------------------------------------ settlement (anyone)
    /// @notice An unfilled reservation after its deadline returns to its funders.
    function lapse(address hook, uint256 k) external {
        bytes32 key = _key(hook, k);
        if (block.timestamp <= com[key].deadline) revert Deadline();
        _lapse(key);
    }

    /// @notice A filled pool after its deadline is settled in kind to its funders.
    function recover(address hook, uint256 k) external {
        bytes32 key = _key(hook, k);
        if (block.timestamp <= com[key].deadline) revert Deadline();
        _recover(key);
    }

    /// @notice A leaver's part of a filled pool, paid now (credited to its claimable balance).
    function release(address hook, uint256 k, address lp) external returns (uint256 r0, uint256 r1) {
        return _release(_key(hook, k), _lp(lp));
    }

    // ------------------------------------------------------------------ views
    function fundable() external view returns (uint256) {
        return _fundable(block.timestamp);
    }

    function lpState(address lp)
        external
        view
        returns (uint256 free0, uint256 free1, uint256 lock0, uint256 lock1, uint256 E, bool leaving)
    {
        uint256 idx = idxOfLp[lp];
        if (idx == 0) return (0, 0, 0, 0, 0, false);
        Acct memory a = acct[idx];
        Acct2 memory b = acct2[idx];
        return (a.free0, b.free1, b.lock0, lock1Of[idx], a.E, b.leaving);
    }

    function commitmentOf(address hook, uint256 k)
        external
        view
        returns (uint8 state, uint256 q, uint256 p0, uint256 p1, uint256 funders, uint256 deadline)
    {
        bytes32 key = _key(hook, k);
        Com memory c = com[key];
        Pool memory p = pool[key];
        return (c.state, c.q, p.p0, p.p1, c.n, c.deadline);
    }

    function partOf(address hook, uint256 k, address lp) external view returns (uint256) {
        bytes32 key = _key(hook, k);
        uint256 idx = idxOfLp[lp];
        uint256 n = com[key].n;
        for (uint256 j; j < n; ++j) {
            uint256 e = _entry(key, j);
            if (e >> 96 == idx) return e & (LIM - 1);
        }
        return 0;
    }

    function totals()
        external
        view
        returns (uint256[2] memory backing_, uint256[2] memory pools, uint256[2] memory owed, uint256 open, uint256 lps)
    {
        return (backing, poolSum, owedTotal, openCommitments, liveCount);
    }

    function owedTo(address lp) external view returns (uint256[2] memory) {
        return owedOf[lp];
    }

    function capacityOf() external view returns (uint256 cap, uint256 used) {
        return (lpCap, liveCount);
    }

    // ------------------------------------------------------------------ internals
    function _payLeaver(uint256 idx, uint256 p0, uint256 p1) internal override {
        address lp = lpOf[idx];
        owedOf[lp][0] += p0;
        owedOf[lp][1] += p1;
        owedTotal[0] += p0;
        owedTotal[1] += p1;
    }

    function _key(address hook, uint256 k) internal pure returns (bytes32) {
        return keccak256(abi.encode(hook, k));
    }

    function _lp(address lp) internal view returns (uint256 idx) {
        idx = idxOfLp[lp];
        if (idx == 0) revert NotLp();
    }

    function _accept() internal view {
        uint8 hid = IShardFactory(factory).hookIdOf(msg.sender);
        if (hid == 0 || !(acceptAll || (acceptMask >> hid) & 1 == 1)) revert HookNotAccepted();
    }

    function _acceptNew() internal view {
        if (paused) revert Paused();
        _accept();
    }

    function _checkDeadline(uint256 deadline) internal view {
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_TTL) revert Deadline();
    }

    function _pay(address to, uint256 p0, uint256 p1) internal {
        if (p0 != 0) manager.transfer(to, id0, p0);
        if (p1 != 0) manager.transfer(to, id1, p1);
    }

    /// @dev Physical claims must cover accounted backing plus unclaimed leaver payments, per asset.
    function _reconcile() internal view {
        if (
            manager.balanceOf(address(this), id0) < backing[0] + owedTotal[0]
                || manager.balanceOf(address(this), id1) < backing[1] + owedTotal[1]
        ) revert Unbacked();
    }
}

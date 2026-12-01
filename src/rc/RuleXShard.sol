// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {RuleXLedger} from "./RuleXLedger.sol";

interface IShardFactory {
    function hookIdOf(address hook) external view returns (uint8);
}

interface ISleeveShares {
    function sharesOf(address lp) external view returns (uint256);
}

/// @title RuleXShard
/// @notice One bounded, independently backed exact Rule-X vault whose LPs fund quotes of registered Uniswap v4 hooks,
///         with an optional lending sleeve that may lend part of the LPs' idle USDC to one approved ERC-4626 vault.
///         Release-candidate code for local testing; not audited and not deployed. Deployed as EIP-1167 clones by
///         `ShardFactory`.
/// @dev Custody: the shard holds PoolManager ERC-6909 claims of the funded asset (id0) and the counter asset (id1).
///      After every inflow or outflow it checks physical claims >= accounted backing + unclaimed leaver payments
///      (`Unbacked`). Lent USDC is held by the sleeve as vault shares and is not part of `backing`.
///      Trust model:
///      - The factory's admin registers hooks (ids 1 to 255). The curator chooses which registered hooks the shard
///        accepts and may pause new commitments; it cannot move tokens or change any account.
///      - A hook can only reserve, fund, fill and recycle commitments under its own key (keccak(hook, k)); it receives
///        exactly the funded USDC or the pool's counter asset, after paying the other side in first.
///      - The sleeve, fixed at initialization, is the only caller of `lendOut` and `lendCredit`. The shard computes
///        which accounts lend and how much (in proportion to unlocked free USDC); the sleeve chooses only the total,
///        within its own limits. The shard pushes exactly that amount of claims to the sleeve and grants no allowance.
///        `lendCredit` adds to accounts only after the sleeve has minted the claims here; `_reconcile` checks it.
///      - Exits, completions, settlement, lapse and recovery after the deadline, leaver release, vacating empty
///        accounts and displacement are open to anyone and are never blocked by pause or hook acceptance.
///      Admission (refuses deposits; never changes an accepted operation's outcome):
///      - every deposit is worth at least `minValue` at the research reference price (top-ups included);
///      - at most `lpCap` (<= 32) accounts, `pendCap` pending tranches and 32 unexpired lots per account.
///      Displacement: when the shard is full, a newcomer may displace an account worth less than `minValue` that has no
///      commitment, no lock, no unexpired lot and no lending shares. The displaced LP receives exactly what its own full
///      `redeem` would pay (the lot floor is zero by the precondition) and loses only its slot.
///      Not implemented: fees, transfers of LP balances, any price source (the hook brings its own).
contract RuleXShard is RuleXLedger {
    IPoolManager public immutable manager;
    address public immutable factory;
    uint256 public immutable id0;
    uint256 public immutable id1;
    /// @notice Minimum value of every deposit and the displacement threshold, value units (1e-24 USD at the research
    ///         reference price; 1e27 = 1,000 USD).
    uint256 public immutable minValue;
    /// @notice Longest commitment lifetime a hook may request, seconds.
    uint256 public constant MAX_TTL = 1 days;

    address public curator;
    /// @notice Lending sleeve of this shard, or address(0) when the shard does not lend.
    address public sleeve;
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
    event Displaced(address indexed lp, address indexed by, uint256 p0, uint256 p1);
    event Funded(address indexed hook, uint256 indexed k, uint256 q, uint256 a);
    event Reserved(address indexed hook, uint256 indexed k, uint256 q);

    error NotFactory();
    error NotCurator();
    error HookNotAccepted();
    error Paused();
    error Unbacked();
    error Deadline();
    error NotLp();
    error BelowMinimum();
    error NotDisplaceable();
    error AlreadyLp();
    error NotSleeve();
    /// @notice The account still owns lending shares; it must exit them before it can vacate or be displaced.
    error HasLending();

    event Lent(uint256 x, uint256 accounts);
    event LendingCredited(address indexed lp, uint256 x, bool pending);

    constructor(
        IPoolManager manager_,
        address factory_,
        uint256 id0_,
        uint256 id1_,
        uint256 pendCap_,
        uint256 minValue_
    ) RuleXLedger(pendCap_) {
        manager = manager_;
        factory = factory_;
        id0 = id0_;
        id1 = id1_;
        minValue = minValue_;
        initialized = true; // the implementation itself can never be initialized
    }

    /// @notice Called once by the factory on a new clone.
    /// @param curator_ Account that may pause and set hook acceptance.
    /// @param cap Maximum concurrent LP accounts, 1 to 32.
    /// @param all Accept every hook the factory registers, now or later.
    /// @param mask Accepted hook ids when `all` is false.
    /// @param sleeve_ Lending sleeve clone of this shard, or address(0) for no lending.
    function initialize(address curator_, uint256 cap, bool all, uint256 mask, address sleeve_) external {
        if (msg.sender != factory || initialized) revert NotFactory();
        if (cap == 0 || cap > MAX_LPS) revert ShardFull();
        initialized = true;
        curator = curator_;
        sleeve = sleeve_;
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
    /// @notice Deposits ERC-6909 claims (exact allowances to this shard required). Creates or extends a lot of
    ///         86,400 s.
    /// @dev Admits msg.sender if needed (`ShardFull` at the cap). Reverts `BelowMinimum` if the deposit is worth less
    ///      than `minValue`, `PendingCap` or `LotCap` at the ledger's admission limits.
    /// @param a0 Funded asset, raw units.
    /// @param a1 Counter asset, raw units.
    function deposit(uint256 a0, uint256 a1) external {
        uint256 idx = idxOfLp[msg.sender];
        if (idx == 0) idx = _newAccount(msg.sender);
        _take(idx, a0, a1);
    }

    /// @notice Joins a full shard by displacing `victim`, then deposits.
    /// @dev Requires: the caller is not an LP here; the shard has no free slot; the victim is worth less than
    ///      `minValue` (free tokens at the reference price), has no commitment (E = 0), no lock and no unexpired lot.
    ///      The victim is paid its whole free balance, exactly the frozen model's `redeem(100%)` outcome since its lot
    ///      floor is zero, and its slot is reassigned to the caller under a new tie-break sequence.
    /// @param victim LP to displace.
    /// @param a0 Caller's deposit of the funded asset, raw units.
    /// @param a1 Caller's deposit of the counter asset, raw units.
    function displace(address victim, uint256 a0, uint256 a1) external returns (uint256 p0, uint256 p1) {
        if (idxOfLp[msg.sender] != 0) revert AlreadyLp();
        if (liveCount < lpCap) revert NotDisplaceable();
        uint256 v = _lp(victim);
        _noLending(victim);
        Acct memory a = acct[v];
        Acct2 memory b = acct2[v];
        if (
            a.E != 0 || b.lock0 != 0 || lock1Of[v] != 0 || _floorValue(v, block.timestamp) != 0
                || _V(a.free0, b.free1) >= minValue
        ) revert NotDisplaceable();
        (p0, p1) = _redeem(v, PPM, block.timestamp);
        _vacate(v, block.timestamp);
        delete idxOfLp[victim];
        delete lpOf[v];
        _pay(victim, p0, p1);
        emit Displaced(victim, msg.sender, p0, p1);
        _take(_newAccount(msg.sender), a0, a1);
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
        _noLending(lp);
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
    /// @notice Reserves min(qMax, active capacity) USDC under the caller's key; returns the amount (0: nothing
    ///         reserved, no commitment created). Used by routers to size a leg in the same pass that funds it.
    /// @dev Reverts `Paused` or `HookNotAccepted` like `reserve`; never `Infeasible`.
    /// @param k Hook-local quote id.
    /// @param qMax Most USDC to reserve, raw.
    /// @param deadline Fill and lapse deadline, seconds.
    /// @return q Reserved USDC, raw.
    function reserveUpTo(uint256 k, uint256 qMax, uint256 deadline) external returns (uint256 q) {
        _acceptNew();
        _checkDeadline(deadline);
        q = _fundUpTo(_key(msg.sender, k), qMax, block.timestamp, deadline);
        if (q != 0) emit Reserved(msg.sender, k, q);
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
        emit Funded(msg.sender, k, q, a);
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

    // ------------------------------------------------------------------ lending sleeve
    /// @notice Moves x raw USDC of idle LP capital to the sleeve for lending.
    /// @dev Sleeve only. The split over accounts is the shard's: in proportion to unlocked free USDC (see
    ///      `RuleXLedger._lendDebit`), never committed, locked or owed USDC. Transfers exactly x USDC claims to the sleeve
    ///      and reconciles. Reverts `Infeasible` if x is 0 or above `lendable()`.
    /// @param x Raw USDC to lend.
    /// @return lps Lending LPs, in slot order.
    /// @return xs Raw USDC lent by each LP in `lps`; sums to x.
    function lendOut(uint256 x) external returns (address[] memory lps, uint256[] memory xs) {
        if (msg.sender != sleeve) revert NotSleeve();
        uint256[] memory idxs;
        (idxs, xs) = _lendDebit(x, block.timestamp);
        lps = new address[](idxs.length);
        for (uint256 i; i < idxs.length; ++i) {
            lps[i] = lpOf[idxs[i]];
        }
        manager.transfer(msg.sender, id0, x);
        _reconcile();
        emit Lent(x, idxs.length);
    }

    /// @notice Credits recalled USDC to LP accounts. The sleeve has already minted the claims to this shard.
    /// @dev Sleeve only. Each LP must still be an account here (an account with lending shares cannot vacate or be
    ///      displaced). `pending` credits enter as a pending tranche (an LP's own exit); otherwise they are active at
    ///      once (a pro-rata recall). Reverts `Unbacked` if the claims did not arrive.
    /// @param lps LPs to credit.
    /// @param xs Raw USDC per LP.
    /// @param pending Credit as a pending tranche (true) or as active USDC (false).
    function lendCredit(address[] calldata lps, uint256[] calldata xs, bool pending) external {
        if (msg.sender != sleeve) revert NotSleeve();
        if (lps.length != xs.length) revert BadState();
        for (uint256 i; i < lps.length; ++i) {
            if (xs[i] == 0) continue;
            _lendCredit(_lp(lps[i]), xs[i], pending, block.timestamp);
            emit LendingCredited(lps[i], xs[i], pending);
        }
        _reconcile();
    }

    /// @notice Unlocked free USDC over all accounts (raw): the most the sleeve can lend before its own limits.
    /// @dev O(accounts in the shard), at most 32.
    function lendable() external view returns (uint256) {
        return _lendableSum();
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
    /// @notice Active capacity now, raw USDC. O(LPs in the shard): for off-chain previews only.
    function fundable() external view returns (uint256) {
        return _fundable(block.timestamp);
    }

    /// @notice Capacity once every pending tranche has activated, raw USDC (O(1)).
    function capacityHint() external view returns (uint256) {
        return capSum;
    }

    /// @notice Weight a capital router may use: `capacityHint` if this shard accepts every registered hook and is not
    ///         paused, else 0.
    function routerWeight() external view returns (uint256) {
        return (acceptAll && !paused) ? capSum : 0;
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

    /// @notice Unexpired lot value of an LP now, value units.
    function lotFloor(address lp) external view returns (uint256) {
        uint256 idx = idxOfLp[lp];
        return idx == 0 ? 0 : _floorValue(idx, block.timestamp);
    }

    /// @notice Pending tranche entries of an LP now (the count the pending cap bounds).
    function pendingTranches(address lp) external view returns (uint256 cnt) {
        uint256 idx = idxOfLp[lp];
        if (idx == 0) return 0;
        Acct memory a = acct[idx];
        _pruneTr(idx, a, block.timestamp);
        return uint16(a.trLen - a.trHead);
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
    function _newAccount(address lp) internal returns (uint256 idx) {
        idx = _admit(++seqCounter);
        idxOfLp[lp] = idx;
        lpOf[idx] = lp;
    }

    function _take(uint256 idx, uint256 a0, uint256 a1) internal {
        if (a0 >= LIM || a1 >= LIM || _V(a0, a1) < minValue) revert BelowMinimum();
        if (a0 != 0) manager.transferFrom(msg.sender, address(this), id0, a0);
        if (a1 != 0) manager.transferFrom(msg.sender, address(this), id1, a1);
        _deposit(idx, a0, a1, block.timestamp);
        _reconcile();
        emit Deposited(msg.sender, a0, a1);
    }

    function _payLeaver(uint256 idx, uint256 p0, uint256 p1) internal override {
        address lp = lpOf[idx];
        owedOf[lp][0] += p0;
        owedOf[lp][1] += p1;
        owedTotal[0] += p0;
        owedTotal[1] += p1;
    }

    function _noLending(address lp) internal view {
        if (sleeve != address(0) && ISleeveShares(sleeve).sharesOf(lp) != 0) revert HasLending();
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

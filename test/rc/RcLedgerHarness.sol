// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {RuleXLedger} from "../../src/rc/RuleXLedger.sol";

/// @notice Exposes the release-candidate `RuleXLedger` with explicit times and research owner ids (seq = owner id), so that it can be
///         replayed against `ClaimsBookModel` operation by operation. Test-only.
contract RcLedgerHarness is RuleXLedger {
    mapping(uint32 => uint256) public idxOf;
    mapping(uint256 => uint32) public idOf;

    struct Part {
        uint32 id;
        uint256 p0;
        uint256 p1;
        bool paid;
    }

    Part[] internal lastSettle;
    /// @dev Off only in the ledger-only gas benchmark, where recording the split would add storage writes.
    bool public recordSettle = true;

    function setRecord(bool r) external {
        recordSettle = r;
    }

    constructor(uint256 cap, uint256 pendCap_) RuleXLedger(pendCap_) {
        lpCap = cap;
    }

    function _idx(uint32 id) internal returns (uint256 idx) {
        idx = idxOf[id];
        if (idx == 0 || !_isLive(idx)) {
            idx = _admit(id);
            idxOf[id] = idx;
            idOf[idx] = id;
        }
    }

    function _payLeaver(uint256, uint256, uint256) internal override {}

    function _settled(uint256 idx, uint256 p0, uint256 p1, bool paid) internal override {
        if (recordSettle) lastSettle.push(Part(idOf[idx], p0, p1, paid));
    }

    function settledParts() external view returns (Part[] memory) {
        return lastSettle;
    }

    function seed(uint32 o, uint256 a0, uint256 a1) external {
        _seed(_idx(o), a0, a1);
    }

    function deposit(uint32 o, uint256 a0, uint256 a1, uint256 t) external {
        _deposit(_idx(o), a0, a1, t);
    }

    function redeem(uint32 o, uint256 frac, uint256 t) external returns (uint256, uint256) {
        return _redeem(idxOf[o], frac, t);
    }

    function request(uint32 o, uint256 frac, uint256 t) external returns (uint256, uint256, uint256) {
        return _request(idxOf[o], frac, t);
    }

    function complete(uint256 rid, uint256 t) external returns (uint32, uint256, uint256) {
        (uint256 idx, uint256 p0, uint256 p1) = _complete(rid, t);
        return (idOf[idx], p0, p1);
    }

    function fund(uint256 k, uint256 q, uint256 t) external {
        _fund(bytes32(k), q, t, t + 600);
    }

    /// @dev Returns the funded amount, min(qMax, fundable at t).
    function fundUpTo(uint256 k, uint256 qMax, uint256 t) external returns (uint256) {
        return _fundUpTo(bytes32(k), qMax, t, t + 600);
    }

    function fill(uint256 k, uint256 a) external {
        _fill(bytes32(k), a);
    }

    function recycle(uint256 k, uint256 back) external {
        delete lastSettle;
        _recycle(bytes32(k), back);
    }

    function lapse(uint256 k) external {
        delete lastSettle;
        _lapse(bytes32(k));
    }

    function recover(uint256 k) external {
        delete lastSettle;
        _recover(bytes32(k));
    }

    function release(uint256 k, uint32 o) external returns (uint256, uint256) {
        return _release(bytes32(k), idxOf[o]);
    }

    function vacate(uint32 o, uint256 t) external {
        _vacate(idxOf[o], t);
    }

    function fundable(uint256 t) external view returns (uint256) {
        return _fundable(t);
    }

    function lp(uint32 o)
        external
        view
        returns (uint256 f0, uint256 f1, uint256 l0, uint256 l1, uint256 e, bool leaving)
    {
        uint256 idx = idxOf[o];
        if (idx == 0 || !_isLive(idx)) return (0, 0, 0, 0, 0, false);
        return _lpView(idx);
    }

    function floorValue(uint32 o, uint256 t) external view returns (uint256) {
        uint256 idx = idxOf[o];
        if (idx == 0 || !_isLive(idx)) return 0;
        return _floorValue(idx, t);
    }

    function caps(uint32 o, uint256 t) external view returns (uint256 ac, uint256 pc) {
        uint256 idx = idxOf[o];
        if (idx == 0 || !_isLive(idx)) return (0, 0);
        return _caps(idx, acct[idx], t);
    }

    function commitment(uint256 k) external view returns (uint8 state, uint256 q, uint256 p0, uint256 p1, uint256 n) {
        uint256 st;
        (st, q, p0, p1, n,) = _comView(bytes32(k));
        state = uint8(st);
    }

    function fundOf(uint256 k, uint32 o) external view returns (uint256) {
        return _partOf(bytes32(k), idxOf[o]);
    }

    /// @dev The O(1) maintained capacity sum, and the same sum recomputed over every live account.
    function capSums() external view returns (uint256 maintained, uint256 recomputed) {
        maintained = capSum;
        for (uint256 i = 1; i <= hiIdx; ++i) {
            if (!_isLive(i)) continue;
            recomputed += _ecap(acct[i] & M96, (acct[i] >> A_E) & M96);
        }
    }

    function totals() external view returns (uint256[2] memory b, uint256[2] memory ps, uint256 open) {
        return (backing, _poolSums(), _openCount());
    }

    /// @dev GAS-01 storage-level checks: the raw account word, the raw commitment word, and funding with an explicit
    ///      deadline.
    function acctWord(uint32 o) external view returns (uint256) {
        return acct[idxOf[o]];
    }

    function comWord(uint256 k) external view returns (uint256) {
        return com[bytes32(k)];
    }

    function fundWithDeadline(uint256 k, uint256 q, uint256 t, uint256 deadline) external {
        _fund(bytes32(k), q, t, deadline);
    }

    function lendDebit(uint256 x, uint256 t) external returns (uint256[] memory, uint256[] memory) {
        return _lendDebit(x, t);
    }

    function lendCredit(uint32 o, uint256 x, bool pending, uint256 t) external {
        _lendCredit(idxOf[o], x, pending, t);
    }
}

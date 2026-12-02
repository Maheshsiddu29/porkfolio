// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {RcLedgerModelDifferentialTest} from "../rc/RcLedgerModelDifferential.t.sol";
import {RcLedgerHarness} from "../rc/RcLedgerHarness.sol";

/// @notice Harness whose parts-slot range starts exhausted (4,095 slots allocated, none free): every commitment stores
///         its funder entries by key, the fallback path.
contract SidExhaustedHarness is RcLedgerHarness {
    constructor(uint256 cap, uint256 pc) RcLedgerHarness(cap, pc) {
        cq = MAX_SID << 76;
    }
}

/// @notice GAS-01: the randomized model differential with USDC deposits scaled by 2^40, so that quotes span the
///         4-per-word (q < 2^56) and 3-per-word (q < 2^77) entry packings.
contract Gas01DifferentialScale40Test is RcLedgerModelDifferentialTest {
    function _scale() internal pure override returns (uint256) {
        return 1 << 40;
    }

    function _variant() internal pure override returns (bool) {
        return true;
    }
}

/// @notice GAS-01: deposits scaled by 2^50: quotes span all three packings, mostly 2-per-word (q >= 2^77), with
///         every account and E still below 2^96 (so no packed-storage bound is reached).
contract Gas01DifferentialScale50Test is RcLedgerModelDifferentialTest {
    function _scale() internal pure override returns (uint256) {
        return 1 << 50;
    }

    function _variant() internal pure override returns (bool) {
        return true;
    }
}

/// @notice GAS-01: the randomized model differential with no parts slot available (entries stored by key).
contract Gas01DifferentialSidExhaustedTest is RcLedgerModelDifferentialTest {
    function _newHarness(uint256 cap, uint256 pc) internal override returns (RcLedgerHarness) {
        return new SidExhaustedHarness(cap, pc);
    }

    function _variant() internal pure override returns (bool) {
        return true;
    }
}

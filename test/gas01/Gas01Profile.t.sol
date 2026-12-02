// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Rc2GasBenchTest} from "../rc2/Rc2GasBench.t.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";

/// @notice GAS-01 opcode profiling harness (opt-in, GAS01_PROFILE=true). setUp builds the RC2 W1 state (P = 16, one
///         leg, 63 fillers, G04 adapter on mock feeds) exactly as `Rc2GasBench.test_rc2Cells`; the test performs only the
///         measured routed sell, so `forge test --isolate --debug --dump` records the opcodes of that one transaction.
contract Gas01ProfileTest is Rc2GasBenchTest {
    RuleXShard[] internal sh;
    uint256 internal aIn;
    uint256 internal k;

    function setUp() public {
        if (!vm.envOr("GAS01_PROFILE", false)) return;
        uint256 p = vm.envOr("GAS01_P", uint256(16));
        uint256 l = vm.envOr("GAS01_LEGS", uint256(1));
        _setUpRc2();
        _addFairHook(8, 12, padapter, 0);
        uint256 q;
        (sh, q) = _cellW1(p, l, 0);
        (aIn,) = _aInFor(0, q);
        k = fhooks[0].nonce() + 1;
    }

    function test_profileSell() public {
        if (!vm.envOr("GAS01_PROFILE", false)) vm.skip(true);
        uint256 g = _m(address(swapRouter), _fairSellCall(0, aIn));
        _row("GAS01", "RC2-FP G04 adapter", vm.envOr("GAS01_P", uint256(16)), sh.length, g);
    }
}

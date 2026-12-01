// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {RcGasBenchTest} from "../rc/RcGasBench.t.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {LendingSleeve} from "../../src/rc/LendingSleeve.sol";

/// @notice Opt-in profiling harness (RC2_PROFILE=true): builds RC1's W1 state (P = 16, plain shard, 63 router fillers)
///         and performs only the measured routed swap, so `-vvvv --isolate` shows the gas of every call frame of that
///         transaction. Not a gate.
contract Rc2ProfileW1Test is RcGasBenchTest {
    function test_profileW1() public {
        if (!vm.envOr("RC2_PROFILE", false)) vm.skip(true);
        _setUpNetwork();
        _addHook(1);
        (RuleXShard s,,) = _w1Shard(16, false);
        router.join(address(s));
        _fillers(63);
        uint256 q = s.fundable() / 3 * 3;
        _aim(address(s));
        _mustCall(_routedCall(0, _none(), q));
    }
}

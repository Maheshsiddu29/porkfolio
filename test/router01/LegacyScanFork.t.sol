// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Rc2UnichainForkTest} from "../rc2/fork/Rc2UnichainFork.t.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {FairRouter, IFairRouterFactory} from "../../src/rc2/FairRouter.sol";
import {LegacyScanRouter} from "../../src/rc2/LegacyScanRouter.sol";

/// @dev Reuses the archived W1 fixture and the real contracts and feeds at the same fork pin.
contract LegacyScanForkTest is Rc2UnichainForkTest {
    function test_fork_candidateW1() public {
        _candidateW1("out/LegacyScanRouter.sol/LegacyScanRouter.vault.json", "LegacyScan 200 runs (fork)");
    }

    function test_fork_candidateW1Production() public {
        _candidateW1("out/LegacyScanRouter.sol/LegacyScanRouter.json", "LegacyScan production (fork)");
    }

    function _candidateW1(string memory artifact, string memory label) internal {
        _skipIfOffline();
        assertEq(block.number, PINNED_BLOCK);
        LegacyScanRouter scan =
            LegacyScanRouter(deployCode(artifact, abi.encode(IFairRouterFactory(address(factory)), 7, MIN_WEIGHT)));
        frouter = FairRouter(address(scan));
        _addFairHook(8, 12, padapter, 0);
        (RuleXShard[] memory shards, uint256 q) = _cellW1(16, 1, 0);
        (uint256 input, uint256 funded) = _aInFor(0, q);
        uint256 gasUsed = _m(address(swapRouter), _fairSellCall(0, input));
        _row("W1", label, 16, 1, gasUsed);
        assertEq(scan.members(), 64);
        (uint8 state, uint256 got,,,,) = shards[0].commitmentOf(address(fhooks[0]), 1);
        assertEq(state, 2);
        assertEq(got, funded);
        _assertBacked(shards[0]);
        assertLt(gasUsed, 1_000_000);
    }
}

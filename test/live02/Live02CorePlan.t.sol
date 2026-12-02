// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {Live02Deploy} from "../../script/live02/Live02Deploy.s.sol";
import {HookMiner} from "@uniswap/v4-periphery/test/shared/HookMiner.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";

/// @notice The resume decision of `Live02Deploy.stageCore`. The shard and sleeve implementations are created with the
///         factory's address as a constructor argument, predicted from the deployer's nonce. After a partial attempt,
///         the recorded implementations can be completed only if the factory can still land at exactly the address
///         they name; otherwise all three must be created again. A wrong decision either deploys a factory whose
///         implementations name another address (the factory constructor then reverts, or, worse, a mismatched
///         pairing) or redeploys implementations that could have been reused.
contract Live02CorePlanTest is Test {
    Live02Deploy internal s;
    address internal constant D = address(0xD0);

    function setUp() public {
        s = new Live02Deploy();
    }

    function _next(uint256 nonce) internal pure returns (address) {
        return vm.computeCreateAddress(D, nonce);
    }

    function test_done_whenFactoryRecorded() public view {
        assertEq(
            uint256(s.corePlan(true, address(1), address(1), _next(5), _next(6))), uint256(Live02Deploy.CorePlan.Done)
        );
    }

    function test_full_whenNothingRecorded() public view {
        assertEq(
            uint256(s.corePlan(false, address(0), address(0), _next(5), _next(6))), uint256(Live02Deploy.CorePlan.Full)
        );
    }

    /// @dev First attempt sent the shard implementation at nonce 4 naming nonce 6, then stopped: the sleeve takes
    ///      nonce 5 and the factory lands at nonce 6, as named.
    function test_sleeveAndFactory_whenOnlyShardImplAndNonceUnmoved() public view {
        address f = _next(6);
        assertEq(
            uint256(s.corePlan(false, f, address(0), _next(5), _next(6))),
            uint256(Live02Deploy.CorePlan.SleeveAndFactory)
        );
    }

    /// @dev Both implementations name nonce 6 and the deployer's next nonce is 6: only the factory is missing.
    function test_factoryOnly_whenBothImplsAndNonceUnmoved() public view {
        address f = _next(6);
        assertEq(uint256(s.corePlan(false, f, f, _next(6), _next(7))), uint256(Live02Deploy.CorePlan.FactoryOnly));
    }

    /// @dev Any other deployer transaction after the implementations moves the nonce past the named address: the
    ///      implementations can never be paired with a factory and are superseded.
    function test_full_whenNonceMovedAfterImpls() public view {
        address f = _next(6);
        assertEq(uint256(s.corePlan(false, f, f, _next(7), _next(8))), uint256(Live02Deploy.CorePlan.Full));
        assertEq(uint256(s.corePlan(false, f, address(0), _next(6), _next(7))), uint256(Live02Deploy.CorePlan.Full));
    }

    function test_full_whenImplsNameDifferentFactories() public view {
        assertEq(
            uint256(s.corePlan(false, _next(6), _next(9), _next(6), _next(7))), uint256(Live02Deploy.CorePlan.Full)
        );
    }

    /// @notice For any recorded state, a plan that reuses implementations only does so when the factory will be
    ///         created at exactly the address they name: FactoryOnly creates it at next0, SleeveAndFactory at next1.
    function testFuzz_reuseOnlyWhenFactoryLandsWhereNamed(
        bool hasFactory,
        address shardF,
        address sleeveF,
        uint64 nonce,
        bool aligned
    ) public view {
        nonce = uint64(bound(nonce, 0, type(uint64).max - 2));
        address n0 = _next(nonce);
        address n1 = _next(nonce + 1);
        if (aligned) shardF = sleeveF == address(0) ? n1 : n0;
        if (aligned && sleeveF != address(0)) sleeveF = shardF;
        Live02Deploy.CorePlan p = s.corePlan(hasFactory, shardF, sleeveF, n0, n1);
        if (hasFactory) {
            assertEq(uint256(p), uint256(Live02Deploy.CorePlan.Done));
        } else if (p == Live02Deploy.CorePlan.FactoryOnly) {
            assertTrue(shardF == n0 && sleeveF == n0, "factory-only must land where both name");
        } else if (p == Live02Deploy.CorePlan.SleeveAndFactory) {
            assertTrue(shardF == n1 && sleeveF == address(0), "sleeve+factory must land where the shard impl names");
        } else {
            assertEq(uint256(p), uint256(Live02Deploy.CorePlan.Full));
        }
    }

    // ---------------------------------------------------------------- hook address mining
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    uint160 internal constant FLAGS =
        Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG;

    /// @notice On a chain where the hook does not exist yet, `mineHook` names the same address and salt as v4-periphery's
    ///         `HookMiner.find`, so the resumable stage deploys hooks where the one-shot LIVE-01 deployment would.
    function testFuzz_mineHook_equalsHookMinerOnFreshChain(bytes32 seed) public view {
        bytes memory init = abi.encodePacked(hex"6080", seed);
        (address a, bytes32 sa) = s.mineHook(init);
        (address b, bytes32 sb) = HookMiner.find(CREATE2_DEPLOYER, FLAGS, hex"6080", abi.encodePacked(seed));
        assertEq(a, b);
        assertEq(sa, sb);
        assertEq(uint160(a) & Hooks.ALL_HOOK_MASK, FLAGS);
    }

    /// @notice The rehearsal's failure: once the hook exists, `HookMiner.find` skips its address and returns another
    ///         salt, so re-running a partially completed hook stage would deploy a second copy. `mineHook` keeps naming
    ///         the deployed hook, which the stage then skips.
    function test_mineHook_stableAfterDeployment_HookMinerIsNot() public {
        bytes memory init = abi.encodePacked(hex"6080", bytes32(uint256(42)));
        (address first,) = s.mineHook(init);
        vm.etch(first, hex"00");
        (address again,) = s.mineHook(init);
        (address miner,) = HookMiner.find(CREATE2_DEPLOYER, FLAGS, hex"6080", abi.encodePacked(bytes32(uint256(42))));
        assertEq(again, first, "mineHook still names the deployed hook");
        assertTrue(miner != first, "HookMiner moves to a new address once code exists");
    }
}

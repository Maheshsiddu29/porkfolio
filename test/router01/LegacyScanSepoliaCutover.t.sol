// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Live02Deploy} from "../../script/live02/Live02Deploy.s.sol";
import {RuleXShard} from "../../src/rc/RuleXShard.sol";
import {ShardFactory} from "../../src/rc/ShardFactory.sol";
import {FairRouter, IFairRouterFactory} from "../../src/rc2/FairRouter.sol";
import {FairShardHook} from "../../src/rc2/FairShardHook.sol";
import {ImpactShardHook} from "../../src/rc2/ImpactShardHook.sol";
import {LegacyScanRouter} from "../../src/rc2/LegacyScanRouter.sol";

/// @dev No signing or broadcast. All writes land in Foundry's local copy of a receipt-pinned Sepolia block.
contract LegacyScanSepoliaCutoverTest is Test {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    address internal constant ADMIN = 0xA5B709025224bA08B8eFfF1b0D1d28E970A34Cf3;
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address internal constant OLD_ROUTER = 0x27E50cFb75CF66eA57623814efeA0a824123fD1c;
    address internal constant OLD_A = 0xcac2f07af4687660513483ef4dF6AD38611f4888;
    address internal constant OLD_B = 0x586768A703150915cf8065f0fCb21f9978750888;
    address internal constant ADAPTER = 0x2BCCf8a0D2e2f22a939AfE2C8Ef8aeB88cc59629;
    address internal constant USD = 0x49d5E60035e13b3736e5D26ef7ecEAbA52f9cC39;
    address internal constant WETH = 0x38293A5D8A879Af5e2Eb2D3eb80121CA82f6acC1;
    IPoolManager internal constant MANAGER = IPoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
    ShardFactory internal constant FACTORY = ShardFactory(0xf581662414Da28C6f6857412264bA61A42103CA8);
    RuleXShard internal constant SHARD = RuleXShard(0xEfE420a72F39A365f1583Fff8539674F8f08be06);
    uint160 internal constant INITIAL_PRICE = 1 << 96;
    uint256 internal constant MIN_WEIGHT = 1000e6;

    function test_cutoverPreservesOpenCommitments() public {
        _fork(12_261_820, 0xbed714cf2d5c5f129923fd1cf06b89ed066c7a8bcbc01e90d53dcaa0a242807d);
        (uint8 stateA, uint256 fundedA,,,,) = SHARD.commitmentOf(OLD_A, 1);
        (uint8 stateB, uint256 fundedB,,,,) = SHARD.commitmentOf(OLD_B, 1);
        assertEq(stateA, 2);
        assertEq(stateB, 2);
        assertEq(fundedA, 787_144_049);
        assertEq(fundedB, 2_000_000_000);
        _rehearse();
    }

    function test_cutoverPreservesPendingTranche() public {
        _fork(12_261_540, 0x118c65bf2a5a496e79f54173886415870617d0948e41441633dcf22101155279);
        address lp = SHARD.lpOf(3);
        assertEq(SHARD.pendingTranches(lp), 1);
        assertGt(SHARD.lotFloor(lp), 0);
        _rehearse();
    }

    function _fork(uint256 number, bytes32 parent) internal {
        string memory rpc = vm.envOr("ROUTER01_SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc, number);
        assertEq(block.chainid, 11_155_111);
        assertEq(block.number, number);
        assertEq(blockhash(number - 1), parent);
        assertEq(address(FACTORY.manager()), address(MANAGER));
        assertEq(address(FACTORY.asset()), USD);
        assertEq(FACTORY.admin(), ADMIN);
        assertTrue(FACTORY.isShard(address(SHARD)));
        assertTrue(SHARD.acceptAll());
        assertFalse(SHARD.paused());
        assertGe(SHARD.routerWeight(), MIN_WEIGHT);
    }

    function _rehearse() internal {
        Live02Deploy miner = new Live02Deploy();
        bytes32 beforeState = _stateDigest();
        uint256 baseId = FACTORY.hookCount();
        assertEq(baseId, 2);
        vm.record();

        bytes memory routerInit = abi.encodePacked(
            vm.getCode("out/LegacyScanRouter.sol/LegacyScanRouter.json"),
            abi.encode(IFairRouterFactory(address(FACTORY)), 7, MIN_WEIGHT)
        );
        address expectedRouter = vm.computeCreateAddress(ADMIN, vm.getNonce(ADMIN));
        address replaced;
        vm.prank(ADMIN);
        assembly ("memory-safe") {
            replaced := create(0, add(routerInit, 32), mload(routerInit))
        }
        assertEq(replaced, expectedRouter);
        LegacyScanRouter router = LegacyScanRouter(replaced);
        assertEq(router.size(), 128);
        assertEq(router.minWeight(), MIN_WEIGHT);
        assertEq(address(router.factory()), address(FACTORY));
        emit log_named_address("Router", replaced);
        emit log_named_bytes32("Router initcode hash", keccak256(routerInit));
        emit log_named_bytes32("Router runtime hash", replaced.codehash);

        bytes memory initA = abi.encodePacked(
            vm.getCode("out/FairShardHook.sol/FairShardHook.json"),
            abi.encode(address(MANAGER), address(FACTORY), replaced, ADAPTER, 8, 12, 20_000, 0, USD, WETH)
        );
        bytes memory initB = abi.encodePacked(
            vm.getCode("out/ImpactShardHook.sol/ImpactShardHook.json"),
            abi.encode(
                address(MANAGER),
                address(FACTORY),
                replaced,
                ADAPTER,
                [uint256(8), 12, 20_000],
                [uint256(10), 40, 10_000e6, 200],
                USD,
                WETH
            )
        );
        address a = _hook(miner, initA, "A");
        _register(a, baseId + 1);
        // Resume with A already deployed and registered. Re-deriving the address must skip both completed actions.
        assertEq(_hook(miner, initA, "A"), a);
        _register(a, baseId + 1);
        address b = _hook(miner, initB, "B");
        _register(b, baseId + 2);
        assertEq(address(FairShardHook(a).router()), replaced);
        assertEq(address(ImpactShardHook(b).router()), replaced);
        assertEq(FACTORY.hookCount(), baseId + 2);
        _pool(a, OLD_A);
        _pool(b, OLD_B);
        assertEq(router.join(address(SHARD)), 1);
        assertEq(router.peek(), address(SHARD));
        assertEq(router.members(), 1);
        assertEq(_stateDigest(), beforeState);
        (, bytes32[] memory shardWrites) = vm.accesses(address(SHARD));
        (, bytes32[] memory oldRouterWrites) = vm.accesses(OLD_ROUTER);
        assertEq(shardWrites.length, 0);
        assertEq(oldRouterWrites.length, 0);
    }

    function _hook(Live02Deploy miner, bytes memory init, string memory side) internal returns (address hook) {
        bytes32 salt;
        (hook, salt) = miner.mineHook(init);
        if (hook.code.length == 0) {
            bytes memory payload = abi.encodePacked(salt, init);
            vm.prank(ADMIN);
            (bool ok, bytes memory data) = CREATE2_DEPLOYER.call(payload);
            assertTrue(ok);
            assertEq(address(bytes20(data)), hook);
            emit log_named_address(string.concat("Hook ", side), hook);
            emit log_named_bytes32(string.concat("Hook ", side, " salt"), salt);
            emit log_named_bytes32(string.concat("Hook ", side, " initcode hash"), keccak256(init));
            emit log_named_bytes32(string.concat("Hook ", side, " runtime hash"), hook.codehash);
        }
        assertEq(uint160(hook) & 0x3fff, 2184);
    }

    function _register(address hook, uint256 expected) internal {
        if (FACTORY.hookIdOf(hook) == 0) {
            vm.prank(ADMIN);
            assertEq(FACTORY.registerHook(hook), expected);
        }
        assertEq(FACTORY.hookIdOf(hook), expected);
    }

    function _key(address hook) internal pure returns (PoolKey memory) {
        return PoolKey(Currency.wrap(WETH), Currency.wrap(USD), 0, 60, IHooks(hook));
    }

    function _pool(address hook, address old) internal {
        PoolKey memory key = _key(hook);
        (uint160 oldPrice,,,) = MANAGER.getSlot0(_key(old).toId());
        (uint160 price,,,) = MANAGER.getSlot0(key.toId());
        assertEq(oldPrice, INITIAL_PRICE);
        assertEq(price, 0);
        vm.prank(ADMIN);
        MANAGER.initialize(key, INITIAL_PRICE);
        (price,,,) = MANAGER.getSlot0(key.toId());
        assertEq(price, INITIAL_PRICE);
        emit log_named_bytes32("Replacement pool id", PoolId.unwrap(key.toId()));
    }

    function _stateDigest() internal view returns (bytes32 result) {
        result = keccak256(
            abi.encode(
                _view(abi.encodeCall(RuleXShard.totals, ())),
                _view(abi.encodeCall(RuleXShard.commitmentOf, (OLD_A, 1))),
                _view(abi.encodeCall(RuleXShard.commitmentOf, (OLD_B, 1))),
                _balances(address(SHARD)),
                _balances(ADMIN),
                IERC20(USD).balanceOf(address(MANAGER)),
                IERC20(WETH).balanceOf(address(MANAGER)),
                FairRouter(OLD_ROUTER).passOf(address(SHARD)),
                FairRouter(OLD_ROUTER).posOf(address(SHARD))
            )
        );
        for (uint256 i = 1; i <= 3; ++i) {
            address lp = SHARD.lpOf(i);
            assertTrue(lp != address(0));
            result = keccak256(
                abi.encode(
                    result,
                    lp,
                    SHARD.idxOfLp(lp),
                    _view(abi.encodeCall(RuleXShard.lpState, (lp))),
                    SHARD.lotFloor(lp),
                    SHARD.pendingTranches(lp),
                    SHARD.partOf(OLD_A, 1, lp),
                    SHARD.partOf(OLD_B, 1, lp),
                    _balances(lp)
                )
            );
        }
    }

    function _balances(address account) internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                MANAGER.balanceOf(account, uint160(USD)),
                MANAGER.balanceOf(account, uint160(WETH)),
                IERC20(USD).balanceOf(account),
                IERC20(WETH).balanceOf(account)
            )
        );
    }

    function _view(bytes memory data) internal view returns (bytes32) {
        (bool ok, bytes memory result) = address(SHARD).staticcall(data);
        assertTrue(ok);
        return keccak256(result);
    }
}

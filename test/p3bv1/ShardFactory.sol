// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {RuleXShard} from "./RuleXShard.sol";

/// @title ShardFactory
/// @notice Permissionless creation of Rule-X shards (EIP-1167 clones of one implementation) for one asset pair, an
///         O(1) shard registry, and a hook registry. Test-only research prototype.
/// @dev Only clones created here are shards: `isShard` is how hooks and routers tell a genuine shard from any other
///      contract, so a shard's code (and with it its accounting) is fixed. The hook registry is governed by `admin`
///      (a governance timelock in any production design; an EOA here). Registration is the only global step a new
///      hook needs; shards created with `acceptAll` serve it immediately, shards with a mask need their curator.
///      `shards` and `hooks` are enumerable for off-chain discovery; nothing on-chain iterates them.
contract ShardFactory {
    IPoolManager public immutable manager;
    address public immutable implementation;
    address public admin;

    mapping(address => bool) public isShard;
    mapping(address => uint256) public nonceOf;
    address[] public shards;
    mapping(address => uint8) public hookIdOf;
    address[] public hooks;

    event ShardCreated(address indexed shard, address indexed curator, uint256 lpCap);
    event HookRegistered(address indexed hook, uint8 id);

    error NotAdmin();
    error HookExists();
    error RegistryFull();

    /// @param id0 ERC-6909 id of the funded asset (USDC in the research).
    /// @param id1 ERC-6909 id of the counter asset.
    constructor(IPoolManager manager_, uint256 id0, uint256 id1) {
        manager = manager_;
        admin = msg.sender;
        implementation = address(new RuleXShard(manager_, address(this), id0, id1));
    }

    /// @notice Creates a shard curated by the caller.
    /// @param lpCap Maximum concurrent LP accounts (1 to 128).
    /// @param acceptAll Accept every registered hook, present and future.
    /// @param mask Accepted hook ids when acceptAll is false.
    function createShard(uint256 lpCap, bool acceptAll, uint256 mask) external returns (address shard) {
        shard = Clones.cloneDeterministic(implementation, keccak256(abi.encode(msg.sender, nonceOf[msg.sender]++)));
        RuleXShard(shard).initialize(msg.sender, lpCap, acceptAll, mask);
        isShard[shard] = true;
        shards.push(shard);
        emit ShardCreated(shard, msg.sender, lpCap);
    }

    function registerHook(address hook) external returns (uint8 id) {
        if (msg.sender != admin) revert NotAdmin();
        if (hookIdOf[hook] != 0) revert HookExists();
        if (hooks.length >= 255) revert RegistryFull();
        hooks.push(hook);
        id = uint8(hooks.length);
        hookIdOf[hook] = id;
        emit HookRegistered(hook, id);
    }

    function shardCount() external view returns (uint256) {
        return shards.length;
    }

    function hookCount() external view returns (uint256) {
        return hooks.length;
    }
}

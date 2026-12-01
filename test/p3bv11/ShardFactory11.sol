// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {RuleXShard11} from "./RuleXShard11.sol";

/// @title ShardFactory11
/// @notice Permissionless creation of `RuleXShard11` clones for one asset pair, an O(1) shard registry and a hook
///         registry. Test-only research prototype.
/// @dev Only clones created here are shards (`isShard`), so a shard's code and accounting are fixed. The pending-tranche
///      cap and the minimum deposit are immutables of the shared implementation, so every shard of a factory has the
///      same admission rules. The hook registry is governed by `admin` (an EOA here; a governance timelock in any
///      production design). `shards` and `hooks` are enumerable for off-chain discovery; nothing on-chain iterates
///      them.
contract ShardFactory11 {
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
    /// @param pendCap Pending tranches per LP, 1 to 32.
    /// @param minValue Minimum deposit and displacement threshold, value units (1e27 = 1,000 USD).
    /// @param impl A pre-deployed implementation whose `factory` is this factory's address, or address(0) to deploy one
    ///        here. A separately compiled implementation lets the shard be built with different optimizer settings
    ///        (the EIP-170 size limit) without changing anything else.
    constructor(IPoolManager manager_, uint256 id0, uint256 id1, uint256 pendCap, uint256 minValue, address impl) {
        manager = manager_;
        admin = msg.sender;
        if (impl == address(0)) {
            impl = address(new RuleXShard11(manager_, address(this), id0, id1, pendCap, minValue));
        } else {
            RuleXShard11 r = RuleXShard11(impl);
            require(
                r.factory() == address(this) && address(r.manager()) == address(manager_) && r.id0() == id0
                    && r.id1() == id1 && r.minValue() == minValue
            );
        }
        implementation = impl;
    }

    /// @notice Creates a shard curated by the caller.
    /// @param lpCap Maximum concurrent LP accounts (1 to 32).
    /// @param acceptAll Accept every registered hook, present and future.
    /// @param mask Accepted hook ids when acceptAll is false.
    function createShard(uint256 lpCap, bool acceptAll, uint256 mask) external returns (address shard) {
        shard = Clones.cloneDeterministic(implementation, keccak256(abi.encode(msg.sender, nonceOf[msg.sender]++)));
        RuleXShard11(shard).initialize(msg.sender, lpCap, acceptAll, mask);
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

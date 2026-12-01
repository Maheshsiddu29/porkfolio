// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";

interface IShardImpl {
    function factory() external view returns (address);
    function manager() external view returns (IPoolManager);
    function id0() external view returns (uint256);
    function initialize(address curator, uint256 cap, bool all, uint256 mask, address sleeve) external;
}

interface ISleeveImpl {
    function factory() external view returns (address);
    function manager() external view returns (IPoolManager);
    function id0() external view returns (uint256);
    function initialize(address shard, IERC4626 vault, address controller, uint256 maxLendPpm) external;
}

/// @title ShardFactory
/// @notice Permissionless creation of `RuleXShard` clones (each optionally with a `LendingSleeve` clone) for one asset
///         pair; the shard, sleeve and hook registries; the ERC-4626 vault allowlist with principal exposure caps; and
///         the sleeve freeze switch. Release-candidate code for local testing; not audited and not deployed.
/// @dev Only clones created here are shards (`isShard`) or sleeves (`isSleeve`), so their code and accounting are fixed.
///      The pending-tranche cap and the minimum deposit are immutables of the shared shard implementation, so every
///      shard of a factory has the same admission rules. Both implementations are deployed before the factory with the
///      factory's address as their immutable `factory`; the constructor checks it.
///      `admin` registers hooks, approves lending vaults (a vault whose `asset()` is not the funded asset is refused)
///      with vault-wide principal caps, and may freeze any sleeve. It is a single account here; any production design
///      needs a timelock and a separate guardian. It cannot move tokens or change any account.
///      `shards` and `hooks` are enumerable for off-chain discovery; nothing on-chain iterates them.
contract ShardFactory {
    IPoolManager public immutable manager;
    address public immutable implementation;
    address public immutable sleeveImplementation;
    /// @notice The funded asset (USDC) token; every approved vault must have it as `asset()`.
    address public immutable asset;
    /// @notice Highest `maxLendPpm` a sleeve may be created with: 50% of the shard's uncommitted USDC.
    uint256 public constant maxLendPpmCap = 500_000;

    address public admin;

    mapping(address => bool) public isShard;
    mapping(address => bool) public isSleeve;
    mapping(address => address) public sleeveOf;
    mapping(address => uint256) public nonceOf;
    address[] public shards;
    mapping(address => uint8) public hookIdOf;
    address[] public hooks;
    /// @notice Vault-wide cap on lent principal over all sleeves, raw USDC; 0 = not approved.
    mapping(address => uint256) public exposureCap;
    /// @notice Lent principal outstanding over all sleeves using the vault, raw USDC.
    mapping(address => uint256) public exposure;
    /// @notice A frozen sleeve cannot lend; anyone may recall from it.
    mapping(address => bool) public frozen;

    event ShardCreated(address indexed shard, address indexed curator, uint256 lpCap, address sleeve);
    event HookRegistered(address indexed hook, uint8 id);
    event VaultApproved(address indexed vault, uint256 cap);
    event Frozen(address indexed sleeve, bool frozen);

    error NotAdmin();
    error NotSleeve();
    error HookExists();
    error RegistryFull();
    error BadImplementation();
    error BadVault();
    error OverExposure();

    /// @param manager_ The PoolManager.
    /// @param asset_ Funded asset token (USDC).
    /// @param shardImpl Pre-deployed `RuleXShard` whose `factory` is this factory's address.
    /// @param sleeveImpl Pre-deployed `LendingSleeve` whose `factory` is this factory's address.
    constructor(IPoolManager manager_, address asset_, address shardImpl, address sleeveImpl) {
        IShardImpl s = IShardImpl(shardImpl);
        ISleeveImpl l = ISleeveImpl(sleeveImpl);
        if (
            s.factory() != address(this) || address(s.manager()) != address(manager_)
                || s.id0() != uint256(uint160(asset_)) || l.factory() != address(this)
                || address(l.manager()) != address(manager_) || l.id0() != s.id0()
        ) revert BadImplementation();
        manager = manager_;
        asset = asset_;
        implementation = shardImpl;
        sleeveImplementation = sleeveImpl;
        admin = msg.sender;
    }

    /// @notice Creates a shard curated by the caller, without lending.
    /// @param lpCap Maximum concurrent LP accounts (1 to 32).
    /// @param acceptAll Accept every registered hook, present and future.
    /// @param mask Accepted hook ids when acceptAll is false.
    /// @return shard The new shard.
    function createShard(uint256 lpCap, bool acceptAll, uint256 mask) external returns (address shard) {
        shard = _clone(lpCap, acceptAll, mask, address(0));
    }

    /// @notice Creates a shard curated by the caller, with a lending sleeve.
    /// @dev Reverts `BadVault` unless `vault` is approved (cap > 0); the sleeve reverts above `maxLendPpmCap`.
    /// @param lpCap Maximum concurrent LP accounts (1 to 32).
    /// @param acceptAll Accept every registered hook, present and future.
    /// @param mask Accepted hook ids when acceptAll is false.
    /// @param vault Approved ERC-4626 vault for the sleeve.
    /// @param controller Sleeve controller (lends within limits, recalls, disables).
    /// @param maxLendPpm Most of the shard's uncommitted USDC the sleeve may lend, ppm.
    /// @return shard The new shard.
    /// @return sleeve The shard's sleeve.
    function createShardWithLending(
        uint256 lpCap,
        bool acceptAll,
        uint256 mask,
        IERC4626 vault,
        address controller,
        uint256 maxLendPpm
    ) external returns (address shard, address sleeve) {
        if (exposureCap[address(vault)] == 0) revert BadVault();
        sleeve = Clones.cloneDeterministic(sleeveImplementation, keccak256(abi.encode(msg.sender, nonceOf[msg.sender])));
        isSleeve[sleeve] = true;
        shard = _clone(lpCap, acceptAll, mask, sleeve);
        sleeveOf[shard] = sleeve;
        ISleeveImpl(sleeve).initialize(shard, vault, controller, maxLendPpm);
    }

    // ------------------------------------------------------------------ admin
    /// @notice Registers a hook (ids 1 to 255). Admin only.
    /// @param hook The hook.
    /// @return id Its id.
    function registerHook(address hook) external returns (uint8 id) {
        if (msg.sender != admin) revert NotAdmin();
        if (hookIdOf[hook] != 0) revert HookExists();
        if (hooks.length >= 255) revert RegistryFull();
        hooks.push(hook);
        id = uint8(hooks.length);
        hookIdOf[hook] = id;
        emit HookRegistered(hook, id);
    }

    /// @notice Approves an ERC-4626 vault for sleeves, or revokes it with cap 0 (no new lending; recalls unaffected).
    /// @dev Admin only. Reverts `BadVault` if the vault's `asset()` is not the funded asset.
    /// @param vault The vault.
    /// @param cap Vault-wide cap on lent principal, raw USDC.
    function approveVault(IERC4626 vault, uint256 cap) external {
        if (msg.sender != admin) revert NotAdmin();
        if (vault.asset() != asset) revert BadVault();
        exposureCap[address(vault)] = cap;
        emit VaultApproved(address(vault), cap);
    }

    /// @notice Freezes or unfreezes a sleeve. Admin only.
    /// @param sleeve The sleeve.
    /// @param f Frozen.
    function setFrozen(address sleeve, bool f) external {
        if (msg.sender != admin) revert NotAdmin();
        frozen[sleeve] = f;
        emit Frozen(sleeve, f);
    }

    // ------------------------------------------------------------------ sleeves
    /// @notice Records new lent principal against the vault-wide cap. Sleeves only; reverts `OverExposure` above the cap.
    /// @param vault The vault.
    /// @param x Raw USDC.
    function addExposure(address vault, uint256 x) external {
        if (!isSleeve[msg.sender]) revert NotSleeve();
        uint256 e = exposure[vault] + x;
        if (e > exposureCap[vault]) revert OverExposure();
        exposure[vault] = e;
    }

    /// @notice Releases recalled principal. Sleeves only.
    /// @param vault The vault.
    /// @param x Raw USDC.
    function subExposure(address vault, uint256 x) external {
        if (!isSleeve[msg.sender]) revert NotSleeve();
        exposure[vault] -= x;
    }

    // ------------------------------------------------------------------ views
    function shardCount() external view returns (uint256) {
        return shards.length;
    }

    function hookCount() external view returns (uint256) {
        return hooks.length;
    }

    function _clone(uint256 lpCap, bool acceptAll, uint256 mask, address sleeve) internal returns (address shard) {
        shard = Clones.cloneDeterministic(implementation, keccak256(abi.encode(msg.sender, nonceOf[msg.sender]++)));
        IShardImpl(shard).initialize(msg.sender, lpCap, acceptAll, mask, sleeve);
        isShard[shard] = true;
        shards.push(shard);
        emit ShardCreated(shard, msg.sender, lpCap, sleeve);
    }
}

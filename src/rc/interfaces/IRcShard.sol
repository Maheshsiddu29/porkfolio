// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title IRcShard
/// @notice The part of `RuleXShard` a hook calls. Kept separate so that hooks do not compile the shard (which is built
///         with its own optimizer setting to fit EIP-170).
interface IRcShard {
    /// @notice New commitments are paused by the curator.
    error Paused();
    /// @notice The calling hook is not registered or not accepted by this shard.
    error HookNotAccepted();

    function reserveUpTo(uint256 k, uint256 qMax, uint256 deadline) external returns (uint256 q);
    function fillReserved(uint256 k, uint256 a) external returns (uint256 q);
    function recycle(uint256 k, uint256 back) external returns (uint256 sold);
    function commitmentOf(address hook, uint256 k)
        external
        view
        returns (uint8 state, uint256 q, uint256 p0, uint256 p1, uint256 funders, uint256 deadline);
}

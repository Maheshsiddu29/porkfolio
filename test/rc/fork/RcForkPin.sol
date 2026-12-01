// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";

/// @notice The repository's pinned Unichain fork: the same block and parent hash as test/fork/UnichainFork.sol on branch
///         phase-3-c05-security-validation (read from https://mainnet.unichain.org with `cast block finalized` on
///         2026-11-17). That file is not on this branch's lineage, so the pin is kept here. The fork checks chain id 130, the block number and the parent hash, so a
///         wrong RPC or a reorganised history fails closed. UNICHAIN_FORK_BLOCK overrides the pin (the parent hash is
///         then not checked). Skipped when UNICHAIN_RPC_URL is unset. Nothing is ever broadcast.
abstract contract RcForkPin is Test {
    uint256 internal constant PINNED_BLOCK = 64_201_758;
    bytes32 internal constant PINNED_PARENT_HASH = 0x41d76ec5991bbee468de35992f0949f1c94ead8f517003efb14f78ed90926e08;

    bool internal live;

    function _fork() internal returns (bool) {
        string memory rpc = vm.envOr("UNICHAIN_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return false;
        uint256 b = vm.envOr("UNICHAIN_FORK_BLOCK", PINNED_BLOCK);
        vm.createSelectFork(rpc, b);
        require(block.chainid == 130, "fork: not Unichain mainnet (130)");
        require(block.number == b, "fork: not at the requested block");
        if (b == PINNED_BLOCK) {
            require(blockhash(b - 1) == PINNED_PARENT_HASH, "fork: parent hash differs from the pin");
        }
        live = true;
        return true;
    }
}

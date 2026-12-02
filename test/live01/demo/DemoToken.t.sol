// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {PorkfolioDemoToken} from "../../../src/demo/PorkfolioDemoToken.sol";

/// @notice The demo tokens' supply is fixed at construction: no function mints or burns afterwards, so the total supply
///         stays equal to `initialSupply` under any sequence of ordinary transfers, approvals and permits.
contract DemoTokenTest is Test {
    PorkfolioDemoToken internal pUSD;
    PorkfolioDemoToken internal pETH;
    address internal treasury = address(0x7EA5);

    function setUp() public {
        pUSD = new PorkfolioDemoToken("Porkfolio Demo USD (test, non-redeemable)", "pUSD", 6, 10_000_000e6, treasury);
        pETH = new PorkfolioDemoToken("Porkfolio Demo ETH (test, non-redeemable)", "pETH", 18, 4000e18, treasury);
    }

    function test_fixedSupplyMintedOnceToTheRecipient() public view {
        assertEq(pUSD.totalSupply(), 10_000_000e6);
        assertEq(pUSD.balanceOf(treasury), 10_000_000e6);
        assertEq(pUSD.initialSupply(), 10_000_000e6);
        assertEq(pUSD.decimals(), 6);
        assertEq(pUSD.symbol(), "pUSD");
        assertEq(pETH.totalSupply(), 4000e18);
        assertEq(pETH.balanceOf(treasury), 4000e18);
        assertEq(pETH.decimals(), 18);
        assertEq(pETH.symbol(), "pETH");
        assertEq(keccak256(bytes(pUSD.DISCLAIMER())), keccak256(bytes(pETH.DISCLAIMER())));
        assertGt(bytes(pUSD.DISCLAIMER()).length, 40);
    }

    /// @notice No mint, burn, owner or pause entry point exists: each common selector reverts (no fallback).
    function test_noMintBurnOwnerOrPauseEntryPoint() public {
        bytes[7] memory calls = [
            abi.encodeWithSignature("mint(address,uint256)", address(this), 1),
            abi.encodeWithSignature("mint(uint256)", 1),
            abi.encodeWithSignature("burn(uint256)", 1),
            abi.encodeWithSignature("burn(address,uint256)", treasury, 1),
            abi.encodeWithSignature("owner()"),
            abi.encodeWithSignature("pause()"),
            abi.encodeWithSignature("transferOwnership(address)", address(this))
        ];
        for (uint256 i; i < calls.length; ++i) {
            (bool ok,) = address(pUSD).call(calls[i]);
            assertFalse(ok, "unexpected entry point");
        }
        assertEq(pUSD.totalSupply(), 10_000_000e6);
    }

    function test_constructorRefusesZeroRecipientOrSupply() public {
        vm.expectRevert(PorkfolioDemoToken.ZeroRecipient.selector);
        new PorkfolioDemoToken("x", "x", 6, 1, address(0));
        vm.expectRevert(PorkfolioDemoToken.ZeroSupply.selector);
        new PorkfolioDemoToken("x", "x", 6, 0, treasury);
    }

    /// @notice Ordinary transfers, approvals and transferFrom conserve the supply exactly.
    function testFuzz_transfersConserveSupply(uint256 seed) public {
        address[4] memory who = [treasury, address(0xA1), address(0xB2), address(0xC3)];
        for (uint256 i; i < 12; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            address from = who[seed % 4];
            address to = who[(seed >> 8) % 4];
            uint256 bal = pUSD.balanceOf(from);
            uint256 amt = bal == 0 ? 0 : (seed >> 16) % (bal + 1);
            if (seed % 2 == 0) {
                vm.prank(from);
                pUSD.transfer(to, amt);
            } else {
                vm.prank(from);
                pUSD.approve(address(this), amt);
                pUSD.transferFrom(from, to, amt);
            }
            uint256 sum;
            for (uint256 j; j < 4; ++j) {
                sum += pUSD.balanceOf(who[j]);
            }
            assertEq(sum, 10_000_000e6);
            assertEq(pUSD.totalSupply(), 10_000_000e6);
        }
    }

    function test_transferBeyondBalanceReverts() public {
        vm.prank(address(0xA1));
        vm.expectRevert();
        pUSD.transfer(treasury, 1);
    }

    /// @notice EIP-2612 permit (from solmate) sets an allowance from a signature; it moves no tokens and mints none.
    function test_permitSetsAllowanceOnly() public {
        uint256 pk = 0xA11CE;
        address owner = vm.addr(pk);
        vm.prank(treasury);
        pETH.transfer(owner, 1e18);
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                pETH.DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                        owner,
                        address(this),
                        5e17,
                        0,
                        block.timestamp
                    )
                )
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        pETH.permit(owner, address(this), 5e17, block.timestamp, v, r, s);
        assertEq(pETH.allowance(owner, address(this)), 5e17);
        assertEq(pETH.totalSupply(), 4000e18);
    }
}

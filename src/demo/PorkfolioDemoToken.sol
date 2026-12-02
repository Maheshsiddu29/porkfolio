// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "solmate/src/tokens/ERC20.sol";

/// @title PorkfolioDemoToken
/// @notice A fixed-supply ERC-20 used only to demonstrate Porkfolio on a public test network. It has no value and is
///         not redeemable for USDC, ETH or anything else. The demonstration prices it from live USDC/USD or ETH/USD
///         reference feeds; that makes it a priced test asset, not a claim on the referenced asset.
/// @dev The approach of BondMeBro's `script/DemoToken.sol` (commit 619908d): the whole supply is minted once, to one
///      recipient, inside the constructor. There is no owner, no minter role and no function that mints or burns
///      afterwards, so the supply is fixed when the contract exists and no key can dilute it. Funding other wallets is an
///      ordinary `transfer`. Standard behaviour only: no fee on transfer, rebasing, transfer callbacks, blocklist, pause
///      or upgrade path (solmate's ERC-20 with EIP-2612 `permit`).
///      `decimals` is a constructor argument so that the 6-decimal and the 18-decimal demo assets come from the same
///      code: the Rule-X ledger values asset 0 as a 6-decimal USD token and asset 1 as an 18-decimal ETH-like token.
contract PorkfolioDemoToken is ERC20 {
    /// @notice Statement carried by every deployment of this contract.
    string public constant DISCLAIMER =
        "Porkfolio test token: no value, not redeemable for USDC, ETH or any other asset. Test networks only.";

    /// @notice Supply minted at construction, raw units. Equal to `totalSupply` forever (nothing mints or burns).
    uint256 public immutable initialSupply;

    error ZeroRecipient();
    error ZeroSupply();

    /// @param name_ Token name.
    /// @param symbol_ Ticker.
    /// @param decimals_ Raw-unit exponent.
    /// @param supply Amount minted to `recipient`, raw units.
    /// @param recipient Receives the entire supply.
    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 supply, address recipient)
        ERC20(name_, symbol_, decimals_)
    {
        if (recipient == address(0)) revert ZeroRecipient();
        if (supply == 0) revert ZeroSupply();
        initialSupply = supply;
        _mint(recipient, supply);
    }
}

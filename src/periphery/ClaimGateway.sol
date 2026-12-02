// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title ClaimGateway
/// @notice Converts an ERC-20 token into PoolManager ERC-6909 claims of the same token, and claims back into the
///         token, for the caller only. Rule-X shards take deposits and pay exits in claims; this is how an LP gets
///         claims to deposit and turns what it withdrew back into tokens.
/// @dev Custody: none between calls. Each call is one PoolManager unlock that nets to zero for this contract.
///      - `mintClaims` pulls exactly `amount` tokens from the caller (an ERC-20 allowance to this contract is
///        required), settles them into the PoolManager and mints `amount` claims to `to`. The PoolManager credits only
///        what it actually received, so a token that delivers less than `amount` leaves the unlock unsettled and the
///        whole call reverts.
///      - `redeemClaims` burns `amount` of the caller's claims (an ERC-6909 allowance or operator approval of the
///        caller to this contract is required, checked by the PoolManager) and sends `amount` tokens to `to`.
///      Only the caller's own tokens and claims are ever moved: the account acted for is `msg.sender`, recorded before
///      the unlock, never an argument. The callback accepts only the PoolManager, and the PoolManager calls back only
///      the contract that unlocked it, so callback data is always data this contract encoded.
///      Native currency (address(0)) is refused. No owner, no fees, no upgrade.
contract ClaimGateway is IUnlockCallback {
    using SafeERC20 for IERC20;

    IPoolManager public immutable manager;

    error NotManager();
    error NativeNotSupported();
    error ZeroAmount();
    error ZeroRecipient();

    /// @notice `owner` paid `amount` raw tokens of claim id `id`, minted to `to`.
    event ClaimsMinted(address indexed owner, address indexed to, uint256 indexed id, uint256 amount);
    /// @notice `owner` burned `amount` claims of id `id`; `to` received `amount` raw tokens.
    event ClaimsRedeemed(address indexed owner, address indexed to, uint256 indexed id, uint256 amount);

    /// @param manager_ The PoolManager.
    constructor(IPoolManager manager_) {
        manager = manager_;
    }

    /// @notice Pays `amount` raw tokens of `currency` from the caller and mints the same amount of claims to `to`.
    /// @param currency ERC-20 token (not native).
    /// @param amount Raw token units.
    /// @param to Recipient of the claims.
    function mintClaims(Currency currency, uint256 amount, address to) external {
        _check(currency, amount, to);
        manager.unlock(abi.encode(true, msg.sender, to, currency, amount));
        emit ClaimsMinted(msg.sender, to, currency.toId(), amount);
    }

    /// @notice Burns `amount` of the caller's claims of `currency` and sends the same amount of tokens to `to`.
    /// @param currency ERC-20 token (not native).
    /// @param amount Raw token units.
    /// @param to Recipient of the tokens.
    function redeemClaims(Currency currency, uint256 amount, address to) external {
        _check(currency, amount, to);
        manager.unlock(abi.encode(false, msg.sender, to, currency, amount));
        emit ClaimsRedeemed(msg.sender, to, currency.toId(), amount);
    }

    /// @inheritdoc IUnlockCallback
    /// @dev Mint: sync, transfer `amount` from the owner to the PoolManager, settle (credit = tokens received), mint
    ///      claims (debit = amount). Redeem: burn the owner's claims (credit), take tokens to `to` (debit). Either
    ///      nets to zero or the unlock reverts.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert NotManager();
        (bool mint, address owner, address to, Currency currency, uint256 amount) =
            abi.decode(data, (bool, address, address, Currency, uint256));
        if (mint) {
            manager.sync(currency);
            IERC20(Currency.unwrap(currency)).safeTransferFrom(owner, address(manager), amount);
            manager.settle();
            manager.mint(to, currency.toId(), amount);
        } else {
            manager.burn(owner, currency.toId(), amount);
            manager.take(currency, to, amount);
        }
        return "";
    }

    function _check(Currency currency, uint256 amount, address to) internal pure {
        if (Currency.unwrap(currency) == address(0)) revert NativeNotSupported();
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroRecipient();
    }
}

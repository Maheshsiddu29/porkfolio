// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface IMintable {
    function mint(address to, uint256 amount) external;
}

/// @notice Test ERC-4626 vault (OpenZeppelin 5 implementation; decimals offset chosen at construction: 6 gives 12-decimal
///         shares over a 6-decimal asset, 0 gives 6-decimal shares like Euler's eUSDC vaults) with switches for every behaviour the lending matrix needs. Yield and loss are simulated by
///         minting asset tokens into the vault or moving them out: a deterministic stand-in for interest, not a market.
contract MockLendingVault is ERC4626 {
    enum Mode {
        Normal,
        Reenter, // calls `target` with `reenterData` from inside deposit and redeem
        TakeLess, // deposit pulls 1 raw unit less than asked
        BurnMore, // redeem burns 1 extra share
        LieReturns, // correct balances, wrong return values
        RevertRedeem // redeem reverts while maxRedeem still reports liquidity (suspension the vault does not announce)
    }

    Mode public mode;
    /// @notice Assets the vault lets holders withdraw now (type(uint256).max: unlimited; 0: illiquid).
    uint256 public liquidity = type(uint256).max;
    bool public depositsPaused;
    address public target;
    bytes public reenterData;
    address internal constant SINK = address(0xdead);

    error DepositsPaused();
    error Suspended();

    uint8 internal immutable OFFSET;

    constructor(IERC20 asset_, uint8 offset_) ERC4626(asset_) ERC20("Mock Lending USDC", "mlUSDC") {
        OFFSET = offset_;
    }

    function _decimalsOffset() internal view override returns (uint8) {
        return OFFSET;
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function setLiquidity(uint256 l) external {
        liquidity = l;
    }

    function setDepositsPaused(bool p) external {
        depositsPaused = p;
    }

    function setReenter(address t, bytes calldata d) external {
        target = t;
        reenterData = d;
    }

    /// @notice Simulated interest: mints `amount` asset tokens into the vault (the asset must be a test token).
    function accrue(uint256 amount) external {
        IMintable(asset()).mint(address(this), amount);
    }

    /// @notice Simulated loss: moves `amount` asset tokens out of the vault.
    function lose(uint256 amount) external {
        IERC20(asset()).transfer(SINK, amount);
    }

    function maxDeposit(address) public view override returns (uint256) {
        return depositsPaused ? 0 : type(uint256).max;
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        uint256 a = super.maxWithdraw(owner);
        return a < liquidity ? a : liquidity;
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        uint256 s = super.maxRedeem(owner);
        if (liquidity == type(uint256).max) return s;
        uint256 sl = convertToShares(liquidity);
        return s < sl ? s : sl;
    }

    function deposit(uint256 assets, address receiver) public override returns (uint256) {
        if (depositsPaused) revert DepositsPaused();
        uint256 shares = previewDeposit(assets);
        uint256 pull = mode == Mode.TakeLess ? assets - 1 : assets;
        _reenter();
        _deposit(_msgSender(), receiver, pull, shares);
        return mode == Mode.LieReturns ? shares * 2 + 7 : shares;
    }

    function redeem(uint256 shares, address receiver, address owner) public override returns (uint256) {
        if (mode == Mode.RevertRedeem) revert Suspended();
        uint256 assets = previewRedeem(shares);
        if (assets > liquidity) revert Suspended();
        _reenter();
        uint256 burn = mode == Mode.BurnMore ? shares + 1 : shares;
        _withdraw(_msgSender(), receiver, owner, assets, burn);
        return mode == Mode.LieReturns ? 0 : assets;
    }

    function _reenter() internal {
        if (mode == Mode.Reenter && target != address(0)) {
            (bool ok, bytes memory ret) = target.call(reenterData);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}

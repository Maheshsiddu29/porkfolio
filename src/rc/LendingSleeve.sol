// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface ISleeveShard {
    function lendOut(uint256 x) external returns (address[] memory lps, uint256[] memory xs);
    function lendCredit(address[] calldata lps, uint256[] calldata xs, bool pending) external;
    function lendable() external view returns (uint256);
}

interface ISleeveFactory {
    function admin() external view returns (address);
    function frozen(address sleeve) external view returns (bool);
    function exposureCap(address vault) external view returns (uint256);
    function addExposure(address vault, uint256 x) external;
    function subExposure(address vault, uint256 x) external;
    function maxLendPpmCap() external view returns (uint256);
}

/// @title LendingSleeve
/// @notice Lends part of one shard's idle USDC to one approved ERC-4626 vault and records, per LP, the vault shares and
///         cost basis bought with that LP's USDC. Release-candidate code for local testing; not audited and not
///         deployed. Deployed as an EIP-1167 clone per shard by `ShardFactory`.
/// @dev Rules: docs/release/RC1_LENDING_ACCOUNTING_SPEC.md.
///      Custody: the sleeve holds the vault shares of every holder. Between the steps of one transaction it briefly
///      holds USDC (ERC-20) while converting PoolManager claims to and from the token; it holds none at rest except
///      donations, which are never credited to anyone.
///      Roles:
///      - controller (set by the shard creator, replaceable by the shard's curator): `lend` within the limits below,
///        `recall`, `disable`. It cannot choose which LPs lend or receive (the shard and this contract split
///        everything pro rata) and cannot send assets anywhere but the approved vault and back to the shard.
///      - factory admin: approves vaults with a principal exposure cap and may freeze this sleeve.
///      - LPs: `exit` their own shares at any time the vault allows.
///      - anyone: `recall` once the sleeve is frozen or disabled.
///      Lend limits: enabled and not frozen; vault still approved; outstanding principal at most `maxLendPpm` of the
///      shard's uncommitted USDC (lent principal included); the vault-wide principal cap; the vault's `maxDeposit`; and
///      the controller's minimum shares.
///      Ownership: shares received are split over the lending LPs in proportion to their USDC (largest remainder); a
///      recall splits the redeemed shares over holders in proportion to their shares and the assets in proportion to
///      the redeemed shares. Gains and losses therefore fall only on holders, pro rata to shares. Amounts are always
///      the measured balance changes, never return values. A failed vault call reverts the whole operation.
///      Valuation (`valueOf`, `totals`) is for reporting only: min(previewRedeem, convertToAssets), 0 if either reverts.
///      Not implemented: fees, multiple vaults, automatic rebalancing, any oracle.
contract LendingSleeve is IUnlockCallback {
    using SafeERC20 for IERC20;

    IPoolManager public immutable manager;
    address public immutable factory;
    /// @notice The shard's funded asset (USDC) as a v4 currency; its ERC-6909 id is `id0`.
    Currency public immutable asset;
    uint256 public immutable id0;

    uint256 internal constant PPM = 1_000_000;
    uint8 internal constant OP_TAKE = 1;
    uint8 internal constant OP_SETTLE = 2;

    address public shard;
    IERC4626 public vault;
    address public controller;
    /// @notice Most of the shard's uncommitted USDC that may be lent, ppm.
    uint256 public maxLendPpm;
    bool public disabled;
    bool internal initialized;

    /// @notice Vault shares owned by each LP.
    mapping(address => uint256) public sharesOf;
    /// @notice Cost basis of each LP's shares, raw USDC.
    mapping(address => uint256) public principalOf;
    /// @notice Lending gains minus losses crystallised by recalls and exits, raw USDC (signed).
    mapping(address => int256) public realizedOf;
    /// @dev 1-based position in `holders`; 0 for a non-holder.
    mapping(address => uint256) internal holderPos;
    address[] internal holders;
    /// @notice Sum of `sharesOf` over holders.
    uint256 public totalShares;
    /// @notice Sum of `principalOf` over holders, raw USDC.
    uint256 public totalPrincipal;

    event Initialized(address indexed shard, address indexed vault, address controller, uint256 maxLendPpm);
    event LentToVault(uint256 assets, uint256 shares, uint256 holders);
    event Recalled(address indexed by, uint256 shares, uint256 assets);
    event Exited(address indexed lp, uint256 shares, uint256 assets);
    event ControllerSet(address controller);
    event Disabled();

    error NotFactory();
    error NotController();
    error NotManager();
    error NotCurator();
    error LendingClosed();
    error VaultNotApproved();
    error OverLimit();
    error Illiquid();
    error Slippage();
    error VaultMismatch();
    error Reentrant();
    /// @notice One vault share is worth more than `MAX_SHARE_VALUE` raw units at this deposit's price; the share split's
    ///         rounding would no longer be negligible.
    error CoarseShares();

    /// @notice Most raw USDC one vault share may be worth at a lend's deposit price (bounds the split's rounding).
    uint256 public constant MAX_SHARE_VALUE = 10;

    event DustLender(address indexed lp, uint256 x);

    /// @dev Transient reentrancy lock (EIP-1153 slot keccak256("porkfolio.sleeve.lock") - 1).
    bytes32 internal constant LOCK_SLOT = 0x5334a31ac63800a744ed632bca64b0b595bce86f855f26fde43496ad9d064ece;

    modifier locked() {
        bytes32 slot = LOCK_SLOT;
        uint256 v;
        assembly ("memory-safe") {
            v := tload(slot)
        }
        if (v != 0) revert Reentrant();
        assembly ("memory-safe") {
            tstore(slot, 1)
        }
        _;
        assembly ("memory-safe") {
            tstore(slot, 0)
        }
    }

    /// @param manager_ The PoolManager whose claims the shard holds.
    /// @param factory_ The factory that creates and initializes clones.
    /// @param asset_ The funded asset (an ERC-20; never native ETH).
    constructor(IPoolManager manager_, address factory_, Currency asset_) {
        manager = manager_;
        factory = factory_;
        asset = asset_;
        id0 = asset_.toId();
        initialized = true; // the implementation itself can never be initialized
    }

    /// @notice Called once by the factory on a new clone.
    /// @param shard_ The shard whose LPs this sleeve lends for.
    /// @param vault_ Approved ERC-4626 vault whose `asset()` is `asset` (checked by the factory and on every lend).
    /// @param controller_ Account that may lend within the limits, recall and disable.
    /// @param maxLendPpm_ Most of the shard's uncommitted USDC that may be lent, ppm (<= the factory cap).
    function initialize(address shard_, IERC4626 vault_, address controller_, uint256 maxLendPpm_) external {
        if (msg.sender != factory || initialized) revert NotFactory();
        if (maxLendPpm_ > ISleeveFactory(factory).maxLendPpmCap()) revert OverLimit();
        initialized = true;
        shard = shard_;
        vault = vault_;
        controller = controller_;
        maxLendPpm = maxLendPpm_;
        emit Initialized(shard_, address(vault_), controller_, maxLendPpm_);
    }

    // ------------------------------------------------------------------ roles
    /// @notice Replaces the controller. Shard curator only.
    /// @param c New controller.
    function setController(address c) external {
        if (msg.sender != IShardCurator(shard).curator()) revert NotCurator();
        controller = c;
        emit ControllerSet(c);
    }

    /// @notice Stops new lending permanently and opens `recall` to anyone. Controller or factory admin.
    function disable() external {
        if (msg.sender != controller && msg.sender != ISleeveFactory(factory).admin()) revert NotController();
        disabled = true;
        emit Disabled();
    }

    // ------------------------------------------------------------------ lend
    /// @notice Lends x raw USDC of the shard's idle LP capital to the vault.
    /// @dev Controller only; reverts `LendingClosed` if disabled or frozen, `VaultNotApproved` if the vault lost its
    ///      approval or its asset is not USDC, `OverLimit` above `maxLendPpm`, the vault-wide cap or `maxDeposit`,
    ///      `Slippage` below `minShares`, `VaultMismatch` if the vault took other than x assets or minted no shares,
    ///      `CoarseShares` if one share costs more than `MAX_SHARE_VALUE` raw units (see the split note in the body).
    ///      The shard splits x over its LPs; the shares received are split over the same LPs in proportion.
    /// @param x Raw USDC to lend.
    /// @param minShares Fewest vault shares accepted (guards against share-price manipulation before the deposit).
    /// @return shares Vault shares received.
    function lend(uint256 x, uint256 minShares) external locked returns (uint256 shares) {
        if (msg.sender != controller) revert NotController();
        if (disabled || ISleeveFactory(factory).frozen(address(this))) revert LendingClosed();
        IERC4626 v = vault;
        if (ISleeveFactory(factory).exposureCap(address(v)) == 0 || v.asset() != Currency.unwrap(asset)) {
            revert VaultNotApproved();
        }
        uint256 P = totalPrincipal;
        uint256 U = ISleeveShard(shard).lendable();
        // (P + x) / (U + P) <= maxLendPpm / 1e6; all terms < 2^96 so the products cannot overflow.
        if (x == 0 || (P + x) * PPM > maxLendPpm * (U + P) || x > v.maxDeposit(address(this))) revert OverLimit();
        ISleeveFactory(factory).addExposure(address(v), x);

        (address[] memory lps, uint256[] memory xs) = ISleeveShard(shard).lendOut(x);
        manager.unlock(abi.encode(OP_TAKE, x));

        IERC20 token = IERC20(Currency.unwrap(asset));
        uint256 a0 = token.balanceOf(address(this));
        uint256 s0 = v.balanceOf(address(this));
        token.forceApprove(address(v), x);
        v.deposit(x, address(this));
        token.forceApprove(address(v), 0);
        uint256 a1 = token.balanceOf(address(this));
        shares = v.balanceOf(address(this)) - s0;
        if (a0 - a1 != x || shares == 0) revert VaultMismatch();
        if (shares < minShares) revert Slippage();
        // Split rounding. One share costs x / shares raw units at this deposit; the largest-remainder split moves at
        // most one share between lenders, so at most MAX_SHARE_VALUE raw units. A coarser price (for example an emptied
        // vault that still holds income or a donation) is refused. Real vaults with 6-decimal shares price one share
        // a little above one raw unit (interest accrued), so the bound is 10 rather than 1.
        if (shares * MAX_SHARE_VALUE < x) revert CoarseShares();

        // A lender whose part rounds to zero shares (possible only when x_i < MAX_SHARE_VALUE, since
        // floor(shares * x_i / x) >= 1 once x_i >= x / shares) does not become a holder: its x_i stays in the vault as
        // part of the other lenders' shares, and is recorded as its realized loss, so no principal is left without
        // shares and the split is exact.
        uint256[] memory s = _split(shares, xs);
        uint256 dust;
        for (uint256 i; i < lps.length; ++i) {
            address lp = lps[i];
            if (s[i] == 0) {
                dust += xs[i];
                realizedOf[lp] -= int256(xs[i]);
                emit DustLender(lp, xs[i]);
                continue;
            }
            _addHolder(lp);
            sharesOf[lp] += s[i];
            principalOf[lp] += xs[i];
        }
        totalShares += shares;
        totalPrincipal = P + x - dust;
        if (dust != 0) ISleeveFactory(factory).subExposure(address(v), dust);
        emit LentToVault(x, shares, lps.length);
    }

    // ------------------------------------------------------------------ recall and exit
    /// @notice Redeems up to r shares pro rata over every holder and returns the USDC to the shard as active capital.
    /// @dev Controller, or anyone once the sleeve is disabled or frozen. Redeems min(r, totalShares, maxRedeem);
    ///      reverts `Illiquid` if that is 0, `Slippage` below `minAssets`, `VaultMismatch` if the vault burned other
    ///      than the requested shares. On any revert nothing changes.
    /// @param r Shares to redeem.
    /// @param minAssets Fewest raw USDC accepted.
    /// @return redeemed Shares redeemed.
    /// @return assets Raw USDC returned to the shard.
    function recall(uint256 r, uint256 minAssets) external locked returns (uint256 redeemed, uint256 assets) {
        if (msg.sender != controller && !disabled && !ISleeveFactory(factory).frozen(address(this))) {
            revert NotController();
        }
        uint256 n = holders.length;
        uint256 S = totalShares;
        redeemed = _min(_min(r, S), vault.maxRedeem(address(this)));
        if (redeemed == 0) revert Illiquid();
        address[] memory lps = new address[](n);
        uint256[] memory held = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            lps[i] = holders[i];
            held[i] = sharesOf[lps[i]];
        }
        uint256[] memory part = _split(redeemed, held);
        assets = _redeem(redeemed, minAssets);
        uint256[] memory pay = _split(assets, part);
        _settleHolders(lps, part, pay);
        _returnToShard(lps, pay, assets, false);
        emit Recalled(msg.sender, redeemed, assets);
    }

    /// @notice Redeems up to r of the caller's own shares and returns the USDC to the caller's shard account as a
    ///         pending tranche (active 12 s later, as a deposit).
    /// @dev Any holder, at any time, including when disabled or frozen. Redeems min(r, own shares, maxRedeem); reverts
    ///      `Illiquid` if 0, `Slippage` below `minAssets`, `PendingCap` (from the shard) when the caller already has the
    ///      maximum pending tranches (retry after they activate, at most 12 s).
    /// @param r Shares to redeem.
    /// @param minAssets Fewest raw USDC accepted.
    /// @return redeemed Shares redeemed.
    /// @return assets Raw USDC credited to the caller's shard account.
    function exit(uint256 r, uint256 minAssets) external locked returns (uint256 redeemed, uint256 assets) {
        redeemed = _min(_min(r, sharesOf[msg.sender]), vault.maxRedeem(address(this)));
        if (redeemed == 0) revert Illiquid();
        address[] memory lps = new address[](1);
        uint256[] memory part = new uint256[](1);
        uint256[] memory pay = new uint256[](1);
        lps[0] = msg.sender;
        part[0] = redeemed;
        assets = _redeem(redeemed, minAssets);
        pay[0] = assets;
        _settleHolders(lps, part, pay);
        _returnToShard(lps, pay, assets, true);
        emit Exited(msg.sender, redeemed, assets);
    }

    /// @inheritdoc IUnlockCallback
    /// @dev OP_TAKE: burns x USDC claims held here and takes x tokens. OP_SETTLE: pays x tokens to the PoolManager and
    ///      mints x claims to the shard. Both net the sleeve's currency delta to zero.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert NotManager();
        (uint8 op, uint256 x) = abi.decode(data, (uint8, uint256));
        if (op == OP_TAKE) {
            manager.burn(address(this), id0, x);
            manager.take(asset, address(this), x);
        } else {
            manager.sync(asset);
            IERC20(Currency.unwrap(asset)).safeTransfer(address(manager), x);
            manager.settle();
            manager.mint(shard, id0, x);
        }
        return "";
    }

    // ------------------------------------------------------------------ views
    /// @notice Conservative value of n vault shares, raw USDC: min(previewRedeem, convertToAssets), 0 if either reverts.
    /// @param n Vault shares.
    function valueOf(uint256 n) public view returns (uint256) {
        if (n == 0) return 0;
        try vault.previewRedeem(n) returns (uint256 a) {
            try vault.convertToAssets(n) returns (uint256 b) {
                return a < b ? a : b;
            } catch {
                return 0;
            }
        } catch {
            return 0;
        }
    }

    /// @notice One LP's lending position.
    /// @param lp The LP.
    /// @return shares Vault shares owned.
    /// @return principal Cost basis, raw USDC.
    /// @return value Conservative value (`valueOf`), raw USDC.
    /// @return realized Crystallised gains minus losses, raw USDC.
    function positionOf(address lp)
        external
        view
        returns (uint256 shares, uint256 principal, uint256 value, int256 realized)
    {
        shares = sharesOf[lp];
        return (shares, principalOf[lp], valueOf(shares), realizedOf[lp]);
    }

    /// @notice Sleeve totals for reconciliation and reporting.
    /// @return shares Accounted shares (sum over holders).
    /// @return physicalShares Vault shares the sleeve actually holds.
    /// @return principal Outstanding cost basis, raw USDC.
    /// @return value Conservative value of the accounted shares, raw USDC.
    /// @return unattributedShares Shares held but owned by no LP (donations); never credited.
    /// @return unattributedAssets USDC tokens held at rest (donations); never credited.
    /// @return holderCount Number of holders.
    function totals()
        external
        view
        returns (
            uint256 shares,
            uint256 physicalShares,
            uint256 principal,
            uint256 value,
            uint256 unattributedShares,
            uint256 unattributedAssets,
            uint256 holderCount
        )
    {
        shares = totalShares;
        physicalShares = vault.balanceOf(address(this));
        principal = totalPrincipal;
        value = valueOf(shares);
        unattributedShares = physicalShares > shares ? physicalShares - shares : 0;
        unattributedAssets = IERC20(Currency.unwrap(asset)).balanceOf(address(this));
        holderCount = holders.length;
    }

    /// @notice Current holders (at most the shard's 32 accounts).
    function holderList() external view returns (address[] memory) {
        return holders;
    }

    // ------------------------------------------------------------------ internals
    /// @dev Redeems exactly `r` shares to this contract and returns the USDC received (measured). The vault must burn
    ///      exactly r shares.
    function _redeem(uint256 r, uint256 minAssets) internal returns (uint256 assets) {
        IERC4626 v = vault;
        IERC20 token = IERC20(Currency.unwrap(asset));
        uint256 s0 = v.balanceOf(address(this));
        uint256 a0 = token.balanceOf(address(this));
        v.redeem(r, address(this), address(this));
        if (s0 - v.balanceOf(address(this)) != r) revert VaultMismatch();
        assets = token.balanceOf(address(this)) - a0;
        if (assets < minAssets) revert Slippage();
    }

    /// @dev Removes `part[i]` shares from each holder and the proportional cost basis (all of it when the holder's
    ///      shares reach zero; otherwise floor(principal * part / shares), so rounding leaves cost basis with the
    ///      holder rather than inventing a gain). Records realized = paid - cost removed. Updates exposure.
    function _settleHolders(address[] memory lps, uint256[] memory part, uint256[] memory pay) internal {
        uint256 costOut;
        uint256 sharesOut;
        for (uint256 i; i < lps.length; ++i) {
            uint256 p = part[i];
            if (p == 0) continue;
            address lp = lps[i];
            uint256 sh = sharesOf[lp];
            uint256 pr = principalOf[lp];
            uint256 c = p == sh ? pr : pr * p / sh;
            sharesOf[lp] = sh - p;
            principalOf[lp] = pr - c;
            realizedOf[lp] += int256(pay[i]) - int256(c);
            costOut += c;
            sharesOut += p;
            if (sh == p) _removeHolder(lp);
        }
        totalShares -= sharesOut;
        totalPrincipal -= costOut;
        ISleeveFactory(factory).subExposure(address(vault), costOut);
    }

    /// @dev Converts `assets` USDC back to claims minted to the shard, then credits each LP its part.
    function _returnToShard(address[] memory lps, uint256[] memory pay, uint256 assets, bool pending) internal {
        if (assets != 0) manager.unlock(abi.encode(OP_SETTLE, assets));
        ISleeveShard(shard).lendCredit(lps, pay, pending);
    }

    /// @dev Largest-remainder split of x in proportion to w: floor(x w_i / W), then +1 to the largest remainders, ties
    ///      to the smaller index. Sums to x exactly when W > 0; part_i <= w_i whenever x <= W. x, w_i < 2^128 here
    ///      (vault shares and raw USDC), so x * w_i cannot overflow.
    function _split(uint256 x, uint256[] memory w) internal pure returns (uint256[] memory out) {
        uint256 n = w.length;
        out = new uint256[](n);
        uint256 W;
        for (uint256 i; i < n; ++i) {
            W += w[i];
        }
        if (x == 0 || W == 0) return out;
        uint256[] memory rem = new uint256[](n);
        uint256 tot;
        for (uint256 i; i < n; ++i) {
            out[i] = x * w[i] / W;
            rem[i] = x * w[i] % W;
            tot += out[i];
        }
        // At most n - 1 units remain; n <= 32, so the quadratic selection is bounded.
        for (uint256 k = x - tot; k > 0; --k) {
            uint256 best;
            uint256 bestRem;
            for (uint256 i; i < n; ++i) {
                if (rem[i] > bestRem) {
                    best = i;
                    bestRem = rem[i];
                }
            }
            rem[best] = 0;
            ++out[best];
        }
    }

    function _addHolder(address lp) internal {
        if (holderPos[lp] == 0) {
            holders.push(lp);
            holderPos[lp] = holders.length;
        }
    }

    function _removeHolder(address lp) internal {
        uint256 pos = holderPos[lp];
        uint256 last = holders.length;
        if (pos != last) {
            address moved = holders[last - 1];
            holders[pos - 1] = moved;
            holderPos[moved] = pos;
        }
        holders.pop();
        delete holderPos[lp];
    }

    function _min(uint256 a, uint256 b) internal pure returns (uint256) {
        return a < b ? a : b;
    }
}

interface IShardCurator {
    function curator() external view returns (address);
}

# RC1 lending sleeve: accounting rules (frozen before implementation)

Date: 2026-12-01. Branch `release/rc1-integrated` (worktree `../Piggybank-rc1`), from P3B-V1.1 `a9665fb`.

This document fixes the ownership, valuation, limit and failure rules for idle-capital lending **before** any adapter
code is written. The Rule-X research model (`ClaimsBookModel`, the frozen V4SIM book) defines no lending, so these rules
are new. Code that disagrees with this document is a bug in the code, not a change to the rules. If an integration
contradiction forces a rule change, it is recorded in section 9 with the reason, before the code changes.

## 1. Scope

- One lending sleeve per shard, created with the shard. One approved ERC-4626 vault per sleeve. The asset is the shard's
  funded asset (USDC, ERC-6909 id `id0`). The counter asset is never lent.
- No multi-protocol optimiser, no automatic rebalancing, no oracle, no performance fee.

## 2. Roles

| Role | Holder | May | May not |
| --- | --- | --- | --- |
| Factory admin (guardian) | Set at factory deployment. In any production design this would be a timelock | Approve a vault with a principal exposure cap; set the global maximum lend fraction; freeze any sleeve | Move tokens; change any LP balance; lend or recall |
| Controller | Named by the shard creator at creation; may be replaced by the curator | Lend within the limits of section 4; recall; disable its own sleeve | Choose which LPs are lent or by how much (section 3); lend from a frozen or disabled sleeve; touch committed, locked or owed assets |
| LP | Anyone holding sleeve shares | Exit its own lending position at any time the vault allows | Exit another LP's position |
| Anyone | | Recall pro rata when the sleeve is frozen or disabled (unwind) | |

The shard trusts only its own sleeve, which is a clone of fixed code set at shard creation. The shard never grants the
sleeve an allowance: it **pushes** exactly the amounts the shard itself computed.

## 3. Which LP capital is lent (shard-enforced)

A lend of `x` raw USDC is split over every live account in proportion to its **unlocked free USDC**
`un_i = free0_i − lock0_i` (pending tranches included). The split is floor plus largest remainder, ties to the
smaller slot index, so `Σ x_i = x` exactly. The split is computed by the shard, never supplied by the caller.

Never lendable:
- committed USDC (`E_i`, in open pools);
- locked USDC (`lock0_i`, queued exits);
- leaver payments not yet claimed (`owed`);
- the counter asset.

The shard checks `x_i ≤ un_i` for every account and reverts otherwise. After the debit, `free0_i` and `backing[0]` fall by
`x_i`, pending tranches are trimmed newest first (as in an exit), and the router capacity sum is adjusted.

**Lent USDC is not execution backing.** It leaves `backing[0]`, leaves every account's capacity and is not counted by
`_reconcile`. A quote can use recalled USDC only after the recall transaction has minted the claims back to the shard
and the shard has credited the accounts and reconciled.

## 4. Limits (sleeve-enforced, checked on every lend)

Let `U = Σ un_i` (shard view) and `P` the sleeve's outstanding principal (section 5). A lend of `x` requires:

1. the sleeve is enabled and not frozen, and its vault is still approved;
2. `(P + x) · 1e6 ≤ maxLendPpm · (U + P)`: at most `maxLendPpm` of the shard's uncommitted USDC is lent;
   `maxLendPpm ≤ factory.maxLendPpmCap`;
3. vault-wide exposure across all sleeves: `exposure[vault] + x ≤ exposureCap[vault]` (principal, not value, so share
   price manipulation cannot raise the room);
4. `x ≤ vault.maxDeposit(sleeve)`;
5. the shares received are at least the controller's `minShares`.

## 5. Ownership of lending positions (sleeve ledger)

Per LP address, the sleeve records:
- `shares_i`: vault shares owned;
- `principal_i`: cost basis in raw USDC.

Totals: `S = Σ shares_i`, `P = Σ principal_i`.

**Lend.** The vault returns `s` shares for `x` assets. The shares are counted by the sleeve's share-balance change, not
the return value. `s` is split over the lent accounts in proportion to `x_i`, floor plus largest remainder, ties to
the earlier account in the shard's slot order, so `Σ s_i = s` exactly. Then `shares_i += s_i` and
`principal_i += x_i`.

**Recall, pro rata (controller, or anyone while frozen or disabled).** To recall `r` shares:
1. `r' = min(r, vault.maxRedeem(sleeve), S)`. If `r' = 0`, revert `Illiquid`: nothing changes.
2. The vault pays `X` assets, measured by the sleeve's asset-balance change.
3. `r'` is split over the holders in proportion to `shares_i` (largest remainder; parts never exceed `shares_i`).
4. `X` is split over the same holders in proportion to their `r'_i` (largest remainder).
5. Each holder's principal falls by `floor(principal_i · r'_i / shares_i)`, or by all of it when `r'_i = shares_i`.

**Exit, own position (the LP).** The same as a recall, restricted to the caller's shares: all of `X` goes to the caller.

**Credit.** The sleeve mints `X` USDC claims to the shard, then calls the shard to credit each holder `X_i`.
- A recall is credited as **active** USDC.
- An LP's own exit is credited as a **pending tranche** (12 s activation, as a deposit), so an LP cannot time a
  self-recall in front of a quote. If the LP is at its pending-tranche cap, the exit reverts `PendingCap`; it succeeds
  once a tranche activates, at most 12 s later.
- No new 24-hour lot is created: recalled USDC is the LP's own, already-deposited capital. The lots of its original
  deposit still bound instant exits.
- A credit clears the account's `leaving` flag, as a deposit does.

**Gains and losses.**
- Each holder's lending result is the vault share price movement on its own shares, crystallised at recall or exit as
  `X_i − Δprincipal_i`.
- Gains go only to holders, by shares. A newcomer's capital is lent at the share price of its lend, so it cannot earn
  income accrued before it was lent.
- Losses fall only on holders, by shares. No in-shard balance, pool part, queued exit or other LP's position is debited
  for a lending loss. There is no insurance, socialisation or reserve.
- Leaving LPs keep their shares, and their accrued gains or losses, until they exit them.

**Rounding.** Every split above is exact in total, so rounding moves at most 1 raw unit (share or asset) per holder per
operation between holders and creates no unowned balance. Vault-side rounding (ERC-4626 floors shares on deposit and
assets on redeem) falls on the depositing or redeeming holders, because measured balances are what is split.

**Unattributed balances.** Vault shares or USDC sent to the sleeve by anyone other than the vault in an operation are
not credited to any LP. They are reported (`unattributedShares`, `unattributedAssets`) and never enter a split.

## 6. Valuation (reporting only)

- Value of `n` shares: `min(vault.previewRedeem(n), vault.convertToAssets(n))`, or 0 if either call reverts.
- Valuation never feeds capacity, backing, limits, splits or exits.
- Exposure limits use principal (section 4).

## 7. Failure rules

| Situation | Rule |
| --- | --- |
| `maxRedeem` is 0, the vault is paused or the redeem reverts | Recall or exit reverts (or `Illiquid`); the shard and every account are unchanged. In-shard USDC, pools and queued exits are unaffected. The lent part of an LP's exit waits for the vault |
| Partial liquidity | Only `min(requested, maxRedeem)` shares are redeemed; the rest stay owned as before |
| Vault takes a different asset amount than `x`, or burns a different share amount than requested | Revert (`VaultMismatch`) |
| Vault reenters the sleeve | Revert (transient reentrancy lock) |
| Vault `asset()` is not the shard's USDC token (including a look-alike token with other decimals) | Cannot be approved (factory check) or used (sleeve check, every lend). Share decimals are not checked: no computation uses them (amounts are measured balances and vault conversions) |
| Freeze (admin) or disable (controller) | No new lend. Recall becomes callable by anyone. LP exits remain open |
| A holder vacates or is displaced | Not possible while `shares_i > 0`: the shard refuses |

## 8. Invariants to test

- **L1.** Physical vault shares of the sleeve ≥ `S`. The difference is the reported unattributed shares.
- **L2.** `S = Σ shares_i` and `P = Σ principal_i` over the holder list. The holder list has no duplicates and no
  zero-share holders.
- **L3.** Shard: physical USDC claims ≥ `backing[0] + owed[0]` after every operation (unchanged from P3B-V1.1).
- **L4.** For every LP, entitlement = in-shard free USDC + pool parts + owed + the value of its sleeve shares. The sum over
  LPs equals the shard's accounted USDC plus the value of `S`, with the rounding of section 5.
- **L5.** No lend debits `E`, `lock0` or `owed`. No recall or exit changes another LP's shares (exit), or changes them
  other than pro rata (recall).
- **L6.** A failed recall or exit leaves every shard and sleeve variable unchanged.
- **L7.** `exposure[vault] = Σ P` over the sleeves using it.

## 9. Changes after freezing

- **A-1 (2026-12-01, before any code).** Section 7 required the vault's decimals to equal the asset's. Real ERC-4626
  vaults often have share decimals larger than the asset's (for example 18-decimal shares over 6-decimal USDC, or the
  OpenZeppelin decimals offset), and no computation in these rules uses share decimals. The rule now checks the
  identity of `asset()` instead, which also rejects a look-alike asset with different decimals.
- **A-2 (2026-12-01, after implementation; found by the deep invariant campaign).** Section 5 claimed rounding moves at most
  1 raw unit between holders. That holds only if one vault share is worth at most 1 raw unit. Counterexample: after
  everything was recalled, simulated income stayed in the emptied mock vault, so the next deposit minted fewer shares
  than raw units lent. The split gave a small lender 0 shares for its USDC, leaving it a holder with principal but no
  shares (`invariant_sleeveLedger`, "L2 zero-share holder"). New rule: a lend reverts `CoarseShares` unless the vault
  mints at least one share per raw unit lent. Then every lender receives at least x_i shares, and the split moves at
  most one share (at most 1 raw unit of value at the deposit price) between lenders.
- **A-3 (2026-12-01; integration contradiction found before the real-vault test).** A-2 would refuse every lend into the
  verified real vault, Euler EVK eUSDC-1 on Unichain: its shares have 6 decimals and one share was worth 1.108 raw USDC
  at the pinned block. A-2 is replaced by two rules:
  1. A lend reverts `CoarseShares` if one share costs more than `MAX_SHARE_VALUE` = 10 raw units at the deposit price,
     so the split's rounding moves at most 10 raw units between lenders.
  2. A lender whose part rounds to zero shares is not made a holder. That can only happen when x_i < 10 raw units,
     because floor(shares · x_i / x) ≥ 1 once x_i ≥ x / shares. Its x_i stays in the vault as part of the other
     lenders' shares and is recorded as its realized loss, so no principal is left without shares.
  Sleeve principal and exposure exclude that dust; Σ principal + dust = x.


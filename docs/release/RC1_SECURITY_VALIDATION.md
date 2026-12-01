# RC1 security and invariant validation

This is test evidence for code that is **not audited**. A passing suite shows the listed properties hold on the
tested sequences. It is not a proof, and it is no reason to call the code secure.

Run commands (`script/rc/test_rc.sh` runs `forge test` on `test/rc/` with the default compiler profile):

```sh
sh script/rc/test_rc.sh                                                     # RC1 default suite
FOUNDRY_PROFILE=deep sh script/rc/test_rc.sh --match-contract RcInvariantTest   # 1,000 runs x 256 calls
UNICHAIN_RPC_URL=https://mainnet.unichain.org sh script/rc/test_rc.sh --match-contract RcUnichainForkTest
RC1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh script/rc/test_rc.sh --match-contract RcGasBench --isolate
forge test                                                           # whole project, default profile
```

## Suites

| Suite | Tests | What it shows |
| --- | --- | --- |
| `RcLedgerModelDifferential` | 3 | The RC ledger equals the frozen Rule-X model (`ClaimsBookModel`). It covers 15,000 randomized operations (15,816 calls, 2,024 pending-cap and 2,239 lot-cap refusals, 1,708 fund-up-to calls) and all 17,635 records of the research fixture (5,401 fundings, 5,396 settlements, 53 full-state comparisons). A one-unit corruption of the fixture is detected |
| `RcLending` | 27 | The lending matrix of the accounting spec (below) |
| `RcIntegration` | 13 | Multi-hook, multi-shard and adversarial integration on a real PoolManager |
| `RcInvariant` | 3 invariants | Random interleavings of deposits, exits, routed swaps through two hooks across two lending shards, buy-backs, recovery, lends, recalls, own exits, simulated income and loss, illiquidity and clock moves |
| `RcUnichainFork` | 2 | The full lifecycle and multi-shard funding against the canonical Unichain PoolManager, with real USDC and WETH, at the repository pin |
| `RcUnichainVaultFork` | 2 | The sleeve against a real ERC-4626 vault, Euler EVK eUSDC-1, on a fork pinned at block 65,368,411 (parent hash checked). Covers lend with measured shares, a warped month of the vault's own interest model, an own exit, a pro-rata recall, attribution, and recall bounded by `maxRedeem` |
| `RcGasBench` | 4 (opt-in) | Gas and accessible capital (`RC1_GAS_AND_SCALABILITY.md`) |

## Invariants

The campaign ran 1,000 runs × 256 calls (256,000 calls per invariant), with `fail_on_revert` and 0 unexpected reverts.

| Invariant | Statement | Result |
| --- | --- | --- |
| Backing (L3) | A shard's physical claims ≥ accounted backing + unclaimed leaver payments, per asset | PASS |
| Account identity | Σ free USDC + unfilled pool USDC = accounted USDC backing | PASS |
| Sleeve ledger (L1, L2, L5, L7) | Physical shares ≥ accounted shares; totals equal per-holder sums; no duplicate or zero-share holder; every holder is a live account of its shard; no USDC at rest in the sleeve; vault-wide exposure = Σ principal | PASS after fix F-RC1-1 |
| Lent USDC is not backing | Active capacity ≤ unlocked in-shard USDC; lent principal is outside backing | PASS |

**Handler activity.** The first version never ran exits, because random LP picks were rarely accounts. Exit actions
now target existing accounts and holders. In a default-profile run, every action kind executed in each logged run,
except `request`: inside a 24-hour lot a queued exit is limited to zero by design.

## Findings

| Id | Finding | Status |
| --- | --- | --- |
| **F-RC1-1** | **Coarse vault shares could give a lender zero shares for its USDC.** After a full recall, income left in an emptied vault priced shares below one per raw unit. The largest-remainder split then gave a small lender 0 shares while debiting its USDC, leaving a holder with principal and no shares. Found by the deep invariant campaign | **Fixed.** First fix `0a5d98e` (spec A-2: shares ≥ raw units lent). It was too strict for the real Euler eUSDC-1 vault (6-decimal shares at 1.108 raw each), so it was replaced by spec A-3: refuse when one share costs > 10 raw units, and record a zero-share lender's < 10 raw as its realized loss, never leaving principal without shares. Tests `test_coarseShares_refused`, `test_sixDecimalShares_dustLenderAccounted` |
| F-RC1-2 | Under via-IR, `vm.warp(block.timestamp + Δ)` in loops did not advance time in tests | Fixed in the RC1 tests (`vm.getBlockTimestamp()`). The same pattern is in P3B-V1.1's W1 helper; its 31-lot state is unverified there |
| F-RC1-3 | Lending does not re-sync the router, so the shard's weight stays stale-high until a sync or a swap touching the shard | Documented. A stale-high weight cannot overfund: the drawn shard funds only its real capacity (`test_staleHighWeight_cannotOverfund`). The demo re-syncs after lend and recall |
| F-RC1-4 | A pro-rata recall by the controller credits active USDC immediately, so a controller could time it | Accepted and documented (controller is a permissioned role). An LP's own exit is credited as a pending tranche |
| F-RC1-5 | Lend and recall gas is O(holders): 3.9M gas for a first lend over 32 LPs | Documented. Within the 15M envelope; not optimised |

## Required failure tests (brief §7)

| Category | Test(s) |
| --- | --- |
| Stale state | `test_staleWeightAfterLend_resyncedBySell`, `test_staleHighWeight_cannotOverfund`; deadlines in `test_lapseReturnsReservationToFunders`, `test_recoverSettlesInKind` |
| Reentrancy | `test_reentrancy_blocked`: a vault reentering the sleeve through `recall`, `exit` or the shard's sleeve-only credit |
| Malicious adapters or vaults | `test_vaultTakesLess_reverts`, `test_vaultBurnsMore_reverts`, `test_unexpectedReturnValues_ignored`, `test_suspendedRedeem_reverts_nothingChanges`, `test_wrongAssetVault_refused` |
| Duplicate quote submission, double settlement | `test_duplicateQuoteAndDoubleSettlement_refused` |
| Incorrect asset decimals | `test_wrongAssetVault_refused`: a look-alike 18-decimal "USDC" vault cannot be approved. Hook and shard asset ids are immutable (`test_assetIdentityFixed`) |
| Incorrect share pricing | `test_sharePriceManipulation` (donation → `Slippage`; donated shares unattributed), `test_coarseShares_refused`, `test_valuation_conservativeAfterLoss` |
| Liquidity exhaustion | `test_competingRequest_refusedAtomically`, `test_lentUsdcIsNotExecutionBacking`, `test_illiquid_revertsChangesNothing_tradingAndExitsContinue`, `test_partialLiquidity_recallsOnlyAvailable` |
| Partial withdrawals | `test_partialWithdrawals`, `test_partialLiquidity_recallsOnlyAvailable`, `test_exit_pendingCapDelaysAtMost12s` |
| Cross-shard contention | `test_crossShardContention`, `test_multiShard_routedAcrossLendingShards`, `test_fork_multiShard` |
| Permission and role boundaries | `test_roleBoundaries`, `test_permissionBoundaries`, `test_freezeAndDisable`, `test_limits`, `test_vacateBlockedWhileHoldingShares` |

## Lending matrix (accounting spec §8)

| Requirement | Test |
| --- | --- |
| Normal positive yield, attributed by shares | `test_positiveYield_attributedByShares` |
| Zero yield | `test_zeroYield_noGainNoLossBeyondVaultRounding` |
| Negative asset-value change; losses only on holders | `test_loss_fallsOnlyOnHolders`, `test_valuation_conservativeAfterLoss` |
| A new LP cannot capture accrued income | `test_newcomerCannotCaptureAccruedIncome` |
| A leaving LP keeps its entitlement | `test_leavingLpRetainsLendingEntitlement` |
| Partial redemption; `maxWithdraw = 0`; pause or suspension | `test_partialLiquidity_recallsOnlyAvailable`, `test_illiquid_…`, `test_suspendedRedeem_…`, `test_limits` (deposits paused) |
| Never lends committed, locked or owed USDC | `test_neverLendsCommittedOrLockedUsdc` |
| Lent USDC is not execution backing; recalled USDC usable only after reconciliation | `test_lentUsdcIsNotExecutionBacking`, `test_exit_ownSharesOnly_creditedAsPending` |
| Simultaneous hook demand and LP exits | `test_simultaneousHookDemandAndExits` |
| Rounding cannot create unowned balances; conservation | `testFuzz_lendRecallConservation` (1,000 runs), invariant L2 |
| External failure cannot consume trading capital | `test_illiquid_revertsChangesNothing_tradingAndExitsContinue` |

## Not covered

- No audit.
- No formal verification.
- No mutation campaign on `src/rc/`.
- The real vault is exercised only on a local fork. Its illiquidity is not forced; `maxRedeem` is read, and the mock covers illiquid behaviour.
- No oracle or price source.
- CE-5 (draw steering) and CE-4 (slot holding) from P3B-V1.1 are unresolved.

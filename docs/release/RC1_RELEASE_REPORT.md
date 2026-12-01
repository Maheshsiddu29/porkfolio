# Porkfolio RC1: release report

Date: 2026-12-01. Branch `release/rc1-integrated` (worktree `../Piggybank-rc1`), from P3B-V1.1 `a9665fb`.
Machine-readable evidence: `data/rc1/RC1_RELEASE_MANIFEST.json` (built by `script/rc/release_gates.sh`).

**Status: PARTIAL.**
- The integrated local release candidate, the lending sleeve, the demo, and the mainnet-fork and real-vault tests are
  complete and verified locally.
- Two property groups carried over from P3B-V1.1 still fail: router fairness (CE-5) and useful capital.
- The economic and historical workstreams report their own status (sections 6 and 7).
- Nothing is production-ready, nothing is audited, and nothing was deployed or broadcast.

## 1. What was built

| Component | Where | Notes |
| --- | --- | --- |
| Exact Rule-X shard (ledger + custody) | `src/rc/RuleXLedger.sol`, `src/rc/RuleXShard.sol` | P3B-V1.1 ledger, unchanged on every model operation (differential below). Real PoolManager ERC-6909 custody, 90% exposure limit (u = 900,000 ppm), 24-hour deposit lots, 12-second activation, queued exits at 1 hour, admission rules (≤ 32 LPs, 2 pending tranches, 1,000 USD minimum) |
| Capital router | `src/rc/CapitalRouter.sol` | Fenwick sortition, unchanged |
| Two independent v4 hooks | `src/rc/RoutedShardHook.sol` | Custom-curve sells and buy-backs; R-O, R-H routing. Admin-set price (no oracle) |
| Factory | `src/rc/ShardFactory.sol` | Clones, registries, vault allowlist with principal exposure caps, sleeve freeze |
| **ERC-4626 lending sleeve** | `src/rc/LendingSleeve.sol` | One per shard. Rules frozen before code in `RC1_LENDING_ACCOUNTING_SPEC.md`, with three recorded amendments |
| Demo | `script/rc/`, `data/rc1/demo/` | Staged walkthrough on anvil (local and Unichain fork), recorded and reproducible |
| Dashboard | `../Piggybank-rc1-dash`, `frontend/rc1-dashboard/` | Static replay of the recorded run; separate Security & Verification page |

## 2. Requirement status (brief §1 to §9)

| Requirement | Status | Evidence |
| --- | --- | --- |
| Multiple independent v4 hooks | PASS | Two hooks with their own pools on one reserve: `RcIntegration`, `RcUnichainFork`, demo |
| Real PoolManager ERC-6909 accounting and settlement | PASS | All tests use the real PoolManager; the fork tests use the canonical Unichain deployment |
| Exact per-quote original-funder attribution | PASS | `RcLedgerModelDifferential` (15,000 operations, 17,635 fixture records); funder parts in integration tests and the demo |
| 90% exposure limit, 24-hour tenure | PASS (as implemented in the model) | Ledger constants; differential |
| Exact integer conservation and rounding | PASS | Account identity invariant; lending fuzz; spec §5 and amendments |
| No double funding or double settlement | PASS | `test_duplicateQuoteAndDoubleSettlement_refused` |
| Permissionless, recoverable LP exits | PASS for in-shard exits (redeem, request/complete, release, recover, lapse are open to anyone). Lent capital exits only when the vault allows (`Illiquid` otherwise) | `test_illiquid_…`, `test_leaverReleasesItsPart`, `test_recoverSettlesInKind` |
| Multi-vault funding only with atomicity | PASS | Refused routed quotes leave every shard unchanged (`test_competingRequest_refusedAtomically`, `test_crossShardContention`) |
| Shard routing with on-chain validation | PASS for safety (P3B-V1.1). **FAIL for fairness (CE-5)**, unresolved | P3B-V1.1 decision report |
| P3B-V1.1 unresolved items | F-1 (EIP-170) **resolved**; F-2 (stale weights after mode 0 sells) **resolved**; CE-4, CE-5, CE-6, CE-7 **unresolved** | `RC1_GAS_AND_SCALABILITY.md` |
| Gas and accessible capital measured independently | Measured | `data/rc1/RC1_GAS.json` |
| Lending sleeve, end to end | PASS (local and fork) | `RcLending` (28), invariants, `RcUnichainVaultFork` |
| Lending yield attribution proofs (brief §2) | PASS on the tested sequences | `RC1_SECURITY_VALIDATION.md`, lending matrix |
| Real eligible ERC-4626 vault on a pinned fork | PASS: Euler EVK eUSDC-1, verified by the historical workstream; lend, accrue, exit and recall on a fork | `RcUnichainVaultFork`; `../Piggybank-rc1-hist` |
| Unichain mainnet-fork verification (brief §3) | PASS for the listed flows on a local fork | `RcUnichainFork`, `RcUnichainVaultFork`, fork-mode demo |
| Historical dataset and replay (brief §4) | See section 7 | `../Piggybank-rc1-hist` |
| Economic backtests (brief §5) | See section 6 | `../Piggybank-rc1-econ` |
| Demo (brief §6, presentation directive) | PASS | `RC1_DEMO.md`, dashboard |
| Smoke and security gates (brief §7) | See section 4 and the manifest | `RC1_SECURITY_VALIDATION.md` |

## 3. Architecture changes and findings

- **Lending sleeve accounting.** Frozen before code. It has three amendments:
  - A-1: the vault is checked by asset identity, not share decimals.
  - A-2: added after the deep invariant campaign found **F-RC1-1**. Coarse vault shares could give a lender zero shares
    for its USDC.
  - A-3: replaced A-2 when the real Euler vault showed A-2 would refuse every lend into a 6-decimal-share vault.
- **Shard size.** `fundFill` and `reserve` were removed, and the shard is built at 200 runs, so it is deployable
  (22,456 bytes). Hooks reserve exactly through `reserveUpTo`; the result is identical whenever capacity suffices.
- **Hook.** The admin is a constructor argument, because CREATE2 deployment would otherwise make the deployer contract
  the admin. Caller-named sells re-sync router weights (F-2).
- **Test harness.** Under via-IR, `vm.warp(block.timestamp + Δ)` in loops did not advance time (F-RC1-2). The RC1 tests
  were corrected. P3B-V1.1's W1 helper uses the same pattern, so its "31 lots" state is unverified.
- **No accounting contradiction** was found that required a different architecture.

## 4. Validation

Gate results are in the manifest; they are generated from logs, not typed. Commands:

```sh
UNICHAIN_RPC_URL=https://mainnet.unichain.org sh script/rc/release_gates.sh
```

Gates ran at `2428155` in a clean detached worktree with the pinned libraries copied in (logs in `data/rc1/gates/`).

| Gate | Command | Status | Passed / failed / skipped |
| --- | --- | --- | --- |
| fmt | `forge fmt --check src/rc test/rc script/rc` | PASS | — |
| build_sizes | `forge build src/rc --sizes` (EIP-170) | PASS | — |
| rc_default | RC1 suite (`script/rc/test_rc.sh`) | PASS | 51 / 0 / 4 |
| rc_invariant_deep | Deep invariants (1,000 runs x 256 calls) | PASS | 3 / 0 / 0 |
| rc_gas_bench | Gas benchmark (`--isolate`) | PASS | 4 / 0 / 0 |
| rc_fork | Unichain fork: lifecycle, multi-shard, real Euler vault | PASS | 4 / 0 / 0 |
| demo_local | Demo (`MODE=local`) | PASS | — |
| demo_repro | Demo reproducibility vs the committed recording | PASS | 1 / 0 / 0 |
| full_project | Whole project `forge test` (with UNICHAIN_RPC_URL) | FAIL (pre-existing only) | 1031 / 2 / 43 |

- `rc_default`'s 4 skips are the opt-in gas benchmark, run separately (`rc_gas_bench`).
- `full_project`'s 2 failures are `test_fork_sharedCoreSwapGas` and `test_fork_staticModeSwapGas` in
  `test/fork/UnichainIntegratedSwap.t.sol`. That suite is from the older share-vault generation and forks the live
  latest block (it is unpinned on this lineage). Both fail identically on the untouched baseline `a9665fb`
  (`data/rc1/gates/baseline_a9665fb_UnichainIntegratedSwap.log`). They are **pre-existing** and not caused by RC1, but
  they are failures and are not counted as passes.
- `full_project`'s 43 skips are opt-in benchmark, fixture and fork suites of earlier phases. Skipped is not passed.
- Earlier in the sprint, without the RPC, the whole-project suite ran 1,020 / 0 / 53 on the tree before A-3. That run is
  superseded by this one.

## 5. Gas and scalability (summary)

- W1 (P = 16, routed, 31 lots and 2 pending tranches per LP) costs 947,733 gas, within the 1M budget.
- At P = 32 it costs 1,440,344.
- A lending sleeve adds about 23 gas to the swap path.
- Lend and recall cost O(holders): 3.9M gas at 32 LPs.
- One quote reaches at most 4 shards (576,000 USDC at 4 × 16 × 10,000), and less by u × the amount lent.
- Details: `RC1_GAS_AND_SCALABILITY.md`.

## 6. Economic backtest

**Pending.**
- Workstream: `../Piggybank-rc1-econ`, branch `research/rc1-econ-backtest`, from the frozen V4SIM `37f8c40`.
- The preregistration was committed before any comparison run (`7cac349`,
  `docs/research/rc1/RC1_ECON_PREREGISTRATION.md`).
- Comparison runs were still in progress when this report was written. Their results, with the confirmation that the
  frozen and holdout files are byte-identical, will be added here when the workstream reports.
- No economic result is claimed in this report.

## 7. Historical dataset

Workstream `../Piggybank-rc1-hist`, branch `research/rc1-historical`, commits `10c32de`, `187062c`, `ebb21d9`. Report:
`docs/release/RC1_HISTORICAL_DATASET.md` in that worktree. Status: **H1 to H4 PASS**, with the limitations below.

**H1, deployment.**
- Canonical Unichain v4 addresses (PoolManager `0x1F98…0004`, PositionManager, StateView, Quoter, Universal Routers,
  Permit2) were checked against the Uniswap deployments page and on chain at block 65,368,411 (finalized; hash
  `0x139d…cfd4`, parent `0x3a36…dbc9`).
- Circle USDC and WETH9 were verified the same way.

**H2, vault.**
- Selected: Euler EVK eUSDC-1, `0x6eAe…82Ba`. Asset is USDC; shares have 6 decimals; 1.108125 USDC per share.
- Total assets 39,880.78 USDC; cash (withdrawable now) 26,876.40 USDC; supply cap 150M.
- It is the only eligible USDC ERC-4626 vault on Unichain with meaningful size and open deposits.
- **Risks:**
  - small size;
  - borrowers can draw cash to zero;
  - the governor is a 3-of-9 Safe with no timelock observed, and its hook settings can disable deposits and
    withdrawals;
  - the factory has pause roles, two of them held by EOAs;
  - collateral and oracle risk;
  - a 10% interest fee.
- Observed share-price series: 337 hourly points over 14 days, +477.6 ppm. This is realized history, not a forecast.
- The workstream asked whether 18-decimal-share vaults are excluded. They are not: spec amendment A-1 checks asset
  identity. They were rejected for other reasons (no deposit capacity, or negligible size).

**H3, dataset.**
- Blocks 64,158,812 to 65,368,411 (14 days).
- 199,178 Swap events in 35 USDC/ETH and USDC/WETH pools (6 unhooked, 29 hooked), out of 918,693 events across 288
  pools.
- File SHA-256 `a7d66220…fd52`; a manifest records every file and script hash.
- 200 sampled receipts.
- Observed:
  - one unhooked 0.05% pool carries 99.7% of 25.46M USDC notional;
  - all hooked pools together about 17.7k USDC;
  - median trade 103 USDC, p99 924 USDC, maximum 46,355 USDC;
  - median transaction fee about 0.001 USDC.

**H4, reproducibility and replay.**
- A 20,000-block sub-range re-extracted to identical files.
- 20 of 20 sampled transactions replayed on forks, re-emitting identical Swap fields.
- A one-unit fixture change is detected.

**Limitations.**
- Pools that did not trade in the window are not discovered.
- The full-range extraction ran once.
- The swap `sender` is a router, not the trader.
- Historical AMM swaps do not reveal unobserved RFQ demand or what a Porkfolio hook would capture. The workstream's
  size-fit counterfactual (99.98% of trades fit a 10k USDC capital at a 90% cap) is labelled counterfactual and is not
  demand evidence.

## 8. Residual risks and tests not run

- No audit, formal verification or mutation campaign on `src/rc/`.
- No oracle: hook prices are admin-set. The RC is a test-grade hook design for a fork or a local chain.
- Router fairness CE-5 and slot holding CE-4 are unresolved. Useful capital is limited to 4 shards per quote.
- The factory admin is a single account.
- The controller's pro-rata recall can be timed.
- Real-vault illiquidity was not forced on the fork (only `maxRedeem` was read).
- Lending gas grows with the number of holders.
- Public RPC: the fork tests depend on a public endpoint's archive state.
- The demo uses TEST tokens, a mock vault with simulated income and a scripted price move. All are labelled.

## 9. Next actions requiring owner approval

- Review spec amendments A-1 to A-3 and finding F-RC1-1.
- Decide on CE-5 and CE-4: accept them or require a design change.
- Choose a price source before any non-local use.
- Approve or refuse any public deployment, testnet broadcast or publication. None is authorized by the sprint brief.
- Decide whether to merge any of the four branches. Nothing was merged.

STOPPED: no push, merge, PR, deployment, or publication performed.

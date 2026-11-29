# P3A baseline reconciliation: the evaluated research mechanism against the Porkfolio Solidity code

Date: 2026-11-29. Owner decision: P3 engineering approved. **Not** an authorisation for deployment, testnet
broadcasting, merging or publication.

## Summary

- **Starting point:** the reviewed production baseline is local `main` at `0239f5d` (C01-C04 merged).
  `SharedCommitmentVault` and its two independently operated hooks (`HookA_DynamicFee`, `HookB_BoundedImpact`) are
  the implementation starting point, as instructed.
- **What exists in Solidity:**
  - a physically backed shared reserve held as PoolManager ERC-6909 claims;
  - two-token in-kind LP deposits and exits;
  - independent curator, hook and authorization controls;
  - backing preserved across several hooks.
- **The LP entitlement the research evaluated does not exist in Solidity.** That is rule X with the 86,400 s deposit
  lots: per-owner token accounts, proportional per-quote funding, per-quote claims of the original funders, leaver
  release, terminal recovery and the holding-period floor. It exists only in Python (`simulations/v4sim/p2/claims.py`
  at the P2-5B freeze `2778d87`).
- **The vault's LP model is exactly what the research used as its vulnerable control (rule D).** It is pro-rata
  non-transferable shares with a FIFO withdrawal queue.
- **Replacing it is a redesign of vault storage and claim representation,** and the vault has 425 B of headroom above
  the project's size policy. Following the brief, P3A therefore makes **no production `src/` change**. It delivers an
  executable Solidity specification (`test/model/ClaimsBookModel.sol`). On an inspected val3 world it reproduces the
  frozen Python book exactly: 60,148 records, every split, exit, lock and release.
- **The architecture choices are in `P3A_IMPLEMENTATION_PLAN.md`.**

## 1. Repository and branch provenance

| Item | Value |
| --- | --- |
| Repository | `Piggybank` (Porkfolio Solidity), worktree `../Piggybank-p3a` |
| P3A branch | `impl/p3a-solidity-baseline`, created from local `main` `0239f5d` ("docs: close C04 integration and capital-cap review") |
| User's main checkout | `phase-3-c05-security-validation` at `e704cf7`, with untracked `.codex/`, `AGENTS.md`, `Dune txn datasets/`, `docs/audit/`, `q01-worktree/`; untouched |
| Reviewed production baseline | local `main` `0239f5d`: C01 (vault getters behind `extsload`), C02 (room admission, expiry ring), C03 (bond escrow, `CommitmentAuthorizer`), C04 (independent Hook C integration test, capital-cap research), each closed with owner review |
| Remote | `origin/main` = `origin/phase-1b-2-4-auth-security-closure` = `5489b70` (Phase 1B-2.4). Local `main` is ahead and was never pushed |
| Toolchain | Foundry 1.7.1, solc 0.8.26, Cancun, via-IR, `bytecode_hash = none`; vault at 200 optimizer runs, everything else 44,444,444 |

### 1.1 Branches not in `main` (none merged by P3A)

All branch from `main` `0239f5d`. "src" lists production files the branch changes.

| Branch (tip) | Ahead of main | Content | src | Status |
| --- | ---: | --- | --- | --- |
| `phase-3-c05-security-validation` (`e704cf7`) | 12 | C05-A tests (68 mutants); C05-B: escrow payer consent (F-C05-1 **High**) `9e3f93e`, bonded deploy and verify, `EscrowKeeper`, fork pin; A2 research test | `BondEscrow`, `CommitmentAuthorizer` and their interfaces | **Unmerged security candidate.** PARTIAL; owner choice A1 / A3 / disclosure pending |
| `research/c05c-financial-architecture` (`0013746`) | 22 | Exact Python finance model; research premium escrow, edge vault and cutoff governor (test-only) | as C05 | Research only |
| `impl/arc03-atomic-vault-v2` (`8e6f338`), `impl/arc06a-…` (`b474a78`), `impl/arc06b-cap-continuity` (`42e14a4`) | 44-52 | `AtomicVault` V2, `AtomicVaultLens`, `TieredGovernor`; withdrawal-relative caps | AtomicVault line | Unmerged implementation candidate (awaiting owner) |
| `impl/v3a01-shared-capital` … `impl/v3a02d-governance-closure` (`3ef3603`) | 47-61 | V3 line: `src/v3/V3Vault.sol` (multi-asset, pro-rata shares, coverage rule, reservations), `V3RiskEngine`, hooks `OracleSpreadHook` and `StablePegHook`, `DualSourceAssetOracle`, timelock | `src/v3/*` and the above | Unmerged implementation candidate. A02D is the research's "A02D semantics" |
| `research/v3e04-…`, `research/v4sim-economic-simulator` (`37f8c40`) | 71, 148 | Gas attribution; the V4SIM simulator and P2-x results (frozen) | none beyond v3a02d | Research. **Not modified by P3A** |
| `audit/a01-execution-audit` (`c1461e0`) | 66 | Execution and financial audit documents | none | Docs |
| `product/sdk01-viem-sdk` (`bcd644f`) | 50 | TypeScript SDK for the AtomicVault V2 line | AtomicVault line | Product prototype |

**Consequences for P3B:**
1. **Unmerged High fix.** `main` does not contain C05-B's escrow payer-consent fix. A P3B started from `main` alone
   inherits that known High finding in `BondEscrow` (risk ER-9).
2. **The research benchmarked a different vault.** The research's reference production semantics ("A02D", quoted in
   `claims.py` as `src/v3/V3Vault.sol`) are those of the **unmerged V3 line**, not of `SharedCommitmentVault`:
   - instant exit when the coverage rule allows, otherwise a queued exit maturing after 3,600 s;
   - one reservation per hook and asset;
   - a coverage rule B ≥ R + W.

   `SharedCommitmentVault` has a FIFO queue processed against free inventory, any number of allocations, and room
   admission. Section 6 lists the differences.
3. **No INDEX, AtomicVault or V3 mechanism is assumed to exist** in the starting point.

## 2. What the production Solidity baseline contains (`main` `0239f5d`)

| Contract | Role | Lines |
| --- | --- | ---: |
| `SharedCommitmentVault` | Two-asset reserve held as PoolManager ERC-6909 claims. Pro-rata non-transferable shares; FIFO withdrawal queue; curator allocations with expiry ring, room admission, per-hook, curator and vault flow and exposure caps; buffer and inventory floors; oracle risk boundary; fee realisation from the escrow | 1,991 |
| `HookA_DynamicFee`, `HookB_BoundedImpact` (+ `BaseCompatibleHook`, `CumulativePricing`) | The two independently operated v4 hooks; sell from their own allocations inside `beforeSwap` through `exchange` | 258 / 319 (+492, 195) |
| `CuratorAuthorization`, `CommitmentAuthorizer` | Authorization modules (EIP-712 curator instructions; bonded authorization) | 254 / 119 |
| `BondEscrow` | Reservation bonds and fees outside the vault's backing | 638 |
| `VaultGovernor` | Delayed owner | 283 |
| `PriceRiskAdapter`, `ReferenceBracket`, `VaultRiskBoundary` | Oracle reading and the inventory-floor boundary | |
| `VaultLens`, `VaultStateReader` | Reads through `extsload` | |

`IndependentHookC` is a test integration (`test/integration/IndependentHookC.t.sol`), not a production hook.

**Production sizes** (C04 baseline, `docs/implementation/C04_INDEPENDENT_HOOK.md` section 3; P3A re-measurement in
the plan, section 5.2):

| Contract | Runtime bytes |
| --- | ---: |
| `SharedCommitmentVault` | 22,103 (2,473 B under EIP-170; 425 B above the 2,048 B policy margin) |
| `HookA_DynamicFee` | 14,341 |
| `HookB_BoundedImpact` | 14,601 |
| `BondEscrow` | 15,905 |
| `CommitmentAuthorizer` | 9,157 |
| `VaultGovernor` | 4,260 |

## 3. Frozen research reference (read-only)

| Item | Value |
| --- | --- |
| Research branch | `research/v4sim-economic-simulator`, P2-5B freeze `2778d87`, P2-6 report `37f8c40` |
| Code hash (`p2/*.py` + `phase2_design.py`) | `47ee1e645325a29cf8cf651335f96fae0c6f7948c871d4a7a083867086bf8521`; `git diff 2778d87 HEAD -- simulations/v4sim/p2/*.py` is empty |
| `claims.py` (book) | sha256 `fd2a36b5c3241013…`, 716 lines |
| `engine.py` (admission, lifecycle, D3) | sha256 `afe7010b7107ff0a…`, 1,948 lines |
| `claimref.py` (independent reference) | sha256 `5ad82e7b4753794a…`, 382 lines |
| Frozen candidate | rule X (`claims_funding = "proportional"`, `act_delay_s = 12`, `release_after_s = 3,600`, `commit_max_s = 86,400`), `tenure_s = 86,400`, `u_max_ppm = 900,000`, per-group D1* / D2 / D3 (`p2-5b/calibration/selected_config.json`, sha256 `baa60cba…`) |

P3A reads the frozen code only through `git archive 2778d87` into a scratch directory
(`simulations/p3a/export_claims_fixture.py`), which checks the code hash before running. Nothing in the research
worktree was written.

## 4. Feature inventory

| # | Feature | In Solidity (`main`) | Only in Python |
| ---: | --- | --- | --- |
| 1 | Physically backed shared reserve | **Yes.** B_a ≤ PoolManager claim balance, Q_a + W_a ≤ B_a, room admission, expiry ring | Research ledger I-1..I-4 (conceptually the same; different admission) |
| 2 | ERC-6909 ownership and entitlement accounting | **Custody only:** the reserve is ERC-6909 claims on the PoolManager. LP entitlement is internal, non-transferable shares; no ERC-6909 LP token | Per-owner two-token accounts (`free`, `lockof`, `E`) |
| 3 | Two-token LP deposits and withdrawals | **Yes**, pro rata in kind (`deposit`, `redeem`, queue, `claim`); rounding against the depositor | Deposits into the owner's own account; exits of the owner's own unlocked tokens |
| 4 | Proportional quote funding by remaining admissible risk capacity | **No.** Allocations have no funders; every share bears every allocation | `caps`, `plan`, `fund` (D2-39) |
| 5 | Per-quote claims belonging only to the original funders | **No.** Fill proceeds become general backing | `Commitment.fund`, `_settle` |
| 6 | Settlement, cancellation and quote expiry | **Capacity lifecycle only** (`release`, `cancelAllocation`, expiry ring). No per-quote settlement and no recycle | `fill`, `recycle`, `lapse`, `_settle` |
| 7 | Individual LP risk limits | **No** (only vault, curator and hook scope caps) | a_o = floor(u un_o - (1 - u) E_o) and E_o + f ≤ u (un_o + E_o) |
| 8 | 86,400 s per-deposit holding period | **No** | `lots`, `floor_value`, `headroom`, `_limit`, `_may_leave` (D2-45) |
| 9 | No tenure bypass through transfers or partial exits | Not applicable (no holding period). Shares cannot be transferred; partial exits are unrestricted | `transfer` limited like an exit plus a receiver lot; per-lot floor on partial exits |
| 10 | Leaver releases and terminal recovery | **No** (allocations expire within `MAX_HORIZON` = 30 days; the queue waits) | `release` (3,600 s after leaving), `recover` (86,400 s after fill) |
| 11 | Independent hook authorization and risk controls | **Yes:** curator registration, restriction and generation; auth module; consumer registry; flow and exposure caps per hook, curator and vault; price floors; oracle band; inventory floor | Research D3: per-strategy cap c, own hurdle and shadow price, loss limit |
| 12 | Liquidity backing preserved across multiple hooks | **Yes:** `exchange` pulls input before output; allocations are per hook; tests with A, B and C on one reserve | Research: one ledger shared by the strategies under D3 |

## 5. Research-to-Solidity mapping

"Model" is `test/model/ClaimsBookModel.sol`; "differential" is `test/model/ClaimsBookDifferential.t.sol` (the
research log replay). Python line numbers are at `2778d87`.

### R-1. Physically backed shared reserve
- **Python:** `gledger.GuaranteeLedger` (B, R, W); `engine.checks` physical test `B >= R + q + W` (engine.py 779-813); invariants I-1..I-4 (PHASE2_SPEC section 9).
- **Required:** every reserved or committed unit is held as claims; no two commitments claim the same unit; LP exits never take committed units.
- **Current:** `SharedCommitmentVault`: B_a, Q_a, W_a, `_admissible`, `reserveFor`, `exchange`, `_sweep`.
- **Missing:** under rule X, committed units are per-quote **pools** owned by named funders, not a vault-wide Q_a. Fill proceeds belong to the pool, not to general backing.
- **Invariant:** Σ_o free_o + Σ_k pool_k = B per asset (model `check`); B ≤ PoolManager claim balance.
- **Test:** model `check` after every replayed record (60,148 records); production must add the identity to `VaultInvariants`.

### R-2. ERC-6909 ownership and entitlement accounting
- **Python:** `ClaimsBook.free`, `lockof`, `E`, `com[k].fund` (claims.py 117-153).
- **Required:** each LP's entitlement is its own two-token account plus its stakes in open pools. No share price and no re-minting.
- **Current:** custody as ERC-6909 claims (`_settleIn`, `_payOut`, `exchange`); `sharesOf` and `totalShares` (pro rata).
- **Missing:** the whole per-owner account model. An ERC-6909 LP position token, if wanted, is new (AD-13).
- **Invariant:** an owner's result is exactly the sum of its own stakes' results plus its deposits and exits ("zero improper transfer", D2-41).
- **Test:** differential (every funding and settlement split equal); production: improper-transfer accounting test per owner.

### R-3. Two-token LP deposits and withdrawals
- **Python:** `deposit`, `deposit_frac` (ceil of backing), `redeem`, `request`, `complete` (claims.py 531-662).
- **Required:**
  - a deposit credits the depositor's own account;
  - an instant exit pays a fraction of the owner's unlocked free tokens (always payable, since they are neither reserved nor committed);
  - a queued exit locks a fraction now and pays exactly that from 3,600 s.
- **Current:** `deposit` (shares, pro rata in kind), `redeem` (instant while nothing is pending, otherwise queue), `processQueue`, `claim`, `cancelRequest`.
- **Missing:** account-based amounts and exit-from-own-free-tokens.
- **Invariant:** conservation; an exit pays only from the payer's unlocked free tokens.
- **Test:** differential (80 exits, 19 locks and completions equal); model `test_partialExitsBeforeAndAfterMaturity`.

### R-4. Proportional quote funding by remaining admissible risk capacity
- **Python:** `caps`, `plan`, `fund`, `split_exact` (claims.py 78-99, 303-404).
- **Required:**
  - q is split over every eligible owner pro rata to a_o = floor((u un_o - (1 - u) E_o) / 1e6), floor plus largest remainder, ties to the owner order;
  - each part fits un_o and E_o + f ≤ u (un_o + E_o);
  - otherwise the quote is refused (class `funding`);
  - capital younger than the activation delay neither funds nor enables admission.
- **Current:** none (allocations are not funded by anyone).
- **Missing:** all of it; O(owners) per quote in the research form (AD-2).
- **Invariant:** Σ parts = q exactly; no owner above its individual limit; inactive capital funds nothing.
- **Test:** differential (every one of 18,402 funding splits by sha256, and every funding refusal); model `test_twoIndependentHooksShareBackedReserve`, `test_activationDelay`; negative control: with no activation delay the replay diverges at record 17,589.

### R-5. Per-quote claims belonging only to the original funders
- **Python:** `Commitment.fund`, `_settle`, `release` (claims.py 103-114, 444-529).
- **Required:**
  - the pool (the reserved asset, then the bought asset, then the proceeds) is split only among the quote's funders, pro rata to funding;
  - nothing is left over;
  - no claim exceeds the pool.
- **Current:** none (fill input becomes general backing; P&L is shared by all shares).
- **Missing:** pool segregation per allocation and a funder map per allocation.
- **Invariant:** every pool part goes to a funder of that pool; Σ parts = pool.
- **Test:** differential (every settlement split by sha256, and which parts were paid to leavers); model `test_noDuplicateClaimsOrPrematureRelease`.

### R-6. Settlement, cancellation and quote expiry
- **Python:** `fill`, `recycle`, `lapse`, `recover`, `_settle` (claims.py 412-529).
- **Required:**
  - a reserved quote either fills (pool becomes the bought asset) or lapses at its TTL (pool returned to the funders);
  - a filled quote settles when its position is recycled, or in kind at terminal recovery.
- **Current:** `release` (permissionless after expiry), `cancelAllocation`, expiry ring. These return capacity only.
- **Missing:**
  - per-quote settlement;
  - any notion of recycle. The research sells the bought asset back at a tape price; on-chain this needs a decision (AD-7).
- **Invariant:** each pool settles exactly once; capacity and pool close together.
- **Test:** differential (13,674 lapses, 4,728 recycles in the full log); model `test_noDuplicateClaimsOrPrematureRelease`.

### R-7. Individual LP risk limits
- **Python:** `caps`, `plan` checks (claims.py 303-368).
- **Required:** each owner's open funding E_o ≤ u (un_o + E_o), u = 0.9.
- **Current:** only aggregate scope caps (`setRiskLimit`, `_checkExposure`, `bufferFloor`).
- **Missing:** a per-owner limit.
- **Invariant:** E_o · 1e6 ≤ u (un_o + E_o) for every owner after every funding.
- **Test:** model `test_twoIndependentHooksShareBackedReserve`; differential (split equality implies the same parts).

### R-8. The 86,400-second per-deposit holding period
- **Python:** `deposit` (lot), `floor_value`, `headroom`, `_limit`, `_may_leave` (claims.py 52-63, 251-301, 531-547).
- **Required:**
  - every deposit is a lot expiring 86,400 s later;
  - an exit, lock or transfer out may pay p only while value(unlocked - p) + value(E) ≥ value of unexpired lots (value at the reference mid; committed capital at cost);
  - requested amounts are paid in full, not at all, or scaled down;
  - seed capital carries no lot.
- **Current:** none.
- **Missing:** all of it. Lot storage is unbounded per owner in the research form (AD-3). The value needs a price (AD-5).
- **Invariant:** no payment leaves its payer below its unexpired lots; a lot leaves the floor exactly at expiry.
- **Test:**
  - model `test_lotCreationAndMaturity`, `test_multipleOverlappingLots`, `test_floorIsOnValue_profitsOutLossesBlock`, fuzz `testFuzz_floorAndConservation`;
  - differential (cohort exits limited by the floor reproduced);
  - negative control: with the holding period off the replay diverges at record 17,548 (an exit of about $102 would have paid about $47,633).

### R-9. No tenure bypass through transfers and partial exits
- **Python:** `transfer` (claims.py 610-639); the per-lot floor in `_limit`.
- **Required:**
  - a transfer is limited like an exit and the receiver holds the amount as a fresh lot (and as pending capital);
  - partial exits can never add up past the floor;
  - a full exit with a live lot does not make the owner a leaver.
- **Current:** not applicable (shares are non-transferable).
- **Missing:** if LP positions become transferable (ERC-6909), every transfer path must apply the floor (ER-8).
- **Invariant:** the floor holds for sender and receiver; transfer chains cannot shorten any lot.
- **Test:** model `test_transfersAndOwnershipChanges`, `test_partialExitsBeforeAndAfterMaturity`.

### R-10. Leaver releases and terminal recovery
- **Python:** `release` (claims.py 444-474); `engine._on_stake_release` scheduled `release_after_s` = 3,600 s after a full exit (engine.py 434-446, 1078-1098); `recover` and `engine._on_recover` at `commit_max_s` = 86,400 s after the fill (engine.py 971-972, 1058-1076).
- **Required:**
  - an owner that left entirely (floor zero) is paid floor(pool_i f / q) of each still-filled pool 3,600 s later, and the remainder stays with the other funders;
  - a pool still filled 86,400 s after its fill settles in kind to all funders;
  - nothing is sold.
- **Current:** none.
- **Missing:** both, plus permissionless timing (AD-11).
- **Invariant:** a release only to a leaver with no unexpired lot; never twice; Σ released + remainder = pool.
- **Test:** model `test_leaverReleaseAndRecovery`; differential (2 releases in the full log).

### R-11. Independent hook authorization and risk controls
- **Python:** `engine.checks` (cap c on U_s + R_s ≤ c H; utilisation U + R + G + q ≤ u_max H; optional shadow price); `engine._pre` (hurdle, loss limit).
- **Required:** each hook acts independently, first come first served, within its own cap. The frozen per-group D3 settings (mostly c = 1, s3 = 2, hurdle 0; CORR rho 2 and 4: hurdle 2 bp; IND rho 0.5: c = 0.75) are evaluated parameters.
- **Current:** curator registration and restriction, auth modules, consumer registry, per-hook, per-curator and vault flow and exposure caps (`setRiskLimit`, `_checkExposure`, `_consumeFlow`), price floors, oracle band, inventory floor.
- **Missing:**
  - the research's cap counts outstanding sold inventory awaiting recycle (U_s), which has no on-chain counterpart;
  - hurdle and shadow price are strategy-side (curator or hook policy), not vault rules;
  - the $50,000 / 6 h loss limit has no counterpart (flow caps bound gross output, not loss).
- **Invariant:** no hook draws beyond its own allocation; each scope cap enforced.
- **Test:** existing `test/security/ExposureCaps.t.sol`, `FlowLimits.t.sol`, `CuratorLifecycle.t.sol`; mapping tests to the D3 parameters are P3B work.

### R-12. Preservation of backing across multiple hooks
- **Python:** one shared ledger under D3; I-3 coverage.
- **Required:** several independent hooks draw on one reserve without any unit being committed twice, and settlement returns exactly to funders.
- **Current:** `exchange` pulls input claims before paying output; allocation-scoped consumption.
- **Missing:** per-pool attribution (R-5).
- **Invariant:** Σ pools + Σ free = B; each hook only consumes its own allocations.
- **Test:** existing `test/integration/SharedLiquiditySwap.t.sol`, `IndependentHookC.t.sol`, `test/invariant/VaultInvariants.t.sol` on the real PoolManager; model `test_twoIndependentHooksShareBackedReserve`.

### R-13 (ordering). Activation of new capital

The research's 12 s activation delay is **one simulated 12-second block**: capital deposited in the decision's block
never funds ahead of incumbents (D2-39). It must not be copied as a 12-second Unichain constant. Unichain has
1-second blocks with 200 ms Flashblocks under sequencer ordering. The production rule ("eligible from the next block",
or a time delay) is decision AD-6.

## 6. Divergences between the Solidity baseline and the evaluated research

Each divergence is a place where implementing "what the vault does today" would produce an un-evaluated mechanism.

| Id | Topic | Research (evaluated) | Solidity baseline | Consequence |
| --- | --- | --- | --- | --- |
| DV-1 | LP entitlement | Per-owner token accounts; per-quote funding maps | Pro-rata shares (the research's vulnerable control, rule D) | Under rule D, capital that arrives after a quote was accepted shares its result, and capital that leaves before a loss escapes it (`claims.py` header). That exposure to just-in-time capital is why rule X replaced shares in P2-4S. Production must implement rule X, not shares plus a lock |
| DV-2 | Commitment lifecycle | USDC reservation → fill buys the counter asset into the pool → recycle sells it back (tape price) → settle | Allocation = capacity for a hook to sell an asset; input joins general backing; no recycle | Needs a pool per allocation and a decision on how a pool returns to the funded asset (AD-7) |
| DV-3 | Funded asset | Only the scarce asset (USDC) is reserved and funded | Allocations may sell either asset | Two-asset funding and capacity is an un-evaluated extension (AD-8) |
| DV-4 | Exits | A02D (V3 line): instant if coverage holds, else queued with 3,600 s maturity; under rule X free tokens are always payable | FIFO queue against free inventory, pro-rata queue claim D_a, no fixed maturity | Under rule X the queue's purpose largely disappears (AD-9) |
| DV-5 | Hook caps | c · H on own reserved plus **outstanding sold** USDC; u_max on U + R + G | Exposure caps in bps of eligible backing on **reserved** capacity; flow caps per day | Different quantities; the D3 parameters do not map one to one |
| DV-6 | Loss limit | $50,000 per strategy, 6 h pause | None (flow caps bound gross output) | Not evaluated without it |
| DV-7 | Valuation | Constant reference mid for lots and the floor | No price in exits today; oracle only for fills | AD-5 |
| DV-8 | Fees | None in rule X (D4 excluded); fill gas charged to funders in value units | Escrow fees realised pro rata to shares (`realizeFee`) | AD-10 |
| DV-9 | Commitment horizon | Leaver release 3,600 s; terminal recovery 86,400 s after fill | Allocations up to `MAX_HORIZON` = 30 days | A 30-day allocation under rule X would lock funders' capital far beyond the evaluated 24 h |
| DV-10 | Scale | Unbounded loops over owners and lots | Bounded walks (sweep ≤ 32, queue steps 4) | AD-2, AD-3 |

## 7. P3A evidence for the mapping

| Test | Result |
| --- | --- |
| `ClaimsBookDifferential.t.sol::test_replayCommittedPrefix` (19,000 events, 17,635 records, fixture sha256 `8b8d2571…`) | PASS: every exit, lock, completion, funding split (sha256), funding refusal and settlement split equal to the frozen Python book |
| `…::test_replayFullLog` (`P3A_FULL_FIXTURE=1`; 64,865 events, 60,148 records, both leaver releases) | PASS |
| `…::test_replayDetectsTamperedRecordAndRuleChanges` | PASS: a +1 raw-unit change in a recorded exit is rejected; tenure off diverges at record 17,548; activation delay off diverges at record 17,589 |
| `ClaimsBookModel.t.sol` (12 tests including a 1,000-run fuzz) | PASS |

Gas and sizes are in `P3A_IMPLEMENTATION_PLAN.md` section 5, commands in section 6.

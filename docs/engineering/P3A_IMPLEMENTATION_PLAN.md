# P3A implementation plan: carrying the evaluated LP entitlement into Solidity

Date: 2026-11-29. Branch `impl/p3a-solidity-baseline` (from `main` `0239f5d`). Companion documents:
`P3A_BASELINE_RECONCILIATION.md` (what exists, the mapping, the divergences) and `P3A_RISK_REGISTER.md`.

## 1. Decision taken in P3A: no production `src/` change

The brief allows the smallest coherent accounting increment, but asks to stop and document the architecture
instead if the increment needs a major redesign of vault storage, claim representation or hook interfaces. It does,
for four reasons:

1. **The entitlement is a different model.**
   - The evaluated rule (rule X) is per-owner two-token accounts plus per-quote funding maps and pools.
   - `SharedCommitmentVault` prices every LP claim pro rata to shares over the whole vault. That is the research's
     *vulnerable control* (rule D).
   - Adding deposit lots to shares would be a third mechanism that nobody evaluated. The lock would fall on shares
     whose value moves with quotes accepted before the deposit.
2. **Allocations would have to own their proceeds.**
   - An allocation today is capacity for a hook to sell. What the hook pays in joins general backing.
   - Under rule X, the quote's input and output belong to the quote's funders until settlement.
   - That changes the `Allocation` record, `exchange`, and the meaning of B_a and Q_a.
3. **The vault has no room.** It is 22,103 B: 2,473 B under EIP-170 and 425 B above the project's 2,048 B policy
   margin. Rule X's state machine alone is several kilobytes.
4. **The research form cannot be put on-chain as is.** Funding is O(eligible LPs) per quote and the floor is
   O(lots) per exit (section 5.1). A hook's `beforeSwap` cannot carry either.

What P3A delivers instead is the reference that any P3B design must be checked against:

| Artifact | Purpose |
| --- | --- |
| `test/model/ClaimsBookModel.sol` | Executable Solidity specification of rule X + 86,400 s deposit lots (line-by-line port of `claims.py` at `2778d87`) |
| `test/model/ClaimsBookDifferential.t.sol` + `test/fixtures/p3a/*.bin` | Replays an inspected val3 book log; every output equal to the frozen Python; negative controls |
| `test/model/ClaimsBookModel.t.sol` | Scenario tests for each P3A section-4 behaviour; conservation and floor fuzz; gas-growth probe |
| `simulations/p3a/export_claims_fixture.py` | Regenerates the fixture from the frozen research code (read-only `git archive`, code-hash check) |
| `simulations/p3a/perasset_floor.py` + `docs/engineering/data/P3A_PERASSET_FLOOR.json` | Measurement for decision AD-5 |

## 2. Architecture decisions required before P3B (owner)

Each decision lists the options, the consequence for the evaluated economics, and a recommendation. The
recommendations change no frozen threshold. Where an option departs from the evaluated rule, it says so.

### AD-1. Where rule X lives

| Option | Description | Assessment |
| --- | --- | --- |
| A | Rewrite `SharedCommitmentVault` in place | Not feasible: 425 B of policy margin. It would also change the reviewed contract's ABI, layout and governor pins (`GovernorIntegrity`, `VaultStorageLayout`, `VaultLensParity`) all at once |
| B | New vault contract implementing rule X, keeping the hook-facing interface (`exchange`, allocations, consumer registry, curator auth) and reusing the existing risk, oracle and authorization modules | Clean boundary. Hooks A and B unchanged if the interface holds |
| C | Split: a custody and settlement vault, plus a separate entitlement ledger contract the vault calls for funding, settlement and LP flows | Smallest contracts; one more trust boundary and an external call per fill |

**Recommendation:** B, with the entitlement logic in an internal library so that it can be differential-tested
against `ClaimsBookModel` on its own. Keep `SharedCommitmentVault` unchanged as the reviewed baseline. C only if B
does not fit EIP-170 after AD-2 and AD-3.

### AD-2. Proportional funding at scale (exact or bounded)

Rule X splits every quote over all eligible LPs. In the model this costs 218k gas for one LP and 6.2M for 100
(section 5.1). The production options:

| Option | Description | Equivalence to the evaluated rule |
| --- | --- | --- |
| A | Bounded LP set: at most N accounts per vault (for example 32-64; permissioned or minimum-size deposits) and the research algorithm as is | Exact, including floor-plus-largest-remainder rounding. N bounds the gas of every quote |
| B | Index accounting (cumulative per-epoch factors, in the style of Liquity's P/S stability-pool products) | Possibly exact up to rounding. A property helps: with f_o = q a_o / A, every eligible owner's capacity scales by the same factor (a_o' = a_o - f_o = a_o (1 - q / A)), and settlement adds to each funder in proportion to f_o. Capacity shares are therefore invariant between LP events, but not across them. A design needs a proof and must equal the model on the research logs. Rounding cannot be per-owner largest remainder |
| C | Cohort classes (LPs grouped into a few classes that each act as one funder) | Not equivalent: changes who funds what. Would need re-evaluation |

**Recommendation:** A for the first production increment, with N and the minimum deposit as owner decisions
(neither is an evaluated parameter). Start a separate research spike on B, which must pass the P3A differential
fixture before it can replace A. C is not acceptable without a new evaluation.

### AD-3. Deposit-lot storage

The research keeps every lot. An owner's exit is O(its lots): 12k gas for one lot, 335k for 400 (section 5.1). A third
party can add lots to an owner only by transferring to it.

| Option | Description | Equivalence |
| --- | --- | --- |
| A | Exact lots in a per-owner queue with a minimum deposit and a cap on live lots (deposit reverts at the cap) | Exact. The cap limits only the owner's own deposit frequency |
| B | Hourly buckets: lot expiry rounded **up** to the end of its hour; at most 25 live buckets per owner; O(25) floor | Stricter than evaluated: each lot is held up to 1 h longer (TR-5 gets slightly worse). The P2-6 adversarial results were measured with exact expiries |
| C | Per-owner single "weighted maturity" | Not equivalent (merges lots); rejected |

**Recommendation:** A (exact) with a minimum deposit and a cap (for example 32 live lots). Transfers into an account
count against the receiver's cap and require the receiver to opt in (ER-5). B only if A's gas is unacceptable, and
only with owner approval of the up-to-1-hour divergence.

### AD-4. Owner identity and ERC-6909 LP positions

- The research owner is an account.
- Production can keep internal accounts (as today's shares) or issue an ERC-6909 position per vault.
- An ERC-6909 token makes `transfer`, `transferFrom` and operator approvals extra paths out of an account.

**Recommendation:** internal, non-transferable accounts in the first increment (matches today's shares, removes a
bypass surface). If ERC-6909 positions are required later, every transfer path must apply the floor and create a
receiver lot, exactly as `ClaimsBookModel.transfer` (ER-8, `test_transfersAndOwnershipChanges`).

### AD-5. Valuing the holding-period floor without a constant reference price

The evaluated floor is value(unlocked - p) + value(committed at cost) ≥ value(unexpired lots), at a constant
reference mid. On-chain there is no constant mid.

| Option | Description | Assessment |
| --- | --- | --- |
| A | Value at the vault's oracle (risk adapter) | Exits become oracle-dependent (liveness, staleness, manipulation within the band). Not evaluated with a moving price |
| B | **Per-asset floor:** for each asset, unlocked + committed (at cost, in the funded asset) - unexpired lot amounts ≥ 0 | Price-free. Any payment it allows also satisfies the value floor at every positive price, so it never pays more value than the evaluated rule |
| C | Governance-set valuation constant | A stale constant is an attack surface; rejected |

**Measured** (`perasset_floor.py`, 96 inspected val3 runs, one world per cell, CT and M30, 23,856 exits and locks;
`docs/engineering/data/P3A_PERASSET_FLOOR.json`):

| Payer | Exits and locks | Per-asset pays less | Value withheld |
| --- | ---: | ---: | ---: |
| Tape LPs | 18,900 | 0 | $0 |
| New-LP cohorts | 4,116 | 0 | $0 |
| M30 attacker | 840 | 128 | $369.7M of the attacker's exits (counterfactual, first order) |

The committed differential fixture alone: 99 exits and locks, 0 differences.

**Recommendation:** B. It is oracle-free and was identical for every legitimate LP in the measured worlds. It is
stricter on the M30 attacker in about 15% of its exits.

**Caveats:**
- The measurement is first order. It does not re-simulate the attacker's response to smaller exits.
- B is therefore an un-evaluated (stricter) rule. The owner should accept it explicitly, or ask for a bounded
  re-evaluation of M30 under B.

### AD-6. Ordering rule for new capital (replaces the research's 12 s)

The research's `act_delay_s = 12` is one simulated 12-second block: capital deposited in the decision's block never
funds or enables a quote (D2-39). Unichain has 1 s blocks and 200 ms Flashblocks under sequencer ordering.

| Option | Description | Assessment |
| --- | --- | --- |
| A | Eligible from the next block (`block.number > depositBlock`) | Structural equivalent of the evaluated rule (no same-block JIT funding); about 1 s on Unichain |
| B | Eligible after 12 s (`block.timestamp ≥ t + 12`) | Copies the number, not the rule; about 12 Unichain blocks |

**Recommendation:** A, documented as the production ordering policy.

**Caveat:** the P2-4S diagnostic found the 1 s variants within 1 pp of the 12 s model **without** the holding
period. With the holding period, the 24 h lot dominates timing (P2-6 section 7.2). B is the conservative choice if
the owner prefers it. The model takes the delay as a parameter, so either can be differential-tested.

### AD-7. What a quote's pool is on-chain, and how it settles

Research lifecycle:
1. A USDC reservation.
2. The fill buys the counter asset into the pool.
3. The recycle sells it back at a tape price.
4. Settlement.

On-chain, the "recycle" is the hook's later opposite-direction trades.

| Option | Description | Equivalence |
| --- | --- | --- |
| A | Each allocation owns a two-asset pool. Fills move input into the pool and output out of it. The same hook may trade the pool back within the allocation's life. At close (release, cancel, expiry, recovery) the pool settles **in kind** pro rata to funding | Settlement in kind is exact (research `recover`). Recycling at the hook's prices replaces the tape's recycle price |
| B | Pool returns to general free inventory at close, valued at an oracle | Introduces a price into entitlement; not evaluated |

**Recommendation:** A, with terminal recovery at fill + 86,400 s. The allocation horizon must also drop from today's
`MAX_HORIZON` of 30 days to the evaluated range (DV-9): reservation TTLs of 12-600 s were evaluated, and pools close
no later than 24 h after the fill.

### AD-8. Funding both assets

The research funds and reserves only the scarce asset (USDC). The vault sells either asset.

**Recommendation:** the first increment funds one designated asset per vault (as evaluated). Two-asset funding is an
extension that needs evaluation.

### AD-9. Exit queue

Under rule X, free tokens are never reserved or committed, so an instant exit of unlocked free tokens is always
payable. The research keeps a queued lock with 3,600 s maturity (A02D style). `SharedCommitmentVault`'s FIFO queue
exists because shares compete with commitments for the same inventory, and that reason disappears.

**Recommendation:** instant exits of unlocked free tokens plus the research's queued lock (3,600 s), with no FIFO
queue.

### AD-10. Escrow fees

`BondEscrow` realises fees into the vault pro rata to shares. Rule X has no shares and the evaluated candidate has no
fee (D4 excluded).

**Recommendation:** a rule-X vault realises no escrow fees in P3B. Attributing them to funders would be a new fee
mechanism that needs approval.

### AD-11. Keepers for leaver release and terminal recovery

Both are time-triggered (3,600 s after a full exit; 86,400 s after a fill).

**Recommendation:** permissionless `release(allocation, owner)` and `recover(allocation)` after their deadlines,
bounded per call. Model the liveness the same way as today's permissionless `release` and `processQueue(0)` sweep.

### AD-12. D3 parameters in production terms

- The frozen per-group D3 settings are evaluated: mostly c = 1, s3 = 2, hurdle 0; hurdle 2 bp at CORR rho 2 and 4;
  c = 0.75 at IND rho 0.5.
- The cap c counts the hook's own reserved **plus outstanding** inventory against H = B + U.
- Hurdle and shadow price are strategy-side: curator or hook policy, not vault rules.
- The $50,000 / 6 h loss limit has no on-chain counterpart.

**Recommendation:** the per-hook exposure cap must be redefined over the pool inventory the hook holds (reserved plus
filled-not-settled) to match c · H. Hurdle and shadow stay in curator policy. The loss limit needs an owner decision:
implement it, or accept a disclosed gap.

### AD-13. Base branch for P3B

`main` lacks C05-B's High fix (escrow payer consent, F-C05-1).

**Recommendation:** start P3B from `main` with C05-B merged after owner review, or explicitly defer the escrow (AD-10
already removes escrow fees from a rule-X vault).

## 3. Recommendation for P3B

**P3B-0 (owner).** Decide AD-1 … AD-13. The minimum set to start is AD-1, AD-2, AD-3, AD-5, AD-6 and AD-13.

**P3B-1. Entitlement core, no hooks.** A rule-X ledger library and contract:
- accounts, deposits, exits, queued locks, transfers (if AD-4 allows), and lots per AD-3 with the floor per AD-5;
- the funding, settlement, release and recovery state machine, over a bounded LP set per AD-2;
- no PoolManager integration beyond custody.

Acceptance:
- **Differential:** equal to `ClaimsBookModel` on the P3A fixture and on randomized sequences. Where an approved
  divergence applies (AD-3 B, AD-5 B, AD-6), the model runs with the same rule and the divergence is counted against
  the research rule.
- **Invariants:** conservation, no payment through the floor, no duplicate claim, no premature release.
- **Gas and size:** bounded and recorded.

**P3B-2. Allocations as pools** (AD-7, AD-12). Integrate with `exchange` and the curator and authorization modules.
Hooks A and B unchanged if the interface holds; real-PoolManager integration with A, B and C on one reserve.

**P3B-3. Security validation.** Reentrancy (PoolManager callbacks, ERC-20 hooks), mutation testing, deep
invariants, gas and bytecode against EIP-170, governor integration, deployment scripts. No deployment.

Each step stops for owner review. Nothing here changes a frozen economic threshold or resolves a tail-risk entry
(`P3A_RISK_REGISTER.md`).

## 4. Security notes for the P3B design (from P3A section 5)

| Concern | P3A finding | P3B requirement |
| --- | --- | --- |
| Reentrancy and PoolManager callbacks | Today's vault holds a transient lock on every accounting entry point; `exchange` moves only claims | Same discipline. Settle pools and owner accounts before any ERC-20 or claim transfer |
| ERC-6909 claim transfers | Custody already uses claims; no LP token | AD-4. If LP tokens are added, the floor applies on every path |
| Rounding and two-token conservation | Model reproduces research rounding exactly (floor plus largest remainder; release floor(pool f / q); scaled-down limited exits); conservation checked per record | Keep the research rounding or prove a conservative replacement; fuzz the identity |
| Untrusted tokens | Pair ERC-20s only, in-kind | Unchanged |
| Roles and curator authorization | Existing modules apply | Unchanged boundary; funding is not curator-controllable |
| Timestamp maturity | Lots mature at deposit + 86,400 s; "expiry > t" means still locked | Boundary tests; sequencer time trust documented |
| Storage growth | Unbounded lots and owners in the model | AD-2, AD-3 bounds |
| Gas griefing | Tiny deposits grow lots; partial exits trim tranches | Minimum deposit; lot cap; transfer opt-in |
| Contract size | Vault 425 B above policy | New contract (AD-1) |

## 5. Measurements

### 5.1 Model gas growth

Logged by `ClaimsBookModel.t.sol::test_gasGrowth_lotsAndOwners`. This is the research form, not a production design.

| Size | Exit (floor over N live lots) | Fund one quote over N eligible LPs | Settle (lapse) over N funders |
| ---: | ---: | ---: | ---: |
| 1 | 12,040 | 218,357 | 18,434 |
| 10 | 19,321 | 764,019 | 85,792 |
| 100 | 92,131 | 6,242,972 | 777,733 |
| 400 | 334,831 | 24,519,160 | 3,195,747 |

### 5.2 Production baseline (unchanged by P3A)

Measured on a clean `git archive` of `main` `0239f5d` (`forge build --sizes`) and by `test/bench/run.sh` on the P3A
branch. Production `src/` is identical to `main`.

| Contract | Runtime bytes | EIP-170 margin |
| --- | ---: | ---: |
| `SharedCommitmentVault` (200 runs) | 22,103 | 2,473 (425 above the 2,048 target) |
| `HookA_DynamicFee` | 14,341 | 10,235 |
| `HookB_BoundedImpact` | 14,601 | 9,975 |
| `BondEscrow` | 15,905 | 8,671 |
| `CommitmentAuthorizer` | 9,157 | 15,419 |
| `CuratorAuthorization` | 7,408 | 17,168 |
| `VaultGovernor` | 4,260 | 20,316 |
| `VaultLens` | 15,179 | 9,397 |
| `PriceRiskAdapter` | 5,581 | 18,995 |

`forge build --sizes` exits 1 on `main` because the test-only `VaultGetterHarness` is 24,647 B (71 over). It is
pre-existing and not a production contract. `test/bench/run.sh` checks only production artifacts.

`test/bench/run.sh` on the P3A branch (`0449016`): all production artifacts `ok`; byte sizes and init-code hashes
equal to the C04 baseline (vault init keccak `0x25e8b7b4…`). Selected production gas (`forge test --isolate`,
`gasleft()` around one external call):

| Operation | Gas |
| --- | ---: |
| `deposit` (new LP) | 151,522 |
| `redeem` instant / queued | 206,210 / 173,294 |
| `processQueue(1)` | 126,562 |
| allocate (steady state, new curator) / first in vault | 306,718 / 383,073 |
| swap Hook A (router + PoolManager + hook + vault) | 275,560 |
| swap Hook B | 257,692 |
| swap native v4 (router + PoolManager) | 150,303 |

**For scale:** funding one quote over 10 LPs in the research form (model: 764,019) costs more than 2.5 times
today's whole allocation call. A swap carries about 100k-125k of vault and hook overhead over native v4. The
per-quote work of rule X has to fit inside allocation and settlement, not inside a swap (AD-2, AD-7).

## 6. Validation commands and results

| Command | Result |
| --- | --- |
| Clean `git archive` of `main` `0239f5d`: `forge build --sizes` | Production sizes as section 5.2; exit 1 only for the test-only `VaultGetterHarness` (24,647 B, pre-existing) |
| Clean `git archive` of `main`: `forge test` | **836 passed, 0 failed, 8 skipped** (87 suites) |
| P3A branch: `forge test` | **850 passed, 0 failed, 9 skipped** (89 suites): the 836 plus 14 new; the new skip is the opt-in full-log replay |
| P3A branch: `bash test/bench/run.sh` | exit 0; all production artifacts `ok` (section 5.2) |
| `forge fmt --check test/model/ClaimsBook*.sol` | clean |
| `P3A_FULL_FIXTURE=1 forge test --match-path 'test/model/ClaimsBook*'` (after generating `cache/p3a/claims_full.bin`) | 15 passed: committed prefix 17,635 records; full log 60,148 records; negative controls |
| `<v4sim venv>/bin/python -I simulations/p3a/export_claims_fixture.py ../Piggybank-v4sim 19000` | fixture sha256 `8b8d2571…`, 17,635 records; code hash checked `47ee1e645325…` |
| `<v4sim venv>/bin/python -I simulations/p3a/perasset_floor.py ../Piggybank-v4sim 5` | 96 runs, 23,856 exits and locks (section 2, AD-5) |

`forge build` warns that `lib/forge-std` and `lib/v4-periphery` revision metadata is missing in the new worktree.
The library contents were copied from the main checkout at the pinned submodule commits. Forge's attempt to clone
the submodules failed harmlessly (no network clone is needed).

**Not run:**
- the `ci` and `deep` profiles (no source change in `src/`);
- fork tests (no RPC);
- mutation testing (no production change to mutate).

The research's sealed holdouts and the `eval`, `adv` and `valid` partitions were not read.

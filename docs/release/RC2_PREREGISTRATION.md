# Porkfolio RC2: preregistration (capital efficiency and fair routing)

Date: 2026-12-01. Branch `release/rc2-capital-routing` (worktree `../Piggybank-rc2`), from RC1 `3f0a97d`.

**Status: committed before any RC2 comparison run.**
- No RC2 contract existed when this file was written. No router, useful-capital, fairness, gas or economic comparison
  had been run.
- The only measurements taken so far reproduce RC1 at `3f0a97d` (section 1) and profile its W1 transaction (section 2).
- Everything below — designs, threat model, workloads, metrics and verdict rules — is fixed here. Any later change is
  recorded as a dated amendment with its reason, before the result it would affect is examined. Thresholds inherited
  from RC1 or P3B-V1.1 are copied unchanged.

## 1. Baseline reproduced (RC1 at `3f0a97d`, before any change)

Logs are in `data/rc2/baseline/`.

| Gate | Command | Result |
| --- | --- | --- |
| RC1 default suite | `sh script/rc/test_rc.sh -vv` | 47 passed, 0 failed, 8 skipped. RC1's 51/0/4 with the 4 fork tests skipped (no RPC set). Lending, integration, differential (15,000 operations and 17,635 fixture records) and invariants all pass |
| RC1 gas bench | `RC1_BENCH=true FOUNDRY_GAS_LIMIT=… sh script/rc/test_rc.sh --match-contract RcGasBench --isolate -vv` | **Identical to `data/rc1/RC1_GAS.json`**: W1 P = 16 947,733; P = 32 1,440,344; 4 legs 2,798,146; lend at 32 LPs 3,913,015 |
| RC1 fork suites | `UNICHAIN_RPC_URL=https://mainnet.unichain.org sh script/rc/test_rc.sh --match-contract "RcUnichainForkTest\|RcUnichainVaultForkTest"` | 4 passed, 0 failed (pinned blocks 64,201,758 and 65,368,411) |

**Pre-existing whole-project failures** (`test/fork/UnichainIntegratedSwap.t.sol`, `test_fork_sharedCoreSwapGas` and
`test_fork_staticModeSwapGas`):
- Both revert `InsufficientBacking(5.93e19, 1.186e19)`. The ratio is exactly 0.2.
- The test asks for `backing / 10` while it configures an inventory room of `kappa = 2%`.
- Commit `d24fa24` ("admit reservations only within inventory room", 2026-11-14) made the old share vault refuse
  requests above the room, and the test was never updated.
- This is a deterministic test-parameter defect, independent of the fork block. RC2 fixes the test only (no `src/`
  change) and pins its fork block (section 9).

## 2. W1 profile (RC1, P = 16, cold, 945k gas in the swap frame)

| Frame | Gas | Share |
| --- | ---: | ---: |
| `shard.reserveUpTo` (exact Rule-X funding over 16 LPs, 2 pending tranches each) | 600,877 | 64% |
| `shard.fillReserved` (incl. PoolManager transfer 30,304) | 113,331 | 12% |
| `router.draw` (Fenwick descent, depth 12) | 62,456 | 7% |
| `router.sync` (Fenwick update, 13 writes) | 58,113 | 6% |
| PoolManager mint, burn, swap and settlement; hook decoding | ~110,000 | 11% |

Reading:
- The ledger loop costs about 35k gas per funding LP. It is per-LP cold reads, one account write, and half of a
  zero-to-nonzero part slot per funder, which exact attribution requires.
- RC2 does not change the ledger. Gas savings are sought in the router and hook (about 13% of W1).

## 3. RC2 designs

Unchanged from RC1: `RuleXLedger`, `RuleXShard`, `ShardFactory`, `LendingSleeve` (bytecode identical), and the exact
Rule-X ledger. LP ownership, 24-hour lots, 12-second activation, u = 90%, admission rules and hook acceptance are all
unchanged. New code goes in `src/rc2/`; RC1's `src/rc/` stays as it is, so that RC1 remains reproducible.

### 3.1 `FairRouter`: deterministic minimum-pass selection

**State.**
- Member shards occupy positions 1..2^D (D = 12) of a min-segment tree.
- Each member has a pass value; its tree key is `pass << 24 | pos`. The root key gives the minimum in one read.
- `passOf[shard]` persists while a shard is not a member.

**Eligibility** is read only from the shard: `routerWeight()`, which is capSum if the shard accepts every registered
hook and is not paused, else 0.
- `join` (anyone): requires a factory clone with weight ≥ W_min = 1,000 USDC. Pass = max(stored pass, V), where V is
  the current minimum member pass (or the last minimum seen when the tree is empty).
- `evict` (anyone): requires weight < W_min.
- There is **no weight in the tree and no `sync`**: selection never reads a stored weight.

**Routing** (registered hooks only, one routed quote at a time per transaction):
1. `open(q)`.
2. `next(k)`, repeated.
   - It first records the previous leg: the router reads the funded amount from the shard's own `commitmentOf(hook, k)`
     and charges `ceil(min(rem, w) * 1e18 / w)`, where w is the weight read fresh in this transaction just before the
     leg. A shard is charged for what it was asked to fund, up to its weight, even if it delivered less.
   - It then selects the member with the minimum key among those not already touched in this transaction. Touched
     leaves are excluded by setting the leaf to empty.
   - A selected shard whose fresh weight is below W_min is parked (removed from the tree; pass kept) and the next
     minimum is taken. At most 4 parks per quote.
3. `close(k)` records the last leg and writes every touched leaf's final key.

**Selection depends only on passes and positions.** It does not depend on stored weights, prevrandao, a nonce, the
caller, hookData, candidate lists or the gas limit.

**Fairness claim to test (C-F).**
- Let a fresh member be one whose pass was set to V at join.
- If every selected shard delivers min(rem, w), then after every operation: max(pass over fresh members) − min(pass
  over members) ≤ 1e18 (one full capacity).
- Hence, for two continuously eligible members with constant weights, the normalised services R_i / w_i and R_j / w_j
  differ by at most one full capacity, **for every sequence of quotes, sizes, timings and submitters**.
- Proof sketch (single and multi-leg) in the router NatSpec and `RC2_ROUTER.md`. It is also checked by fuzzed
  invariants and adversarial tests.

### 3.2 `FairShardHook`

**Sell (mode 3).**
- hookData is exactly `abi.encode(uint256(3))`; any other length reverts.
- There are no candidates and no caller-named legs: mode 0 and the admin `reserve` / mode 2 of RC1 are removed.
- Legs: up to K funded legs, at most K + 4 shard visits. Each leg reserves min(rem, active capacity) by exact Rule X.
- If the quote is not fully funded, it reverts `Fragmented` and EVM atomicity leaves every shard and the router
  unchanged.

**Recycle (mode 1)** is unchanged from RC1 (names quote k and its shards). It performs no router writes.

**Pricing** (section 7):
- Price comes from an immutable `IMarketRiskAdapter`: the G04 `PriceRiskAdapter`, unmodified.
- Sells execute at the band edge least favourable to the trader: mid widened by (1 + uncertainty) and an immutable
  edge.
- Recycles execute at the opposite edge.
- A reading whose uncertainty exceeds an immutable cap is refused.
- There is no admin and no `setPrice`.

**Designs compared.**

| Name | Router | Legs (funded / visits) | Caller input |
| --- | --- | --- | --- |
| RC1-RH | `CapitalRouter`, 1 draw | 4 / 8 | 4 candidates (largest fundable, honest discovery) |
| RC1-RO | none (reference) | 4 | caller-named legs, greedy largest |
| RC2-FP4 | `FairRouter` | 4 / 8 | none |
| **RC2-FP8 (RC2 default)** | `FairRouter` | 8 / 12 | none |

- **Equal-width comparison:** RC2-FP4 against RC1-RH.
- **Default comparison:** RC2-FP8 against RC1-RH.
- Both are reported.

## 4. Threat model for routing (CE-5, CE-6)

**T1 (declared assumption for the CE-5 verdict).** Submitters, alone or colluding, control:
- hookData;
- the timing and order of their own quotes, their sizes, and the gas limit;
- any number of extra swaps, including minimal "burn" swaps;
- creation of shards (Sybil) and joining or evicting them;
- whether anyone calls permissionless functions.

Curators control their own shards' pause and acceptance. LPs deposit and exit.

Not controlled by submitters in T1:
- shard weights except through real capital;
- registered hook code (admin-registered, fixed bytecode);
- the PoolManager.

**T2 (reported, not assumed away).** T1, plus the submitter has private information on the value to LPs of
individual quotes (for example, which of its trades are toxic).

## 5. Verdict rules (fixed before measurement)

| Verdict | PASS requires | FAIL / other |
| --- | --- | --- |
| **CE-5 (submitter steering), under T1** | (a) C-F holds in every fuzzed and adversarial run (invariant: no fresh member's pass exceeds the minimum member pass by more than 1e18 + 1 when no shard under-delivered); (b) **CE-5 replay**: the P3B-V1.1 attack (curator shard with 1/3 of the weight; peek, wait over 100 prevrandao values, burn with minimal swaps) yields an own-shard share of all routed volume during the attack ≤ its weight share + one shard capacity / total attack volume; (c) observed: the P3B-V1.1 fairness simulation's probe capital-time CV ≤ 0.25 in both workloads, and a newcomer's volume share after joining within ±25% (relative) of its weight share | A counterexample to (a) or (b): FAIL. (c) not met: UNPROVEN |
| **CE-5 under T2** | Reported. Expected: a smallest counterexample in which the submitter chooses which of its quotes reaches its own shard, with volume share unchanged | Reported as a residual if found. Never called solved without unpredictable randomness |
| **CE-6 (remainder placement)** | No caller input chooses any leg. Every hookData other than the 32-byte mode reverts (tested with RC1-style candidate lists, reordered and omitted) | Any caller-chosen leg: FAIL |
| ROUTER SAFETY | No caller input can cause loss, double funding, an unbacked shard or partial state. Tested: hookData, gas limit, Sybil shards, paused and non-accepting shards, parked shards, zero-capacity shards, contention between two hooks in one block, concurrent recycles, re-entrancy through a shard call. Router writes only by registered hooks; amounts read from shards | Any counterexample |
| **ACCOUNTING** | RC1 differential (15,000 operations and 17,635 records) still passes on unchanged ledger bytecode. Routed legs settle only to their recorded funders. Physical claims ≥ backing + owed in every shard after every operation of a randomized RC2 campaign (default and deep profiles) | Any mismatch |
| **GAS** | W1 (RC1's definition: 1 funded leg, P = 16, 31 lots, 2 pending per LP, first quote, depth 12, 63 other members) ≤ B1 = 1,000,000, measured **with the price adapter** (2 sources and the sequencer feed, cold) and reported without it. Every E2 cell (P ∈ {16, 32}, funded legs ∈ {1, 2, 4, 8}) ≤ B2 = 15,000,000 | W1 > B1 or any cell > B2. Thresholds are not changed |
| **USEFUL CAPITAL** (P3B-V1.1 rule, unchanged) | At 10,000 LPs under RC2-FP8: refused-while-idle ≤ 1% of demand for Q-small and Q-mixed in all three distributions | Above 1% in any |
| **CE-4 (usable capital, this brief)** | Measurable improvement: RC2-FP8's refused-while-idle volume share and maximum admitted quote, at equal backing, populations, workloads and seeds, are better than RC1-RH's in the 10,000 imbalanced Q-mixed cell (RC1's failing cell) and not worse by more than 1 percentage point in any other cell. Reported for FP4 as well | Otherwise: report the cells and the architectural lower bound (section 6.4) |
| LENDING | Section 8 | — |
| **ORACLE** | The approved RC2 configuration has no account that can set or override a price. The hook refuses on adapter revert, stale or missing sources, sequencer down or in grace, empty intersection, or uncertainty above the cap. Tested with mocks; read on a pinned Unichain fork from the live Chainlink and RedStone feeds | Any path where an account sets an executable price, or a refusal case that executes |
| RELEASE | All gates in section 9 run and reported; every failure explained; no unexplained regression against the baseline in section 1 | — |

## 6. Solidity experiments (complete swaps on a real PoolManager)

### 6.1 Fairness

A port of `P3BV11Fairness.t.sol` to RC contracts, with RC1-RH, RC2-FP4 and RC2-FP8:
- 8 shards of 2, 4, 8 and 16 LPs, twice each, every LP 10,000 USDC; the first LP of each shard is the probe;
- 300 quotes, small (300 to 9,000 USDC) and large (3,000 to 60,000 USDC), held 5 to 40 steps, then recycled;
- a 4-LP newcomer joins at step 150;
- metrics: probe capital-time CV, max/min, and the newcomer's share against its weight share;
- the same seeds as P3B-V1.1.

### 6.2 Adversarial routing tests

- CE-5 replay (5b): peek / wait / burn.
- Colluding submitters: 2 hooks and 3 submitters, random interleavings and sizes, with C-F checked after every
  operation.
- RC1-style candidate payloads, reordered and with omissions: they revert.
- Sybil: one curator's capital split into 1, 4 and 16 shards; the group's volume share against weight share.
- Contention: two hooks in one block.
- Stale capacity: deposits, exits and pauses with no router call; then routing charges fresh weights and parks.
- Zero-capacity (pending-only) shards.
- Rejoin with a high stored pass.
- Gas-limit sweep.

### 6.3 Useful capital

A port of `P3BV11Scalability.t.sol` to RC contracts, with identical populations, quote sequences and seeds:
- 1,000 and 10,000 LPs; uniform, skewed and imbalanced; Q-small and Q-mixed; 100 quotes, holds 5 to 60;
- RC1-RO, RC1-RH, RC2-FP4, RC2-FP8.

Metrics:
- fill;
- refused-while-idle (count and USDC);
- refusals within the top-3 and top-4 capacity;
- reach4 / reach8;
- maximum admitted quote at the end (binary search);
- legs;
- complete-transaction gas (mean and max).

RC1-RH here is RC1's own `CapitalRouter` and `RoutedShardHook` (the RC1 contracts, not P3B-V1.1's).

### 6.4 Architectural lower bound (documented, not a verdict)

- Per-quote reach is at most (funded legs) × (largest shard capacity). Gas is at least the per-funding-LP cost × the
  number of funding LPs.
- From the measured per-LP slope, the most LP accounts one transaction can fund within B2 is reported. With u = 90%,
  that gives the most USDC one quote can reach per USDC of the average LP balance.

### 6.5 Gas

- W1 and E2 cells (section 5) for RC1-RH and RC2-FP. Funded legs ∈ {1, 2, 4, 8} where the design allows them;
  P ∈ {16, 32}.
- Run with `--isolate`, cold storage, by the RC1 method (call-frame gas, plus 21,000 intrinsic gas reported
  separately).
- Output: `data/rc2/RC2_GAS.json`. These cells are the gas inputs of section 8.

## 7. Pricing (Priority 4)

- **Audit.** RC1's `RoutedShardHook.setPrice` lets one admin set any price at any time. It is not acceptable in an
  approved configuration.
- **RC2 configuration:**
  - `PriceRiskAdapter` (G04 closeout version, unmodified source in `src/oracle/`);
  - Chainlink ETH/USD `0xBcE7…8CCa` and USDC/USD `0xbd1c…d75b`, RedStone ETH `0xe8D9…6FB2` and USDC `0xD158…b8c`;
  - thresholds plus a 1 bp margin, staleness = heartbeat + 30 min, `minSources` = 2, sequencer feed
    `0x4956…F813` with a 1 h grace;
  - hook cap on uncertainty 20,000 pips (2%);
  - edge 0 in benchmarks; the edge is reported as a parameter.
- **Facts to report:**
  - the sequencer uptime feed is **not provider-supported** (G04 §2.4);
  - the two Chainlink USDC proxies are not independent;
  - deviation-triggered feeds can sit 0.5% from the market (about 82 bps band).

  These are deployment facts, not things the contracts can fix.
- **Not done:**
  - G04 inventory floors are not weakened;
  - no pull oracle and no fresh tier is used;
  - no contract of the old share-vault generation is reused except the adapter, and that only after its tests are
    re-run.

## 8. Economic comparison (Priorities 3 and 5)

**Workstream.**
- Worktree `../Piggybank-rc2-econ`, branch `research/rc2-econ`, from RC1 econ `e8480f2`, with its own
  `RC2_ECON_PREREGISTRATION_ADDENDUM.md` committed before its runs.
- Partition `val3`: all 192 worlds. dev2 is for development only.
- Frozen files are checked byte-for-byte at start and end. No eval, adversarial, valid or holdout world is generated.
- Historical swaps are not used as demand.

**Routing designs.** SH, ISO, SHD16U-RH, SHD16U-FP4, SHD16U-FP8, SHD16I-RH, SHD16I-FP4, SHD16I-FP8.
- FP is modelled as section 3.1: a pass per shard, charge `ceil(min(rem, w) * 1e18 / w)`, legs taken by minimum pass
  excluding touched shards.
- Fill gas comes from `RC2_GAS.json` cells for both RC1-RH and RC2-FP, the same harness for both.

**Lending designs**, on SH:

| Name | Policy |
| --- | --- |
| L0 | No lending |
| Lfix200 | RC1 controller at maxLendPpm 200,000 (RC1 rule, unchanged) |
| **Lcond** | Bounded, risk-aware policy, defined below |

Scenarios: r0, r4, r6, neg (−2% at day 3.5), r4-F2 (illiquid windows), obs (observed eUSDC-1 share price, if the file
is present). Plus one sharded check, SHD16U-FP8 × {L0, Lcond} at r4.

**Lcond.** Per vault, every 3,600 s, using only information available at t:
- **Demand need.**
  - `C_need = m × max over the last 24 hourly buckets of (E_h + Q_h)`, with m = 1.25, where E_h is the committed USDC
    at the end of hour h and Q_h is the USDC requested in hour h (refused requests included).
  - Required unlocked USDC: `un_req = max(0, C_need − u × E_now) / u`.
  - Withdrawal reserve `W_res` = USDC paid or locked by LP exits over the last 24 h.
- **Target.** `P* = clamp(Uun + A − un_req − W_res, 0, 0.5 × (Uun + P))`.
  - A is the sleeve's asset value at the current share price.
  - The 0.5 cap is the factory's `maxLendPpmCap`.
- **Rate and cost gate.**
  - r_est is the annualised share-price return over the last 24 h; it is 0 if negative or unavailable.
  - A lend of Δ is sent only if `Δ × r_est × 72 h / 1 y ≥ 2 × (lend gas + recall gas) × gas price × ETH price`, with
    the measured lend and recall gas for the vault's holder count.
  - Any share-price fall over the last 24 h triggers a full recall attempt and no new lend for 72 h.
- **Recall.** When P > P* by more than the RC1 band, recall the excess. A recall during an illiquid window fails, is
  counted, and is retried hourly. Full recall at 7 days, as in RC1.
- **Gas assumptions.** Each Lcond run assumes one gas price, 2 gwei (reference) or 0.01 gwei (low), and its NET is
  evaluated at the same price.

**Metric.** Incremental net value = NET(L) − NET(L0) per world, at the matching gas price, with 95% bootstrap CIs over
worlds (10,000 resamples, fixed seed).
- NET includes fill gas, fees, lending interest and losses, and lending gas.
- Reported alongside: lending-blocked refusals (the opportunity cost), failed recalls, sleeve exit delays, and tails.

**Verdict LENDING.**
- POSITIVE only if, in at least one scenario, Lcond's incremental net value has a 95% CI lower bound > 0.
- Otherwise NOT SUPPORTED: the sleeve stays as an optional feature and no automatic investment is enabled.
- Lfix200 is reported for comparison under the same rule.

**Routing metrics** (all designs):
- executed volume;
- utilisation;
- LP NET after gas at 2 gwei and 0.01 gwei;
- refused-while-idle;
- per-shard normalised service CV (filled USDC / time-averaged capSum);
- withdrawal delays;
- daily-loss tails (p95, p99, max);
- the per-LP P&L distribution.

The contrasts SHD16U-FP8 − SHD16U-RH and SHD16I-FP8 − SHD16I-RH are reported with CIs. No routing verdict is drawn
from the economic model, which is class M and in-sample; the routing verdicts are in section 5.

## 9. Gates

| Gate | Command |
| --- | --- |
| fmt | `forge fmt --check src/rc src/rc2 test/rc test/rc2 script/rc script/rc2` |
| build_sizes | `forge build src/rc src/rc2 --sizes` (EIP-170) |
| rc_default | `sh script/rc2/test_rc2.sh` (RC1 and RC2 suites) |
| invariant_deep | Deep profile (1,000 × 256) for the RC1 and RC2 invariant suites |
| adversarial | RC2 routing adversarial suite |
| gas_bench | RC1 and RC2 benches, `--isolate` |
| fork | RC1 fork suites, RC2 fork suite (adapter on live feeds and an RC2 routed swap on Unichain's PoolManager at a pinned block), and the fixed `UnichainIntegratedSwap` at a pinned block |
| demo | RC1 demo `MODE=local` plus the reproducibility check (the RC1 demo is unchanged code) |
| full_project | `forge test` with `UNICHAIN_RPC_URL` and `UNICHAIN_FORK_BLOCK` |

**W1 lot-age recheck.**
- W1 states (RC1 and P3B-V1.1 helpers) are re-asserted by reading the lot ring through `vm.load`: 31 distinct lots,
  each with expiry = deposit time + 86,400 and all unexpired, plus 2 pending tranches.
- If P3B-V1.1's helper did not reach that state, its W1 number is re-measured with a corrected helper.

## 10. What will not be changed after results

- Thresholds (B1, B2, 1%, CV 0.25, ±25%).
- Workloads, seeds and populations.
- The default design (RC2-FP8).
- Lcond's parameters (m = 1.25, 24 h, 72 h, factor 2, 50% cap).
- Partitions.
- The metric definitions.

## Amendments

### A-1 (2026-12-01, after the first RC2 gas measurement, before any fairness, useful-capital or economic comparison)

**What was observed.** The first `FairRouter` (commit `70aa00b`) was a binary min-tree with pass unit 1e18. It
excluded used members by persistent writes and kept a separate `passOf` slot. Its W1 measurements:
- with the G04 adapter on mock feeds: **1,012,312, above B1** (`data/rc2/rc2_gas_first_implementation_70aa00b.log`);
- at a fixed price: 958,416;
- RC1-RH in the same harness: 947,735.

Under the preregistered GAS rule that implementation **fails**. That result is kept and reported.

**Change (implementation only).**
- The tree is 4-ary with 64-bit keys `pass << 16 | pos`: 6 slot levels for 4,096 positions instead of 12.
- The pass unit is 1e6 per full capacity (48-bit pass) instead of 1e18. A charge is `ceil(min(rem, w) * 1e6 / w)`.
- Used members are hidden by transient overrides and the tree is written once per used member at `close`. A route
  that is never closed therefore changes nothing persistent, and `restore` is removed.
- A member's pass lives in its leaf key, so there is no separate slot.

**What is unchanged.**
- Selection semantics (minimum pass, ties to the lower position, exclusion within a route, parks, join at
  max(stored, V)).
- The charging rule, expressed in the new unit. C-F becomes "≤ 1e6", which is still one full capacity.
- Every threshold, workload, design and verdict rule.

**Rounding.** Charges round up by less than 1e-6 of a capacity per leg, against the charged shard. This is stated in
the contract.

### A-2 (2026-12-01, after the first fairness run, before any useful-capital or economic result was examined)

**What was observed.** The first fairness run of RC2-FP (router at `a9c56e4`;
`data/rc2/rc2_fairness_a1_router_a9c56e4.log`) refused 189 of 300 large quotes, 185 of them while idle capacity
covered the quote. FP4 and FP8 gave identical results.
- **Cause:** a member found below `minWeight`, typically fully committed by earlier quotes, was parked, that is
  removed from the router. Nothing re-joined it when its capacity came back.
- RC1 keeps such members, with stale weights.
- Under rule 5 this router version would have failed ROUTING liveness in that experiment. The result is kept and
  reported.

**Change (implementation only).** A member below `minWeight` becomes **dormant** instead of removed:
- it keeps its position and pass, but leaves the selection tree;
- this happens when a route finds it below the minimum (no charge), when a route leaves it there after funding (the
  charge stands), or by `evict`, which now removes a member entirely and frees its position;
- `poke` (anyone) re-activates a dormant member at max(its pass, V) once its weight is back, and the RC2 hook pokes
  every shard it recycles;
- the park limit per route is 8 (`MAX_PARKS`);
- position and pass share one storage slot.

**What is unchanged.**
- Selection order, charges and the C-F bound. A woken member's pass is within one unit of V, by the bound at the time
  it went dormant.
- All thresholds, workloads, designs and verdict rules.

**The economic model** (`research/rc2`, committed `a39f6ad` before its run) already treats a shard below the minimum as
a non-member that re-joins at max(stored pass, V) as soon as it is eligible (M-FP-1). It is therefore the dormant
design with an immediate keeper, and needs no change.

**Re-run results.**

| Design | Probe capital-time CV (small / large) | Newcomer volume share ÷ weight share (small / large) | Large: served, refused-while-idle |
| --- | --- | --- | --- |
| RC2-FP8 | 0.104 / 0.035 | 1.13 / 1.01 | 237, 2 |
| RC1-RH | 0.145 / 0.049 | 1.31 / 0.60 | 239, 3 |

See `data/rc2/RC2_FAIRNESS.json`. The RC1-RH rows equal P3B-V1.1's published values.

### A-3 (2026-12-01, found by the deep invariant gate, before the final gate run and before any economic result was read)

**What was observed.** The release-gate deep campaign (1,000 × 256) found a counterexample to C-F in the router after
A-2: an active member's pass exceeded the minimum active pass by 1.22 units. It is kept in
`data/rc2/rc2_deep_invariant_counterexample_A3.log`, and `test/rc2/Rc2InvReplay.t.sol` replays it.

**Mechanism.**
- A route found the minimum member below `minWeight` (paused), so it became dormant without a charge.
- The route then drained the only other active member and charged it 0.94 units. It too became dormant, which emptied
  the active set.
- V then fell back to an older floor. A shard that had been dormant at a lower pass woke at that lower pass, while the
  drained shard woke at its own higher pass.

**Change (implementation only).** V is now the running maximum of two things: the pre-charge pass of every leg (the
start tag of weighted fair queueing) and the minimum active pass after every `close` and `evict`. Joins and wakes are
at max(own pass, V).

**What changes and what does not.**
- C-F now holds for every active member: every active pass lies in [V, V + 1e6].
- The invariant asserts this.
- The replay and the deep campaign pass.
- Selection order, charges, thresholds and verdict rules are unchanged.

**Results re-measured after this change:** gas, fork W1, fairness and useful capital.

**The economic model** had the same fallback (M-FP-1). It is corrected and its FP designs are re-run after the main run
(economic addendum, E-2).

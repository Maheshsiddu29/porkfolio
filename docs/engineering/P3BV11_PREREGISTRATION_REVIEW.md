# P3B-V1.1: review of the economic-study preregistration draft, and a revised proposal

Date: 2026-11-30. Status: **proposal for owner review.**
- Nothing here was run.
- No evaluation, adversarial or holdout world was opened.
- No routing policy is selected from any evaluation result.

Input: `P3BV1_ECONOMIC_PREREGISTRATION_DRAFT.md` (P3B-V1, `b3da953`). P3B-V1.1 measurements cited here are in
`P3BV11_GAS_AND_ADMISSION.md`, `P3BV11_ROUTER.md` and `data/P3BV11_BENCHMARK.json`.

## 1. What the draft defines, and what is wrong with it

| Item | Draft definition (verbatim in substance) | Problem found in P3B-V1.1 |
| --- | --- | --- |
| R1 | Max-fundable single shard | An off-chain caller policy. The contracts do not enforce it, so a study result for R1 says nothing about what a deployed system guarantees |
| R2 | Greedy over shards by fundable, up to L legs | Same. It is also the policy most favourable to LPs in large shards (the fairness simulation shows the bias) |
| R3 | Round-robin over feasible shards | Needs either on-chain iteration (excluded) or a trusted cursor keeper. Not implementable as a trust-minimised router without new state; no prototype exists |
| R4 | Adversarial: an LP-owning router prefers its own shard when feasible | Under the P3B-V1.1 router the steerable parts are different. (a) The caller chooses the candidates that fund the remainder after the draw (CE-6). (b) The submitter can predict the draw and choose when to submit (CE-5). R4 as written models neither |
| S1 | Fill-first in arrival order | Must now respect the minimum deposit M, the 32-account cap, displacement, and **what happens when every shard is full** (the draft is silent). Permissionless shard creation has a cost that must be charged |
| S2 | Uniform random with a fixed seed | Same gaps as S1 |
| S3 | Adversarial clustering of informed LPs | "Informed" is not defined. It must use the frozen V4SIM agent definitions, unchanged |
| Gas | "Each executed quote is charged the measured P3B-V1 gas for its (P, legs) cell ... at a preregistered gas price" | (a) P3B-V1 cells have no router, no pending cap and no minimum deposit: they are not the system being evaluated. (b) The P3B-V1 shard at the default optimizer setting is under EIP-170, but the P3B-V1.1 shard is not; the deployable build's gas must be used. (c) No gas price or source was set |
| X, Y, Z | X = 75% of worlds with B-V − D1\* > 0; Y = 50% retention of D3 − D1\*; Z = 10% router-owner advantage | Y is measured against D3, which is not deployable on-chain (P3B-V1: 3.6M gas per swap at 128 LPs), so retention is relative to an unattainable ceiling. Z is undefined for timing-based steering. **Nothing bounds refusals while idle capital exists**, which P3B-V1.1 shows is the main failure mode (fragmentation) |

## 2. Revised proposal (to be approved, amended or rejected before any run)

### 2.1 Designs

| Design | Definition | Role |
| --- | --- | --- |
| D3 | Frozen single reserve, P2-5B configuration `2778d87` | Economic ceiling only (not deployable) |
| D1\* | Frozen calibrated isolated vaults | Control |
| **B-V/R-H** | P3B-V1.1 shards (P = 16, K = 2, M = 1,000 USD, L = 4) with the R-H router: 1 contract draw, then up to 4 candidates from an honest discovery service (the 4 largest fundable shards) | **The only candidate the decision rule applies to.** Fixed now, before any evaluation |
| B-V/R-S | Same shards, 4 draws, no candidates | Comparator (fully enforced selection), reported only |
| B-V/R-O | Same shards, caller-named legs, greedy over the largest fundable shards | Comparator (unenforced routing, the P3B-V1 baseline), reported only |

### 2.2 Adversarial routing (replaces R4)

| Id | Behaviour | Parameter fixed before the run |
| --- | --- | --- |
| R4a | Remainder steering: the router-owner lists its own shard first among the candidates whenever it is feasible | None |
| R4b | Draw grinding: the router-owner controls a share φ of the order flow. Before each of its own quotes, if the next draw is not its shard, it waits up to B blocks or burns up to B draws with minimal quotes. Burns are charged at the measured gas of a minimal routed quote | φ ∈ {5%, 20%}; B ∈ {0, 10} |

### 2.3 LP assignment (replaces S1 to S3)

**Common rules:**
- every deposit ≥ M;
- at most 16 accounts per shard;
- an arriving LP takes a free slot if one exists;
- otherwise it displaces a sub-M idle account if one exists;
- otherwise it creates a shard and joins the router. Creation, admission and join are charged at the measured onboarding gas.

| Id | Which shard an arriving LP chooses among those with a free slot |
| --- | --- |
| S1 | The oldest shard (fill-first) |
| S2 | Uniformly at random (fixed seed) |
| S3 | Informed LPs, as defined by the frozen V4SIM agents, cluster in one shard per hook-correlated group; others as S2 |

### 2.4 Gas

- **Cells:** only rows of `data/P3BV11_BENCHMARK.json`, build `deployable`. The shard implementation is compiled at
  2,000 optimizer runs so that it fits EIP-170.
  - A quote is charged the measured cell with the same router, P, funded legs and pending state. Otherwise the next
    heavier measured cell is used.
  - No interpolation, and no unmeasured cell.
- **Price:** three preregistered levels (low, median, high) of the effective gas price on the target chain. They are
  taken from a source the owner names, over a window that ends before the development period. Value units are converted
  at the frozen research price.

No gas price value is proposed here. P3B-V1.1 has no gas-price data.

### 2.5 Metrics added to the draft's list

| Metric | Definition |
| --- | --- |
| Refused-while-idle share | Volume of quotes refused while total idle capacity ≥ q, / requested volume |
| Reach | Capital of the 4 largest fundable shards at each quote, / total idle capacity |
| Drawn share | Volume selected by the draw, / filled volume (the enforced part of routing) |
| Newcomer flow | Volume to shards created after the start, / their weight share |
| Steering advantage | Income of the R4a or R4b owner's shard per unit capacity, / the same for other shards |

### 2.6 Acceptance rule (owner to set the thresholds; proposals for discussion only)

B-V/R-H is worth production engineering only if, on eval, with S1 and S2 and non-adversarial routing:

| # | Condition | Proposed threshold |
| --- | --- | --- |
| (a) | B-V/R-H − D1\* gas-adjusted LP contribution > 0 in at least X% of worlds, at the median gas price | X = 75% |
| (b) | B-V/R-H retains at least Y% of D3 − D1\*. Y is reported, but by itself it does not reject, because D3 is not deployable | Y = 50% |
| (c) | Refused-while-idle share ≤ W% of demand in at least X% of worlds | W = 5% |
| (d) | R4a and R4b steering advantage ≤ Z% of a shard's income per unit capacity, at φ = 20%, B = 10 | Z = 10% |
| (e) | No new tail exception beyond the P2-6 rule | — |

X, Y, W and Z are fixed before the evaluation is opened. R-S and R-O results are reported and are not eligible to pass
the rule after the fact.

### 2.7 Partitions and access (unchanged from the draft)

- Design and debugging: dev3 and val3 (already inspected), and synthetic traces.
- Evaluation: a new written authorization before any eval world is opened.
- Sealed holdouts: not used.
- No tuning on eval.

### 2.8 Gates before any economic run (draft gates, extended)

1. **Simulator differential:**
   - B-V with one shard and P = all LPs reproduces D3 bit-exactly on val3;
   - the simulator's shard ledger equals `RuleXLedger11` on the P3A fixture and on randomized sequences (as
     `RuleXLedger11.t.sol` does for the model).
2. **Router model parity:** the simulator's draw reproduces `CapitalRouter.draw` and the mode-3 leg sequence on recorded
   transactions (seeds and states from the P3B-V1.1 tests).
3. **Gas table:** every cell used is a measured row (deployable build).
4. **Owner approval** of section 2, the gas source and the thresholds.

## 3. What this review does not do

- It does not choose between R-H, R-S and R-O on any data. R-H is named the candidate here because of its contract
  properties (P3BV11_ROUTER.md section 3), not because of measured income.
- It does not set the gas price or the thresholds.
- It opens no data.

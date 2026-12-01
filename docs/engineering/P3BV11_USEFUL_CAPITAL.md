# P3B-V1.1: useful-capital scalability at 100, 1,000 and 10,000 LPs

Date: 2026-12-01. Branch `impl/p3bv11-routing`; measured code at `9b14c06`.
- Code: `test/p3bv11/P3BV11Scalability.t.sol`.
- Data: `data/P3BV11_BENCHMARK.json` (`useful_capital`).
- Build: deployable (shard at 2,000 optimizer runs).

Complete swaps on a real PoolManager under `--isolate`. Synthetic quotes only: no research world is used, and no income
or P&L is computed.

```
P3BV11_SHARD_ARTIFACT=out/p3bv11-runs2000/RuleXShard11.sol/RuleXShard11.json P3BV11_BENCH=true \
  FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv11/t.sh --match-contract P3BV11Scalability --isolate -vv
```

## 1. Set-up (declared in the architecture before measurement)

**LP distributions** (shards of at most 16 LPs, LP cap 16):

| Distribution | Shards | Rule |
| --- | --- | --- |
| uniform | 7 / 63 / 625 | 16 LPs × 10,000 USDC |
| skewed | 7 / 63 / 625 | 16 LPs; deposits 1,000 × (1 + 99 u³) USDC, mean about 25,750 |
| imbalanced | 12 / 119 / 1,178 | Shard i holds 1 + (7 i mod 16) LPs of 10,000 USDC |

**Workloads** (100 quotes, each held 5 to 60 quotes, then recycled):
- Q-small: uniform up to the median shard's capacity.
- Q-mixed: log-uniform from 0.01 F to 4 F, F = 144,000 USDC (one full uniform shard).

**Routers** (all 3 on the same snapshot):
- R-O: the caller names the 4 largest fundable shards greedily.
- R-S: 4 draws.
- R-H: 1 draw, then the 4 largest fundable shards as candidates.

**Discovery** is an exact off-chain cache of every shard's fundable capacity.

**Metrics per run:**

| Metric | Meaning |
| --- | --- |
| eligible | USDC backing of all shards |
| idle | Σ fundable at the start |
| reach4 | The 4 largest fundable shards' sum: the most one quote can access |
| refused-idle | Quotes refused while Σ fundable ≥ q |
| within-top3 | Refusals the 3 largest shards could have funded |

## 2. What one quote can reach does not grow with the LP count

| LPs | Distribution | Eligible (USDC) | Idle capacity at start | reach4 at start | reach4 / idle |
| ---: | --- | ---: | ---: | ---: | ---: |
| 100 | uniform | 1,000,000 | 900,000 | 576,000 | 64% |
| 1,000 | uniform | 10,000,000 | 9,000,000 | 576,000 | 6.4% |
| **10,000** | **uniform** | **100,000,000** | **90,000,000** | **576,000** | **0.64%** |
| 10,000 | skewed | 258,728,208 | 232,855,387 | 2,633,546 | 1.13% |
| 10,000 | imbalanced | 100,000,000 | 90,000,000 | 576,000 | 0.64% |

**10,000 registered LPs do not let one quote use their capital.** A quote reaches 4 shards: at most 64 LPs' capacity.
- A larger reach needs larger shards, which the B1 budget limits to 16 LPs, or more legs, which the B2 budget limits.
- Skew helps only because some shards hold more capital per slot.

## 3. Results under the declared workloads (no preload)

Fill = filled / demand. Refused-idle = USDC refused while idle ≥ q, / demand.

| LPs | Dist. | Workload | R-O fill, refused-idle | R-S fill, refused-idle | **R-H fill, refused-idle** | R-H within-top3 |
| ---: | --- | --- | --- | --- | --- | ---: |
| 100 | uniform | Q-small | 45.6%, 0% | 45.7%, 10.29% | 45.6%, 0% | 0 |
| 100 | uniform | Q-mixed | 34.4%, 0% | 29.0%, 14.72% | 34.4%, 0% | 0 |
| 100 | skewed | Q-small | 46.3%, 0.61% | 43.7%, 8.49% | 45.9%, 1.93% | 0 |
| 100 | skewed | Q-mixed | 69.4%, 25.41% | 67.1%, 27.71% | 68.5%, 14.18% | 0 |
| 100 | imbalanced | Q-small | 77.2%, 2.12% | 73.9%, 8.94% | 77.2%, 2.12% | 0 |
| 100 | imbalanced | Q-mixed | 24.7%, 15.77% | 24.7%, 26.47% | 24.7%, 16.24% | 0 |
| 1,000 | uniform | Q-small | 100%, 0% | 100%, 0% | 100%, 0% | 0 |
| 1,000 | uniform | Q-mixed | 100%, 0% | 94.6%, 5.45% | **93.8%, 6.21%** | 0 |
| 1,000 | skewed | both | 100%, 0% | 100%, 0% | 100%, 0% | 0 |
| 1,000 | imbalanced | Q-small | 100%, 0% | 100%, 0% | 100%, 0% | 0 |
| 1,000 | imbalanced | Q-mixed | 87.1%, 12.91% | 64.7%, 35.35% | **93.5%, 6.49%** | 0 |
| 10,000 | uniform | both | 100%, 0% | 100%, 0% | 100%, 0% | 0 |
| 10,000 | skewed | both | 100%, 0% | 100%, 0% | 100%, 0% | 0 |
| 10,000 | imbalanced | Q-small | 100%, 0% | 100%, 0% | 100%, 0% | 0 |
| **10,000** | **imbalanced** | **Q-mixed** | 100%, 0% | 78.3%, 21.67% | **85.4%, 14.56%** | 0 |

**Sensitivity**, not part of the verdict (10,000 uniform, about 60% of every shard's capacity already committed by a
background hook, Q-mixed):

| Router | Fill | Refused-idle |
| --- | ---: | ---: |
| R-O | 84.2% | 15.84% |
| R-S | 58.1% | 41.86% |
| R-H | 89.0% | 11.03% |

**Reading.**
- **At 100 LPs, demand far exceeds capacity.** Most refusals are genuine shortages (idle < q); fill is 25% to 77% for
  every router.
- **R-H refuses some quotes that 4 shards could fund.** At 1,000 uniform, 1,000 imbalanced and 10,000 imbalanced
  (Q-mixed), every refusal is within 4 shards' reach but beyond 3 (within-top3 = 0). The draw took one of the 4 leg
  slots with a small or partly committed shard. R-O, which names the 4 largest directly, served these. This is the
  price of contract-selected flow.
- **R-S (draws only) is worst everywhere load matters**, up to 41.86% refused-idle: draws land on small shards and
  collide.
- **Per-quote gas** (R-H, 10,000 LPs): mean 887,507 (Q-small, about 1 leg) to 1,134,904 (Q-mixed, 1.41 legs). Maximum
  2,836,624 (4 legs).

## 4. Effects of distribution and imbalance

| Effect | Evidence |
| --- | --- |
| Uniform shards: every Q-mixed quote (≤ 4 F) fits 4 full shards | 10,000 uniform: no refusal |
| Skewed deposits make a few large shards that absorb large quotes | 10,000 skewed: no refusal; reach4 2.63M |
| Imbalanced shards: many small shards attract draws in proportion to their small weight, yet each draw takes a leg slot | 10,000 imbalanced Q-mixed: R-H 14.56% refused-idle; R-O 0% |
| Committed capital (preload) fragments capacity across shards | Refused-idle rises for every router |

## 5. The P3B-V1 "63% to 102%" figures, re-normalised

**Denominator.** P3B-V1's capital table (`P3BV1_GAS_FEASIBILITY.md` section 7) reports "filled volume as % of the
single reserve". The denominator is the single reserve's filled volume under the same quote sequence, **not demand**.
Values above 100% (k16-B heavy rotating: 102.3%) mean that design filled more than the single reserve on that path. That
is path dependence: a different refusal history. It is not more than 100% of demand.

Demand is identical across configurations within a pattern (seeded; refusals consume the same draws), so both
normalisations can be given. Shares of demand use filled / (filled + refused):

| Load, pattern | Demand (USDC) | Single | Isolated | 4 shards, 1 leg | 4 shards, ≤4 legs | 16 shards, 1 leg | 16 shards, ≤4 legs |
| --- | ---: | --- | --- | --- | --- | --- | --- |
| light, balanced | 1,941,797 | 100% / 1.000 | 100% / 1.000 | 100% / 1.000 | 100% / 1.000 | 100% / 1.000 | 100% / 1.000 |
| light, concentrated | 1,802,642 | 100% / 1.000 | 84.3% / 0.843 | 100% / 1.000 | 100% / 1.000 | 100% / 1.000 | 100% / 1.000 |
| light, rotating | 1,811,434 | 100% / 1.000 | 84.3% / 0.843 | 100% / 1.000 | 100% / 1.000 | 100% / 1.000 | 100% / 1.000 |
| heavy, balanced | 5,736,797 | **76.8%** / 1.000 | 60.5% / 0.787 | 70.1% / 0.913 | 76.8% / 1.000 | 49.7% / 0.647 | 75.4% / 0.982 |
| heavy, concentrated | 5,282,642 | **75.4%** / 1.000 | 47.2% / 0.626 | 69.6% / 0.923 | 75.4% / 1.000 | 48.8% / 0.647 | 73.2% / 0.970 |
| heavy, rotating | 5,366,433 | **70.3%** / 1.000 | 47.2% / 0.672 | 65.2% / 0.927 | 70.3% / 1.000 | 50.6% / 0.720 | 72.0% / 1.023 |

Each cell is "share of demand / ratio to the single reserve". Light rotating "isolated" is 1,527,584 of 1,811,433:
P3B-V1's logs truncate to whole USDC, so this one row's demand differs by 1 USDC.

**Correct statements:**
- Under heavy load the single reserve filled 70.3% to 76.8% of demand.
- 16 shards with up to 4 legs filled 72.0% to 75.4% of demand, which is 0.970 to 1.023 times the single reserve.
- Single-leg routing over 16 shards filled 48.8% to 50.6% of demand.
- "63% to 102%" are ratios to the single reserve: 62.6% is isolated vaults under heavy concentrated load, 102.3% is 16
  shards with up to 4 legs under heavy rotating load. **No figure above 100% is a share of demand.**

## 6. Verdict

**USEFUL CAPITAL SCALABILITY: FAIL** (rule fixed in the architecture: at 10,000 LPs, under R-H, refused-idle ≤ 1% of
demand for Q-small and Q-mixed).
- Q-small: 0% in all three distributions.
- Q-mixed: 0% for uniform and skewed, but **14.56% for imbalanced**.

Independently of the rule, reach4 is 576,000 USDC at every LP count: 0.64% of idle capacity at 10,000 uniform LPs.

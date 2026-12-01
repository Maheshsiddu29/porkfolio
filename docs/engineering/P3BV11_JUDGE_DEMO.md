# P3B-V1.1 judge demonstration

Measured code at `9b14c06` (branch `impl/p3bv11-routing`). A reproducible scenario on a real Uniswap v4 `PoolManager`. **Every number below is a recorded output** of
`test/p3bv11/P3BV11Demo.t.sol::test_demo`, run as:

```
cd ../Piggybank-p3bv11
FOUNDRY_OPTIMIZER_RUNS=2000 FOUNDRY_OUT=out/p3bv11-runs2000 FOUNDRY_CACHE_PATH=cache/p3bv11/c2000 forge build test/p3bv11/RuleXShard11.sol
P3BV11_SHARD_ARTIFACT=out/p3bv11-runs2000/RuleXShard11.sol/RuleXShard11.json \
  sh cache/p3bv11/t.sh --match-contract P3BV11Demo --isolate -vv
```

**Build and measurement.**
- Deployable build: the shard implementation at 2,000 optimizer runs, 23,198 bytes. Everything else uses the default
  profile.
- Gas lines are complete transactions under `--isolate`.
- Each line is printed as `DEMO|step|what|value`. The raw lines are in `data/P3BV11_BENCHMARK.json` (`demo`).

**Setup.**
- 3 shards (A, B, C) of 8 LPs × 10,000 USDC; each shard's capacity is 72,000 USDC.
- 2 independent hooks (H1, H2), both with the R-H router: 1 draw, then candidates.

## 1. Two independent hooks, exact and physically backed

| Output | Value |
| --- | ---: |
| H1 quote funded in shard A (USDC) | 9,000 |
| H2 quote funded in shard B (USDC) | 12,000 |
| H1's part from each of A's 8 equal LPs (exact Rule X) | 1,125 |
| Shard A: physical USDC claims / accounted backing + owed (raw) | 71,000,000,000 / 71,000,000,000 |
| Shard B: physical / accounted (raw) | 68,000,000,000 / 68,000,000,000 |

## 2. A real PoolManager swap through the drawn shard

| Output | Value |
| --- | ---: |
| `router.peek()` named shard C before the swap (1 = yes) | 1 |
| Swapper received USDC (raw) / paid W (raw) | 3,000,000,000 / 1,000,000,000,000,000,000 |
| Funded in shard C (USDC) | 3,000 |
| Complete swap gas: routed, 1 leg, 8 LPs, a shard's first quote | 644,602 |

## 3. Unrelated LPs and hooks do not change this swap's cost

**Comparison:** the same routed swap on shard A, from the same state, before and after the additions.

**Added:** 10 shards × 16 LPs (160 LPs) joined to the router (3 → 13 members), and 8 hooks.

| Output | Gas |
| --- | ---: |
| Before | 560,220 |
| After | 560,202 |
| Difference | 18 |

## 4. A multi-shard quote and its complete gas

| Output | Value |
| --- | ---: |
| Quote (USDC) | 120,000 |
| Drawn shard C funded (USDC) | 69,000 (all it had) |
| Candidate shard A funded / candidate B (USDC) | 51,000 / 0 |
| Legs used | 2 |
| Complete swap gas | 887,882 |
| Shard C physical / accounted (raw) | 8,000,000,000 / 8,000,000,000 |

## 5. Competing capital: safe rejection

| Output | Value |
| --- | ---: |
| H2 asks shard B for 6,000 USDC when 3,000 remain: served? (0 = refused) | 0 |
| Shard B unchanged by the refused swap (1 = yes) | 1 |
| H2 then takes exactly the last 3,000; B's fundable capacity after (USDC) | 0 |
| Shard B physical / accounted (raw) | 8,000,000,000 / 8,000,000,000 |

## 6. A large quote refused because capital is fragmented (unfavourable)

**State:** 12 shards of 1 LP were added.

| Output | Value |
| --- | ---: |
| Total idle capacity across all shards (USDC) | 120,000 |
| Capacity of the 4 largest shards: the most one quote can reach (USDC) | 39,000 |
| Quote (USDC) | 79,500 |
| Served (0 = refused) | 0 |
| Revert is `Fragmented` (1 = yes) | 1 |

The protocol holds 1.5 times the quote in idle capacity and still refuses it; the quote is 2 times what any 4 shards hold.

## 7. What the router improves, and what it does not

| Output | Value |
| --- | ---: |
| Router total weight (USDC of capacity) | 180,000 |
| Shard A weight (USDC); draws of A in 600 | 12,000; 40 (expected 600 × 12/180 = 40) |
| Shard C weight; draws of C in 600 | 0; 0 (no capacity, no draws) |
| **LIMIT:** shard B's weight after caller-named (mode 0) sells took its capacity to 0 (USDC) | 60,000 (stale) |
| Shard B's weight after anyone calls `sync` (USDC) | 0 |
| **LIMIT:** of 10 quotes whose submitter waits until the draw names shard A, quotes landing in A | 10 |
| **LIMIT:** prevrandao values (blocks) skipped to get there | 89 |

**Improvements over P3B-V1, with evidence:**
- The drawn leg is chosen by the contract in proportion to capacity (step 7), so a caller cannot name it.
- New shards receive flow without anyone's permission.
- Gas-limit steering is blocked (`Router11.t.sol`).
- Gas stays bounded with the pending cap (`P3BV11_GAS_AND_ADMISSION.md`).

**Unresolved:**
- The draw is public, so a patient submitter gets the shard it wants (step 7).
- Weights go stale until a sync (step 7).
- One quote reaches at most 4 shards (step 6).
- Exceeding EIP-170 at the default optimizer setting forced the 2,000-run build used here.

## Sources

| Step | Test code | Related tests |
| --- | --- | --- |
| 1, 4, 5 | `P3BV11Demo.t.sol` (`_backing`, `_snap`) | `Router11.t.sol::test_randomizedRoutedBacking` |
| 3 | `P3BV11Demo.t.sol` (`vm.snapshotState` before and after) | P3B-V1 `test_3_population_*` |
| 6 | `P3BV11Demo.t.sol` | `P3BV11_USEFUL_CAPITAL.md` |
| 7 | `P3BV11Demo.t.sol` | `Router11.t.sol::test_CE_grindingSteersTheDrawnLeg`, `test_drawFrequencies` |

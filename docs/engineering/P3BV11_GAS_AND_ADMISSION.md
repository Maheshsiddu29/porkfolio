# P3B-V1.1: shard admission rules and complete-transaction gas

Date: 2026-12-01. Branch `impl/p3bv11-routing`; measured code at `9b14c06`.
- Budgets, declared workloads and verdict rules: `P3BV11_ARCHITECTURE.md`, committed before measurement (`2936554`).
- Data: `data/P3BV11_BENCHMARK.json`.
- Code: `test/p3bv11/` (test-only).

## 1. How to reproduce

```
cd ../Piggybank-p3bv11        # impl/p3bv11-routing; lib/ = forge-std + v4-periphery (v4-core) as in P3B-V1
# deployable shard implementation (see section 2)
FOUNDRY_OPTIMIZER_RUNS=2000 FOUNDRY_OUT=out/p3bv11-runs2000 FOUNDRY_CACHE_PATH=cache/p3bv11/c2000 \
  forge build test/p3bv11/RuleXShard11.sol --sizes
A=out/p3bv11-runs2000/RuleXShard11.sol/RuleXShard11.json; G=9223372036854775807
P3BV11_BENCH=true FOUNDRY_GAS_LIMIT=$G sh cache/p3bv11/t.sh --match-contract P3BV11GasBench --isolate -vv              # build "prod"
P3BV11_SHARD_ARTIFACT=$A P3BV11_BENCH=true FOUNDRY_GAS_LIMIT=$G sh cache/p3bv11/t.sh --match-contract P3BV11GasBench --isolate -vv  # build "deployable"
P3BV1_BENCH=true FOUNDRY_GAS_LIMIT=$G sh cache/p3bv11/t.sh --match-contract P3BV11PendingBaseline --isolate -vv          # unmitigated P3B-V1 shard
```

**Helper and build settings.**
- `cache/p3bv11/t.sh` (untracked, like P3B-V1's helper) runs `forge test --match-path 'test/p3bv11/*'` with the default
  profile: solc 0.8.26, cancun, via-IR, optimizer_runs 44,444,444, `bytecode_hash = "none"`.
- The toolchain is forge 1.7.1.
- Without the bench flag the benchmark suites report as skipped.

**What a gas row is.**
- Every row is one transaction under `--isolate`: cold access lists, 21,000 intrinsic gas included, refunds applied.
- Swap rows are complete `PoolSwapTest.swap` transactions: router → `PoolManager.unlock` → `swap` → hook →
  `CapitalRouter` and shards → ERC-20 settlement.
- No row is extrapolated or model-derived.

## 2. Finding: the P3B-V1.1 shard exceeds EIP-170 at the default optimizer setting

| Build | Shard implementation runtime | Margin to 24,576 |
| --- | ---: | ---: |
| P3B-V1 shard, default profile (P3B-V1 report) | 22,403 | +2,173 |
| **P3B-V1.1 shard, default profile ("prod")** | **27,689** | **−3,113: not deployable** |
| P3B-V1.1 shard, optimizer_runs 2,000 ("deployable") | 23,198 | +1,378 |
| P3B-V1.1 shard, optimizer_runs 200 | 21,573 | +3,003 |

Clone 45 bytes; routed hook 12,617; factory 2,493; router 4,509.

**Why it went unnoticed, and how much trimming helps.**
- Foundry deployed the oversized implementation in tests without error, so the limit is not enforced by the harness.
- Removing `fundFill` and five views saves under 1,000 bytes, because via-IR at 44M runs inlines heavily.

**Remedy, as measured here.**
- The shard implementation is compiled separately at 2,000 runs and deployed through `P3BV11_SHARD_ARTIFACT`.
- The factory accepts a pre-deployed implementation and checks its immutables.
- Everything else (PoolManager, hook, router) keeps the default profile.

**Verdicts use the deployable build.** It costs +0.5% to +1.0% gas in the measured cells, for example W1 916,505 →
921,760.

## 3. Admission rules (what bounds the gas)

| Rule | Where | Effect | Evidence |
| --- | --- | --- | --- |
| LP cap ≤ 32 | Shard `initialize` | Funding loop ≤ 32 accounts | `test_lpCapAtMost32` |
| Minimum deposit M = 1,000 USD, top-ups included | Shard `deposit`, `displace` | No 1-raw accounts (P3B-V1 CE-2 no longer reproduces) | `test_minimumDeposit`, `test_CE2_dustDepositRefused` |
| Same-second merge | Ledger `_deposit` | k same-second deposits → 1 tranche and 1 lot. Exact | `test_sameSecondDepositsMerge`, differential |
| Pending cap K = 2 | Ledger `_deposit` | ≤ 2 tranche entries per account, so a funding reads ≤ 3 tranche slots per LP | `test_pendingCap`, `test_pendingCapBoundsTrancheEntries`, maxPending = 2 in every matrix cell |
| Displacement | Shard `displace` | A full shard admits a newcomer by paying out an account < M with E = 0, no lock and no unexpired lot | `test_displacement`, `test_displacementRefusals`, `test_displacementRespectsCommitmentsAndLots` |

**Exactness of the rules.** `RuleXLedger11.t.sol` checks the ledger against the frozen `ClaimsBookModel`:
- **Randomized:** 60 sequences, 15,000 operations, pending caps 1, 2 and 32. Every output and every state equal.
  - 2,024 deposits refused by the pending cap and 2,239 by the lot cap; the model's deposit is then not applied.
  - 1,708 fund-up-to calls equal the model's fund(min(q, fundable)).
  - The maintained capacity sum equals its recomputation and the model's fundable capacity 12 s later, after every
    operation.
- **Research fixture:** all 17,635 records replay at K = 2 with no deposit refused and every recorded output equal.

**Residual (CE-4).** An account below M keeps its slot while it always holds an unmatured queued exit.
- Each renewal costs 80,682 gas (deployable, steady state). Renewal is needed within 3,600 s: about 1.94M gas per
  slot per day.
- The account pays out about 10 raw units per renewal (`test_CE_rollingLockHoldsASubMinimumSlot`).
- The other ways to block displacement are:
  - an unexpired lot, which needs a deposit ≥ M within the last 86,400 s;
  - an open commitment, which needs capacity, so value.

  Slot holding is therefore not free, but CE-4's cost is gas, not capital.

## 4. The pending-deposit attack: unmitigated against mitigated

**Setup.**
- Every LP of every leg holds a 10,000 USDC base deposit that is 13 s old (active), then makes k attack deposits.
- Every LP funds its full active capacity.
- Unmitigated: the P3B-V1 shard, 1-raw attack deposits in the swap's second. Its 32-lot ring admits at most 31.
- Mitigated: the P3B-V1.1 shard, attack deposits of M, one per second (distinct). The same-second variant merges.

**Complete sell swap, P = 16** (gas; mitigated = deployable build, distinct seconds, caller-named legs R-O):

| Legs | Version | k = 1 | 2 | 4 | 8 | 16 | 31 or 32 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | P3B-V1, unmitigated | 751,685 | 835,462 | 864,903 | 1,062,422 | 1,363,904 | 1,885,330 |
| 1 | P3B-V1.1 | 771,789 | 862,064 | 862,234 | 862,334 | 816,058 | 861,526 |
| 2 | P3B-V1, unmitigated | 1,348,317 | 1,516,041 | 1,574,985 | 1,969,615 | 2,573,106 | 3,615,783 |
| 2 | P3B-V1.1 | 1,388,783 | 1,569,333 | 1,569,374 | 1,569,584 | 1,477,022 | 1,568,109 |
| 4 | P3B-V1, unmitigated | 2,542,385 | 2,878,216 | 2,995,988 | 3,785,242 | 4,991,686 | 7,077,570 |
| 4 | P3B-V1.1 | 2,623,312 | 2,984,438 | 2,984,650 | 2,984,502 | 2,799,406 | 2,981,874 |

**P = 32:**

| Legs | Version | k = 1 | 2 | 4 | 8 | 16 | 31 or 32 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | P3B-V1 | 1,166,308 | 1,359,991 | 1,393,444 | 1,813,500 | 2,418,861 | 3,434,243 |
| 1 | P3B-V1.1 | 1,206,098 | 1,407,613 | 1,408,076 | 1,408,286 | 1,289,948 | 1,409,045 |
| 4 | P3B-V1 | 4,201,790 | 4,975,597 | 5,108,708 | 6,789,820 | 9,211,081 | **13,272,025** |
| 4 | P3B-V1.1 | 4,361,224 | 5,166,539 | 5,166,794 | 5,166,840 | 4,694,222 | 5,169,725 |

**Reading.**
- With the cap, gas is flat in k from k = 2. Every cell has maxPending = 2, with 3,328 of 4,096 attack deposits
  refused at 4 × 32, k = 32.
- The k = 16 dip arises because by then some attack tranches have activated and the cursor moved past them.
- Same-second attacks merge into one tranche (maxPending 1): 4 × 32 = 4,863,100 at k = 32.
- Sybil form, unmitigated: 1 real LP plus 1-raw sybils with 31 pending each costs 1,885,631 (16 slots) and 3,556,675
  (32 slots). Under P3B-V1.1 a sybil needs M per deposit and is an ordinary LP: the rows above.
- **The cap costs honest LPs:** a third deposit in a third distinct second within 12 s is refused. Same-second deposits
  are not.

## 5. W1, the B1 workload (declared before measurement)

**State.**
- R-H routed sell; one funded leg (the drawn shard); every LP funds.
- 31 live lots per LP and 2 pending tranches per LP. That is the ring at the cap, at least as heavy as the declared
  "one pending".
- First quote; router depth 12 with 63 other members.

| Cell | prod | **deployable** | vs B1 = 1,000,000 |
| --- | ---: | ---: | --- |
| W1, P = 16, depth 12 | 916,505 | **921,760** | **Within: 78,240 headroom (7.8%)** |
| Same state, caller-named leg (no router) | 804,580 | 809,968 | Router overhead +111,792 |
| W1, P = 16, depth 10 | 905,233 | 910,487 | Within |
| W1, P = 16, depth 16 (65,536 positions) | 938,816 | 944,071 | Within |
| W1, P = 32, depth 12 | 1,383,777 | 1,394,068 | **Over B1** |

**The headroom is narrower outside W1.** The matrix cell "R-H, 1 leg, P = 16, 2 pending" is 983,636 (deployable). It
differs from W1 in one way: each LP keeps capacity after funding. W1's funding drains every LP's capacity to zero, and
the resulting storage refunds lower W1's bill. So the heaviest measured single-leg P = 16 routed swap has 16,364 gas
(1.6%) of headroom. It is still within B1.

**Router overhead.**
- About +112,000 gas per funded leg (draw, reserve-then-fill, weight sync).
- About 5,600 gas per tree level: depth 10 → 16 adds 33,584.

## 6. Envelope E2 (B2 = 15,000,000)

| Cell (deployable build) | Gas |
| --- | ---: |
| R-H, 1 / 2 / 4 legs × 16 LPs, 2 pending | 983,636 / 1,665,984 / 3,037,545 |
| R-H, 1 / 2 / 4 legs × 32 LPs, 2 pending | 1,528,809 / 2,687,343 / 5,005,730 |
| R-O, 4 legs × 32 LPs, attack k = 32 (largest mitigated matrix cell) | 5,169,725 |
| R-H worst shape: drawn shard of 32 LPs with 0 capacity (stale weight) + 4 funded legs of 32 LPs; 5 shard calls | 5,026,934 |
| **4-draw hook: 4 zero-capacity drawn shards + 4 funded legs of 32 LPs; 8 shard calls** | **5,748,994** |
| Recycle of the 4-leg quote (128 funders) | 2,065,064 |
| Recover after deadline (32 funders) / lapse (32 funders) | 578,819 / 467,544 |
| P = 32, W1 state: idle / 20 open quotes / 16 queued exits / 16 instant exits, all in the swap's block | 1,394,050 / 1,325,687 / 1,394,098 / 1,393,937 |

**Maximum measured: 5,748,994. Headroom to B2: 9,251,006 (61.7% of B2).**
- Prod build: the maximum is 5,690,734.
- The unmitigated P3B-V1 shard at the same 4 × 32 is 13,272,025. It is within B2 but leaves 1.7M of headroom.

Concurrent activity does not raise funding gas:
- funding reads no open quotes and no exit requests;
- 20 open quotes lower it, because cursors and slots were already written.

## 7. Onboarding and slot costs (deployable build)

| Operation | Gas |
| --- | ---: |
| `createShard` | 170,917 |
| First deposit (admission) of 10,000 USDC | 324,896 |
| Top-up deposit (M) | 127,376 |
| `router.join` (depth 12) | 162,888 |
| `router.join` (depth 16, first member: 17 zero-to-non-zero writes) | 555,168 |
| `router.sync`, weight changed / unchanged | 85,718 / 39,233 |
| `router.evict` | 133,148 |
| `displace` (a sub-M account) + 10,000 USDC deposit | 171,284 |
| CE-4 renewal of a queued exit (first / steady) | 95,281 / 80,682 |

A new LP that finds every shard full can enter on its own: create a shard, deposit, join the router. That costs
170,917 + 324,896 + 162,888 = **658,701 gas** at depth 12.

## 8. Verdicts on the rules fixed before measurement

| Verdict | Result | Basis |
| --- | --- | --- |
| SHARD ADMISSION SAFETY | **PASS** | Cap ≤ 32 enforced. K bounds tranche entries (maxPending ≤ 2 in all 108 mitigated cells). Displacement only under its precondition (3 tests). No accepted outcome changed (differential). Slot-holding routes and their cost measured (CE-4: gas, not capital) |
| FULL TRANSACTION GAS | **PASS** (deployable build; P = 16 for B1) | W1 = 921,760 ≤ 1,000,000. Heaviest single-leg P = 16 cell 983,636. E2 maximum 5,748,994, headroom 9,251,006. P = 32 does not meet B1 (1,394,068); it is within B2 only. The prod build fails EIP-170 (section 2) |

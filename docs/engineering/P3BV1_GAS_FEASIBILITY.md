# P3B-V1 gas feasibility and the judge-facing scalability matrix

Date: 2026-11-30. All numbers are from commit `f1afd24` (branch `impl/p3bv1-sharding`). Machine-readable:
`docs/engineering/data/P3BV1_BENCHMARK.json` (319 rows, capital study, provenance). Curves:
`docs/engineering/data/p3bv1_*.svg`.

## 1. How to reproduce

```
cd ../Piggybank-p3bv1    # impl/p3bv1-sharding @ f1afd24; lib/ = forge-std + v4-periphery (v4-core) as in the repo
P3BV1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv1/t.sh --match-contract P3BV1GasBench --isolate -vv > bench.log
P3BV1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv1/t.sh --match-contract P3BV1CapitalEfficiency --isolate -vv > capital.log
python3 -I -B simulations/p3bv1/bench_report.py bench.log capital.log f1afd24
```

Without `P3BV1_BENCH=true` these two suites report as skipped (they need far more than the default test gas limit). The
flag only skips or runs a test; it is read in the test frame, outside every measured transaction. The numbers below
were taken at `f1afd24`, before the flag was added; the measured code is unchanged.

`cache/p3bv1/t.sh` (untracked helper) runs `forge test --match-path 'test/p3bv1/*'`, skipping the rest of the project.
It uses the default profile of `foundry.toml`, which is the production setting:
- solc 0.8.26, evm cancun;
- via-IR, optimizer runs 44,444,444;
- `bytecode_hash = "none"`.

The toolchain is forge 1.7.1. Measured results:
- gas matrix: 15 tests passed, 186 s;
- capital study: 6 tests passed.

## 2. What each number is

| Class | Meaning |
| --- | --- |
| **Complete transaction (Foundry local, measured)** | One transaction under `--isolate`: cold access lists, 21,000 intrinsic gas included (calibration: an empty call = 21,341). A swap row is `PoolSwapTest.swap`: router → `PoolManager.unlock` → `swap` → hook `beforeSwap` → shard(s) → ERC-20 settlement of the router's deltas. This is the cost a swapper pays, apart from calldata pricing differences of a real router |
| **Research-ledger gas (measured)** | `RuleXLedgerHarness` calls without tokens or PoolManager. Not a protocol cost; shown to separate accounting from execution |
| **Model-derived** | None in this report |
| **Extrapolation** | None. Unmeasured cells are marked "not measured" |
| **Unimplemented proposal** | Marked as such in section 8 |

r/w: SLOAD/SSTORE operations on the measured shard (`vm.accesses`, repeats counted).

## 3. Single-shard LP scaling (complete transactions)

Every LP holds 10,000 USDC; a quote of 3,000 USDC per LP, so all N LPs fund. Cases:
- **Typical:** deposits older than 12 s.
- **Declared worst case** (fixed in the architecture before measurement):
  - every LP has 31 older lots and 1 pending tranche;
  - first quote on the shard.
- **Adversarial:** every LP made 32 deposits within the last 12 s (32 pending tranches each).

| Operation \ LPs in shard | 1 | 8 | 16 | 32 | 48 | 64 | 96 | 128 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Sell swap, first quote, typical | 371,701 | 540,095 | 745,377 | 1,156,192 | 1,567,947 | 1,980,180 | 2,806,068 | 3,634,598 |
| Sell swap, first quote, **declared worst** | 371,939 | 542,020 | **749,225** | 1,163,872 | 1,579,276 | 1,995,276 | 2,828,987 | 3,665,167 |
| Sell swap, second quote, typical | 286,312 | 438,004 | 624,187 | 996,795 | 1,370,349 | 1,744,288 | 2,493,729 | 3,245,812 |
| Sell swap, adversarial (32 pending per LP) | 442,799 | 1,108,714 | 1,882,977 | 3,431,372 | not measured | 6,530,454 | not measured | 12,735,013 |
| Recycle swap (settles all funders) | 208,727 | 289,363 | 382,695 | 569,671 | 756,376 | 943,423 | 1,318,168 | 1,693,067 |
| Recover after deadline (in kind) | 56,415 | 155,327 | 276,138 | 517,867 | 759,740 | 1,001,758 | 1,486,224 | 1,971,267 |
| Reserve (hook admin tx), typical | 180,273 | 331,951 | 518,130 | 890,908 | 1,264,269 | 1,638,209 | 2,387,799 | 3,139,690 |
| Fill-reserved swap | 216,542 | 216,567 | 216,583 | 216,450 | 216,629 | 216,658 | 216,544 | 216,735 |
| Lapse after deadline | 54,074 | 133,142 | 226,457 | 413,194 | 600,075 | 787,101 | 1,161,583 | 1,536,642 |
| LP instant exit 50% (typical; 32 lots: next row) | 126,320 | 126,346 | 126,378 | 126,420 | 126,471 | 126,533 | 126,615 | 126,716 |
| LP instant exit 50% with 32 lots | 200,192 | 200,224 | 200,266 | 200,326 | 200,404 | 200,502 | 200,637 | 200,808 |
| Queued exit request 50% (32 lots) | 131,309 | 210,720 | 210,782 | 210,873 | 210,991 | 211,137 | 211,339 | 211,596 |
| Complete queued exit | 81,715 | 115,942 | 115,974 | 116,015 | 116,067 | 116,128 | 116,211 | 116,313 |
| Deposit, new LP (admission) | 215,644 | 215,644 | 215,644 | 215,644 | 215,644 | 215,644 | 215,644 | (shard full) |
| Deposit, existing LP | 120,616 | 120,616 | 120,616 | 120,616 | 120,616 | 120,616 | 120,616 | 120,616 |

**Comparators.**
- **Hookless v4 swap** (same router, full-range pool, no tick crossed): 136,616 gas in steady state (173,416 for the
  first swap). A 1-LP shard swap costs 286,312 in steady state: +149,696 for the hook, the custom curve and the
  claims movements.
- **Research ledger only:** funding costs 153,161 at 1 LP, 939,934 at 32 and 3,424,507 at 128. Recovery costs 54,563
  at 1 LP and 1,992,291 at 128. A complete swap adds about 220k on top of ledger funding (1,980,180 against
  1,765,825 at 64 LPs).

**Marginal cost per LP.** A funding LP costs about 25,700 gas per sell. The shard writes about 1.5 slots per funding
LP: its account word, and half a packed part slot (109 writes at 64 LPs).

**Maximum LPs per shard under B1 = 1,000,000 gas** (declared worst case, first quote; from the measured N):

| Operation | Largest measured N within B1 |
| --- | --- |
| Sell swap | **16** (749,225; 32 → 1,163,872) |
| Recycle swap | 64 (943,423) |
| Recover | 48 (759,740) |
| Reserve | 32 (967,373) |
| Lapse | 64 (787,101) |
| Exits, completions, deposits, fill-reserved | All N up to 128 |
| Adversarial sell | 1 (442,799; 8 → 1,108,714) |

The binding operation is the sell (funding), so **the practical shard size is 16 LPs**. Under the adversarial pending
state, no shard of 8 or more LPs stays within B1.

**Bytecode** (runtime):

| Contract | Bytes | Note |
| --- | ---: | --- |
| Shard implementation | 22,403 | Under the 24,576 limit; deployed once |
| Clone | 45 | |
| Hook | 9,340 | |
| Factory | 2,493 | |

**Deployment:**

| Action | Gas |
| --- | ---: |
| Factory and implementation | 5,131,515 |
| Hook | 1,997,813 |
| `createShard` | 207,429 (first) / 173,229 (later) |
| `registerHook` | 95,241 |

## 4. Total protocol LPs, shard size and shard count (complete transactions)

The measured shard always has P LPs; all other LPs are in other shards of P.

| P (LPs per shard) | Total LPs | Shards | Sell swap on the measured shard | Recycle swap | LP exit 50% | `createShard` |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 16 | 100 | 7 | 747,886 | 363,470 | 90,001 | 173,241 |
| 16 | 1,000 | 63 | 747,720 | 363,689 | 90,034 | 173,258 |
| 16 | 10,000 | 625 | 747,810 | 363,779 | 90,213 | 173,347 |
| 64 | 100 | 2 | 1,982,593 | 924,133 | 90,011 | 173,245 |
| 64 | 100 + 1,000 empty shards | 1,002 | 1,982,611 | 924,151 | 90,047 | 173,264 |
| 64 | 1,000 | 16 | 1,982,614 | 924,154 | 90,053 | 173,267 |
| 64 | 10,000 | 157 | 1,982,706 | 924,246 | 90,237 | 173,359 |
| 128 | 1,000 | 8 | 3,636,944 | 1,673,708 | 90,037 | 173,259 |
| 128 | 10,000 | 79 | 3,637,042 | 1,673,806 | 90,233 | 173,357 |
| 32 | 64 / 128 / 256 / 512 | 2 / 4 / 8 / 16 | 1,158,874 / 1,158,881 / 1,158,906 / 1,158,738 | 550,225 to 550,466 | 90,004 to 90,079 | 173,242 to 173,280 |

**Largest variation from unrelated LPs, shards or empty shards:**
- sell: +113 gas (0.006%);
- exit: +236 gas (0.26%).

Both are within the predeclared tolerance (±max(1%, 2,000 gas)). The residual comes from larger storage keys and
counters (LP and shard nonces), not from iteration. Nothing on-chain iterates shards, hooks or LPs outside the selected
shards.

## 5. Hook count and multi-shard execution (complete transactions)

**Hook count** (a 32-LP shard; every hook has its own pool):

| Registered hooks | Hook #1 sell swap | Last-registered hook's sell (the shard's second quote) | Hook #1 recycle |
| ---: | ---: | ---: | ---: |
| 2 | 1,156,374 | 1,014,041 | 569,419 |
| 8 | 1,156,374 | 1,014,087 | 569,465 |
| 32 | 1,156,374 | 1,014,249 | 569,626 |

Hook #1's swap is identical at 2, 8 and 32 hooks. The last hook's swap varies by at most 208 gas.

**Legs per quote** (every LP of every leg funds):

| LPs per shard | 1 leg | 2 legs | 4 legs | Recycle with 1 / 2 / 4 legs |
| ---: | ---: | ---: | ---: | --- |
| 16 | 745,374 | 1,338,186 | 2,524,551 | 363,456 / 597,244 / 1,064,833 |
| 32 | 1,156,371 | 2,160,168 | 4,168,591 | 550,211 / 970,751 / 1,811,836 |
| 64 | 1,979,887 | 3,807,666 | 7,463,319 | 924,355 / 1,718,608 / 3,307,733 |
| 128 | — | — | 14,080,749 | not measured |

**Worst cells: 4 legs with 32 pending tranches per LP**

| LPs per shard | 4-leg sell swap | Within B2 = 15M? |
| ---: | ---: | --- |
| 16 | 7,074,802 | Yes |
| 32 | 13,269,088 | Yes |
| 64 | **25,664,748** | **No** |
| 128 | **50,483,372** | **No** |

**Summary of the shape.**
- Cost is additive in legs: each extra leg adds about one shard's funding cost.
- There is no cross-leg interaction.
- Every typical cell, up to 4 legs × 128 LPs, is within B2.
- The adversarial cells at 64 and 128 LPs per shard exceed B2.

## 6. Contention and withdrawal activity (32-LP shard, complete sell swap)

| State | Gas |
| --- | ---: |
| Idle shard, first quote after deposits | 1,156,374 |
| 20 open quotes from another hook | 1,011,373 |
| 16 of 32 LPs with queued exits | 1,200,488 |
| 16 of 32 LPs exited 50% in the same block | 1,117,968 |

Differences of -12.5% to +3.8% come from whether LPs' tranche cursors were already advanced: a one-time write per LP.
They do not come from the number of open quotes or requests: funding never reads open quotes or exit requests.

## 7. Capital-efficiency retention (synthetic flow, complete transactions)

**Setup.**
- 64 LPs × 10,000 USDC; 4 hooks; 240 quotes per run; recycled after 5 to 60 quotes.
- The same seeded sequence for every topology. No research world is used, and the price never moves, so there is no
  P&L.
- Light load: quotes up to 15,000 USDC. Heavy load: up to 45,000 USDC, more than one 4-LP shard can fund.

**Filled volume as % of the single reserve** (refused quotes in brackets):

| Load and demand | Single (64 LPs) | Isolated (16 per hook) | 4 shards, 1 leg | 4 shards, ≤4 legs | 16 shards, 1 leg | 16 shards, ≤4 legs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Light, balanced | 100 (0) | 100 (0) | 100 (0) | 100 (0) | 100 (0) | 100 (0) |
| Light, concentrated | 100 (0) | 84.3 (29) | 100 (0) | 100 (0) | 100 (0) | 100 (0) |
| Light, rotating | 100 (0) | 84.3 (27) | 100 (0) | 100 (0) | 100 (0) | 100 (0) |
| Heavy, balanced | 100 (43) | 78.7 (74) | 91.3 (49) | 100 (43) | **64.7** (76) | 98.2 (43) |
| Heavy, concentrated | 100 (41) | 62.6 (106) | 92.3 (44) | 100 (41) | 64.7 (73) | 97.0 (42) |
| Heavy, rotating | 100 (53) | 67.2 (104) | 92.7 (54) | 100 (53) | 72.0 (73) | 102.3 (49) |

**Stranded volume** (refused while enough total capacity existed elsewhere):

| Configuration | Heavy load, all patterns |
| --- | --- |
| Single reserve; 4 shards with ≤4 legs | 0 |
| 16 shards, 1 leg | 2.6M to 2.9M USDC |
| 16 shards, ≤4 legs | 0.32M to 0.52M USDC |

**Gas per run** (sell plus recycle transactions, heavy balanced):

| Configuration | Gas |
| --- | ---: |
| Single reserve | 552M |
| 4 shards, ≤4 legs | 253M |
| 16 shards, ≤4 legs | 182M |
| Isolated | 172M |

The single reserve funds through all 64 LPs on every quote.

**Reading.**
- Sharding with single-shard routing loses most of the shared-reserve benefit as shards shrink: at 16 shards it is no
  better than isolated vaults.
- Multi-leg funding recovers it in these traces. 16-shard, 4-leg retains 97% to 102% (the >100% is path dependence:
  a different refusal history).
- At 10,000 LPs with B1-sized shards (16 LPs), 4 legs reach 64 LPs' capital, about 0.64% of the total. A quote larger
  than that cannot be funded at all, however much capital the protocol holds.

**Scalable registration is not scalable capital utilisation per quote.**

## 8. Findings for design (not implemented)

1. **Pending-tranche griefing.** An LP that makes many small deposits within 12 s makes every funding in its shard
   read up to 32 tranche slots for it: +71,000 gas per such LP, measured at 64 LPs. It costs the attacker about 31
   deposits (≈ 2.7M to 3.7M gas). Proposal: refuse a deposit when an LP already has 2 pending tranches (an admission
   rule; the outcome of accepted operations is unchanged). This would bring the adversarial rows close to the
   declared worst case. Not implemented, not measured.
2. **Configuration.** The measured cells show 4 legs × 32 LPs within B2 even adversarially (13,269,088). 4 legs × 64
   does not (25,664,748). A factory bound of P ≤ 32 when legs ≤ 4, or the pending cap of finding 1, is required for
   B2. The prototype allows P up to 128.
3. **Per-quote funder storage.** It is about 10,000 gas per funding LP (a new packed slot per two LPs). Committing a
   hash of the parts and emitting them in an event would remove most of it, but settlement would then need the parts
   in calldata. Not implemented, not measured.

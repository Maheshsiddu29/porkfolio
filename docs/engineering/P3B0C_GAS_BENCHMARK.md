# P3B-0c gas benchmark (test-only B-E v2 prototype)

Date: 2026-11-30. Contract: `test/model/P3B0cEpochLedger.sol` (test-only, 30,300 runtime bytes). Harness:
`test/model/P3B0cGasBench.t.sol`.

```
P3B0C_DORMANT_FULL=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3b0/mt.sh --match-contract P3B0cGasBench --isolate -vv
```

Without `P3B0C_DORMANT_FULL=true`, the 180-day cases at 300 s and 900 s are skipped. Their setup exceeds the default
2^30 test gas limit, so a plain `forge test` reports them as skipped, not failed.

- Result: 15 passed, 0 failed. 6,762 s wall time, almost all of it the 180-day, 300-second dormant case.
- `--isolate` makes every measured call its own transaction:
  - cold storage;
  - 21,000 intrinsic gas included;
  - "r/w" = storage slots read and written (`vm.accesses`).

**What the absolute numbers mean.** They are those of an unoptimized prototype. They are not production estimates.
The result is how cost grows with LPs, open quotes, lots and dormancy. The runtime size is above the 24,576-byte
deployment limit; a production version would have to be split, and has not been designed.

## 1. LP count (1 to 1,000 LPs)

Every LP holds 1,000 USDC. The quote is sized to the pool.

| Operation | 1 | 10 | 100 | 400 | 1,000 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rollover, LPs join | 240,491 | 240,491 | 240,491 | 240,491 | 240,491 |
| Fund | 489,087 | 489,087 | 489,099 | 489,099 | 489,099 |
| Fill | 157,449 | 157,437 | 157,449 | 157,449 | 157,449 |
| Settle, same epoch (recycle) | 132,118 | 132,109 | 132,118 | 132,118 | 132,118 |
| Rollover, members roll | 237,084 | 237,084 | 237,084 | 237,084 | 237,084 |
| Settle, cross-epoch (lapse) | 316,738 | 316,738 | 316,738 | 316,738 | 316,738 |
| Realize one LP (1 boundary) | 299,626 | 299,635 | 299,655 | 299,673 | 299,692 |
| Exit 50% (member, no slack: detaches) | 547,412 | 552,231 | 552,268 | 552,305 | 552,343 |
| Lock 50% | — | 706,210 | 706,266 | 706,323 | 706,380 |
| Complete | — | 72,612 | 72,650 | 72,687 | 72,725 |
| Exit 100% (leaver) | — | 644,854 | 644,892 | 644,930 | 644,968 |
| Claim (leaver) | — | 100,139 | 100,176 | 100,213 | 100,252 |
| Deposit (member tops up) | — | 528,231 | 528,231 | 528,231 | 528,231 |
| Deposit (new LP) | 536,403 | 437,626 | 437,626 | 454,738 | 454,738 |

**Hot path.**
- Fund, fill, settle and rollover read and write the same slots at every LP count (58/23, 21/9, 63/20, 77/26,
  32/14).
- LP operations grow by at most about 100 gas from 1 to 1,000 LPs: the calldata and memory cost of larger LP ids and
  amounts, not storage.

**Sybil fragmentation** adds LPs, not work per operation; its accounting effect is in
`P3B0C_DETACH_AND_DUST.md` section 5.4.

## 2. Open quotes (1 to 1,000 per cohort)

Ten LPs. m quotes are open in one epoch, two of every three filled. A member detaches after m/2 quotes, creating a
range; the rest are funded into the ranged cohort.

| Operation | 1 | 10 | 49 | 100 | 400 | 1,000 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Member exit that detaches (range creation) | 529,366 | 729,704 | 728,042 | 795,999 | 817,129 | 840,582 |
| Fund in a ranged cohort | 534,658 | 338,837 | 498,283 | 350,219 | 350,257 | 338,963 |
| Fill in a ranged cohort | 183,435 | 215,680 | 236,227 | 175,703 | 175,715 | 164,392 |
| Settle last-funded (ranged) | 321,645 | 760,264 | 1,138,827 | 1,000,582 | 1,024,455 | 852,484 |
| Settle first-funded (ranged) | — | 460,362 | 476,290 | 481,505 | 491,900 | 513,771 |
| Rollover | 261,381 | 212,567 | 212,567 | 212,567 | 212,567 | 212,567 |
| Realize detached LP (range) | 162,333 | 236,179 | 256,022 | 276,997 | 296,861 | 339,962 |
| Range valuation on exit | 374,021 | 508,128 | 550,254 | 596,818 | 639,218 | 737,277 |
| Member leaves (all positions to ranges) | 397,810 | 550,191 | 550,233 | 550,279 | 550,329 | 550,391 |
| Leaver release-all | — | 622,589 | 769,308 | 799,688 | 875,796 | 1,012,036 |

**Reading the table.**
- Every operation grows logarithmically, or not at all. From 10 to 1,000 open quotes (100 times more):
  - range valuation +45%;
  - release-all +63%;
  - range realization +44%.
- Settlement's tree updates depend on the bit pattern of the quote's index (an update stops at the first power of
  two), so cost is not monotone in m. It is bounded by the trees' depth: at most 212 slots read at any m.
- With m = 1, the cohort's trees are created at the first range: a one-time cost.
- v1's equivalent operations were linear in open quotes (`P3B0B_GAS_BENCHMARK.md`).

## 3. Deposit lots (1 to 400 historical lots)

LP 1 makes h deposits in batches of at most 32. Each batch expires (86,400 s) before the next, so at most 32 lots are
live at any time.

| Operation | 1 | 32 | 100 | 400 |
| --- | ---: | ---: | ---: | ---: |
| Exit 50% (prunes expired lots first) | 462,397 | 542,842 | 523,147 | 523,147 |
| Exit 50% again (nothing to prune) | 138,791 | 138,791 | 138,791 | 138,791 |
| Deposit | 369,769 | 369,769 | 369,769 | 369,769 |

**Reading the table.**
- After 100 or 400 historical lots, the first exit prunes the last batch (at most 32 lots). Earlier batches were
  pruned by the deposits that followed them.
- Each lot is pruned once, so the cost does not grow with history.
- At the cap, a 33rd live lot is refused (`Refused`), and an exit of the whole balance succeeds.

## 4. Dormant LP withdrawal

**Setup.**
- One dormant LP (1,000 USDC) and one active LP (10,000 USDC).
- Every epoch is active: a 50 USDC quote is funded each epoch, and the quote funded two epochs earlier lapses. So
  quotes are open across epochs, and the dormant LP holds up to three positions.
- After the inactivity period, `realize(1, S)` is called until the checkpoint reaches the current epoch.
- S adapts to the measured cost per boundary so that each call stays under 13.5M gas: a 1.5M margin under the
  criterion's 15M per call.
- The LP then exits in full.

| Inactivity | E (s) | Boundaries | Calls | Total gas | Max call gas | Gas per boundary | Exit after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 day | 300 | 288 | 2 | 13,668,653 | 10,487,583 | 47,460 | 764,729 |
| 1 day | 900 | 96 | 2 | 4,800,703 | 3,181,059 | 50,007 | 764,629 |
| 1 day | 3,600 | 24 | 1 | 1,335,130 | 1,335,130 | 55,630 | 764,589 |
| 7 days | 300 | 2,016 | 8 | 94,356,464 | 13,494,491 | 46,804 | 765,645 |
| 7 days | 900 | 672 | 4 | 31,694,375 | 13,447,938 | 47,164 | 764,934 |
| 7 days | 3,600 | 168 | 2 | 8,124,102 | 4,943,035 | 48,358 | 764,642 |
| 30 days | 300 | 8,640 | 31 | 403,688,699 | 13,496,397 | 46,723 | 769,158 |
| 30 days | 900 | 2,880 | 11 | 134,701,432 | 13,494,575 | 46,771 | 766,103 |
| 30 days | 3,600 | 720 | 4 | 33,910,155 | 13,447,938 | 47,097 | 764,959 |
| 180 days | 300 | 51,840 | 181 | 2,422,130,626 | 13,500,074 | 46,724 | 792,062 |
| 180 days | 900 | 17,280 | 61 | 807,230,972 | 13,498,477 | 46,715 | 773,738 |
| 180 days | 3,600 | 4,320 | 16 | 201,944,933 | 13,494,934 | 46,746 | 766,868 |

**Cost per boundary.**
- About 46,700 gas per active boundary, after about 200k per call of fixed cost.
- With the full 15M per call, one call processes about 316 boundaries. Projected calls at 15M:
  - 30 days at 900 s: 10;
  - 30 days at 300 s: 28;
  - 180 days at 3,600 s: 14;
  - 180 days at 900 s: 55;
  - 180 days at 300 s: 165.

**Gas paid by the LP versus others.**
- All realization gas is charged to whoever calls `realize`: the dormant LP or a helper. It is permissionless.
- Other users pay nothing for it. Funding with quotes open across epochs costs 670,743 to 671,772 gas for every
  dormancy length from 24 to 51,840 boundaries.
- The first funding of the run costs 486,599 at every K.
- The exit after realization grows by about 27k gas at 51,840 boundaries (764,589 to 792,062). Not attributed.

**Capital available immediately versus delayed.**
- In this setup, 0% of the dormant LP's capital is withdrawable before realization completes; 100% after.
- A matured lock would be paid immediately, without realization (`complete`, about 73k gas).

**Can new activity prevent completion?** No, unless calls are spaced more than about 286 epochs apart (24 hours at
300 s, measured S). Each call advances about 286 boundaries; new boundaries arrive at one per epoch.

### 4.1 Against the criterion (spec v2 section 6, fixed before measurement)

| Criterion | Result |
| --- | --- |
| 1. All 12 combinations complete in at most 64 calls of at most 15M | **Fails**: 180 days at 300 s takes 181 calls (165 projected at 15M) |
| 2. E >= 900 s or inactivity <= 30 days: at most 10 calls | **Fails**: 30 days at 300 s (31), 30 days at 900 s (11; 10 projected at 15M, borderline), 180 days at 900 s (61), 180 days at 3,600 s (16) |
| 3. Completion guaranteed by the bound | Holds (S about 286 per call versus 1 new boundary per epoch) |
| 4. No funds trapped | Holds: realization always completes, and matured locks pay without it |

**DORMANT LP WITHDRAWAL LIVENESS: FAIL.** Realization is bounded, permissionless and resumable, and completes.
But under the criterion fixed in advance, recovery after long inactivity with short epochs is not practical. 180
days at 300-second epochs needs 181 calls and 2.4B gas before the LP can exit. A 3,600-second epoch still needs 16
calls after 180 days.

# P3B-0b: B-E prototype gas benchmark

Date: 2026-11-30. `test/model/P3B0bGasBench.t.sol` against the test-only prototype `test/model/P3B0bEpochLedger.sol`
(21,340 runtime bytes). The prototype equals the Python model exactly on 27 fixtures (`P3B0B_ACCOUNTING_PROOF.md`).

```
cache/p3b0/mt.sh --match-contract P3B0bGasBench --isolate -vv
```

## Method

- Gas is `gasleft()` around one external call. With `--isolate`, every measured call is its own transaction: storage
  is cold, and the 21,000 intrinsic gas and calldata are included. Refunds are not subtracted.
- Storage reads and writes are `vm.accesses` counts on the ledger, repeats included.
- Raw output: `docs/engineering/data/P3B0B_GAS_BENCH_ISOLATE.log`.
- The epoch length is 3,600 s, and all operations happen after the initial 86,400 s lots expire.

This is a prototype measurement, not production gas. The prototype favours clarity:
- dynamic arrays with linear scans;
- 512-bit products only where the specification divides a product.

## 1. Hot path against LP count (1,000 USDC per LP)

Each cell is gas, with storage reads / writes after the gas in the n = 1,000 column.

| Operation | n = 1 | 10 | 100 | 400 | 1,000 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rollover (all LPs join from activation buckets) | 219,999 | 219,999 | 219,999 | 219,999 | 219,999 (57 / 23) |
| Fund | 347,726 | 347,726 | 347,738 | 347,738 | 347,738 (35 / 15) |
| Fill | 84,040 | 84,028 | 84,040 | 84,040 | 84,040 (11 / 5) |
| Settle, same epoch (recycle) | 143,674 | 143,665 | 143,674 | 143,674 | 143,674 (59 / 21) |
| Rollover (members roll) | 239,177 | 239,177 | 239,177 | 239,177 | 239,177 (33 / 14) |
| Settle, cross epoch (lapse) | 228,265 | 228,281 | 228,315 | 228,348 | 228,382 (61 / 21) |

**Fund, fill, settle and rollover do not grow with the number of LPs.** The cross-epoch settlement drifts by under
120 gas from 1 to 1,000 LPs; that comes from the magnitude of the numbers, not from any loop.

The same holds with 1,000 sybils of 2 raw USDC each:
- rollover 219,999; fund 347,726; settle 119,079 (identical at 0, 100 and 1,000 sybils);
- the cohort's bound width is 4,004 fp, about 4e-15 raw.

## 2. LP operations (own events), against LP count

| Operation | n = 10 | 100 | 400 | 1,000 |
| --- | ---: | ---: | ---: | ---: |
| Realize one LP (1 boundary) | 283,231 | 283,248 | 283,265 | 283,282 |
| Exit 50% (member detaches; no open quote) | 373,558 | 373,591 | 373,625 | 373,658 |
| Lock 50% | 553,285 | 553,336 | 553,386 | 553,436 |
| Complete (no realization needed) | 72,588 | 72,621 | 72,655 | 72,688 |
| Exit 100% (becomes leaver) | 419,402 | 419,436 | 419,469 | 419,503 |
| Claim (leaver) | 55,525 | 55,559 | 55,593 | 55,626 |
| Deposit (member tops up) | 486,575 | 486,575 | 486,575 | 486,575 |
| Deposit (new LP) | 434,643 | 434,643 | 451,755 | 451,755 |

These do not depend on other LPs. They depend on the LP's own state and on open quotes, below.

## 3. Open quotes in the epoch (10 LPs)

| Open quotes m | Fund | Settle (last in the open list: full scan) | Settle (first in list) | Member exit (detach conversion) |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 345,226 | 119,079 | — | 374,969 |
| 10 | 220,453 | 153,765 | 136,119 | 992,137 |
| 50 | 220,453 | 253,525 | 136,119 | 4,027,432 |
| 100 | 220,453 | 378,225 | 136,179 | 7,821,577 |

- **Settlement** grows by about 2.6k gas per open quote of its cohort in the worst case: it scans the open list
  (finding F-6; an index map makes it O(1)).
- **A member's exit or lock** writes one explicit stake per open quote of the current epoch: about 75k gas each, O(m)
  in one call (finding F-4). The inspected val3 world reached m = 49 open quotes, about 4M gas per such exit.

## 4. LP inactivity (realization)

One quote is funded and lapsed per epoch for K epochs while LP 3 does nothing.

| Inactive epochs K | Realize the first 10 boundaries (one call) | Realize the rest (one call) | Exit afterwards |
| ---: | ---: | ---: | ---: |
| 1 | 253,516 (all) | 31,733 (nothing left) | 310,381 |
| 10 | 916,331 | 96,405 | 310,362 |
| 100 | 916,331 | 3,460,572 (90 boundaries) | 310,557 |
| 1,000 | 916,441 | 37,092,724 (990 boundaries) | 311,992 |

Realization costs about **37k gas per boundary** when quotes settle within their epoch. It is permissionless and
chunkable: `realize(o, maxSteps)`. A month of hourly epochs is 720 boundaries, about 27M gas: three calls of about 9M,
or many smaller ones. Funds are not trapped:
- completion of a matured lock needs no realization;
- any LP can be realized by anyone.

### Quotes open for W epochs (100 inactive epochs)

| W | Positions held | Realize 100 boundaries | Per boundary | Exit afterwards |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 2 | 11,032,526 | 110k | 349,167 |
| 5 | 6 | 14,533,343 | 145k | 484,525 |
| 20 | 21 | 26,337,559 | 263k | 991,633 |

Realization is O(boundaries x positions). Positions are bounded by the number of epochs a quote stays open (rule X
recovers filled quotes after 86,400 s, which is 24 hourly epochs). That bound holds only if recoveries are executed;
recovery is permissionless.

## 5. Deposit lots of one LP

| Lots | Exit 50% | Deposit |
| ---: | ---: | ---: |
| 1 | 307,808 | 367,058 |
| 10 | 329,471 | 367,058 |
| 100 | 546,101 | 367,058 |
| 400 | 1,268,201 | 367,058 |

The exit reads every lot: about 2.4k gas per lot. The prototype never prunes expired lots (finding F-5). Rule X's
model has the same O(lots) exit.

## 6. Worst-case complexity

Notation:
- N = LPs;
- m = open quotes in a cohort;
- M = open quotes in all cohorts;
- W = cohorts with open quotes (an LP's positions are at most W + 1);
- K = active boundaries since the LP's checkpoint;
- L = the LP's lots;
- p = its pending deposits;
- j = activation buckets consumed (at most 2).

| Operation | Prototype | With the fixes of findings F-4 to F-6 (not implemented) | Grows with N? |
| --- | --- | --- | --- |
| Fund | O(1) | O(1) | No (measured 1 to 1,000) |
| Fill | O(1) | O(1) | No |
| Settle | O(m) open-list scan | O(1) with an index map | No |
| Rollover | O(1 + j) | O(1 + j) | No |
| Realize (per call) | O(min(K, maxSteps) x (W + explicit + p)) | Same | No |
| Exit or lock | O(W + explicit + L + p) + **O(m) detach conversion** | O(W + log m + live lots) | No |
| Complete | O(1) | O(1) | No |
| Release | O(explicit) | O(1) with an index | No |
| Claim | Realization + O(W + explicit) | Same | No |
| Deposit | O(jmap + p) + realization | Same | No |

**No operation iterates over LPs.** The worst cases an attacker can raise:

| Attack | Where the cost lands | Cost to the attacker |
| --- | --- | --- |
| Many open quotes in one epoch | Every member's exit (O(m), about 75k gas per open quote) and the worst-case settlement scan. Unbounded in spec v1, so this is the liveness FAIL | Funding quotes needs a hook's request: the quote must be paid for |
| Many sybil LPs | Nobody else's gas (measured flat); bounds widen by about C fp per account | One deposit per account |
| Many lots on its own account | Only its own exits | Its own deposits |
| Unexecuted recoveries | The positions of every LP in those cohorts, so realization per boundary grows | None directly. Recovery is permissionless; a keeper is assumed |

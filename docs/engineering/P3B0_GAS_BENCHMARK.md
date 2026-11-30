# P3B-0 scalability benchmark

Date: 2026-11-30. `test/model/P3B0GasBench.t.sol` and `test/model/P3B0FixtureStats.t.sol`.

No indexed ledger exists to benchmark: the construction failed exactness (`P3B0_INDEXED_ACCOUNTING_PROOF.md`), and the
brief stops there. This document therefore measures three things:

1. the executable specification (`ClaimsBookModel`, the P3A port of rule X) at 1 to 1,000 LPs;
2. the minimum cost of any exact per-LP implementation;
3. the cost floors of the exact rational construction (IO).

Fixture statistics give the sizes that bound every design.

## 1. Method

```
cache/p3b0/mt.sh --match-contract P3B0GasBench --isolate -vv
P3A_FULL_FIXTURE=1 cache/p3b0/mt.sh --match-contract P3B0FixtureStats -vv
```

`cache/p3b0/mt.sh` builds only the model tests (`test/model/[CP]*`), as P3A's `mt.sh` did.

- **Gas.** `gasleft()` around one external call. With `--isolate`, each measured call runs as its own transaction,
  so storage is cold and the figure includes the 21,000 intrinsic gas and calldata. Refunds are not subtracted.
  Raw output: `docs/engineering/data/P3B0_GAS_BENCH_ISOLATE.log`. Without `--isolate`, everything runs in the test's
  single transaction, so state written during setup is warm and gas is lower (for example, replay is 804 gas per map
  instead of 2,809).
- **Storage reads and writes.** `vm.record` and `vm.accesses` on the measured contract. Counts include repeated
  accesses to the same slot.
- **Derived figures** are marked as such. Each is a linear extrapolation of a measured per-unit cost over a loop
  whose cost is linear by construction.

## 2. Executable specification at 1 to 1,000 LPs

Each LP has 1,000 USDC. The quote is n x 100 USDC, so splits have no remainder, and the model's quadratic remainder
selection does not run (section 4 does run it). Each cell is gas / storage reads / storage writes.

| Operation | n = 1 | 10 | 100 | 400 | 1,000 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fund (first quote) | 270,579 / 45 / 12 | 1,063,293 / 351 / 66 | 9,014,778 / 3,411 / 606 | 35,533,366 / 13,611 / 2,406 | 88,620,811 / 34,011 / 6,006 |
| Fund (second quote) | 250,651 | 841,513 | 6,774,478 | 26,564,666 | 66,195,311 |
| Fill | 102,086 | 102,098 | 102,098 | 102,098 | 102,110 |
| Recycle + settle | 115,524 / 44 / 19 | 287,168 | 2,027,144 | 8,177,731 | 22,778,830 / 10,283 / 4,139 |
| Lapse + settle | 74,564 | 246,396 | 2,003,679 | 8,410,796 | 24,442,538 |
| Exit 50% (one lot) | 59,347 | 59,370 | 59,552 | 60,262 | 62,033 |
| Lock (queued exit) | n/a | 143,069 | 143,342 | 144,407 | 147,064 |
| Complete (claim) | n/a | 53,242 | 53,514 | 54,579 | 57,237 |
| Leaver release | 68,778 | 74,600 | 144,841 | 379,763 | 851,935 |

- Model runtime: 13,634 bytes.
- Funding and settlement grow linearly in n: about 88.4k and 22.7k gas per LP at n = 1,000.
- Exits, locks and claims are flat. They depend on the LP's own lots, measured in P3A at 12k gas for 1 lot to 335k
  for 400 lots, not on n.
- Release grows only because the model removes the funder from an array by a linear scan.

## 3. Inactive LPs (counter asset only, zero funding capacity)

Ten active LPs and k inactive ones. Fund one 1,000 USDC quote, then lapse it.

| k inactive | Fund | Lapse (10 funders) |
| ---: | ---: | ---: |
| 0 | 1,063,293 | 245,986 |
| 100 | 2,204,000 | 246,688 |
| 1,000 | 12,524,312 | 251,595 |

**Answer to "does gas grow when inactive LPs are added":** yes for the model's funding, about 11.5k gas per inactive
LP, because it scans every known LP. Settlement does not grow, since it visits only funders.

An optimized exact ledger could keep a set of LPs with positive capacity and skip inactive ones. It cannot skip an
LP with one raw unit of capacity (section 4).

## 4. Sybil LPs (one raw unit of capacity each)

Ten honest LPs and k sybils, each holding 2 raw USDC (capacity 1). Every sybil is an eligible funder. Their
remainders exercise the largest-remainder selection.

| k sybils | Fund | Lapse |
| ---: | ---: | ---: |
| 0 | 1,063,293 | 245,986 |
| 100 | 6,963,110 | 437,888 |
| 1,000 | 145,230,722 | 2,442,482 |

The model's selection is O(LPs x remainder units). An optimized exact ledger would sort the remainders, at
O(n log n) compute, but would still pay the storage floor of section 5 for every sybil. Without a minimum deposit,
an attacker's cost is one deposit transaction per sybil.

## 5. Floor for any exact per-LP implementation

`ExactTouchFloor` (694 bytes) performs only the storage work an exact materialization cannot avoid:

- read and rewrite one packed capacity/exposure word per LP;
- write one stake word per LP per quote at funding;
- read and clear it at settlement;
- credit one free-balance word.

Floor division only. No largest remainder, no 90% check, no lots.

| n | Fund | Settle | Reads / writes (fund) |
| ---: | ---: | ---: | --- |
| 1 | 54,592 | 52,449 | 5 / 3 |
| 10 | 303,802 | 303,483 | 32 / 21 |
| 100 | 2,795,914 | 2,813,967 | 302 / 201 |
| 400 | 11,102,926 | 11,182,179 | 1,202 / 801 |
| 1,000 | 27,716,926 | 27,918,579 | 3,002 / 2,001 |

Marginal cost: about 27.7k gas per LP per funding, and 27.9k per LP per settlement before refunds. The dominant term
is the new stake slot (zero to nonzero).

Derived: with the stake word packed two per slot, the floor would fall by roughly half the new-slot cost, but it
stays linear. **Any exact rule-X ledger pays at least this per eligible LP per quote.** At 1,000 LPs, one funding
plus one settlement is at least 55.6M gas.

## 6. Cost floors of the exact rational construction (IO)

**Replay realization** (`MapReplay`). One storage word per global map. The LP's state, with 49 stake slots, lives in
memory.

| Maps replayed | Gas | Per map |
| ---: | ---: | ---: |
| 100 | 304,866 | 3,049 |
| 1,000 | 2,827,476 | 2,827 |
| 5,000 | 14,044,466 | 2,809 |

**Segment-tree realization** (`DenseNode`). One dense (2 + m) x (2 + m) node.

| m (open quotes) | Words | Node write | Node apply (matrix x vector) |
| ---: | ---: | ---: | ---: |
| 2 | 16 | 378,851 | 67,704 |
| 8 | 100 | 2,254,403 | 285,442 |
| 16 | 324 | 7,255,875 | 862,702 |
| 49 | 2,601 | 58,096,731 | 6,710,963 |

Derived for the inspected val3 sizes (section 7):

- **Replay** of the largest backlog, 36,804 maps: about 103M gas (36,804 x 2,809).
- **Segment tree** at m = 49:
  - about one node write per map amortized, about 58M gas per quote event;
  - about 16 node applications per realization at Q = 36,804, about 107M gas.

Neither is a usable on-chain cost. The global hot path of IO itself (product, aggregates, one map per event) is
O(1) and was not built.

## 7. Sizes in the inspected val3 log

The log is the P3A fixture world: val3 CORR rho 0.5 TTL 12 seed 0, with 22 owners: tape LPs, 25 cohorts and the M30
attacker.

| Quantity | Committed prefix (17,635 records) | Full log (60,148) |
| --- | ---: | ---: |
| Fundings / settlements | 5,401 / 5,396 | 18,402 / 18,402 |
| Max simultaneously open quotes (m) | 44 | 49 |
| Funders per quote: max / mean | 18 / 14.2 | 18 / 16.3 |
| alpha = q / fundable, ppm: max / mean | 260,558 / 19,302 | 260,558 / 17,935 |
| Fundings with alpha = 1 | 0 | 0 |
| LP events / of which while a quote was open | 66 / 13 | 214 / 67 |
| Settlement visits to leaver / window / clipped funders | 1 / 6 / 0 | 5 / 10 / 0 |
| Clipped funders crossing back to positive capacity | 0 | 0 |
| Settlements with any detached funder / max detached per settlement | 7 / 1 | 13 / 3 |
| Max distinct checkpoint classes among a quote's funders | 11 | 12 |
| Max backlog between an LP's own events / at end of log | 10,768 / 10,797 | 26,648 / 36,804 |

What these sizes mean for each design:

- **Per-class exact index.** Settlement would update up to 12 classes for 18 funders. That saves little over per-LP
  work.
- **IO.** The detached work is small in this world: at most 3 visits per settlement, and no clip crossings. The
  binding costs are m and the backlog.

This is one inspected world with 22 owners. It is not a sample of production LP behaviour, and a sybil attacker
controls the detached counts.

## 8. Complexity and worst-case bounds

Notation:
- N = eligible LPs (positive capacity);
- F_k = funders of quote k (= N under proportional funding);
- L_o = live lots of LP o;
- m = open quotes;
- Q_o = maps since LP o's checkpoint;
- D_k = detached funders of k;
- W = LPs in an activation window.

| Design | Funding | Settlement | LP exit / claim | Worst case an attacker can create |
| --- | --- | --- | --- | --- |
| Exact rule X, any implementation | Omega(N) (B1); floor about 27.7k gas x N | Omega(F_k); about 27.9k gas x F_k | O(L_o) (own lots only) | N sybils with one raw unit each: every quote costs about 55.6k x N gas, from one deposit per sybil |
| Reference model (`ClaimsBookModel`) | O(all known LPs + N x remainder units) | O(F_k^2) worst (remainder selection, funder removal) | O(L_o) | 1,000 sybils: 145M gas per funding |
| IO, replay realization | O(1) + O(W) | O(1) + O(D_k) | O(Q_o + m) | Q_o grows with all quote flow (about 36.8k maps in the val3 horizon); D_k grows with sybils that fund and exit |
| IO, segment tree | O(m^2) storage amortized + O(W) | O(m^2) + O(D_k) | O(m^2 log Q) | m is set by quote flow; 58M gas per node at m = 49 |
| Funding-indexed, deferred compounding (IF) | O(1) | O(1) | O(m) | None found, but it is not rule X (refusals; up to $160 per LP in T3) |

"O(1)" for IF means a constant number of storage words per event, independent of N, m and Q. That claim is a
complexity argument from the construction in the probe; IF was not built in Solidity, so it is not measured.

No exact design has an LP-count-independent hot path. The one that does (IF) changes the economics.

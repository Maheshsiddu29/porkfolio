# GAS-01: Rule-X funding-loop gas

Developed on branch `perf/rulex-gas` from RC2 `5cadd8a` (in a separate worktree, `../Piggybank-gas01`, before the
single-repository policy). The baseline was measured in a detached checkout of `5cadd8a` running the same benchmark files
with the same compiler settings (solc 0.8.26, cancun, via-IR; `RuleXShard` at 200 optimizer runs, as in RC2).
Integrated into the consolidated repository on branch `integrate/gas01-rulex` from `98ab197` (section 8). Nothing is
merged into `main`, pushed, deployed or published.

## Result

| | RC2 `5cadd8a` | GAS-01 | Change |
| --- | ---: | ---: | ---: |
| W1 funding frame (`reserveUpTo`, P = 16, opcode sum) | 593,160 | **284,592** | **−52.0%** |
| Marginal funding gas per participating LP (first quote, W1) | 30,787 | **14,333** | −53.4% |
| Marginal funding gas per LP, repeated quote (plain shard, after settlement) | 25,839 | **10,124** | −60.8% |
| Marginal settlement gas per LP (buy-back) | 16,029 | 11,988 | −25.2% |
| **W1, Unichain fork, live G04 adapter** (B1 = 1,000,000) | 1,017,912 (FAIL) | **727,766 (PASS)** | −290,146 (−28.5%) |
| W1, local, G04 adapter on mock feeds | 975,421 | 685,275 | −29.7% |
| Largest E2 cell, P = 32 × 8 legs (B2 = 15,000,000) | 9,952,168 | 5,577,576 | −44.0% |
| Hook maximum, P = 32 × 16 legs (512 funding accounts) | 19,633,704 (over B2) | **10,892,040** (under B2) | −44.5% |
| `RuleXShard` runtime size (EIP-170 limit 24,576) | 22,456 B | 21,366 B | −1,090 B |

Every Rule-X output is unchanged: parts, settlement splits, rounding residuals, exits, lots, capacities and `capSum`
equal the frozen model's on every operation of the fixture replay and the randomized differentials, and every view
returns the RC2 values. The budgets (B1 = 1M, B2 = 15M) are unchanged.

## 1. Where the gas went (RC2, before any change)

Method: `forge test --isolate --debug --dump` of one routed sell (the RC2 W1 cell: P LPs with 31 unexpired lots and
2 pending tranches each, 63 router fillers, G04 adapter on mock feeds, first quote on the shard), then
`script/gas01/opcode_profile.py`: every opcode of the shard's `reserveUpTo` delegatecall frame, SLOAD/SSTORE classified
by their charged cost (cold 2,100 / warm 100; SSTORE 22,100 cold 0→x, 20,000 warm 0→x, 2,900 warm x→y, 100 dirty) and
named by recovering the keccak preimages of every slot from the trace. Profiles at P = 1, 4, 8, 16, 32; the per-LP
column is the slope from 16 to 32 (`data/gas01/baseline_profile/`).

| W1 funding frame, P = 16 | Gas | Per LP | Fixed | Counts |
| --- | ---: | ---: | ---: | --- |
| Funder parts: 8 fresh slots (2 entries per slot) | 176,800 | 11,050 | 0 | 8 × SSTORE 22,100 (cold, 0→x) |
| Pending-tranche ring reads | 68,800 | 4,300 | 0 | 32 cold + 16 warm SLOAD (2 pending tranches per LP) |
| Account word `acct` writes | 54,400 | 3,400 | 0 | 16 × 2,900 + **80 × 100**: the memory struct is copied to storage field by field |
| Account word `acct` reads | 43,200 | 2,700 | 0 | 16 cold + **96 warm** (the same field-by-field copy) |
| Second account word `acct2` reads (seq, lock0, live) | 33,600 | 2,100 | 0 | 16 cold |
| `com` (new commitment) | 22,400 | | 22,400 | SSTORE 20,000 + reads |
| `pool` (new pool) | 22,300 | | 22,300 | SSTORE 20,000 + reads |
| `poolSum[0]`, `openCommitments` (first quote: 0→x) | 44,200 | | 44,200 | 2 × (2,100 + 20,000) |
| `capSum`, `hiIdx`, flags | 5,400 | | 5,400 | |
| Compute (no storage): jumps, stack, arithmetic, keccak, memory, event | 122,160 | 7,237 | 6,370 | 32,825 opcodes in total |
| **Total** | **593,160** | **30,787** | **100,575** | |

Storage was 79% of the frame (471,000 gas: 69 cold and 118 warm SLOADs, 111 SSTOREs). Per participating LP: 1 cold
`acct` read, 1 cold `acct2` read, 2 cold tranche reads, 6 SSTOREs to the same account slot, and half a fresh 22,100-gas
parts slot. No external call is made per LP (the frame has one, `hookIdOf`). The fill frame (80,586) adds `pool`
re-written field by field (20,100), `backing[1]` and `poolSum[1]` going 0→x on the first quote (40,000) and the
reconciliation's 4 cold reads.

## 2. Changes and the source of each saving

Two focused commits change `src/rc/RuleXLedger.sol` (and the shard's views that read its storage). Same values, stored
differently; no formula changed.

### 2a. One hot account word (`60358f5`)

`acct[idx]` now holds everything a funding or a settlement needs: unlocked USDC `un = free0 − lock0`, committed `E`,
the tie-break `seq`, the tranche cursors (6-bit positions; only differences of at most 32 are used), the flags, and
**pb**, a 16-bit rounded-up float bound on the USDC in the tranche ring. `lock0`, `free1` and the lot cursors move to
`acct2`, which fundings no longer read. Every word is read once and written once (no field-by-field copies).

The pending-tranche shortcut: the model's active capacity is `min(cap, un − min(pend, un))`. Pending tranches can
only lower it when `pend > un − cap`. Since `pend ≤ ring USDC ≤ pb`, a funding reads the ring only when
`pb > un − cap`; otherwise the active capacity is exactly `cap`. In the W1 cell the two pending 1,000-USDC tranches of an
LP with 40,000 USDC never bind (cap = 36,000 ≤ 40,000 − 2,008), so no ring is read. When they can bind, the exact path
runs and stores the exact remaining ring USDC.

| Saving per LP (W1) | Gas |
| --- | ---: |
| `acct2` read removed | 2,100 |
| Tranche ring not read (non-binding) | 4,300 |
| Five redundant warm SLOADs and five dirty SSTOREs removed | 1,000 |
| Compute (no struct copies; three memory arrays instead of five) | about 3,600 |
| **Frame at P = 16** | **593,160 → 414,071** |

### 2b. Commitment word, packed parts, reusable parts slots (`28af627`)

- **Pool folded into the commitment.** A reserved pool always holds exactly q USDC and a filled pool exactly 0 USDC,
  so the only pool amount to store is the filled pool's counter asset. `com[key]` packs state, packing mode, funder
  count, deadline (40 bits), q, that amount and a parts-slot id in one word: one fresh slot per quote instead of two
  (−22,100), and the fill rewrites one word instead of two (fill frame 80,586 → 59,617).
- **Packed funder entries.** Entries are `idx << b | part`, 4 per word when q < 2^56 (b = 56), 3 when q < 2^77, else 2
  as before; every part is at most q, so the mode chosen from q at funding fits every entry. At 16 LPs: 4 fresh slots
  instead of 8 (11,050 → 5,525 per LP on a first quote).
- **Reusable parts slots.** Entries live in one of 4,095 slots per shard; a settled commitment's slot is pushed on a free
  list whose links sit in the freed slot's first word, so a new quote rewrites non-zero slots (5,000 per word, or 2,900
  for the first word, whose cold read is already paid) instead of creating fresh ones (22,100). Repeated quotes cost
  about 1,250 per LP for their entries. If no slot is free and all 4,095 are in use, entries are stored by key as in
  RC2.
- **Open count and pool USDC in one word** (`cq`, with the free-list head): one cold slot per funding and settlement
  instead of two; on the first quote one 0→x write instead of two (−22,100).
- **Frame at P = 16: 414,071 → 284,592.**

### 2c. Final W1 funding frame (`data/gas01/c2_profile/`)

| W1 funding frame, P = 16 | Gas | Per LP | Fixed |
| --- | ---: | ---: | ---: |
| Funder parts: 4 fresh slots (4 entries per slot) | 88,400 | 5,525 | 0 |
| Account word: 1 cold read + 1 write | 80,000 | 5,000 | 0 |
| `com` (one fresh word) | 22,100 | | 22,100 |
| `cq` (first quote: 0→x) | 22,100 | | 22,100 |
| `capSum`, `hiIdx`, flags | 5,300 | | 5,300 |
| Compute | 66,692 | 3,808 | 5,764 |
| **Total** | **284,592** | **14,333** | **55,265** |

## 3. Deferred or compressed attribution (step 3): not prototyped

The mechanical changes passed the 50% milestone on the funding frame, so the brief's condition for a separate
prototype was not met. The review below records why the remaining per-LP cost is close to what exact Rule X allows.

**Why the P3B epoch experiments failed.**
- P3B-0: no global index reproduces the largest-remainder rounding of Rule X (counterexample with 3 LPs and 1 unit);
  settlement-time indices misattribute; the exact rational construction makes each LP's realization O(open quotes).
- P3B-0b (epoch-batched): integrity and attribution passed, but an exit had to convert every open quote (7.8M gas at
  100), and lots were never pruned.
- P3B-0c: dormant LPs needed about 46.7k gas per elapsed active boundary (181 calls for 180 days against a limit of 64),
  and dust ownership failed structurally: identical global states could leave different residuals, and attributing them
  needs an O(N) census. The owner's rule forbids unowned dust.

**What exactness forces per participating LP and quote.** Every funder's un and E change by an LP-specific integer
(its largest-remainder part), and later fundings need each LP's current capacity. Deferring that write either makes a
later funding or exit pay O(open quotes) per LP (P3B-0b) or replaces integer parts by an index whose rounding is not
Rule X's (P3B-0, P3B-0c). Each quote must also keep its parts until settlement, because settlement splits by them.

**Alternatives considered and rejected.**
- *Parts as calldata, verified against a stored hash, data published in an event.* It saves at most the entry storage
  (5,525 per LP on a first quote, about 1,250 once slots are reused), but settlement, lapse and recovery would depend on
  log availability (history expiry), and LPs' committed USDC would stay stuck if the data were lost. Rejected on
  settlement liveness.
- *Pre-warming parts slots or counters at deposit or shard creation.* It moves gas from the quote to other
  transactions without saving any. Rejected.

**Remaining lower bound with this design** (per participating LP):

| | Funding | Settlement |
| --- | ---: | ---: |
| Account word: cold read + write | 5,000 | 5,000 |
| Funder entry: 64 bits | 1,250 (reused slot) to 5,525 (fresh slot) | 525 (read) |
| A binding pending tranche | +2,100 per ring entry | — |
| Largest remainder, capacity, packing (compute) | about 3,800 | about 6,400 |

Per quote, about 55k is fixed: one fresh commitment word (22,100: hooks name a new key per quote), `cq`, `capSum`,
`hiIdx` and the event.

The compute (about 27% of the marginal funding cost and over half of the settlement cost) is the main remaining
opportunity: bounds-checked memory arrays and two largest-remainder passes at settlement. It was not pursued: it saves at
most about 1–2k per LP, and changes there need another full gate cycle.

## 4. Benchmarks

All numbers are call-frame gas of one transaction (`--isolate`; intrinsic gas, calldata and refunds excluded), as in
RC2. Full tables: `data/gas01/bench/lifecycle_isolate.md` (cold) and `lifecycle_warm.md` (warm: every call inside
the setup transaction). The benchmark file `test/gas01/Gas01Lifecycle.t.sol` ran unchanged on both trees.

**Routed sells (full PoolManager swap, G04 adapter on mock feeds, W1 cells, first quote).**

| P | Legs | RC2 | GAS-01 | Change |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 1 | 525,078 | 486,833 | −7.3% |
| 4 | 1 | 606,342 | 513,277 | −15.3% |
| 8 | 1 | 729,334 | 570,610 | −21.8% |
| 16 | 1 | 975,421 | 685,275 | −29.7% |
| 32 | 1 | 1,468,021 | 914,617 | −37.7% |
| 16 | 2 / 4 / 8 | 1,698,592 / 3,140,883 / 6,053,604 | 1,122,060 / 1,991,579 / 3,758,756 | −34% / −37% / −38% |
| 32 | 2 / 4 / 8 | 2,681,530 / 5,102,423 / 9,952,168 | 1,582,242 / 2,911,367 / 5,577,576 | −41% / −43% / −44% |

| 32 | 16 (hook maximum) | 19,633,704 | 10,892,040 | −44.5% |

An extra leg now costs about 666k at P = 32 (RC2: about 1.21M). The hook's maximum of 16 legs × 32 LPs (512 funding
accounts) is measured at 10,892,040, within B2; in RC2 the same cell needed 19,633,704, and one quote could reach about
384 accounts within B2.

**Unichain fork (pinned block 64,201,758, public RPC, nothing broadcast).**

| W1 | RC2 | GAS-01 |
| --- | ---: | ---: |
| RC2-FP, live G04 adapter | 1,017,912 | **727,766** |
| RC2-FP, fixed price | 933,463 | 643,317 |
| RC1-RH | 959,835 | 670,113 |

**Ledger alone (the test contract as a registered hook; plain shard: 10,000 USDC per LP, lots expired).**

| P = 16 | RC2 | GAS-01 | Change |
| --- | ---: | ---: | ---: |
| `reserveUpTo`, first quote after the deposits | 588,898 | 370,922 | −37.0% |
| `reserveUpTo`, second quote while the first is open | 533,574 | 305,214 | −42.8% |
| `reserveUpTo` after settlement (parts slot reused) | 550,721 | 236,823 | −57.0% |
| `fillReserved` | 123,744 | 122,675 | −0.9% |
| `recover` after the deadline (in kind) | 327,386 | 284,804 | −13.0% |
| `lapse` after the deadline | 266,687 | 204,789 | −23.2% |
| `cancel` | 265,345 | 203,444 | −23.3% |

The first funding after a deposit still reads each LP's activated tranche once to drop it (about 2,100 per LP); later
fundings do not.

**Complete lifecycle, P = 16 (plain shard, half the capacity per quote).**

| | RC2 | GAS-01 | Change |
| --- | ---: | ---: | ---: |
| 1st quote (routed sell) | 951,566 | 752,012 | −21.0% |
| Its buy-back (settles all 16 funders) | 516,540 | 454,502 | −12.0% |
| 2nd quote after settlement | 898,179 | 602,703 | −32.9% |
| 3rd quote while the 2nd is open | 855,622 | 645,684 | −24.5% |
| 8-leg buy-back (P = 16 W1 legs) | 3,150,387 | 2,654,203 | −15.7% |

**LP transactions (P = 16).** No operation got more expensive by more than 1%:

| | RC2 | GAS-01 | Change |
| --- | ---: | ---: | ---: |
| Deposit, new LP (W1 shard) | 231,531 | 229,088 | −1.1% |
| Deposit, top-up 13 s later | 138,823 | 140,201 | **+1.0%** (maintaining pb) |
| Deposit, same second | 92,979 | 91,333 | −1.8% |
| Redeem 10% / 100% | 96,778 / 102,695 | 96,258 / 98,830 | −0.5% / −3.8% |
| Request 50% / complete | 106,075 / 86,921 | 104,009 / 80,839 | −1.9% / −7.0% |
| Vacate | 91,212 | 90,169 | −1.1% |
| Release of a leaver's part / claimOwed | 128,863 / 66,743 | 111,264 / 66,735 | −13.7% / −0.0% |

Warm runs show the same ordering. One warm row rises: `claimOwed` after a release, +1,992 (one slot left cold by the
cheaper release earlier in the same transaction); its isolated cost is unchanged (−8).

**Refunds.** RC2's settlement cleared `pool[key]` and `com[key]` (2 × 4,800 refund at the end of the transaction). GAS-01
clears only `com[key]` (one 4,800 refund) and keeps the parts slot for reuse. The call-frame numbers above exclude
refunds in both versions.

## 5. Verification

| Check | Result |
| --- | --- |
| Model differential: 17,635-record research fixture replay; 60 randomized sequences × 250 operations with full-state comparison after every operation (`RcLedgerModelDifferential`) | PASS, unchanged test |
| Same differential with USDC deposits × 2^40 and × 2^50, so quotes span all three entry packings (`Gas01Differential`) | PASS |
| Same differential with the parts-slot range exhausted (entries stored by key) | PASS |
| Fast-path boundary: the 1-unit case, a fuzzed near-boundary sweep and a fuzzed 2-account sweep against the model; float encoding property fuzz (`Gas01Ledger`) | PASS (also PASS on RC2, apart from the encoding test) |
| RC2 parity at the 2^96 bound with locked USDC: settlement reverts with Panic(0x11) as RC2 does | PASS on both |
| Mutation of the new code (`data/gas01/mutants_final.json`, `script/gas01/mutate.py`): ring shortcut disabled, bound rounded down, each packing's part width, free list not popped, by-key fallback, settlement's lock0 read, cursor persistence, slot id kept after a full release | 8 of 10 killed. The 2 survivors are equivalent: the non-funder cursor write only saves later reads, and a closed commitment's slot id is never read |
| RC2 release gates (`script/rc2/release_gates.sh`, unchanged) at `16b5bf8`, with the Unichain RPC | 13 of 14 PASS; `demo_repro` FAIL by construction (below). Manifest and logs: `data/gas01/gates/` |

| Gate | Result | Passed / failed / skipped |
| --- | --- | --- |
| fmt, build sizes | PASS | |
| RC and RC2 suites (with fork) | PASS | 83 / 0 / 31 |
| Deep invariants (1,000 runs × 256 depth): RC and RC2, plus RC2 seeds 0x52c2 and 0x9e3779b9 | PASS | 6 / 0 / 0, 3 / 0 / 0, 3 / 0 / 0 |
| Adversarial (router, pricing), isolated | PASS | 21 / 0 / 0 |
| RC1 and RC2 gas benches | PASS | 4 / 0 / 0, 5 / 0 / 0 |
| Fairness | PASS | 2 / 0 / 0; output identical to RC2 apart from gas and timing |
| Unichain fork suites (pinned block, parent hash checked) | PASS | 9 / 0 / 5 |
| Demo (local) | PASS | |
| Demo reproducibility | **FAIL** | 0 / 1 / 0 |
| Whole project (RC2: 1,065 / 0 / 70) | PASS | 1,073 / 0 / 100: the 8 new GAS-01 tests pass; 30 opt-in GAS-01 benches and profiles are skipped |

`demo_repro` compares a fresh run of the 51-transaction RC1 demo with the committed recording by two digests. The state
digest (every stage's balances and accounts) is equal (`4c37f66ffe57c5c8` both). The transaction digest hashes each
transaction's `gasUsed` and hash, and both depend on gas and on the shard's bytecode, so any gas optimization fails it.
A replay in a separate checkout of `16b5bf8` (`data/gas01/bench/demo_replay.txt`): all 51 statuses equal, every stage's
state equal, total gas 27,959,757 → 27,539,352. Passing it again requires re-recording the demo, which is left to the
owner. The owner then asked for a versioned re-recording: see section 8, where `demo_repro` passes against
`data/gas01/demo` with the RC1 recording kept unchanged.

**Semantic boundaries that changed (none reachable through the shard).**
- The ledger rejects a deadline of 2^40 or more (`TooLarge`); RC2 truncated deadlines to 64 bits. The shard only
  accepts deadlines up to block.timestamp + 1 day.
- Account slots are limited to 255 (packed entries hold idx in 8 bits). The shard caps accounts at 32; the research
  harness uses 128.

**Test changes.**
- `Rc2GasBench.lotAudit` reads the lot cursors at their new place.
- `Rc2Router.test_selectionIndependentOfSubmitterGasAndRandomness` sweeps gas limits from 100k instead of 300k: every
  limit from 300k is now served, so the RC2 range no longer contained a reverting limit. Result: 61 served, 10 reverted,
  never another shard.
- `RcLedgerModelDifferential` gained three virtual hooks (scale, harness, variant) whose defaults leave it exactly as
  in RC2.

## 6. Economics and fairness

No economic or fairness output changes. Funding parts, settlement splits and rounding residuals are identical to the
model's, `capSum` (the router weight) is identical, and routing reads nothing new. The fairness and useful-capital
results are those of RC2: the fairness gate's output is identical apart from gas and timing lines. What changes is only the cost of the same operations:
- W1 with the live preregistered oracle now meets B1 (727,766 ≤ 1,000,000). The RC2 owner decision on how to bring
  W1 under B1 (P = 15, a single source, dropping the sequencer feed, or a higher B1) no longer needs any of those.
- The marginal LP costs about 14.3k on a first quote and about 10.1k on a repeated one, against about 31k. Any
  economic run that charged gas per LP (RC1/RC2 econ: 2 gwei and 0.01 gwei cells) would see lower costs, but none was
  re-run here.

## 7. Reproduce

```sh
# profiles (opcode attribution), RC2 layout names by default
sh script/gas01/profile_sweep.sh data/gas01/baseline_profile 1 4 8 16 32          # at 5cadd8a
GAS01_LAYOUT=$(cat script/gas01/layout_gas01.txt) sh script/gas01/profile_sweep.sh data/gas01/c2_profile 1 4 8 16 32
python3 script/gas01/attribution_table.py data/gas01/c2_profile
# lifecycle bench (run the same file in both trees), then compare
GAS01_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 forge test --match-path test/gas01/Gas01Lifecycle.t.sol --isolate -vv
python3 script/gas01/compare.py RC2.log GAS01.log
# gates (writes data/rc2/RC2_GATES.json in the tree it runs in)
UNICHAIN_RPC_URL=https://mainnet.unichain.org sh script/rc2/release_gates.sh
```

## 8. Integration into the consolidated repository

**Branch.** `integrate/gas01-rulex` from `98ab197` (origin/main, the consolidation of RC2). The six GAS-01 commits were
cherry-picked with `-x` (provenance lines name the originals); `src/`, the GAS-01 tests, scripts and evidence are
byte-identical to `perf/rulex-gas`.

| Original | Integrated | |
| --- | --- | --- |
| `7debde7` | `2391361` | profiling harness, RC2 baseline attribution |
| `60358f5` | `7887b5f` | account word and pending-deposit bound |
| `28af627` | `6860c7f` | commitment word, packed funder entries, reusable parts slots |
| `5ad8c91` | `8ae2aee` | lifecycle benchmark, fork data |
| `16b5bf8` | `553fd8e` | settlement profile |
| `ca9eec2` | `88c2760` | this report, GAS-01 gates |

**Demo recordings.** The RC1 recording (`data/rc1/demo`, recorded at `8fdbc18`) is unchanged and remains the
dashboard's source. A run now writes to a scratch directory (`DEMO_OUT`, default `cache/demo/run`); `demo.sh` refuses a
directory that holds a committed recording, and Foundry may no longer write to `data/rc1`. The GAS-01 recording is
`data/gas01/demo` (recorded at `7ddfe74`, `PROVENANCE.json`): 12 stages, 51 transactions, all succeeded, state digest
`4c37f66ffe57c5c8abcec03dc7214650f202d3140cb830bf4f97a36be1c593fc` (equal to the RC1 recording's), transaction digest
`8499bb2ea9a60af65c1158a497d9b4abbef7d7e1eef5641d43002574a6111a33`, 27,539,352 gas (RC1 recording: 27,959,757). Two further
runs reproduced both digests exactly. `demo_repro.py check` reads the baseline as committed at HEAD and requires:
provenance matching the recording, equal state at every stage, every transaction successful with the recorded status,
equal gasUsed and hashes, every stage's state equal to the RC1 recording, and both recordings unmodified. Tampering one
gasUsed or one state field fails it; `record` refuses to overwrite an existing recording.

**Integration review** (`test/gas01/Gas01Boundary.t.sol`, against the frozen model): ring positions wrapping more than
three times with funding, recycling and exits in between; funding at q = 2^56 − 1, 2^56, 2^77 − 1 and 2^77 with a leaver
release and recovery; 300 commitments of varying width settled out of order; the 2^40 deadline and 255-account bounds;
the stored pending-deposit bound after a prune, the exact path and an exit trim; reuse of every freed parts slot; the
non-funder cursor write; a fully released commitment keeping no slot; and lending credit ending leaver status (also
untested in RC2).

**Mutation** (`data/gas01/mutants_integration.json`): 26 of 26 storage-semantic mutants killed, including the two GAS-01
survivors (now pinned by storage-level tests rather than accepted as equivalent), three mutants that keep a looser
pending-deposit bound, a free-list leak and a lending-credit mutant that RC2's tests also missed.

**Release gates at `e39718d`** (`data/gas01/integration_gates/`; the RC2 evidence in `data/rc2` is untouched):
14 of 14 PASS. RC and RC2 suites 83/0/31; deep invariants 6/0/0, 3/0/0, 3/0/0; adversarial 21/0/0; RC1 and RC2 gas
benches 4/0/0, 5/0/0 (every number identical to section 4); fairness 2/0/0; Unichain fork 9/0/5 (live-oracle W1
727,766); demo 6/0/0; whole project 1,083/0/101. Frontend: dashboard check 100/100; website lint, 4/4 tests and build
pass.

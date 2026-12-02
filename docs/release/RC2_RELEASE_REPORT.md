# Porkfolio RC2: capital efficiency and fair routing — engineering and economic report

Date: 2026-12-01.
- Release branch `release/rc2-capital-routing` (worktree `../Piggybank-rc2`), from RC1 `3f0a97d`.
- Economic branch `research/rc2-econ` (worktree `../Piggybank-rc2-econ`), from RC1 econ `e8480f2`.
- Preregistration: `docs/release/RC2_PREREGISTRATION.md` (`6371578`), with amendments A-1 (`a9c56e4`), A-2
  (`754e81d`) and A-3 (`ff45ef6`).
- Economic addendum: `docs/research/rc2/RC2_ECON_ADDENDUM.md` (`a39f6ad`), with amendments E-1 (`91e9a52`) and E-2
  (`43f0f3a`).
- Economic report: `../Piggybank-rc2-econ/docs/research/rc2/RC2_ECON_REPORT.md`.
- Router design and evidence: `docs/release/RC2_ROUTER.md`.

**Status: PARTIAL.** Section 9 gives the verdicts against the preregistered rules.
- CE-5 (under T1), CE-6, USEFUL CAPITAL, ACCOUNTING and ORACLE pass.
- The GAS rule fails for W1 on Unichain with the live preregistered oracle: 1,017,912 against B1 = 1,000,000.
- The CE-4 rule is not met in its designated cell on one of its two measures.
- LENDING: NOT SUPPORTED (the risk-aware policy never finds capital it can lend safely; incremental value 0).
- Nothing is audited, deployed, broadcast or published.

## 1. Starting point and reproduction

RC1 `3f0a97d` was reproduced before any change (`data/rc2/baseline/`):

| Check | RC1 published | Reproduced |
| --- | --- | --- |
| RC1 suite | 51 / 0 / 4 (with RPC) | 47 / 0 / 8 without RPC, plus the fork suites 4 / 0 / 0 with RPC: the same 51 tests |
| Gas bench (W1 P = 16; P = 32; 4 legs; lend at 32 LPs) | 947,733; 1,440,344; 2,798,146; 3,913,015 | Identical |
| Fork suites (pinned blocks 64,201,758 and 65,368,411) | 4 / 0 / 0 | 4 / 0 / 0 |
| P3B-V1.1 fairness and useful-capital tables, re-run on the RC1 contracts (RC1-RH) | P3B-V1.1 decision report | Every cell equal (CV 0.145 / 0.049; newcomer ×1.31 / ×0.60; 10,000 imbalanced Q-mixed 14.56% refused-while-idle) |
| RC1 economic runs (SH, SHD16U-RH, SHD16I-RH, SH-L200-{r0, r4, r6, neg, r4-F2}) | `RC1_WORLDS.jsonl.gz` | Decision and outcome digests equal on every val3 world (gate G-RC1, section 7) |

**W1 profile.** The RC1 W1 swap frame costs 945k. The exact Rule-X funding loop is 600,877 (64%), the fill 113,331,
and the router's `draw` + `sync` 120,569 (`data/rc2/baseline/rc1_w1_profile_trace.txt`).

## 2. What was built (`src/rc2/`; the ledger, shard, factory and sleeve bytecode are unchanged)

| Component | What it does |
| --- | --- |
| `FairRouter` | Deterministic minimum-pass placement. A 4-ary tree of 64-bit keys (pass << 16 \| pos). Charges are read from the shard's own commitment. Exclusion within a route is transient. Members below 1,000 USDC of weight become dormant; `poke`, `join` and `evict` are permissionless. 8,177 bytes |
| `FairShardHook` | Mode 3 routed sell with no caller input (hookData = 32-byte mode word) and mode 1 recycle. Priced by the unmodified G04 `PriceRiskAdapter` at the band edge against the trader, with an uncertainty cap. No admin. Removed: caller-named sells and admin reservations |
| Tests (`test/rc2/`) | Router and adversarial (16), pricing (5), invariants (3 properties, default and deep), fairness, useful capital, gas, Unichain fork (5), P3B-V1.1 W1 recheck |
| Economic model (`../Piggybank-rc2-econ/research/rc2/`) | `RC2World(RC1World)`: the FP router, the Lcond lending controller, 8-leg cells |

## 3. Priority 1: CE-5 and CE-6 (details in `RC2_ROUTER.md`)

**Rule.** Every leg of a routed quote goes to the active member with the least routed volume per unit of its own
capacity (minimum pass). Nothing a caller sends chooses or orders shards.

**Guarantee (C-F).** For two continuously active members, the normalised routed volumes differ by at most one full
capacity (plus under 1e-6 capacity of rounding per leg), for every sequence of quotes, sizes, timings, gas limits and
submitters.
- The proof is in the router's NatSpec.
- A fuzzed invariant holds in the default (64 × 64) and deep (1,000 × 256) profiles.

**Tests under T1.**

| Test | Result |
| --- | --- |
| CE-5 replay (curator shard with 1/3 of the weight; peek, wait, burn) | Own-shard share of all routed volume 344,827 ppm, against a bound of 364,368 ppm. It took 760 burn swaps. RC1 gave 20/20 own-shard hits for 23 minimal burns |
| Waiting | Changes nothing: selection reads no prevrandao, nonce or block |
| Gas limits 300k to 1.5M (61 values) | Every served quote went to the minimum-pass shard (57 served, 4 reverted) |
| RC1-style candidate lists, reordered or with omissions; mode-0 legs; mode-2 payloads; trailing bytes | All revert (CE-6) |
| Sybil (1 shard against 4 shards of the same capital) | Honest shard 132,950 against 128,086 USDC over 60 quotes: within one capacity |
| Contention (two hooks in one block) | Spread bound holds |
| Stale capacity | No stored weight exists. A paused member becomes dormant without a charge; grown capacity is charged at its current weight |
| A route that is never closed | Writes nothing persistent |

**T2 (private information about which quotes are valuable): residual.** The smallest counterexample has two equal
shards and two equal quotes.
- The submitter chooses which of its quotes reaches its own shard. Volume shares are unchanged.
- In the CE-5 replay all 20 of the attacker's 20,000 USDC quotes landed whole in its shard. Each cost about 38 burn
  swaps (about 38,000 USDC of other shards' fair-share flow).
- Buy-backs that name quote k carry the same residual on the settlement side.
- Removing it needs randomness unknown at submission. RC2 does not claim it.

**Fairness simulation** (P3B-V1.1's experiment on RC contracts; rule 5c: CV ≤ 0.25 and newcomer within ±25%):

| Design | Probe capital-time CV (small / large) | Newcomer volume share ÷ weight share (small / large) | Large quotes: served, refused while idle |
| --- | --- | --- | --- |
| RC1-RO | 1.732 / 0.089 | 0 / 1.00 | 236, 10 |
| RC1-RH | 0.145 / 0.049 | **1.31 / 0.60** | 239, 3 |
| RC2-FP4 | 0.104 / 0.038 | 1.13 / 1.11 | 238, 8 |
| **RC2-FP8** | **0.104 / 0.036** | **1.13 / 0.94** | 237, 2 |

**Amendments made on the way** (both recorded before the affected comparisons; first results kept in `data/rc2/`):
- **A-1.** The first router (binary tree, persistent exclusion) measured W1 = 1,012,312 with mock feeds, above B1. It
  was rebuilt as a 4-ary tree with transient exclusion.
- **A-2.** The first fairness run refused 185 of 300 large quotes while capacity was idle. Fully committed members were
  removed from the router and never re-joined. Members below the minimum became **dormant** instead, and recycles wake
  them.
- **A-3.** The release-gate deep campaign found a counterexample to C-F (spread 1.22 units). When the active set
  emptied, V fell back. V is now the running maximum of each leg's pre-charge pass and the minimum active pass (the
  start-time fair-queueing virtual time). The invariant now asserts that every active pass lies in [V, V + 1e6], and it
  passes on three deep seeds. The counterexample is replayed in `Rc2InvReplay.t.sol`.

## 4. Priority 2: useful capital and gas

**Useful capital** (P3B-V1.1's experiment on RC contracts; `data/rc2/RC2_USEFUL.json`). Refused-while-idle as a share
of demand:

| 10,000 LPs | RC1-RO | RC1-RH | RC2-FP4 | **RC2-FP8** |
| --- | --- | --- | --- | --- |
| uniform, Q-small / Q-mixed | 0 / 0 | 0 / 0 | 0 / 0 | **0 / 0** |
| skewed, Q-small / Q-mixed | 0 / 0 | 0 / 0 | 0 / 0 | **0 / 0** |
| imbalanced, Q-small / Q-mixed | 0 / 0 | 0 / **14.56%** | 0 / 51.46% | **0 / 0** |
| (1,000 LPs) uniform / imbalanced, Q-mixed | 0 / 12.91% | 6.21% / 6.49% | 0 / 38.62% | 0 / 6.49% |

**Maximum quote admitted at the end** (binary search), RC2-FP8 against RC1-RH:
- higher in 10 of 12 cells (for example 1,151,997 against 574,481 USDC at 10,000 uniform Q-mixed);
- equal in 1;
- lower in 1: **540,000 against 549,000 at 10,000 imbalanced Q-mixed**, the CE-4 cell.

**Width matters.**
- With 4 legs in pass order, a quote reaches about 4 × the average shard rather than the 4 largest. That is why FP4
  is worse than RC1-RH on large imbalanced quotes.
- 8 legs recover the reach without letting callers choose shards.
- The price is more legs per quote: mean 2.18 against RH's 1.49 in the 10,000 imbalanced Q-mixed cell, and a mean gas
  of 1,249,840 against 1,086,185.

**Gas** (call-frame of `PoolSwapTest.swap`, `--isolate`, same harness for both designs; `data/rc2/RC2_GAS.json`):

| | RC1-RH | RC2-FP |
| --- | ---: | ---: |
| W1, local, no feeds | 947,735 | **921,363** |
| W1, local, G04 adapter on mock feeds | — | 975,259 |
| W1, Unichain fork, no feeds | 959,835 | 933,463 |
| **W1, Unichain fork, live G04 adapter** | — | **1,017,912** |
| Largest E2 cell (P = 32, 4 legs / 8 legs) | 4,966,806 | 5,097,221 / 9,952,259 |
| Router part of W1 (fork trace) | 120.5k (`draw` + `sync`) | about 84k (`open` + `next` + `close`) |
| Price part of W1 (fork trace) | 2 SLOADs (admin price) | 95.5k (5 cold feeds + bracket) |

**Duplicated work removed.**
- No stored weights, so no `sync` after sells or recycles.
- No registry check for routed legs: every member is a factory clone.
- Exclusion is transient, and the pass lives in the leaf key.

The shard's Rule-X loop (64% of W1) was not changed; the ledger is out of scope by instruction.

**Placement and rebalancing (investigated, not implemented).**
- Imbalanced placement of the same capital cost RC1-RH 14.56% of demand. Under RC2-FP8 the imbalanced and uniform
  populations both refuse 0%, so in the tested workloads placement no longer limits usable capital.
- Permissionless rebalancing of an LP's uncommitted USDC to another shard would need a cross-shard account transfer
  that carries the LP's 24-hour lots. That is a ledger change, which the brief excludes.
- An LP can already move by exiting and re-depositing. This restarts its tenure.

**Architectural lower bound.**
- The marginal funding LP costs about 31k gas. An extra leg costs about 725k (P = 16) or 1.21M (P = 32).
- Within B2 = 15M, one quote can fund at most about 320 to 384 LP accounts. That is about 0.9 × their free USDC (about
  3.5M USDC at 10,000 USDC per LP), whatever the router.
- The bound comes from exact per-funder attribution.

## 5. Priority 3: lending

Workstream `../Piggybank-rc2-econ`, report `docs/research/rc2/RC2_ECON_REPORT.md`, summary
`results/RC2_ECON_SUMMARY.json`. Class M (constructed demand), in-sample on val3 (192 worlds). Policies were fixed in the
preregistration (section 8) before any run.

**Lcond, the bounded risk-aware policy.** Every hour, per vault, using only history up to that hour:
- **Lendable amount:** free capital minus a demand buffer, which is 1.25 × the trailing-24 h peak of committed plus
  requested USDC, converted to required unlocked USDC.
- **Withdrawal reserve:** the trailing-24 h LP exit payments are also held back.
- **Caps:** 50% of capital; RC1's hysteresis band.
- **Gates:** the trailing-24 h share-price return (the rate gate), and expected 72 h interest ≥ 2 × lend + recall gas
  at the assumed gas price (the cost gate).
- **Losses:** after any observed share-price fall, full recall and a 72 h pause.
- **Illiquidity:** illiquid windows make recalls fail; they are counted and retried.
- **Unwind:** a 7-day unwind, as in RC1.

**Incremental NET against no lending** (mean per world-week, 95% CI):

| Scenario | Lcond, 2 gwei | Lcond, 0.01 gwei | Lfix200 (RC1 controller), 2 gwei |
| --- | --- | --- | --- |
| r0 / r4 / r6 | 0 / 0 / 0 | 0 / −0.24 / −0.24 | −48,962 / −48,780 / −48,001 |
| neg (−2%) | 0 | 0 | −62,836 |
| r4-F2 (illiquid windows) | 0 | −0.24 | −52,202 |
| obs (eUSDC-1 share price) | 0 | −0.24 | −48,682 |

**What Lcond did.**
- The target was positive in only 193 of 32,256 vault-hours: the first hour of each world, before any rate history, plus
  one other.
- It lent exactly once, in one world at 0.01 gwei: 96,266 USDC earned $0.43, cost $0.18 of gas, and blocked two quotes.
  NET was −$45.76 in that world.
- The reason is that the constructed demand requests more USDC per hour than the vaults hold, so no capital is idle by
  the policy's own measure.

**Lfix200** reproduces RC1 (−48.8k at 4%). It blocks 14.3% of requested USDC for a lending result of +$458.

**Verdict: NOT SUPPORTED.**
- No scenario has a CI lower bound above 0.
- The ERC-4626 sleeve stays implemented and optional. Automatic investment is not enabled.
- No positive lending profit is claimed. The result does not test a market with genuinely idle capital: these worlds
  contain none.

**Routing economics** (same study; the routing verdicts are in section 9, not drawn from this model):

| Contrast (mean per world-week) | NET at 2 gwei | NET at 0.01 gwei | GROSS | Refused while idle |
| --- | --- | --- | --- | --- |
| 16 shards, uniform: FP8 − RH | −28,841 [−33,507, −24,395] | +5,364 [3,650, 7,122] | +7,889 [5,431, 10,396] | −2.27 pp |
| 16 shards, imbalanced: FP8 − RH | −29,519 [−34,030, −25,188] | +3,533 [1,965, 5,056] | +5,260 [3,033, 7,437] | −2.09 pp |
| FP4 − RH (uniform) | −52,494 | −39,268 | −56,035 | +6.47 pp |

- **FP8 serves more volume and spreads it more evenly.** Per-shard service CV is 0.035 against 0.058 (uniform) and
  0.063 against 0.176 (imbalanced).
- **At 2 gwei, FP8 nets less.** More legs per fill, plus the oracle reads, cost more than the extra spread earns.
- **Retention at 2 gwei** of the shared reserve's advantage: FP8 0.40, RH 0.58. Gross: 0.80 against 0.77.
- **Tails (daily-loss p99):** FP8 2,663, RH 2,858.

## 6. Priority 4: execution pricing

**Audit.** RC1's `RoutedShardHook.setPrice(num, den)` lets one admin set any executable price at any time, with no
bound, delay or source. It is unacceptable in an approved configuration.

**RC2.**
- `FairShardHook` reads a fixed `IMarketRiskAdapter` and has no admin and no setter (tested: `setPrice` and `admin`
  calls find no function).
- The adapter is G04's `PriceRiskAdapter`, unmodified (G04 closeout: multiplicative uncertainty, sequencer `startedAt`
  check; no owner, no setter). Its existing tests are re-run in the whole-project gate.
- Sells pay U per W at mid / ((1 + u)(1 + e)), rounded down. Recycles charge mid × (1 + u)(1 + e), rounded up per leg.

**Refusal cases tested, each leaving the shard unchanged:**
- both sources stale;
- one source stale with `minSources` = 2;
- a zero answer;
- a reverting feed;
- contradictory sources (6.7% apart);
- sequencer down;
- sequencer within its 1 h grace;
- uncertainty above the 2% cap.

**Live reading on the pinned Unichain fork (block 64,201,758).**
- Both providers are live; uncertainty 8,082 pips (0.81%); mid $1,800 per ETH.
- The sell quote is 1,786.0 USDC per WETH and the recycle quote 1,815.0.
- A routed sell and its recycle reconcile on the canonical PoolManager with real USDC and WETH.

**Provider status** (checked 2026-12-01):
- Chainlink Data Feeds are available on Unichain mainnet (Chainlink changelog, 2026-03-03:
  https://dev.chain.link/changelog/data-feeds-expands-to-unichain-mainnet).
- Unichain is **not** on Chainlink's L2 Sequencer Uptime Feeds list (https://docs.chain.link/data-feeds/l2-sequencer-feeds).
  The uptime contract the adapter reads is deployed but not provider-supported (as G04 §2.4 found).
- The two Chainlink USDC/USD proxies are not independent.
- Deviation-triggered feeds can sit 0.5% from the market, so the 0.8% band is the cost of protection.

G04 inventory floors are not touched (the RC contracts have none); u = 90% is unchanged.

## 7. Priority 5: independent verification

**Preregistration** `6371578` was committed before any RC2 comparison.
- Amendments A-1, A-2 and A-3 record three failures of earlier implementations (gas, liveness, a fairness
  counterexample) and the fixes. No threshold moved.
- The econ addendum's amendments: E-1 regenerated the gas file; E-2 corrected the model's virtual time and re-ran the
  FP designs. The main-run FP results are kept as a sensitivity and differ by under 1k per world.

**Economic gates:**
- G1: the RC2 class with options off equals the frozen engine on every world;
- G-RC1: RC1's published digests are reproduced;
- G4: the frozen files are byte-identical.

| Gate | Result |
| --- | --- |
| G1 | 192 of 192 worlds |
| G-RC1 | 1,536 of 1,536 RC1 run comparisons identical: RC1's economic results are reproduced |
| G4 | 227 frozen files identical at start and end |

**W1 clock recheck.**
- P3B-V1.1's helper, read from storage, reached 31 unexpired lots with 31 distinct expiries and 2 pending tranches
  per LP.
- A clock-corrected copy gives the same state and W1 gas within 162 (916,514 against 916,352).
- The concern in RC1's report is cleared. RC1's and RC2's own W1 builders assert the same state by reading storage.

**Pre-existing fork failures** (`UnichainIntegratedSwap`).
- **Cause:** the test asked the old share vault for 10% of backing while its inventory room (introduced by `d24fa24`)
  is 2% of backing. The test was never updated. The failure is deterministic and block-independent, not a fork-state
  problem.
- **Fixed** in the test only: it now requests 1%. That suite and `UnichainOracles` now honour `UNICHAIN_FORK_BLOCK`;
  the gates pin 64,201,758.

**Reproduce.**

```sh
# release worktree ../Piggybank-rc2
UNICHAIN_RPC_URL=https://mainnet.unichain.org sh script/rc2/release_gates.sh      # all gates -> data/rc2/RC2_GATES.json
RC2_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh script/rc2/test_rc2.sh --match-contract Rc2UsefulTest --isolate -vv
python3 -I script/rc2/useful_summary.py data/rc2/rc2_useful.log
# economic worktree ../Piggybank-rc2-econ
python -I research/rc2/rc2run.py run --workers 3; python -I research/rc2/rc2run_fpv.py --workers 2
python -I research/rc2/rc2run.py obs --workers 1; python -I research/rc2/rc2summary.py
```

**Gates** (`script/rc2/release_gates.sh`; `data/rc2/RC2_GATES.json`; logs in `data/rc2/gates/`):

Run at `6f29761` (the final source; later commits change only docs and data), with the public Unichain RPC and the
pinned block 64,201,758:

| Gate | Status | Passed / failed / skipped |
| --- | --- | --- |
| fmt | PASS | — |
| build_sizes (EIP-170) | PASS | — |
| rc_default (RC1 + RC2 suites) | PASS | 83 / 0 / 31 |
| invariant_deep (RC1 and RC2, 1,000 × 256) | PASS | 6 / 0 / 0 |
| invariant_deep_seed2 / seed3 (RC2, two more seeds) | PASS | 3 / 0 / 0 each |
| adversarial_isolated (router, pricing, `--isolate`) | PASS | 21 / 0 / 0 |
| gas_bench_rc1 / gas_bench_rc2 | PASS | 4 / 0 / 0; 5 / 0 / 0 |
| fairness | PASS | 2 / 0 / 0 |
| fork_rc (RC1 lifecycle, real Euler vault, RC2 live-oracle suite) | PASS | 9 / 0 / 5 |
| demo_local + demo_repro (RC1 demo) | PASS | reproducible |
| **full_project** (`forge test`, pinned fork) | **PASS** | **1,065 / 0 / 70** |

- Skips are opt-in benchmark, fixture and diagnostic suites. A skip is not a pass.
- An earlier full gate run, before amendment A-3, failed `invariant_deep` (the C-F counterexample) and the isolated
  CE-5 replay (out of gas at the default limit). Both are fixed; the first run's logs are kept.

## 8. RC1 against RC2

| Property | RC1 | RC2 |
| --- | --- | --- |
| Who places routed flow | Contract draw + caller candidates (caller chooses the remainder) | Contract only (minimum pass) |
| CE-5 steering (T1) | 20/20 own-shard hits for 1/3 weight | Volume within one capacity of fair share, proven; replay 34.5% against 33.3% + bound |
| Composition steering (T2) | Present | Present (residual) |
| Fairness CV (small / large) | 0.145 / 0.049 | 0.104 / 0.036 |
| Newcomer share ÷ weight share | 1.31 / 0.60 | 1.13 / 0.94 |
| Refused while idle, 10,000 imbalanced Q-mixed | 14.56% | 0.00% (FP8) |
| Max admitted quote (12 cells) | — | Higher in 10, equal in 1, lower in 1 (−1.6%) |
| Legs per quote | ≤ 4 | ≤ 8 (default) |
| W1 gas, no oracle (local / fork) | 947,735 / 959,835 | 921,363 / 933,463 |
| W1 gas with the price source (fork) | 959,835 (admin price) | 1,017,912 (live oracle) |
| Price authority | Single admin, unbounded | None; fixed two-provider adapter, fail-closed, band-edge execution |
| Stale weights | Yes (sync needed) | None stored |
| Lending default | Off (lower in every scenario) | Off; risk-aware policy evaluated: never lends (NOT SUPPORTED) |
| Ledger, ownership, tenure, accounting | Exact Rule X | Unchanged bytecode |

## 9. Verdicts against the completion criteria (rules fixed in the preregistration)

| Criterion | Verdict | Basis |
| --- | --- | --- |
| **CE-5** | **PASS under T1**; T2 residual reported | C-F proof plus invariants; replay within bound; no input selects a shard. T2 counterexample in section 3 |
| CE-6 | PASS | Strict hookData; every candidate payload reverts |
| **CE-4 (usable capital)** | **Not met by the rule as written**: the refused-while-idle measure improves (14.56% → 0%), but the maximum admitted quote in the designated cell is 1.6% lower. Architectural lower bound documented | Section 4 |
| USEFUL CAPITAL (P3B-V1.1 rule) | **PASS** | RC2-FP8 refuses 0% while idle in all six 10,000-LP cells |
| **GAS** | **FAIL for W1 with the live oracle** (1,017,912 > B1 by 1.8%). PASS without feeds (921,363 local, 933,463 fork) and with mock feeds (975,259). E2 cells PASS (largest 9,952,259 ≤ 15M) | Section 4 |
| ACCOUNTING | PASS | Ledger, shard, factory and sleeve bytecode unchanged; RC1 differential and invariants re-run; RC2 backing invariant (deep) |
| LENDING | **NOT SUPPORTED**: incremental value 0 for Lcond in every scenario; RC1's fixed policy is −48.8k at 4% | Section 5 |
| ORACLE | PASS: no account can set an executable price in the RC2 configuration; every refusal case tested | Section 6 |
| RELEASE | PASS for the gates: 14 of 14 at `6f29761`, whole project 1,065 / 0 / 70, and RC1's two pre-existing failures resolved. No unexplained regression. The known regressions against RC1 are explained in sections 4 and 5: W1 with a live oracle, and NET at 2 gwei | Section 7 |

## 10. Residual risks and tests not run

- **No audit, formal verification or mutation campaign** on `src/rc2/`. The C-F proof is a hand proof backed by
  fuzzed invariants, not a machine-checked one.
- **T2 composition steering** remains, for sells and for buy-backs.
- **W1 with the live oracle exceeds B1.** The sequencer uptime feed is not provider-supported. The Chainlink USDC
  proxies are not independent.
- **Dormant members** wake only by `poke`. The hook pokes after recycles; deposits, lapses and recoveries need anyone
  to poke. The economic model assumes an immediate keeper (M-FP-1).
- **Selection is public.** Fairness is in volume, not in which quotes a shard receives.
- **Economic results are class M** (constructed demand), in-sample on val3, with an honest router. Historical swaps
  were not used as demand.
- **Not run:**
  - a Unichain demo of RC2 (the RC1 demo is unchanged code and is re-run);
  - mutation testing;
  - a testnet deployment (not authorised).

## 11. Next actions requiring owner approval

1. **B1 with a live oracle.** Choose among:
   - accept W1 ≈ 1.015M;
   - 15 LPs per shard (about −31k);
   - a single price source;
   - drop the unsupported sequencer feed;
   - another oracle.

   I made none of these changes.
2. Accept or reject the T2 composition residual, or commission unpredictable randomness (commit-reveal or a VRF).
3. Accept the CE-4 outcome (better refusal measure, one cell's maximum admitted quote 1.6% lower) or require more legs
   or larger shards.
4. Lending: keep the sleeve optional with automatic investment off. Re-evaluate only with demand data that contains idle capital.
5. Review amendments A-1 and A-2 and the econ addendum.
6. Merging, deployment, testnet broadcast and publication: none performed or authorised.

## 12. Commits

**Release worktree** (`release/rc2-capital-routing`, from RC1 `3f0a97d`):

| Commit | Content |
| --- | --- |
| `6371578` | Preregistration and RC1 baseline reproduction |
| `70aa00b` | First router and hook with tests |
| `a9c56e4` | 4-ary transient router, gas bench, amendment A-1 |
| `754e81d` | Dormant members, fairness simulation, amendment A-2 |
| `62686ed` | Useful capital, Unichain fork suite, gas cells, old fork test fix |
| `1738893` | Router document and gate runner |
| `c2df54d` | P3B-V1.1 W1 recheck |
| `ff45ef6` | Virtual-time fix, stronger invariant, counterexample replay, amendment A-3 |
| `6f29761` | Final gas, fork, fairness and useful-capital data; gate runner seeds |
| `94e6d9a` | Gate logs and manifest |

This report and the router document follow these.

**Economic worktree** (`research/rc2-econ`, from `e8480f2`):

| Commit | Content |
| --- | --- |
| `a39f6ad` | Model and addendum (before the val3 run) |
| `5865ba8` | Summary script |
| `91e9a52` | Amendment E-1 |
| `43f0f3a` | Amendment E-2 and the FP re-run |
| `ea7a416` | Summary uses the FP re-run |
| `552f0dd` | The observed stage runs only its three designs |
| `9cfe583` | Results and report |

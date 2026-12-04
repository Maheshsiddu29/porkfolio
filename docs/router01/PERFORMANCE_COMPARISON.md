# ROUTER-01B gas comparison

Gas figures use Foundry 1.7.1, Solidity 0.8.26, via IR and Cancun, with `--isolate` for cold access. The measured swap begins at the call to `PoolSwapTest.swap` and includes v4 unlock, pricing, selection, shard reserve and fill or recycle, and token settlement. Intrinsic gas, calldata costs, refunds and fixture construction are outside the bracket. The W1 comparison uses the same Unichain fork, block 64,201,758 and checked parent hash, live G04 adapter, tokens, v4 manager, 16 LPs, 31 unexpired lots, two pending tranches per LP, 63 fillers, first quote and Hook A parameters as the archived GAS-01 cell. The candidate router uses depth seven instead of twelve. These are historical local Cancun-rule measurements. [GAS-01 methodology](../gas01/GAS01_RULEX_GAS_REPORT.md) · [Pinned fixture](../../test/router01/LegacyScanFork.t.sol) · [Fork log](../../data/router01/test-results/fork-w1-depth7.log)

## Ordinary routing and settlement

| Cell | GAS-01 | Candidate | Change | Change % |
| --- | ---: | ---: | ---: | ---: |
| Unichain W1, matching 200-run router profile | 727,766 | 724,536 | −3,230 | −0.44% |
| Unichain W1, production candidate router | 727,766 | 723,116 | −4,650 | −0.64% |
| Local W1, one 16-LP leg | 685,275 | 680,443 | −4,832 | −0.71% |
| Local sell, eight 16-LP legs | 3,758,756 | 3,685,057 | −73,699 | −1.96% |
| Local sell, eight 32-LP legs | 5,577,576 | 5,492,031 | −85,545 | −1.53% |
| Local recycle, eight 16-LP legs | 2,654,203 | 2,652,562 | −1,641 | −0.06% |

**PASS for ordinary W1 and the named settlement cells.** The Unichain control reproduced 727,766. The 200-run candidate holds the router optimizer settings constant. The second row and local candidate rows use the 44,444,444-run router artifact, while the archived legacy router in the test harness was inlined under the 200-run profile. The local controls reproduced the archived values using the existing fixtures and G04 adapter with controlled feed values. The candidate Hook B exact-output recycle spent 229,439 gas in the local one-funder wake case, with exact payout and backing checks. GAS-01 supplies no matching Hook B baseline. [Local controls](../../data/router01/benchmarks/gas01-replay.log) · [Candidate swap log](../../data/router01/benchmarks/candidate-local.log) · [Hook B recycle](../../data/router01/test-results/focused.log)

With a single enrolled W1 shard, the local Hook A call used **659,108 gas**. With 256 enrolled at depth eight and the first eligible shard funding the whole quote, it used **681,293 gas**. Both used the local G04 feed fixture. [Candidate swap log](../../data/router01/benchmarks/candidate-local.log)

## Full configured occupancy

The filtered fixture assigns a nonzero pass to each early member by executing small fills. A mature LP debit then pushes each early member below the floor while both curator flags still permit routing, so the cold live read touches the flags and the capacity state. Their lower-position leaves retain scheduling priority. The trade passes those members, then uses four positive-weight, zero-funding visits and eight 32-funder legs with two pending tranches per LP. Both hooks hit their 12-visit and eight-leg limits and finish at the last enrolled position. At 128 or fewer positions the measured swap call is also explicitly limited to 15 million gas. [Capacity fixture](../../test/router01/LegacyScanComparison.t.sol)

The 15 million historical routing gate applies to the two measured swaps. There is no equivalent GAS-01 fixture with the same stale scans and pending visits, so the occupancy comparisons use the budget and report raw gas rather than a baseline percentage. The 4,096-position profile is uneconomical for this approach under that gate: 4,095 distinct cold clone calls and one 2,100-gas cold read per clone alone imply 19,246,500 gas, before additional storage, routing metadata or settlement. [Legacy scan lower bound](REMEDIATION_OPTIONS.md) · [Historical routing gate](../gas01/GAS01_RULEX_GAS_REPORT.md)

| Full membership | Below floor | Hook A gas | Hook B gas | 15M gate |
| ---: | ---: | ---: | ---: | --- |
| 32 | 20 | 8,461,923 | 8,449,935 | PASS |
| 64 | 52 | 9,464,002 | 9,451,999 | PASS |
| 128 | 116 | 11,965,556 | 11,953,563 | PASS |
| 256 | 244 | 16,511,703 | 16,499,790 | FAIL |

**PARTIAL for routing capacity.** Recommend **128 positions at depth seven** for independent review, with a 1,000 USDC-equivalent minimum advertised weight, 32 LPs per shard, two pending tranches per LP, 12 visits and eight funded legs for the measured profile. The larger 128-member result leaves **3,034,444 gas (20.23%)** below the 15M call-frame gate. At depth eight both 256-member measurements exceeded the gate. Depth eight is useful as an experiment in the existing candidate artifact and excluded from the proposed configuration. The size is fixed by the immutable deployment parameter. The observed maximum is from this fixture, and further bounds require review of other valid book states and the intended chain rules. [Capacity results](../../data/router01/benchmarks/candidate-local.log)

## LP operations

A snapshot pair ran the same LP sequence against the same shard, with and without enrollment. Measured call-frame differences were zero for the activated top-up, 10% redeem, 50% request and completion. The paired comparison isolates maintenance overhead. The historical GAS-01 LP cycles use different occupancy and account states, so their absolute gas figures do not serve as controls for these rows. Membership join and explicit wake or eviction are separate transactions from the tested LP actions. [Paired fixture](../../test/router01/LegacyScanComparison.t.sol) · [Archived LP measurements](../../data/gas01/bench/lifecycle_isolate.md)

| LP operation | Gas before enrollment | Gas after enrollment | Change |
| --- | ---: | ---: | ---: |
| Activated top-up | 127,913 | 127,913 | 0 (0%) |
| Redeem 10% | 96,258 | 96,258 | 0 (0%) |
| Request 50% | 96,393 | 96,393 | 0 (0%) |
| Complete | 61,239 | 61,239 | 0 (0%) |

The first untracked opt-in benchmark failed in fixture setup before measuring the filtered route. The trace shows the clock moving from 1,790,000,000 to 14 then 15, which leaves prior pending deposits in the ring. The corrected fixture uses `vm.getBlockTimestamp()` after warps and keeps the existing two-tranche capacity. The original test and its failure are preserved. [Original run](../../data/router01/benchmarks/original-opt-in.log) · [Trace excerpt](../../data/router01/benchmarks/original-fixture-diagnosis.log)

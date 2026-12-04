# ROUTER-01B validation report

**Overall status: PARTIAL.** The candidate passed the ordinary W1 gas gate, correctness and financial checks, and the measured scaling envelope through 128 positions. Both hooks exceeded the scaling gate at 256, and the 128-position profile remains subject to independent review and chain-specific gas qualification. [Performance comparison](PERFORMANCE_COMPARISON.md)

## Acceptance criteria

| Criterion | Status | Evidence |
| --- | --- | --- |
| Legacy-compatible bounded selection and deterministic allocation | PASS | Candidate lifecycle and ordering assertions through the pinned v4 implementation. Capacity tests verify the selected prefix, the 12-visit and eight-leg limits and backing on each returned shard. |
| Real shard eligibility transitions and atomicity | PASS | Pause, acceptance, immediate exit, queued exit, top-up, pending activation, lending debit and recall, saturation, position reuse and reverted underfunding covered. |
| Rule-X original funders, reserve and exposure accounting | PASS | Directed part and exposure checks, ERC-6909 physical backing checks, candidate accounting and fairness invariant, and existing RC, RC2 and GAS-01 tests. |
| Hook A and Hook B compatibility | PASS | Separate pools share the same factory and liquidity through the candidate. Hook A uses exact-input sell and recycles named legs. Hook B uses exact-output sell and exact-output recycle, including waking a dormant shard. |
| LP ownership, withdrawals and maturity | PASS | Candidate tests and unchanged withdrawal, maturity and recovery suites. Old and replacement hooks use one shard in rehearsal with the same LP identity and maturity. |
| Oracle and lending behavior | PASS | Existing adapter and lending suites, pinned fork W1 with live oracle state and a local candidate test in which lent capacity is skipped and recall restores eligibility. |
| Ordinary W1 below one million gas | PASS | Identical archived fork fixture and fresh historical control. [Comparison](PERFORMANCE_COMPARISON.md) |
| Routing budget and supported membership | PARTIAL | 128 is the largest measured configuration that clears the budget on both hooks. The 256-position stress case fails. The measurement is for the named Cancun fixture and does not establish every valid book state's maximum gas. |
| Settlement and LP maintenance gas | PASS | Compared the matching GAS-01 Hook A recycle and measured no incremental gas on the paired LP calls. Hook B's local recycle has a result without a matching GAS-01 cell. |
| Pinned fork integration | PASS | Existing Unichain and Sepolia fork suites and candidate Hook A W1 at the Unichain pin. Candidate Hook B validation is local. |
| Build, formatting and relevant production sizes | PASS | Build and format logs, and size limits checked on the candidate and related production artifacts. |
| Deployed-state preservation and migration analysis | PASS | Receipt hashes, tracked-source diff and local same-shard rehearsal. [Deployment implications](DEPLOYMENT_IMPLICATIONS.md) |

## Reproduction and results

Each linked command log records the command, output and exit status. Test runs use the repository's pinned v4-periphery and nested v4-core gitlinks. Forks read pinned public RPC state into local Foundry simulations using credential-free endpoints.

| Command | Observed result |
| --- | --- |
| `forge fmt --check` | Exit 0. [Formatter](../../data/router01/test-results/format.log) |
| `forge build --offline` | Exit 0. Foundry reports lints and the sandbox cannot update its external signature cache. [Build](../../data/router01/test-results/build.log) |
| `env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" FOUNDRY_INVARIANT_FAILURE_PERSIST_DIR=cache/router01/invariant-default forge test -vvv --offline` | 151 suites, **1,132 passed, 0 failed, 160 skipped**, exit 0. [Full offline suite](../../data/router01/test-results/full-offline.log) |
| `forge test --offline --match-contract '^(LegacyScanRouterTest\|LegacyScanSettlementTest)$' -vvv` | 10 passed, 0 failed. The mixed-eligibility fuzz test ran 1,000 cases. [Focused](../../data/router01/test-results/focused.log) |
| `FOUNDRY_PROFILE=ci` with `forge test --offline --match-contract '^(RcInvariantTest\|Rc2InvariantTest\|LegacyScanInvariantTest)$' -vv` | 7 passed. Each ran 128 sequences and 16,384 calls with zero unexpected reverts. [CI invariants](../../data/router01/test-results/invariants-ci.log) |
| Initial `FOUNDRY_PROFILE=deep forge test --offline --match-contract '^(RcInvariantTest\|Rc2InvariantTest\|LegacyScanInvariantTest)$' -vv` | All six existing invariants passed at 1,000 sequences and 256,000 calls each with zero unexpected reverts. The candidate fixture failed during setup of an invariant sequence because Foundry selected its one-time initializer as an action. The harness now uses the existing RC2 action allowlist, and the separate CI run above uses that corrected harness. [Initial deep log](../../data/router01/test-results/invariants-deep-initial.log) |
| `FOUNDRY_PROFILE=deep FOUNDRY_INVARIANT_FAILURE_PERSIST_DIR=cache/router01/invariant forge test --offline --match-contract '^LegacyScanInvariantTest$' -vv` | The corrected candidate invariant passed 1,000 sequences and 256,000 calls with zero unexpected reverts. [Candidate deep invariant](../../data/router01/test-results/candidate-invariant-deep.log) |
| Existing Unichain suites plus the candidate W1 suite, pinned RPC and `--isolate` | 24 passed, 0 failed, 10 opt-in skips. Includes five repeated legacy fork checks inherited by the candidate suite. [Unichain](../../data/router01/test-results/fork-unichain.log) |
| `forge test --offline --match-path test/router01/LegacyScanFork.t.sol --isolate -vv -j 2` at the same Unichain pin, depth-seven candidate | 7 passed, 0 failed, 5 inherited opt-in skips. [Fork W1](../../data/router01/test-results/fork-w1-depth7.log) |
| `forge test --offline --match-contract '^Live01.*Sepolia.*ForkTest$' -vvv -j 2` with the pinned Sepolia endpoints | 13 passed, 0 failed, 0 skipped, covering Ethereum Sepolia and Unichain Sepolia. [Sepolia](../../data/router01/test-results/fork-sepolia.log) |
| `GAS01_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 forge test --offline --match-path test/gas01/Gas01Lifecycle.t.sol --isolate -vv` | 8 passed, 0 failed, 5 inherited RC2 cells skipped. [GAS-01 control](../../data/router01/benchmarks/gas01-replay.log) |
| `forge test --offline --match-path 'test/gas01/*.t.sol' -vv` | 18 passed, 0 failed, 31 opt-in skips. Includes the ordinary GAS-01 ledger, boundary and differential tests. [GAS-01 tests](../../data/router01/test-results/gas01-tests.log) |
| `ROUTER01_CAPACITY_GAS=true FOUNDRY_GAS_LIMIT=9223372036854775807 forge test --offline --match-path test/router01/LegacyScanComparison.t.sol --isolate -vv` | 7 passed, 1 failed, 5 inherited RC2 cells skipped. The 256-member test recorded both hooks above the unchanged 15M gate. [Candidate benchmarks](../../data/router01/benchmarks/candidate-local.log) |
| `ROUTER01B1_GAS=true FOUNDRY_GAS_LIMIT=9223372036854775807 forge test --offline --match-path test/router01/LegacyScanGas.t.sol --isolate -vv` | 0 passed, 4 failed in setup because an existing fixture moved the timestamp backward. Its test file is preserved. [Original matrix](../../data/router01/benchmarks/original-opt-in.log) · [Trace excerpt](../../data/router01/benchmarks/original-fixture-diagnosis.log) |
| `forge build --offline --sizes` | Exit 1 under the same four research harnesses reported by AUDIT-01. `Deployer`, `P3B0cEpochLedger`, `RuleXShard11` and `VaultGetterHarness` exceed EIP-170. [Whole-project sizes](../../data/router01/test-results/sizes.log) |
| `forge build --offline --sizes` on relevant production sources | Exit 0. [Production sizes and command](../../data/router01/test-results/sizes-production.log) |
| `shasum -a 256 -c SHA256SUMS` from `data/live02/public/execution/` | 62 checks passed. [LIVE-02 hash check](../../data/router01/test-results/live02-sha256.log) |

The archived full default run had 145 suites and **1,121 passed, 0 failed, 131 skipped**. Comparing by suite and test signature found no removed tests or changes to results of common tests. The eleven added passes are eight intake router tests, two settlement and lending tests and one candidate invariant. The 29 added skips are four original opt-in gas cells, thirteen comparison cases (eight new and five inherited opt-in), and twelve inherited or new fork and gas cases in the candidate fork harness. The dedicated fork and benchmark commands above use separate test counts. [Archived full-suite log](../../data/audit01/forge_test_default.log) · [Current full-suite log](../../data/router01/test-results/full-offline.log)

## Scope and residual risk

The production candidate artifact is 8,447 bytes of runtime and 8,851 bytes of initcode before constructor inputs. At 200 optimizer runs it is 5,967 and 6,371 bytes respectively. The production runtime is 16,129 bytes under the 24,576-byte EIP-170 limit. The three static constructor arguments add 96 bytes to initcode, leaving 40,205 bytes under the 49,152-byte EIP-3860 limit. [Artifact size check](../../data/router01/test-results/artifact-sizes.log)

Accounting passes are observed tests. The existing invariants and GAS-01 differential suites exercise the existing financial code. The added candidate invariant uses the existing two-Hook-A handler with live v4 claims and separately checks backing, tree order and the one-capacity pass spread under full-delivery preconditions. Candidate Hook B has directed shared-liquidity, capacity, failed-route and recycle coverage. The new router adds no writes in LP deposit, redeem, queue, completion, lend or recall paths.

The validation leaves additional independent work on just-inside and just-outside gas bounds across alternative priority states, consecutive swaps in one unlock, adversarial registered-hook interleavings, further fuzz seeds, and candidate Hook B at a pinned fork. Existing fail-closed oracle and eligibility constraints still apply. No current public EVM gas, universally available LP exit, formal proof or audit finding closure is inferred. [Router design limits](REMEDIATION_OPTIONS.md) · [Local performance evidence](PERFORMANCE_COMPARISON.md)

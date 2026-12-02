# LIVE-01 — Security review handoff

**Status of the code: not audited.** Passing tests, mutation runs and fork rehearsals are evidence for a reviewer, not
an approval. No formal proof exists for any property below.

## 1. Review package (source-pinned)

| Item | Value |
| --- | --- |
| Repository / branch | `Piggybank`, `feat/live01-readiness` |
| Review commit | the final LIVE-01 commit (see §5); contract sources unchanged since `8147581`; core sources unchanged since `f7d391d` |
| Base | `f7d391d` (GAS-01 integration; gates at `e39718d`) |
| Compiler | solc 0.8.26, via-IR, cancun, `bytecode_hash = none`; `src/rc/RuleXShard.sol` at 200 runs, all else 44,444,444 |
| Dependencies | v4-periphery `c6e4754d` (v4-core `59d3ecf`), forge-std `77041d2` |
| New in scope | `src/rc2/ImpactShardHook.sol` (hook B), `src/periphery/ClaimGateway.sol`, `script/live01/*` (deployment privileges) |
| In scope, unchanged since GAS-01 | `src/rc/RuleXLedger.sol`, `src/rc/RuleXShard.sol`, `src/rc/ShardFactory.sol`, `src/rc/LendingSleeve.sol` (deployed as implementation only, lending off), `src/rc2/FairRouter.sol`, `src/rc2/FairShardHook.sol`, `src/oracle/PriceRiskAdapter.sol`, `src/oracle/ReferenceBracket.sol` |
| Out of scope | the frontend, the SDKs, lending (no sleeve is created), any governance (the factory admin is one EOA) |

Reproduce: `forge build`; `forge test --match-path "test/live01/Live01*.t.sol"`; mutation `python3 -I script/live01/mutate_live01.py`; fork suites with
`UNICHAIN_SEPOLIA_RPC_URL=https://sepolia.unichain.org ETHEREUM_SEPOLIA_RPC_URL=https://sepolia.gateway.tenderly.co forge test --match-path "test/live01/fork/*" -vv`;
rehearsal `UPSTREAM_RPC=https://sepolia.unichain.org script/live01/rehearse-local.sh`.

## 2. Trust boundaries and privileges

| Actor | Can | Cannot |
| --- | --- | --- |
| Factory admin (deployer EOA) | register hooks (ids 1..255, permanent), approve lending vaults, freeze sleeves | move tokens, change any account, unregister a hook, change prices or the adapter |
| Shard curator (deployer EOA for the demo shard) | pause new commitments, change acceptance (`acceptAll`/mask) | move tokens, block exits, settlement, lapse, recovery, release |
| Registered hook | reserve/fill/recycle/cancel **its own** commitments (`keccak(hook, k)`); open router routes | touch another hook's commitments; fund beyond active capacity; take USDC without paying the counter asset in first (`_reconcile`) |
| Router | order members by pass | choose a shard against the pass rule; set weights (read live from shards) |
| Adapter | answer or revert | be reconfigured (immutable, no owner) |
| Trader | choose hook, size, limits, timing | choose the shard (sells), recycle legs its hook did not sell |
| LP | deposit (≥ minValue), exit within lot/lock rules | withdraw principal before its 86,400 s lot expires; exceed `E ≤ 0.9 (un+E)` through others' quotes |
| Gateway | convert for `msg.sender` only | act for another account; hold funds between calls |

A malicious or buggy **registered** hook is the largest residual: registration is permanent and `acceptAll` shards
accept every registered hook. A registered hook still cannot take USDC without minting the counter asset to the shard
first, but it can price badly within whatever its code does. This is why the router only admits `acceptAll` shards and
why hook registration is an owner action (§D-5 of the deployment plan).

## 3. Threat-model checklist (with where each is exercised)

| # | Surface | Question for the reviewer | Existing evidence |
| --- | --- | --- | --- |
| T1 | Rule-X packing | Do packed account/commitment/parts words ever lose bits (2^96 amounts, 2^40 deadlines, 4/3/2 packing thresholds, 4,095 parts slots)? | GAS-01 boundary tests, 26/26 storage mutants (`data/gas01/mutants_integration.json`), differential vs the frozen model |
| T2 | Funding conservation | Σ parts = q; each part ≤ un; `E + x ≤ 0.9 (un+E)`; capSum maintenance | `testFuzz_interleavedTwoHooksConserve`; independent re-derivation in every LIVE-01 sale |
| T3 | Settlement conservation | recycle/recover/lapse/release pay exactly the pool; largest-remainder residue ≤ 1 unit per funder | `test_recycleBothHooksSettlesToOriginalFunders`, `test_recoverAfterTtlInKind_eitherHook`, fork end state (zero backing, zero claims) |
| T4 | Shared backing across hooks | Can hook B's activity change what hook A's funders are owed, or vice versa? | per-hook keys; `test_quoteIdsDoNotCollideAcrossHooks`; E = parts(A) + parts(B) per LP |
| T5 | Router selection | Can a caller (either hook) steer a sell to a chosen shard, or skip one by gas? | fixed-length hookData; only `Paused`/`HookNotAccepted` skipped; other reverts bubble |
| T6 | Hook callback authority | Only the PoolManager may call `beforeSwap`; only pools of this hook and pair | `test_hookEntryPointsRefuseOutsiders`, `test_noLiquidityAndWrongPool` |
| T7 | Delta accounting in hooks | Returned `BeforeSwapDelta` signs and magnitudes match minted/burned claims for exact-input (A) and exact-output (B) | every successful swap settles in the PoolManager (an imbalance reverts `CurrencyNotSettled`); trader balance deltas asserted |
| T8 | Oracle trust | Stale / divergent / zero / sequencer-down / over-cap readings refuse for both hooks | four refusal tests; fork readings with real feeds |
| T9 | Price rounding | Every rounding against the trader (sell: W up; recycle: U up) | hook B's charges recomputed independently and compared exactly (`test_B_sellChargeEqualsTheStatedFormula`, `test_B_recycleChargeUsesEdgeAtOriginalSize`); rounding-direction mutants killed; no fuzzed differential |
| T10 | Hook B edge | `e(q)` monotone, capped; `SizeLimit` above cap; recycle edge from legs' original q | `test_B_refusesQuotesAboveItsSizeLimit`, `test_B_pricingIsSizeDependent` |
| T11 | Trader limits | Hook B `maxIn`/`deadline`; router `amountOutMinimum`/`amountInMaximum`/`deadline` | local V4Router tests; fork UniversalRouter refusals |
| T12 | Atomicity | No partial state after `Fragmented` or a failing multi-leg recycle | snapshot tests |
| T13 | Withdrawals | Lot floor (86,400 s), queued exit (3,600 s), full exit after tenure, claims → tokens | `test_withdrawAfterTenure_claimsToTokens`, fork/rehearsal exits |
| T14 | Gateway | Caller binding; callback only from the manager; fee-on-transfer fails closed; no stranded balances | `test_gatewayActsOnlyForTheCaller`; fee-on-transfer **not tested** (USDC/WETH are not) |
| T15 | Deployment privileges | Wrong chain, wrong PoolManager code, unknown signer, unapproved config, public broadcast without second approval | `Live01Deploy._authorize`, `_preflight`; rehearsal on anvil |
| T16 | Artifact integrity | Deployed runtime = audited build (shard at 200 runs) | creation from `out/` artifacts; `_verify` twin code hashes / masked factory |
| T17 | Hook address bits | Exactly `0x888`, no other permission | `_verify`; HookMiner over the canonical CREATE2 deployer |
| T18 | Reentrancy | Shards call only the PoolManager (`transfer`, `balanceOf`) and the factory (`hookIdOf`); hooks call shards, router, adapter (static); gateway calls USDC/WETH | not separately fuzzed; reviewer to confirm no callback path into shard state during `beforeSwap` |

## 4. Known findings and residual risks (LIVE-01)

| Id | Severity (author's view) | Finding |
| --- | --- | --- |
| L-1 | blocker for Unichain Sepolia under the RC2 policy | No provider-listed sequencer uptime feed on any public L2 testnet (owner decision D-1) |
| L-2 | resolved | The UniversalRouters first used are not in Uniswap's current manifest. Scripts and fork tests now use the canonical v2.1.2 routers (with `minHopPriceX36`); the fork lifecycle and the rehearsal passed through them (`4dacd67`) |
| L-3 | medium (demo feasibility) | RC2 admission thresholds (minValue 1,000 USD, router minWeight 1,000 USDC) need ≥ 1,112 test USDC per routable shard; faucet limits unverified (decision D-3) |
| L-4 | low | Factory admin and curator are one EOA; registration is permanent |
| L-5 | low | RedStone Unichain Sepolia USDC updates only on its 6 h heartbeat; a missed push halts both hooks (fail closed) |
| L-6 | info | Router T2 composition residual (RC2) applies to both hooks |
| L-7 | info | Hook B's edge schedule is a demonstration parameter, not calibrated |
| L-8 | info | USDC is pausable/blacklistable by Circle |
| L-9 | low (measurement) | Each production contract has a default-profile and a 200-run build. LIVE-01 deploys the `foundry.toml` production profile (shard 200 runs, all else 44,444,444). GAS-01's W1 was measured with builds created inside the test (router at 200 runs) and was not re-measured on the deployment builds |
| L-10 | info | Mutant B14 (any `reserveUpTo` failure skipped) survives; equivalent on reachable states (only out-of-gas remains, and the 63/64 rule leaves too little gas to fund another shard). It would matter if a future shard could revert for another reason |
| L-11 | info | `ClaimGateway` with a fee-on-transfer or rebasing token is untested (the PoolManager's settle would leave the unlock unsettled and revert; reasoned, not tested) |

## 5. Validation log

All runs local; fork runs read public RPCs at pinned blocks; nothing was broadcast to a public network.

| # | Command | Commit | Result | Evidence |
| --- | --- | --- | --- | --- |
| 1 | `forge build --sizes`; `UNICHAIN_RPC_URL=https://mainnet.unichain.org forge test --match-contract Rc2UnichainForkTest --match-test "test_fork_W1_liveAdapter\|test_fork_W1_fixedPrice" --isolate -vv`; `forge test --match-path "test/gas01/*"` | `f7d391d` (before any change) | W1 727,766 / 643,317; GAS-01 18 passed, 0 failed, 31 skipped | `cache/live01/baseline.log` (not committed) |
| 2 | `GATES_DATA=data/live01/gates GATES_JSON=LIVE01_GATES.json UNICHAIN_RPC_URL=… UNICHAIN_SEPOLIA_RPC_URL=… ETHEREUM_SEPOLIA_RPC_URL=… sh script/rc2/release_gates.sh` | `c93f59d` | **14/14 PASS**: fmt, build_sizes, rc_default 83/0/31, invariant_deep 6/0, seeds 2 and 3 3/0 each, adversarial_isolated 21/0, gas_bench_rc1 4/0, gas_bench_rc2 5/0, fairness 2/0, fork_rc 9/0/5 (W1 727,766), demo_local, demo_repro 6/0, full_project 1,115/0/101 | `data/live01/gates/` |
| 3 | `python3 -I script/live01/mutate_live01.py` (first run) | `c93f59d` + no gap tests | 15/26 killed | `data/live01/mutants_live01_run1.json` |
| 4 | same, after `test/live01/Live01Gaps.t.sol` | `4dacd67` | **25/26 killed** (B18 killed by `test_B_recycleOutputMustEqualTheLegs`; B14 equivalent, L-10) | `data/live01/mutants_live01.json`, `data/live01/final/mutation.log` |
| 5 | `forge test --match-path "test/live01/Live01*.t.sol"` | `4dacd67` | 36 passed, 0 failed (fuzz 1,000 runs, seed 0x5eed) | `data/live01/final/live01_local.log` |
| 6 | `UNICHAIN_SEPOLIA_RPC_URL=https://sepolia.unichain.org ETHEREUM_SEPOLIA_RPC_URL=https://sepolia.gateway.tenderly.co forge test --match-path "test/live01/fork/*" -vv` | `4dacd67` | 4 passed: Unichain Sepolia (block 69,343,252) and Ethereum Sepolia (block 12,255,388), deploy + verify + full lifecycle through UniversalRouter v2.1.2 | `data/live01/final/live01_fork.log` |
| 7 | `UNICHAIN_FORK_BLOCK=64201758 forge test` with the three RPC variables | `4dacd67` | **1,123 passed, 0 failed, 101 skipped** | `data/live01/final/full_project.log` |
| 8 | `UPSTREAM_RPC=https://sepolia.unichain.org script/live01/rehearse-local.sh` (anvil fork, unlocked default accounts) | `4dacd67` | 51 transactions, all succeeded; `verify()` passed; shard ends empty; LP deltas exact | `data/live01/rehearsal-unichain-sepolia/` |
| 9 | Manifest JSON Schema validation (`jsonschema`) of the rehearsal manifest | `4dacd67` | valid (schema v1) | `docs/live01/manifest.schema.json` |
| 10 | `forge fmt --check` on all LIVE-01 Solidity | `4dacd67` | clean | — |
| 11 | `GOOD=<hash> script/live01/check-auth-gates.sh` (anvil fork, port 8548) | `4dacd67` | wrong config hash, public-testnet on an anvil node, unknown environment and wrong network all refused **before any transaction** (deployer nonce unchanged); the correctly approved local-fork control deployed (13 transactions). The public path without the second approval cannot be reached on anvil (the anvil refusal fires first): reasoned from `_authorize`, not executed | `data/live01/final/auth_gates.log` |
| 12 | `LIVE01_NETWORK=<net> forge script …:Live01Deploy --sig "preflight()"` against the live public RPCs (read-only) | `4dacd67` | both pass on the current chain state; config hashes: Unichain Sepolia `0x08f2ad4710a52013d970255edf66cf21fc45bf63a3d13e7ea5e819517502a8ec`, Ethereum Sepolia `0xe27cd651317855097244e779c5342bcc1ae9c3b1d2c358905cb8408590e8bc04` | this report |

Skipped conditions in the whole-project suite (101) are the repository's existing environment-gated tests (deep
differentials, isolate-only gas, research), the same count as at `e39718d`.

Not run: an independent audit; formal verification; a fuzzed differential of hook B pricing against a reference model;
fee-on-transfer gateway tests; any public-network transaction.

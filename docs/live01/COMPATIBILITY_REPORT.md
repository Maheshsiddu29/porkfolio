# LIVE-01 — Source and two-hook compatibility report

Branch `feat/live01-readiness`, from `integrate/gas01-rulex` at `f7d391d489b57f6095fc1e3e92de09e4301eef50`.
Evidence labels: **[observed]** a command or test result in this repository; **[source]** read from the code; **[assumption]** not verified.

## 1. Starting state

| Item | Finding |
| --- | --- |
| Checkout | `/Users/mahesh/Desktop/Uniswap Hookathon/Piggybank`, branch `integrate/gas01-rulex`, HEAD `f7d391d`, tracked tree clean. Untracked `AGENTS.md`, `.codex/`, `frontend/rc1-dashboard/live/` belong to other work and were left untouched [observed] |
| Newer work | No commit on any branch after `f7d391d`. No SDK-03 or audit branch. `impl/sdk02` (`7974c2a`) targets RC1 and predates GAS-01 [observed] |
| Worktrees | `../Piggybank-gas01`, `../Piggybank-gas01-base` still registered (GAS-01 era, retirement pending owner); none created here [observed] |
| GAS-01 integration | `src/rc/RuleXLedger.sol` carries the GAS-01 layout (packed `acct`/`acct2`, commitment word, packed parts slots); `git diff f7d391d -- src/rc src/rc2/FairRouter.sol src/rc2/FairShardHook.sol src/oracle` is empty at every LIVE-01 commit [observed] |
| Toolchain | Foundry 1.7.1 (`4072e48`), solc 0.8.26, via-IR, cancun, `bytecode_hash = none`; shard at 200 optimizer runs, everything else 44,444,444; v4-periphery `c6e4754d` (nested v4-core `59d3ecf`), forge-std `77041d2` [observed] |

### 1.1 Baseline reproduction (before any new code)

| Check | Result |
| --- | --- |
| `UNICHAIN_RPC_URL=https://mainnet.unichain.org forge test --match-contract Rc2UnichainForkTest --match-test "test_fork_W1_liveAdapter\|test_fork_W1_fixedPrice" --isolate -vv` (pinned block 64,201,758) | **W1 live adapter 727,766**; fixed price 643,317 — equal to the GAS-01 record [observed] |
| `forge test --match-path "test/gas01/*"` | 18 passed, 0 failed, 31 skipped (differential sweeps gated by environment variables, as recorded at `e39718d`) [observed] |
| W1 measurement kind | **Call-frame gas**: `gasleft()` around the test contract's call into `PoolSwapTest.swap`, cold under `--isolate` (`test/rc/RcGasBench.t.sol:_m`). It excludes the 21,000 intrinsic gas, calldata and the outer transaction. It is not receipt gas. Receipt gas of the LIVE-01 transactions is reported separately (§6) [source] |

## 2. Contracts inspected (source, not documentation)

| Contract | What matters for two hooks |
| --- | --- |
| `RuleXLedger` / `RuleXShard` | Commitments are keyed `keccak256(abi.encode(hook, k))` (`_key`), so each hook has its own quote namespace in every shard. `reserveUpTo`/`fillReserved`/`recycle` check `factory.hookIdOf(msg.sender)` and the shard's acceptance (`acceptAll` or bit `hookId` of `acceptMask`); new commitments also refuse while `paused`. Funding is exact Rule X over every account's active capacity `max(0, floor(0.9·un − 0.1·E))` (raw USDC; `un` unlocked free USDC, `E` committed USDC), with per-funder `E + x ≤ 0.9 (un + E)`, and `_reconcile` requires physical ERC-6909 claims ≥ backing + owed after every inflow/outflow [source] |
| `ShardFactory` | Admin registers up to 255 hooks (ids 1..255). Any registered hook is a candidate for every shard with `acceptAll`; masks restrict per shard [source] |
| `FairRouter` | `open/next/close` callable by **any registered hook**; legs are recorded per `(hook, k)` from the shard's own `commitmentOf`. Member weight is `routerWeight()` = capacity only if the shard has `acceptAll` and is not paused, so a router member accepts every registered hook by construction. Selection depends only on router state (minimum pass) [source] |
| `FairShardHook` (hook A) | Exact-input routed sells (mode 3, hookData exactly 32 bytes), recycles (mode 1), flat edge on top of the adapter's band, no trader limit inside the hook [source] |
| `PriceRiskAdapter` | Immutable two-source bracket intersection, `minSources` 1 or 2, optional sequencer feed; reverts rather than returning a default price [source] |
| `RoutedShardHook` (RC1) and SDK-02 `FixedPriceRc1Hook` | **Admin-set / fixed prices.** Excluded from any public strategy by the LIVE-01 rules [source] |
| SDK-02 `Rc1Capital` (branch `impl/sdk02`) | Single-shard execution where the caller names the shard and the RC1 `CapitalRouter` is synced afterwards. Its `IRcShard`-based calls remain ABI-compatible with the GAS-01 shard (the interface file is unchanged), but its selection model (caller-named shard) does not meet LIVE-01 requirement 4 (the router decides). Not reused for execution; its lessons (hook-local quote ids, mask semantics, wrong-deployment checks) are reflected in the tests [source] |
| Ledger admission constants | `_V` values deposits at the compile-time reference `PX0 = 1e18` per raw unit of asset 0 and `PX1 = 3e9` per raw unit of asset 1, i.e. **asset 0 must be a 6-decimal USD token and asset 1 an 18-decimal ETH-like token** for `minValue` and lot floors to mean what they say. USDC (6) / WETH (18) satisfy this on both candidate networks [source, observed on chain] |

## 3. Can two different hooks share one shard? Result

**Yes, with no change to the accounting core.** The registry, shard acceptance, router and commitment keys were already multi-hook. What was missing was a second hook that (a) is genuinely different, (b) prices only from the immutable adapter, (c) lets the router choose shards. RC1's hook fails (b). So the smallest coherent extension is one new hook contract plus one periphery contract:

| New file | Size (runtime) | Purpose |
| --- | --- | --- |
| `src/rc2/ImpactShardHook.sol` (hook B) | 10,820 B (default profile; 7,736 B at 200 runs) | Exact-**output** routed sells (mode 10) and recycles (mode 11); edge `e(q) = base + ⌈impact·q/size⌉`, refused above `maxEdgePips` (`SizeLimit`); **trader `maxIn` and `deadline` inside hookData, enforced by the hook**; routed through the same `FairRouter`; priced from the same adapter at the band's high end; every rounding toward the funders |
| `src/periphery/ClaimGateway.sol` | 2,942 B (default profile) | ERC-20 → ERC-6909 claims and back, for `msg.sender` only (one PoolManager unlock per call, nets to zero). Needed because LPs deposit claims and the canonical periphery has no general mint/burn-6909 action (V4Router does not implement `MINT_6909`/`BURN_6909`; only `PermissionedPositionManager` does). v4-core's `PoolClaimsTest` was rejected: its `user` argument is caller-supplied, so anyone can force conversions on any approving account |

Unchanged: `RuleXLedger`, `RuleXShard`, `ShardFactory`, `LendingSleeve`, `FairRouter`, `FairShardHook`, `PriceRiskAdapter`, `ReferenceBracket`.

Hook A versus hook B — what is actually different (runtime code hashes differ; asserted in `test_hooksAreDistinctImplementationsOnDistinctPools` and by `Live01System._verify`):

| | Hook A `FairShardHook` | Hook B `ImpactShardHook` |
| --- | --- | --- |
| Trade form | exact input W → U | exact output U (trader pays W) |
| Spread | flat `edgePips` (RC2: 0) | size-dependent, 10 + 40 pips per 10,000 USDC, max 200 pips (≤ 47,500 USDC) |
| Trader limits | only from the swap router (UniversalRouter `amountOutMinimum`, `deadline`) | in the hook (`maxIn`, `deadline`) **and** from the router (`amountInMaximum`, `deadline`) |
| Recycle price | `(1+u)(1+e)` per leg | `(1+u)(1+e(q_ref))`, edge at the recycled legs' original USDC; `maxIn` on the total after all legs |
| hookData modes | 3 (sell), 1 (recycle) | 10 (sell), 11 (recycle); each hook refuses the other's data |
| Shared | `IRcShard`, `FairRouter`, `IMarketRiskAdapter` interfaces; the same adapter, router, factory and shards |

## 4. Integration requirements — evidence

Local tests (real v4 `PoolManager` from v4-core, mock feeds) in `test/live01/`: `Live01TwoHook.t.sol` (8), `Live01Adversarial.t.sol` (20), `Live01Gaps.t.sol` (8, added after the first mutation run). Fork tests (real network contracts) in `test/live01/fork/Live01NetworkFork.t.sol` (2 per network). Commands and counts are in §6.

| # | Requirement | Evidence |
| --- | --- | --- |
| 1 | Distinct real PoolKeys | `test_hooksAreDistinctImplementationsOnDistinctPools`; fork: both pools initialized on the network PoolManager, pool ids in the manifest |
| 2 | Actual PoolManager | Local: v4-core `PoolManager` (Deployers). Fork: the network's PoolManager, runtime equal to the pinned build with its one immutable masked (`_preflight`) |
| 3 | Both reach one accepted shard via the router | `test_bothHooksFundFromTheSameShard_exactAttribution`; fork `test_fork_twoHooksOneShard_lifecycle` (one shard, A then B, both `state = 2` in it) |
| 4 | Router decides | Sells take no shard from the caller: A requires 32-byte hookData, B 96-byte; extra data refused (`test_callerCannotNameShardsOrCrossHookData`) |
| 5 | No forced inadmissible shard | Masked shard has weight 0 and cannot join (`test_maskedShardIsNotRoutableAndRefusesB`); paused shards skipped without charge (`test_pausedShardsAreSkippedNotCharged`); unregistered hook cannot open a route or reserve (`test_unregisteredHookCannotRoute`); recycle of legs a hook did not sell refused (`test_recycleCannotTouchForeignLegs`) |
| 6 | Collision-resistant quote ids | Keys are `keccak(hook, k)`; both hooks' first quotes are `k = 1` in the same shard and stay separate (`test_quoteIdsDoNotCollideAcrossHooks`). Hooks are created by CREATE2 at distinct addresses; a new generation is a new address, hence a new namespace. A hook serving several pools uses one nonce for all, so ids never repeat within a hook |
| 7 | Funding ≤ physical inventory | `Fragmented` revert with shard and router unchanged when B asks for 1 unit above the rest (`test_crossHookContentionCannotExceedCapacity`); fuzzed interleaving (1,000 runs): claims ≥ backing, per-LP `E ≤ 0.9(un+E)`, Σ E = open quotes' USDC after every step (`testFuzz_interleavedTwoHooksConserve`) |
| 8 | Original-funder attribution | Every part re-derived independently from public account state (floor + largest remainder, ties to earlier admission) and compared exactly, for both hooks, locally and on both forks |
| 9 | Recycle / recovery preserve accounting | Pro-rata proceeds within 2 raw units, Σ = buy-back paid (`test_recycleBothHooksSettlesToOriginalFunders`); recovery in kind after TTL (`test_recoverAfterTtlInKind_eitherHook`); fork: shard ends with zero backing, zero claims, zero open quotes |
| 10 | Reverts leave nothing | Snapshots equal after `Fragmented` (shard + router pass) and after a two-leg recycle failing `Slippage` after both legs were bought (`test_B_recycleLimitsAndAtomicity`) |

Trader protections: hook B `Slippage`/`Expired` in sells and recycles; V4Router `V4TooLittleReceived` (A) and `V4TooMuchRequested` (B); on the forks the network's UniversalRouter refused a min-out one unit above the quote, a max-in one unit below the charge, and a past deadline, then accepted the exact quote.
Oracle refusals (both hooks, same adapter): stale source → `InsufficientSources(1, 2)`, divergent sources, sequencer down and in grace, zero answer.
Router fairness across hooks: alternating A and B sells over two equal shards keep passes within 1e6 (`test_routerFairnessHoldsAcrossHooks`).

## 5. Assumptions and limits of this evidence

- Local tests use mock feeds (unit/adversarial only). Public-network behaviour is evidenced only by the fork tests and the anvil rehearsal, which use the real network contracts at a pinned block; neither is a public transaction.
- Fork-local edits: `deal`/storage writes for token balances and `warp`/`evm_increaseTime`. A public run must obtain tokens from faucets and wait real time.
- The router's T2 composition residual (RC2 report) applies equally to both hooks: a submitter can predict which shard its next quote reaches.
- Hook B's edge schedule is a demonstration parameter, not a calibrated price.

## 6. Results

| Check | Result |
| --- | --- |
| Release gates (`script/rc2/release_gates.sh`, evidence `data/live01/gates/`) at `c93f59d` | **14/14 PASS**; whole project 1,115 passed, 0 failed, 101 skipped (GAS-01 at `e39718d`: 1,083/0/101; +32 = the LIVE-01 tests then present). W1 live adapter **727,766** and fixed price 643,317 reproduced in `fork_rc` |
| Final commit `4dacd67` (evidence `data/live01/final/`) | LIVE-01 local 36/0/0; LIVE-01 fork 4/0/0 (both networks, canonical UR v2.1.2); whole project **1,123 passed, 0 failed, 101 skipped** |
| Mutation of the new code (`data/live01/mutants_live01.json`) | first run 15/26; after 8 gap tests **25/26 killed**; survivor B14 (skip any reserve failure) is equivalent on reachable states: for factory shards the only other `reserveUpTo` revert is out-of-gas, and by the 63/64 rule a starved first call leaves too little gas to fund another shard, so the swap reverts either way (the gas-sweep test pins this) |
| GAS-01 accounting core | unchanged (`git diff f7d391d -- src/rc src/rc2/FairRouter.sol src/rc2/FairShardHook.sol src/oracle` empty); its 26/26 storage mutants and boundary tests stand as recorded at `e39718d`, and the gate suites re-ran green |
| Gas versus GAS-01 | No change to any measured GAS-01 path (same sources, same builds, W1 identical). New paths: hook B sell through the UniversalRouter 468,415 receipt gas (hook A 558,237), call-frame 254,847 vs 361,792 on the fork |

Build note: each production contract exists in two builds. `foundry.toml` deploys the shard at 200 runs and everything
else at 44,444,444; LIVE-01 deploys exactly those artifacts (`out/<Name>.sol/<Name>.json`). In the W1 test the router is
created with `new` inside a test unit that imports the shard, so it is the 200-run build; which hook artifact
`deployCodeTo` resolved there was not determined. W1 was not re-measured on the deployment builds (finding L-9).

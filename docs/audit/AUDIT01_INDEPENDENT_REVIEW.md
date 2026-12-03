# AUDIT-01 — Independent protocol and application review

This is an independent engineering review prepared before the UHI11 Hookathon submission. It is **not** a certification
or a formal third-party security audit. No formal verification was performed. "Verified" below means reproduced
locally (test, PoC or read-only chain read). It does not mean proven for all states.

| | |
| --- | --- |
| Repository | `/Users/mahesh/Desktop/Uniswap Hookathon/Piggybank` (the only checkout used) |
| Branch / reviewed commit | `feat/live02-deployment-readiness` at `161f8b405c8dcca6371c63f9ba8c96af8db7b338` |
| Review date | 2026-12-03 |
| Deployment reviewed | LIVE-02, Ethereum Sepolia (11155111), manifest `sdk/src/deployments/live02-sepolia.json` (`sourceCommit` = the reviewed commit) |
| Logs | `data/audit01/` |
| PoC | `docs/audit/poc/AUDIT01_RouterParkDoS.t.sol` (kept outside `test/`, so it is not part of the suite) |

## Executive summary

**Overall: the core accounting and settlement held up. There is one verified liveness defect in routing and two
submission-readiness blockers.**

The Rule-X ledger, shard custody checks, hook delta accounting, oracle adapter and claim gateway behaved as described in
every path I reviewed and every test I ran. I found no path that breaks asset conservation, double-counts shared
backing across the two hooks, or misattributes settlement to the wrong LP. The existing suites passed in full: 1,121
passed, 0 failed, 131 environment-gated skips. Six RC/RC2 invariants passed at 64×64 and at 128×128 with zero handler
reverts. All pinned fork suites passed against public RPCs. The SDK and frontend tests, builds and ABI drift checks also
passed. At block 12,264,778 the deployed Sepolia runtime matched the manifest for all 11 contracts.

The issues that matter:

| Priority | ID | Severity | Status | Summary |
| --- | --- | --- | --- | --- |
| **P0** | [A01-M1](#a01-m1) | Medium | New | The submitted state is not reproducible from version control. The SDK, the live app, the SDK-03/APP/LIQ-01/LEND-01 reports and the public evidence are all untracked. The canonical public manifest sits in gitignored `cache/`, and `origin/main` is at the RC2 consolidation `98ab197`. |
| **P0** | [A01-M2](#a01-m2) | Medium | New | The README, STATUS and KNOWN_LIMITATIONS describe RC2 at `6f29761` with RC1-only replays. They do not mention the Sepolia deployment of `161f8b4`, which adds GAS-01, `ImpactShardHook` and `ClaimGateway`. `data/live02/README.md` states that nothing records a public transaction, yet 57 public receipts exist. |
| **P1** | [A01-H1](#a01-h1) | High (availability) | New, PoC verified | Any curator holding nine or more permissionlessly created shards can halt **every routed sell of every hook**: join them to `FairRouter`, then pause them. The dormancy that should clear them is rolled back by the failing swap. Cleanup takes nine permissionless `evict` calls, and the attacker can re-arm cheaply. |
| P1 | [A01-L3](#a01-l3) | Low | Known (wording) | "The factory admin cannot move tokens" understates the trust: a registered hook can fill quotes for dust. |
| P1 | [A01-L4](#a01-l4) | Low | Known (surface) | The PR-1 fixed-3,000-USD disclosure text does not appear on the live page or in the README. |
| P1 | [A01-L5](#a01-l5) | Low | New | A curator can block hook recycles by revoking acceptance, forcing in-kind recovery. This contradicts "cannot block settlement" in the handoff. |
| P1/P2 | [A01-L1](#a01-l1) | Low | Known, new consequence | The SDK and app assume one shard, but anyone can add a shard to the router. Correct multi-shard trades then show "Requires review". |
| P2 | [A01-L2](#a01-l2) | Low | New | Hook B's size-dependent edge applies per swap and per named leg, so splitting avoids it. The impact is at most 190 pips (0.019%) with deployed parameters. |
| P2 | A01-I1 … I6 | Info | — | Unchecked cast (unreachable), per-tab duplicate guard, gas evidence classes, pre-existing worktrees, `--sizes` exit code, recycle economics. |

Things I checked and **did not** find: no loss-of-funds path for LPs or traders under the deployed hooks; no
cross-hook commitment collision; no reentrancy path into shard state; no approval broader than the exact amount in
the SDK or app; no committed credentials or keyed RPC URLs. Both public reverts were trader slippage guards firing as
designed (§8.3).

---

## 1. Repository provenance

### 1.1 Checkout state at review start

| Item | Observation |
| --- | --- |
| `pwd` | `/Users/mahesh/Desktop/Uniswap Hookathon/Piggybank` |
| Branch / HEAD | `feat/live02-deployment-readiness`, `161f8b4 docs(live02): Glamsterdam recovery assessment (LIVE-02R)` |
| Relation to other branches | Contains `integrate/gas01-rulex` and `main` (`0239f5d`). `origin/main` is `98ab197`. HEAD is on no remote branch. |
| Tracked modifications (pre-existing, preserved) | `docs/live02/manifest.schema.v3.json` (`gasUsed.minimum` 21000 → 1), `frontend/rc1-dashboard/{README.md, check.mjs, lib/render.js}` |
| Untracked (pre-existing, preserved) | `.codex/`, `AGENTS.md`, `data/{app01,app02,app03,lend01,liq01,sdk03}/`, `data/live02/public/`, `docs/{app,lend01,liq01,sdk}/`, `frontend/rc1-dashboard/live/`, `sdk/` |
| Worktrees | Two pre-existing sibling worktrees are registered: `../Piggybank-gas01` (`perf/rulex-gas`) and `../Piggybank-gas01-base` (detached `5cadd8a`). The GAS-01 report says they predate the single-repository policy. Not touched. ([A01-I4](#a01-i)) |
| This review added | `docs/audit/` (this report and the PoC) and `data/audit01/` (logs). Ignored build output went to `out/`, `cache/`, `cache/audit01-*`, `sdk/dist`, `frontend/rc1-dashboard/live/dist`. The tracked diff is unchanged ([before](../../data/audit01/worktree_status_before.txt) / [after](../../data/audit01/worktree_status_after_tests.txt)). |

### 1.2 Toolchain and dependencies

| Item | Value |
| --- | --- |
| Foundry | forge 1.7.1 (`4072e48`) |
| Compiler | solc 0.8.26, `evm_version = cancun`, `via_ir = true`, `optimizer_runs = 44,444,444`, `bytecode_hash = "none"`. `src/rc/RuleXShard.sol` is compiled at 200 runs (`compilation_restrictions`). |
| Submodules | `lib/v4-periphery` `c6e4754d` (v4-core `59d3ecf`), `lib/forge-std` v1.9.7 `77041d2` |
| Node / npm | v22.21.0 / 11.17.0 |
| SDK | `@porkfolio/sdk` 0.3.0-rc2, viem 2.57.13, TypeScript 5.9.3 (dependencies already installed; nothing installed by this review) |
| Live app | `porkfolio-live-dashboard`, viem 2.57.13, vite 7.3.6 |

### 1.3 What is deployed, what is local, what is historical

| Class | Contents | Reviewed as |
| --- | --- | --- |
| **Deployed on Ethereum Sepolia (LIVE-02)** | `RuleXShard` implementation + one clone, `LendingSleeve` implementation (no instance), `ShardFactory`, `FairRouter` (depth 12, minWeight 1,000 pUSD), `PriceRiskAdapter` (2 sources, `minSources` 2, no sequencer feed), `ClaimGateway`, `FairShardHook` (hook A, edge 0), `ImpactShardHook` (hook B, edge [10, 40, 1e10, 200]), `PorkfolioDemoToken` ×2 (pUSD 6 dec, pETH 18 dec) | Primary target |
| Local candidate code that is not deployed | `src/rc/CapitalRouter.sol`, `src/rc/RoutedShardHook.sol` (RC1 reference router/hook) | Context only |
| Historical / research | `src/SharedCommitmentVault.sol`, `src/BondEscrow.sol`, `src/hooks/*`, `src/governance/*`, `src/pricing/*`, `src/risk/*`, `test/p3bv1`, `test/p3bv11`, `test/model` | Not audited; no finding below is attributed to them |

Local production artifacts match the deployed runtime sizes exactly (shard 21,366, sleeve 15,553, factory 5,470,
router 8,192, adapter 5,581, gateway 2,942, hook A 10,165, hook B 10,820, token 3,673 bytes). `npm --prefix sdk run
abi:check` (masked runtime templates and source hashes) passed. A fresh read-only check at **block 12,264,778**
(hash `0x7e6c79b3…f20a`) matched all 11 manifest code hashes ([log](../../data/audit01/sepolia_readonly_snapshot.log)):

| Live read at block 12,264,778 | Value |
| --- | --- |
| `factory.shardCount` / `hookCount` / `router.members` | 1 / 2 / 1 |
| Factory admin = shard curator | `0xA5B7…4Cf3`, no code. The deployer's EIP-7702 delegation, picked up during `registerHook(A)`, was revoked by two later transactions; the trader's was revoked before deployment. |
| Shard physical claims (pUSD, pETH raw) | 126,450,089,411 / 2,272,942,921,196,593,689 |
| `fundable` = `routerWeight` | 113,805,080,469 |
| Open commitments / LPs | 0 / 3 |
| Adapter reading | 2 live sources, 2,205 pips, `validUntil` 1,796,327,352 |

---

## 2. Scope and method

I read every line of the nine requested contracts (plus `ReferenceBracket`, `IRcShard`, `PorkfolioDemoToken`), the
SDK-03 sources used by the app (`live02*.ts`), and the APP-01 to APP-03 live app (`frontend/rc1-dashboard/live/*.js`).
I formed findings before reading the validation reports, then compared them (§8). One finding was checked with a PoC on
the project's own real-PoolManager harness. The public deployment was examined read-only: code hashes, state, and an
`eth_call` replay of one failed transaction at its parent block. Nothing was signed or broadcast.

---

## 3. Test verification

All commands ran from the repository root unless noted. Each log records its exit code.

| Command | Result | Log |
| --- | --- | --- |
| `forge fmt --check` | exit 0 | [fmt](../../data/audit01/forge_fmt_check.log) |
| `forge build --sizes` | **exit 1**: four *test/research* harnesses exceed EIP-170 (`Deployer` 35,885, `P3B0cEpochLedger` 30,300, `RuleXShard11` 27,689, `VaultGetterHarness` 24,647). All production contracts are under the limit ([A01-I5](#a01-i)). | [sizes](../../data/audit01/forge_build.log) |
| `forge build` | exit 0 (existing lint notes) | [build](../../data/audit01/forge_build_plain.log) |
| `forge test -vvv` | **1,121 passed, 0 failed, 131 skipped**, 145 suites, 73.0 s | [suite](../../data/audit01/forge_test_default.log) |
| `forge test -vvv --match-contract 'RcInvariantTest\|Rc2InvariantTest'` | 6 passed; each invariant 64 runs × 4,096 calls, 0 reverts | [default](../../data/audit01/forge_invariants_default.log) |
| `FOUNDRY_PROFILE=ci forge test -vvv --match-contract 'RcInvariantTest\|Rc2InvariantTest'` | 6 passed; each 128 runs × 16,384 calls, 0 reverts | [ci](../../data/audit01/forge_invariants_ci.log) |
| `ETHEREUM_SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com forge test -vvv --match-contract 'Live01DemoEthereumSepolia(ForkTest\|ReversedForkTest)\|Live01EthereumSepoliaForkTest'` | 8 passed, 0 failed, 0 skipped (pin 12,255,388; served largely from Foundry's local RPC cache) | [sepolia fork](../../data/audit01/forge_fork_sepolia.log) |
| `UNICHAIN_RPC_URL=https://mainnet.unichain.org forge test -vvv --match-contract 'Rc2UnichainForkTest\|RcUnichainForkTest\|RcUnichainVaultForkTest'` | 9 passed, 0 failed, 5 skipped (opt-in gas cells) | [unichain fork](../../data/audit01/forge_fork_unichain.log) |
| `FOUNDRY_TEST=docs/audit/poc FOUNDRY_OUT=cache/audit01-out FOUNDRY_CACHE_PATH=cache/audit01-cache forge test --match-path 'docs/audit/poc/*' -vv` | **3 passed** (A01-H1 PoC) | [PoC](../../data/audit01/poc_router_park_dos.log) |
| `npm --prefix sdk run typecheck` / `build` / `test` / `abi:check` | exit 0 / exit 0 / **12 passed, 0 failed** / exit 0 | [typecheck](../../data/audit01/sdk_typecheck.log) · [build](../../data/audit01/sdk_build.log) · [test](../../data/audit01/sdk_test.log) · [abi](../../data/audit01/sdk_abi_check.log) |
| `npm test` / `npm run build` / `npm run abi:check` in `frontend/rc1-dashboard/live` | **19 passed** / built / exit 0 | [test](../../data/audit01/frontend_live_test.log) · [build](../../data/audit01/frontend_live_build.log) · [abi](../../data/audit01/frontend_abi_check.log) |
| `node check.mjs` in `frontend/rc1-dashboard` (RC1 replay) | 100/100 checks | [replay](../../data/audit01/frontend_replay_check.log) |
| `npm test` in `frontend/website` | 4 passed | [website](../../data/audit01/frontend_website_test.log) |

**What the 131 skips are.** 35 are fork tests that skip without their RPC variable. The two fork runs above executed
22 of them: all 8 Ethereum Sepolia tests (the LIVE-02 network) and the 14 pinned Unichain RC tests, 5 of which are
opt-in gas cells. Not run: the Unichain Sepolia suites (`Live01UnichainSepoliaForkTest`,
`Live01DemoUnichainSepoliaForkTest`, 5 tests) and the older `test/fork` Unichain mainnet suites
(`UnichainIntegratedSwapForkTest`, `UnichainOraclesForkTest`, 8 tests). The remaining 96 are opt-in gas benchmarks
(`GAS01_BENCH`, `--isolate` cells), research replays and large differential scales: `Gas01Lifecycle` 13,
`Gas01Profile` 12, `P3BV1GasBench` 15, `P3bv11W1Recheck` 7, `P3BV11GasBench` 6 and others. None of the 96 is a skipped
correctness check of deployed code that lacks a passing counterpart.

**Not run.** The deep invariant profile (1,000 × 256), mutation campaigns, `script/rc2/release_gates.sh`, and
`npm --prefix sdk run test:anvil`. The last is known-blocked by its missing legacy fixture (SDK-03 report). The frontend
has no typecheck script (plain JS). No browser session was run in this review.

---

## 4. Findings

<a id="a01-h1"></a>
### A01-H1 — Nine paused Sybil shards halt every routed sell (router park-limit liveness failure)

| | |
| --- | --- |
| Severity | **High** (availability of the core sell path; no direct loss of funds) |
| Status | **New**. Verified by PoC. |
| Priority | **P1** before wider public interaction; must be fixed before any value-bearing deployment |
| Affected | `src/rc2/FairRouter.sol` `next()` L247–276 (park limit at L268), `close()` L282–309; `src/rc2/FairShardHook.sol` `_routedSell` L218–249 (revert at L238); `src/rc2/ImpactShardHook.sol` `_routedSell` L283–318 (revert at L307); `src/rc/RuleXShard.sol` `setPaused` L124, `setAcceptance` L129, `routerWeight` L333; `src/rc/ShardFactory.sol` `createShard` L96 |
| Deployment | LIVE-02 (`161f8b4`), both hooks |
| Confidence | High |

**Evidence.**

```solidity
// FairRouter.next(): a member below minWeight is parked (hidden) without a charge
if (w < minWeight) {
    ...
    uint256 parks = _tload(T_PARKS) + 1;
    _tstore(T_PARKS, parks);
    if (parks > MAX_PARKS) return address(0);   // MAX_PARKS = 8
    continue;
}
// FairShardHook._routedSell()
router.close();                                   // makes parked members dormant ...
if (rem != 0) revert Fragmented(q - rem, q);      // ... and this revert undoes it
```

Preconditions, all permissionless: `ShardFactory.createShard` (anyone becomes curator), `FairRouter.join` (anyone, for
a factory shard with `routerWeight() ≥ minWeight`), and `RuleXShard.setPaused` / `setAcceptance` (the curator, instant,
sets `routerWeight()` to 0).

**Expected.** A shard that becomes ineligible should be removed from selection, and honest capacity should keep serving
sells. The RC2 router documentation's T1 threat model explicitly includes Sybil shards, joins and evictions.

**Observed.** A newly joined member enters at pass V. After the honest shard serves one quote, its pass exceeds V, so the
Sybils hold the minimum pass and are visited first. With nine of them paused, `next()` parks nine members and returns
`address(0)`. The hook then reverts `Fragmented(0, q)`. The revert also rolls back `close()`, so none of the nine becomes
dormant and the next sell meets the same nine. The PoC
([`AUDIT01_RouterParkDoS.t.sol`](poc/AUDIT01_RouterParkDoS.t.sol), [log](../../data/audit01/poc_router_park_dos.log))
shows:

- `test_ninePausedShardsBlockEveryRoutedSell`: three consecutive sells revert `Fragmented`. The hook nonce is
  unchanged, all nine Sybils remain active, and the honest shard still has more than 3,000 USDC fundable.
- `test_eightPausedShardsAreParkedAndSellSucceeds`: eight is harmless. The sell succeeds and the eight become dormant.
- `test_evictionRestoresServiceUntilTheAttackerRejoins`: nine `evict` calls (anyone) restore service. The attacker
  re-arms with `setPaused(false)`, `join` and `setPaused(true)` per shard, and the block returns.

**Impact.** All new routed sells through hook A and hook B stop until someone evicts every paused Sybil. Recycles,
`recover`, `lapse`, exits and claims are unaffected. LP capital is not at risk. The attacker needs 9 × 1,112 USDC
deposited (the smallest deposit whose 90% capacity reaches `minWeight` = 1,000 USDC) and keeps that capital. On LIVE-02
the pUSD supply is held by the deployer, and a judge receives 2,000 pUSD and 1 pETH (`TRANSACTION_PLAN.md` §6), so a
single judge cannot mount it unaided. In any deployment with a liquid funded asset it is cheap and repeatable.

**Remediation (pick one, then re-run the RC2 fairness/invariant gates).**

1. Do not count a parked member toward a route failure. Return `address(0)` only for `n >= MAX_TOUCH`, and let parks
   consume touch budget. Note that this alone still lets 24 Sybils block.
2. Persist dormancy independently of the swap outcome. The hook could close the route and return a non-reverting
   "unfilled" result. Alternatively, `join` could require a minimum time in the active state before a shard becomes
   selectable, and `setPaused` / `setAcceptance` could only take effect for routing after a delay.
3. Make eligibility sticky: refuse `setPaused` and acceptance changes while the shard is an active router member, or
   require `evict` before pausing.
4. Short of a code change, run a keeper that evicts below-minimum members, and disclose the residual.

**Existing coverage.** `test_staleCapacityPausedParkedGrowthChargedFresh` covers a single paused member. No test covers
more than `MAX_PARKS` below-minimum members at the minimum pass. The RC2 `invariant_passSpreadBound` concerns fairness,
not liveness.

---

<a id="a01-m1"></a>
### A01-M1 — The submitted release is not reproducible from version control

| | |
| --- | --- |
| Severity | Medium (submission integrity and reproducibility) |
| Status | New |
| Priority | **P0** |
| Affected | Repository state, `.gitignore` (`cache/`), `sdk/`, `frontend/rc1-dashboard/live/`, `docs/{sdk,app,liq01,lend01}/`, `data/{sdk03,app01,app02,app03,liq01,lend01}/`, `data/live02/public/` |
| Confidence | High |

**Observed.** `git ls-files` returns **0** tracked files under `sdk`, `docs/sdk`, `docs/app`, `docs/liq01`,
`docs/lend01`, `data/live02/public` and `frontend/rc1-dashboard/live`. The live app imports the SDK by relative path
(`frontend/rc1-dashboard/live/deployments.js` → `../../../sdk/src/live02.ts`), so a clone cannot build it. The
receipt-backed public manifest and acceptance records that LIQ-01, LEND-01 and SDK-03 cite are in
`cache/live01/live02-public/`, which `.gitignore` excludes (`cache/`). `origin/main` is at `98ab197` (RC2
consolidation): it predates GAS-01, `ImpactShardHook`, `ClaimGateway`, LIVE-02 and everything after.

**Expected.** A judge should be able to clone the submitted revision, build the deployed contracts, run the SDK and app,
and see the public evidence.

**Impact.** Judges cannot reproduce or verify the public deployment, the SDK or the app from the repository. Local loss
of the untracked files would lose the only copy of the APP/SDK work and public receipts.

**Remediation (owner action; this review did not commit or push).** Commit the SDK, the live app, the reports and the
non-secret public evidence in reviewable commits on a feature branch. Copy the sanitized public manifest and
acceptance JSON out of `cache/` into `data/live02/public/`, checking the operator ledger for anything that should not
be published. Then decide what to push and merge. Pin the submission to a tag or commit.

**Coverage.** Not testable. Verified by `git ls-files` and `git log origin/main`.

---

<a id="a01-m2"></a>
### A01-M2 — Top-level documentation misdescribes what is deployed

| | |
| --- | --- |
| Severity | Medium (accuracy of submission claims) |
| Status | New |
| Priority | **P0** for README/STATUS/KNOWN_LIMITATIONS/`data/live02/README.md`; P2 for NatSpec |
| Affected | `README.md` L5, L10; `docs/STATUS.md` L7–12; `docs/KNOWN_LIMITATIONS.md` (last bullet); `data/live02/README.md` L3; NatSpec "not deployed" in `src/rc/RuleXShard.sol` L18, `src/rc/RuleXLedger.sol` L7, `src/rc/ShardFactory.sol` L25, `src/rc/LendingSleeve.sol` (contract notice), `src/rc2/FairRouter.sol` L21, `src/rc2/FairShardHook.sol` L24, `src/rc2/ImpactShardHook.sol` (contract notice) |
| Confidence | High |

**Observed.**

- README: "Current release candidate: RC2. The final source was validated at `6f29761`…" and "Dashboard and website
  replay recorded RC1 examples". The deployed `sourceCommit` is `161f8b4`, which adds GAS-01 (packed ledger),
  `ImpactShardHook`, `ClaimGateway` and the demo token. The README does not mention the Sepolia deployment, the SDK or
  the live trading app.
- STATUS: "GAS-01 … not yet merged into `main`" (true, but the deployment runs it); "The frontend uses … RC1 data";
  "SDK-02 … lives in the local archive".
- `data/live02/README.md`: "Nothing here records a public-network transaction". The untracked `data/live02/public/`
  and the cached manifest hold 57 public receipts.
- Seven deployed contracts' NatSpec says "not deployed".

**Impact.** Judges may evaluate the wrong release. RC2's PARTIAL verdict (W1 over budget) is the headline, even though
the deployed code includes the GAS-01 change that addresses it. Alternatively, judges may not discover the deployment at
all.

**Remediation.** Rewrite the README and STATUS around LIVE-02, covering:

- addresses and the manifest;
- what was executed publicly and what is pending (withdrawals after maturity);
- test tokens without value;
- RC2 → GAS-01 → LIVE-02 lineage;
- where the evidence lives;
- known limitations, including PR-1 and A01-H1.

Update `data/live02/README.md`. For the NatSpec, a comment-only change keeps bytecode identical under
`bytecode_hash = "none"`. However, `gen-live02.mjs` pins source hashes, so the SDK's `abi:check` would need its pins
regenerated. Do this after the submission and verify it as the project's comment-only rule requires.

---

<a id="a01-l1"></a>
### A01-L1 — SDK and app assume one shard; anyone can add more to the router

| | |
| --- | --- |
| Severity | Low |
| Status | Known in part (SDK-03: "multi-shard discovery is outside this SDK surface"). New consequence: the precondition is permissionless to break. |
| Priority | P1 disclosure, P2 fix |
| Affected | `sdk/src/live02-trades.ts` L218 (`event.legs !== 1n` → `false`), L58–62 and L88 (capacity pre-checks against the manifest shard only); `sdk/src/live02-transactions.ts` L35 (recycle names only the manifest shard); `frontend/rc1-dashboard/live/view.js` `execution()` |
| Confidence | High (from code; not executed with a second shard) |

**Observed.** Anyone can create a shard, deposit at least 1,112 pUSD and `join` the router. Selection then alternates by
pass, so some quotes are funded wholly or partly by the third-party shard. The SDK's `verifyLive02Trade` returns
`false` for any receipt with more than one leg, or without a `Funded` event from the manifest shard. The app then shows
"Requires review" for a correct trade. Quote pre-checks compare only against the manifest shard's `fundable`. A recycle
of a multi-leg quote can only buy back the manifest shard's leg.

**Impact.** Liveness and UX only. Trader prices are unchanged because they come from the oracle. LIVE-02 has one shard
today (`shardCount = 1`, `members = 1`).

**Remediation.** Discover legs from the router's `Leg` events or from each factory shard's `commitmentOf`. Accept
multi-leg receipts by reconciling each leg's `Funded` event. Until then, disclose that only single-shard routing is
verified.

---

<a id="a01-l2"></a>
### A01-L2 — Hook B's size-dependent edge can be avoided by splitting

| | |
| --- | --- |
| Severity | Low (economic design; small with deployed parameters) |
| Status | New. L-7 in `SECURITY_HANDOFF.md` covers calibration, not splitting. |
| Priority | P2 |
| Affected | `src/rc2/ImpactShardHook.sol` `edgeOf` L226–229, `sellQuote` L236–240, `_recycle` L338–369 (`qRef` L351, factor L354) |
| Confidence | High (arithmetic from code) |

**Observed.** `e(q) = baseEdgePips + ceil(impactPips·q/impactSize)` is evaluated per swap (sell) and per set of named
legs (recycle). It keeps no cumulative state per block, transaction or trader. With LIVE-02 parameters (10, 40,
1e10, 200), one 47,500-pUSD sell carries e = 200 pips, while ten 4,750-pUSD sells, possible in one transaction, carry
e = 29 pips each. Similarly, the 47,500-pUSD `SizeLimit` caps a single quote, not total flow. A recycler of a multi-leg
quote can name legs separately to lower `qRef`, and leaver `release` also lowers a leg's `q`.

**Impact.** The edge is in pips (1e-6), so the maximum avoidable edge is 190 pips (0.019%), about 9 pUSD on 47,500 pUSD.
The structural point matters more than the amount: the "spread that grows with size" is a per-swap fee schedule, not
an impact model or a risk limit.

**Remediation.** Describe it as a per-swap schedule. If impact pricing is intended, accumulate size per block (for
example, transient or per-block storage) or per open exposure.

---

<a id="a01-l3"></a>
### A01-L3 — "The factory admin cannot move tokens" understates registered-hook trust

| | |
| --- | --- |
| Severity | Low (documentation of a known trust assumption) |
| Status | Known (`SECURITY_HANDOFF.md` §2 paragraph after the table; L-4) |
| Priority | P1 wording; P2 governance |
| Affected | `src/rc/ShardFactory.sol` L32 ("It cannot move tokens or change any account."); `docs/live01/SECURITY_HANDOFF.md` L27; `src/rc/RuleXShard.sol` `fillReserved` L229–239, `recycle` L243–248 |
| Confidence | High |

**Observed.** `fillReserved(k, a)` pays the reserved `q` USDC for any counter amount `a` the hook minted, including
1 raw unit. `recycle(k, back)` likewise accepts any `back`. `_reconcile` only checks that physical claims cover accounting.
Routing requires `acceptAll`, which accepts every hook the admin registers in the future. Registration is permanent.
A newly registered hook could therefore take up to 90% of the unlocked free USDC of every routed shard for dust.

**Remediation.** Change "cannot move tokens" to "cannot move tokens directly; any hook it registers is trusted with the
funding capacity of every `acceptAll` shard". For production, use a timelock and guardian, and add a registration delay
that shards can react to.

---

<a id="a01-l4"></a>
### A01-L4 — PR-1 disclosure is not shown where users see the app

| | |
| --- | --- |
| Severity | Low |
| Status | Known limitation (PR-1). New observation: the prescribed disclosure text is not surfaced in the app or README. |
| Priority | P1 |
| Affected | `frontend/rc1-dashboard/live/view.js` L107; `README.md`; `docs/live02/PRODUCTION_READINESS.md` L39 ("Disclosure text (for the demo page, README or judge notes)") |

The live page says "The demo tokens have no redemption value". It does not say that minimum deposit, displacement and
lock-up checks value pETH at a fixed 3,000 USD. That text is only in the judge notes (`TRANSACTION_PLAN.md` §6) and
`KNOWN_LIMITATIONS.md`. **Remediation:** show the PR-1 disclosure on the live page near the LP/withdrawal views, and in
the README.

---

<a id="a01-l5"></a>
### A01-L5 — A curator can block hook recycles by revoking acceptance

| | |
| --- | --- |
| Severity | Low |
| Status | New (contradicts `SECURITY_HANDOFF.md` L28: the curator "cannot … block … settlement") |
| Priority | P1 doc / P2 code |
| Affected | `src/rc/RuleXShard.sol` `recycle` L243–244 (`_accept()`), `setAcceptance` L129 |
| Confidence | High (from code) |

`recycle` calls `_accept()`, which `setAcceptance(false, 0)` makes revert `HookNotAccepted`. `setPaused` does not
block recycles, which is correct. Open quotes of that shard can then settle only by `recover` after the 600-s TTL: in
kind, at the counter asset, not at the hook's recycle price. On LIVE-02 the curator is the deployer.
**Remediation:** let `recycle` bypass acceptance for commitments already filled under that hook. A hook could only
reach `recycle` for a key it created while it was accepted. Alternatively, document the behaviour.

---

<a id="a01-i"></a>
### Informational

| ID | Observation | Recommendation |
| --- | --- | --- |
| A01-I1 | `FairShardHook.beforeSwap` L171 casts `int128(int256(aIn))` and `int128(int256(q))` without bounds. Not exploitable: for any `aIn ≥ 2^127`, `q` is far above any fundable amount (`Fragmented`), and a truncated delta leaves the hook unsettled (`CurrencyNotSettled`). `ImpactShardHook` bounds its casts explicitly. | Add the same `MAX_Q` bound when the hook is next changed. |
| A01-I2 | App duplicate-submission protection is per tab (`sessionStorage`, `wallet.js` L27, L223, L239). Permit2 expiry is user-chosen with no default or upper bound (`wallet.js` L286–289; the SDK only requires it to be in the future and `< 2^48`). The approval amount is exact. | Default and cap Permit2 expiry (e.g., one day). Optionally use `localStorage` plus nonce reconciliation across tabs. |
| A01-I3 | Gas evidence classes. Public Sepolia receipts: first hook A sale **1,485,200** gas, later sales ~791,000, recycles ~445,000, LP1 deposit 1,373,135. GAS-01's W1 727,766 is a Cancun-rule Unichain-fork figure. `GLAMSTERDAM_RECOVERY.md` separates them correctly; the README and STATUS cite only GAS-01. | In the submission, quote GAS-01 as a historical benchmark and public receipts as current chain gas. |
| A01-I4 | Two sibling worktrees (`Piggybank-gas01`, `Piggybank-gas01-base`) are still registered, contrary to the current workspace policy (they predate it). | Owner decision whether to remove them. Not touched here. |
| A01-I5 | `forge build --sizes` exits 1 because of test/research harnesses only. | Any gate using `--sizes` must filter to `src/`. |
| A01-I6 | Economics, not a defect. Sells pay the pool's lowest band price `M/((1+u)(1+e))`, and recycles pay its highest `M(1+u)(1+e)`. Under the adapter's own assumption that the market lies in `[M/(1+u), M(1+u)]`, neither is arbitrage-profitable, so flow is need-driven, or informed when the band is wrong. Recycling relies on willing buyers; otherwise quotes settle in kind after 600 s. The public run ended with LPs holding +2.27 pETH from two in-kind recoveries, and the recycles were operator-driven at a small loss to the trader. | State this when presenting LP outcomes. Do not present recycling as an arbitrage-driven income mechanism. |

---

## 5. Theoretical concerns (not verified)

| ID | Concern | Why unverified / bound |
| --- | --- | --- |
| T-1 | Large configurations (32 LPs × 8 legs) under Glamsterdam gas rules on Sepolia | No local toolchain implements EIP-8037/8038; known as R-G1/R-G2 in `GLAMSTERDAM_RECOVERY.md`. Public sales so far stay below 1.5M gas. |
| T-2 | Bracket validity depends on push-feed deviation guarantees (1.01% / 0.11% configured). Testnet feeds may not honour mainnet push rules. | Testnet-only; affects price quality, not accounting. |
| T-3 | `FairRouter` pass overflow (`MAX_PASS = 2^48`) | Needs about 2.8e8 full-capacity legs per shard; infeasible. |
| T-4 | Router position exhaustion (4,096) | Each position needs at least 1,112 USDC of real capacity, about 4.6M total, and those shards fund honestly while eligible. |
| T-5 | Parts-slot exhaustion (4,095) falls back to key-addressed storage | Exercised by `Gas01DifferentialSidExhaustedTest`. |
| T-6 | The public withdrawal path (after 86,400 s maturity) has not run on Sepolia | Known (LIQ-01); maturity falls on 2026-12-04 05:12–06:41 UTC. |

## 6. Properties reviewed with no finding

**Shared liquidity accounting.**

- **Physical backing.** Every shard mutation that moves claims ends in `_reconcile` (physical ≥ `backing + owedTotal`
  per asset). The invariants `invariant_backing` and `invariant_shardBackingAndAccountIdentity` held at 128×128.
- **Per-LP attribution.** Funding splits exactly by largest remainder (`_lr`) over each account's capacity, keyed by
  `keccak(hook, k)`. Parts are recorded per commitment, so two hooks cannot collide. E equals the sum of the account's
  parts.
- **Settlement.** Settlement splits the pool by recorded parts. A leaver's share goes to `owedOf`, keyed by address,
  so slot reuse cannot redirect it. An account with E > 0, locks or unexpired lots cannot `_vacate` or be displaced.
- **Exposure cap.** `E + x ≤ 0.9·(un + E)` is enforced per funder at funding.
- **Lifecycle transitions.** Reserved → filled → settled, reserved → lapsed, filled → recovered after the deadline, and
  leaver release are each checked against the state bits. Both a nonexistent key and a reused key revert `BadState`.
- **Implemented vs economic.** Accounting is exact in raw units. Valuation (`_V`) uses the fixed reference (PR-1,
  Known) and affects only admission and the lot floor, not payouts.

**LP lifecycle.**

- **Deposit activation.** A deposit activates after 12 s, with pending tranches capped by `pendCap` (2 deployed).
- **Lot floor.** The 86,400-s lot floor bounds instant `redeem` by headroom.
- **Queued exits.** `request` locks now; `complete` pays from maturity (3,600 s), callable by anyone, paid to the
  recorded LP.
- **Partial and full exits.** Both are proportional to unlocked balances. A full exit after tenure makes the account a
  leaver.
- **Lending positions.** An account holding sleeve shares cannot vacate or be displaced.

**Routing and execution.**

- **Strict hook data.** Hook data is exact: 32 bytes for mode 3, 96 for mode 10. The pool-currency checks handle both
  currency orders. The adapter orientation is independent of pool order.
- **Delta accounting.** Hooks return deltas that the PoolManager balances against minted and burned claims; a mismatch
  reverts the unlock.
- **Slippage and deadlines.** Hook A enforces both through the UniversalRouter (`amountOutMinimum`/`amountInMaximum`,
  deadline). Hook B additionally enforces `maxIn` and `deadline` in hook data. Both public reverts were these guards
  firing.
- **Bounded loops.** Every loop is bounded: 32 LPs per shard, 8 legs and 12 visits per quote, 16 shards per recycle,
  8 parks, 24 touches per route.
- **Oracle and administration.** The adapter is immutable, makes static calls only, and caps return-data copies. It
  fails closed on zero, negative, future or stale answers and on contradictory brackets. With `minSources = 2`, any
  stale feed halts priced actions; exits, `lapse`, `recover` and `release` do not read it. Hooks bind the adapter pair at
  construction. Clones are initialized only by the factory, implementations cannot be initialized, and immutables were
  verified on chain.
- **Lending (implementation only on LIVE-02).** Amounts are measured balance changes. Debit is pro rata to unlocked free
  USDC. Credit requires the claims to have arrived. Recall is pro rata to shares, and gains and losses fall on holders.
  A dust lender is recorded as a realized loss. Exposure caps are vault-wide. The sleeve uses a transient reentrancy
  lock. LEND-01's "no evidence of a positive incremental result" is consistent with the code. Lending capability is not
  lending profitability.

**SDK-03.**

- **Manifest and runtime pinning.** The manifest is pinned by canonical-JSON equality. The chain ID and receipt anchor
  are checked, along with exact runtime keccak, clone target, bindings, token identity and pool IDs recomputed from
  sorted keys.
- **Bigint arithmetic.** Bigints are used throughout. Slippage bounds round inward.
- **Approvals.** Approvals are exact. Permit2 approvals are refused at `uint160` max. Permit2 expiry is checked against
  the trade deadline.
- **Hook-specific quotes.** Hook B's recycle `qRef` uses the leg's current `q`, matching the contract.
- **Receipt reconciliation.** It checks the pool `Swap` sender, token transfers, the `Funded` event, commitment state
  and per-LP settlement deltas, with the ledger's tie rule.
- **Stale and unavailable state.** Block-hash rechecks reject a changed snapshot. Unavailable or uncertain oracle
  readings refuse quotes.

**APP-01 to APP-03.**

- **Wallet, network and accounts.** Wallets are discovered through EIP-6963. Chain switching is supported. Smart
  accounts and EIP-7702-delegated accounts are refused at preflight and at receipt.
- **Single-flight submission.** A journaled, single-flight state machine gates submission. The app re-preflights at
  submit, enforces a 120-s review window, and checks gas and fee caps against the review.
- **Receipt tracking.** Tracking handles replacement and cancellation, reorg invalidation, and a two-confirmation
  depth. Effects are verified through the SDK.
- **Data honesty.** The app reads public RPC without credentials. Historical replay data and live reads are separate
  pages. Fork results are labelled as local-fork evidence in APP-03.

## 7. Credential exposure

There are no keys, mnemonics or keyed RPC URLs in tracked or untracked project files. The only matches are the
well-known anvil development mnemonic and runtime-generated ephemeral keys in fork harnesses. `.codex/config.toml`
holds an MCP endpoint URL only. RPC URLs in evidence are public endpoints (PublicNode, the public Tenderly gateway,
Unichain).

## 8. Comparison with existing evidence

### 8.1 Confirmed claims

- The suite counts reproduced exactly: LIQ-01 and SDK-03 report 1,121/0/131, and the invariants 6 × 4,096 calls with
  0 reverts.
- The SDK-03 runtime and binding verification and the APP-01 metric values are consistent with my block-12,264,778 read:
  same backing, fundable, LP count and zero open commitments.
- LIQ-01's PARTIAL items (in-kind lot-floor counterexample, router sync after exits, oracle-outage matrix) match the
  code.
- `GLAMSTERDAM_RECOVERY.md` correctly separates Cancun-rule benchmarks from current Sepolia gas.

### 8.2 Contradictions and unsupported or stale claims

| Document | Claim | Evidence |
| --- | --- | --- |
| `README.md`, `docs/STATUS.md`, `docs/KNOWN_LIMITATIONS.md` | RC2 at `6f29761`; frontends are RC1 replays; SDK-02 archived | Deployed `161f8b4`; live app and SDK-03 exist (A01-M2) |
| `data/live02/README.md` L3 | "Nothing here records a public-network transaction" | 57 public receipts (A01-M2) |
| `docs/release/RC2_ROUTER.md` §4 | Under T1 (Sybil shards, joins, evictions), routing guarantees hold "for every sequence" | True for the fairness bound; liveness fails under the same capabilities (A01-H1) |
| `docs/live01/SECURITY_HANDOFF.md` §2 | Admin "cannot move tokens"; curator "cannot block settlement" | Registered hooks can fill for dust (A01-L3); curator can block recycles (A01-L5) |
| `docs/live02/GLAMSTERDAM_RECOVERY.md` header | "public deployment is paused after one failed transaction" | Historical status; the deployment was later completed. Mark it as superseded. |
| Deployed contracts' NatSpec | "not deployed" | Deployed on Sepolia (A01-M2) |

### 8.3 Public transaction evidence (LIVE-02)

The receipt-backed manifest records 57 transactions: 54 succeeded, 3 reverted. I checked the reverts:

| Transaction | Cause | How established |
| --- | --- | --- |
| `0x13f8db92…` pUSD creation | Out of gas (Glamsterdam code-deposit repricing) | Documented in `GLAMSTERDAM_RECOVERY.md`; gasUsed = limit |
| `0xa1c16da1…` first hook A sale | `V4TooLittleReceived(min 792,654,268, got 791,332,628)`: trader slippage guard | This review: `eth_call` replay at parent block 12,261,639 on two public RPCs |
| `0x4a7f3b34…` hook A recycle | `V4TooMuchRequested(max 772,969,323, needed 773,484,671)`: oracle moved between quote and inclusion | Recorded diagnosis in the gitignored cache |

All three are environmental or user-protection reverts, not protocol defects. Deposits, both hooks' sales,
recycles to original funders and in-kind recoveries are publicly evidenced. Public withdrawals are not yet evidenced.

### 8.4 Previously documented limitations (not re-reported as new)

- PR-1 fixed 3,000-USD valuation.
- T2 composition steering.
- The CE-4 miss.
- Dormant shards needing `poke`.
- Single-EOA admin and curator (L-4).
- Oracle outage halting priced actions.
- No independent audit or formal proof.
- The SDK-02 Anvil suite blocked.
- Lending not shown to be profitable.
- Glamsterdam residuals R-G1 to R-G5.

## 9. Submission readiness

| Topic | Assessment |
| --- | --- |
| Original technical contribution | Clear in the code: one Rule-X reserve shared by two independent v4 custom-curve hooks, exact per-funder attribution of every quote, settlement to original funders, and fair minimum-pass routing. Not clearly communicated in the README (A01-M2). |
| Public deployment functionality | Real and verifiable on Sepolia (§1.3, §8.3), but undocumented in tracked files (A01-M1/M2). Withdrawals pending. |
| Testnet vs real value | The app and token contract say "no value". PR-1 disclosure missing from the app and README (A01-L4). |
| Guaranteed vs conditional | LIQ-01 is careful. The router liveness gap (A01-H1) should be disclosed next to the fairness guarantee. |
| Lending capability vs profitability | Correctly distinguished in LEND-01 and the app ("Not enabled", zero income). |
| Historical vs current gas | Correct in `GLAMSTERDAM_RECOVERY.md`. The README/STATUS headline uses only historical figures (A01-I3). |
| Partner integrations | Uniswap v4 PoolManager, UniversalRouter v2.1.2 and Permit2 (canonical, verified by code hash); Chainlink plus a second provider on Sepolia; Euler (fork-only evidence on Unichain; not used on Sepolia). Claim no more than this. |
| Reproducibility for judges | **Blocked** until A01-M1 is resolved. |

## 10. Prioritized remediation

**P0 (submission blockers).**

1. A01-M1: commit the SDK, live app, reports and sanitized public evidence. Move the cited public manifest and
   acceptance out of `cache/`. Owner decides on push/merge and the submission tag.
2. A01-M2: rewrite the README, STATUS and KNOWN_LIMITATIONS around LIVE-02. Correct `data/live02/README.md`.

**P1 (before public interaction or judging).**

3. A01-H1: disclose it now and prepare the keeper `evict` procedure; fix in code (§4) before any value-bearing
   deployment.
4. A01-L4: show the PR-1 disclosure in the app and README.
5. A01-L3, A01-L5: correct the trust-model wording.
6. A01-L1: disclose single-shard verification in the app.

**P2 (post-Hookathon).** Router fix plus regression tests for more than `MAX_PARKS` below-minimum members (A01-H1);
multi-shard SDK (A01-L1); Hook B cumulative impact (A01-L2); recycle acceptance bypass (A01-L5); I1 cast bound;
I2 Permit2 expiry cap; NatSpec "not deployed" cleanup with SDK source-hash pins regenerated; PR-1 (V-b/V-c/V-d);
timelock and guardian for admin.

## 11. Residual risks and tests not run

- Not run:
  - the deep invariant profile, mutation campaigns and `release_gates.sh`;
  - the Unichain Sepolia and `test/fork` Unichain mainnet fork suites (13 tests; not the LIVE-02 network);
  - the SDK-02 Anvil suite (blocked);
  - a browser session;
  - any Glamsterdam-rule execution (no toolchain);
  - public withdrawals (not yet mature; out of scope).
- The Sepolia fork run was largely served from Foundry's local RPC cache of the pinned block.
- The PoC and all findings concern the reviewed commit. Contracts outside §1.3's deployed set were not audited.
- No formal verification. Coverage of shard edge cases relies on the existing differential and model tests, which I
  reran but did not extend (apart from the PoC).

## Next action requiring owner approval

- Decide how to resolve A01-M1: which files to commit, whether to push or merge, and which tag to submit.
- Approve the documentation corrections in A01-M2, A01-L3, A01-L4 and A01-L5.
- Decide between disclosing A01-H1 and running an eviction keeper during judging, or a router code change. A code
  change would require redeployment and re-running the gates.

STOPPED: no push, merge, PR, deployment, or publication performed.

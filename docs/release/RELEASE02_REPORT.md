# RELEASE-02: Final submission readiness

**Status: PASS for local submission readiness**, with the open items in §10. This release reconciles the ROUTER-01/02, SDK-04, APP-04/05, WEB-01, BACKTEST-01/02/03
and DEMO-01 work into version control, updates the public documentation, and verifies the evidence. It changes no
Solidity. It sends no blockchain transaction (only read-only RPC calls), and it pushes, merges and publishes nothing.
The submission commit is the commit that contains this report on `feat/live02-deployment-readiness`.

Owner decisions applied:

- judge allocation of 3,000 pUSD and 1 pETH;
- owner-controlled token distribution;
- no automated faucet;
- no public funding until each transfer is authorized.

## Summary

| Task | Result |
| --- | --- |
| 1. Reconcile router, SDK, frontend, demo, Vercel, documentation and backtest work | PASS: six grouped commits, then this report's commit (§8); only `AGENTS.md` left untracked by choice |
| 2. README and public documentation | PASS: deployment, integrations, research, remediation and limitations updated; no liquidity guarantee, realized mainnet return or active lending income is claimed |
| 3. Manifests and evidence checksums | PASS: 62/62, 39/39, 5/5, 137/138 (one explained, expected local-cache difference), manifest references 15/15, on-chain runtimes 17/17 |
| 4. npm advisories | PASS (triaged): 2 packages with high advisories, both outside the shipped runtime path; no upgrades |
| 5. Credentials, signed bytes, private RPC URLs | PASS: none found; home-directory paths redacted from nine files |
| 6. Reproducibility from tracked files | PASS after one fix. A clean full build could not pass `abi:check`, because it compared whole artifact files whose debug data shifts with every new source file. The check now compares the fingerprinted ABI and bytecode; the bytecode reproduces exactly |
| 7. Final tests, ABI checks, production builds | PASS (§7) |
| 8. Grouped local commits | PASS: 7 commits; no other agent was editing |
| 9. Submission commit and Vercel configuration | the commit containing this report (reported by the agent); Vercel in §9 |

## 1. Reconciliation

| Work | What is committed | Consistency checks |
| --- | --- | --- |
| ROUTER-01A/B | `src/rc2/LegacyScanRouter.sol` (the existing reviewed source; no edit in this release), `test/router01/`, reports in `docs/router01/`, evidence in `data/router01/{benchmarks,independent,release,test-results}` | Source SHA-256 `49887d61…e390` equals the ROUTER-02 manifest's `candidateSource`; the forced rebuild reproduces the pinned ABI and the creation and runtime bytecode of the router and both hooks (`abi:check`, after the §6 fix) |
| ROUTER-02B / acceptance | `data/router01/cutover/`, `data/router01/acceptance/`, manifests v1 and v2 | All 15 internal SHA-256 references in the two manifests match; acceptance `SHA256SUMS` 39/39; on-chain runtimes 17/17 |
| SDK-04 | `sdk/` (router02 module, LP and maturity modules, generated ABIs, deployment projection, tests), `docs/router01/SDK04_INTEGRATION.md`, `data/router01/sdk04/` | `abi:check` regenerates both projections and ABIs from the manifests and artifacts and finds no difference |
| APP-04/05, WEB-01, DEMO-01 frontend | `frontend/` (replacement default, LP lifecycle, Vercel files, judge onboarding), `docs/web01/`, `docs/router01/APP05_LP_LIFECYCLE.md`, `data/router01/app05/` | Dashboard tests cross-check the confirmed receipts against the evidence files and the allocation against the funding tool |
| DEMO-01 | `script/demo01/`, `docs/demo01/`, `data/demo01/` | Allocation marked approved; funding rehearsal 26/26 |
| BACKTEST-01/02/03 | `data/backtest0{1,2,3}/`, `docs/backtest0{1,2,3}/`, `script/backtest03/`, `test/backtest03/` | BACKTEST-03 output checksums 5/5; inputs read with `git show` from `ebb21d9` (see §6) |

Not committed: `AGENTS.md` (the owner's untracked agent instructions; not part of the release). The registered sibling
worktrees `Piggybank-gas01` and `Piggybank-gas01-base` predate the single-repository policy and were not touched. No
other agent was editing these files: the newest change by another tool was the BACKTEST-03 work at 18:53 PST, and no
build, test or agent process was running at intake (checked again before committing).

## 2. Documentation

- `README.md`: the replacement release as the default for new trades, with the legacy release kept for settlement;
  every public run with transaction counts; the A01-H1 remediation; integrations; research results; source provenance;
  the judge quickstart. It states that there is no liquidity guarantee, no realized mainnet return, and no lending
  income on the public deployment.
- `docs/STATUS.md`: ROUTER-02 release line and the ROUTER-01, SDK-04, APP-05, WEB-01, BACKTEST, DEMO-01 and RELEASE-02
  rows.
- `docs/KNOWN_LIMITATIONS.md`:
  - A01-H1 fixed for new trades, still present in the legacy router;
  - the 128-position qualification bound;
  - A01-L4 partly addressed;
  - LP slots (29 free);
  - judge tokens;
  - client scope;
  - the accepted npm advisories.
- `docs/web01/VERCEL.md`: judge quickstart links, preview checklist items, allocation and advisory triage; the
  obsolete FAQ blocker removed.
- `docs/DEVELOPMENT.md`: fork tests for the SDK, APP-05, the judge journey and the funding rehearsal; acceptance checksums.

## 3. Manifests and evidence checksums

| Check | Result |
| --- | --- |
| `data/live02/public/execution/SHA256SUMS` | 62/62 OK |
| `data/router01/acceptance/SHA256SUMS` | 39/39 OK |
| `data/backtest03/replay-output.sha256` | 5/5 OK |
| `data/liq01/live02-preserved.sha256` | 137/138 OK. One expected difference: the git-ignored local `cache/live01/live02-public/ledger.json` was later extended by the 7 ROUTER-02 acceptance transactions (trader nonces 29–35). The recorded hash still equals the committed copy `data/live02/public/execution/ledger.json` (`988cf885…`). |
| ROUTER-02 manifest v1 and v2: parent LIVE-02 manifest, release fingerprints, router source, cutover ledger, finalized verification, acceptance report and checksums, previous manifest | 15/15 references match |
| On-chain runtime code hashes of the 17 manifest contracts (shared, legacy, replacement) on PublicNode and Tenderly at block 12,267,396 | 17/17 match, including code size ([log](../../data/release02/onchain-verify.log); `script/release02/verify_onchain.py`) |
| SDK projections and generated ABIs against manifests and the forced rebuild | see §7 |

## 4. npm advisories

`npm audit` on 2026-12-04, lockfiles unchanged ([raw summary](../../data/release02/npm-audit.txt)):

| Package | Advisory | Installed | Where it applies here | Decision |
| --- | --- | --- | --- | --- |
| `vite` (dashboard, website; direct, dev dependency) | GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw, GHSA-587h-7wmj-h5pm (`launch-editor`, Windows), GHSA-9jrq-w75r-8gcw (custom middleware), GHSA-rq7h-c2jc-7f22 (`server.fs.allow`) | 7.3.6 | Development server only. The deployed output is static files, Vercel serves only `dist`, the dev scripts bind to `127.0.0.1`, and no custom middleware is registered. | Accept for submission. Patch to 7.3.8 afterwards with a lockfile review. |
| `ws` (through `viem` / `isows`) | GHSA-37g9-w4hg-h9qr (memory exhaustion from automatic pong replies) | 8.x < 8.23 | Node WebSocket client used only by viem's `webSocket` transport. The SDK, the app and the scripts use HTTP transport only; browsers use the native WebSocket. | Accept; not reachable. npm's suggested "fix" is a major downgrade of viem. A later viem minor (> 2.58.8) would carry the fixed `ws`. |
| `viem` (SDK, dashboard; direct) | flagged only through `ws` | 2.57.13 | as above | Accept |

## 5. Credential and signed-transaction scan

Scope: all 280 changed or new release files and all files already tracked.

| Search | Result |
| --- | --- |
| Private keys, mnemonics, secrets as 32-byte hex after key-like names | none |
| API keys and bearer tokens | none |
| RPC URLs | only credential-free public endpoints: `ethereum-sepolia-rpc.publicnode.com`, `sepolia.gateway.tenderly.co`, `sepolia.unichain.org`, `mainnet.unichain.org`, and Etherscan links |
| Raw signed transactions (RLP type-1/2/4 envelopes) and signed-transaction fields | none. `fund_judge.py` writes signed bytes only to the git-ignored `cache/demo01/judge-funding/` |
| `.env`, `*.key`, keystore files | only the two `.env.example` files, which hold no secrets |
| Local filesystem paths | Home-directory paths in eight `data/router01` logs (Foundry cache warnings and Python tracebacks) and one line of `docs/router01/ROOT_CAUSE.md` were replaced with `~`, `<repo>` or "the canonical checkout". None of those logs is covered by a recorded checksum. `/private/tmp` scratch paths without a user name remain in some logs and reports. |

## 6. Reproducibility from tracked files

- Every build and test input is tracked:
  - sources;
  - pinned submodules (forge-std `77041d2`, v4-periphery `c6e4754`);
  - `foundry.toml`, `foundry.lock`, `remappings.txt`;
  - npm lockfiles;
  - the RC1 recordings in `frontend/rc1-dashboard/data/`;
  - manifests, fingerprints and evidence.
- The git-ignored `data/*/broadcast/` directories are read by no build or test.
- **Finding and fix.** After `forge build --force`, `npm --prefix sdk run abi:check` failed with "Replacement router
  artifact changed". The same failure would hit anyone running the documented `forge build` then `abi:check` on a
  fresh clone.
  - `sdk/scripts/gen-router02.mjs` compared each frozen artifact's whole-file SHA-256.
  - Two test files (`test/router01/LegacyScanQualificationGas.t.sol`, `LegacyScanSepoliaCutover.t.sol`) were added
    after the freeze. They shift Solidity's global source indices and AST ids, which appear in the artifacts'
    `sourceMap` and as `immutableReferences` keys.
  - A forced rebuild and a separate fresh-directory build both reproduce the router's and hooks' bytecode objects, ABI,
    immutable byte ranges and source hashes exactly. Neither reproduces the whole-file hash.
  - The check now compares exactly those fingerprinted properties, as the LIVE-02 check already does.
  - The fixed check accepts the frozen artifact (a surviving copy in `cache/router01/release-regression-out`), the
    forced rebuild and the fresh-directory build. It rejects a one-byte runtime change and a removed ABI entry.
  - `fingerprints.json` is unchanged; the manifests bind it by hash.
  - [Log](../../data/release02/abi-check-fix.log)
- After committing, `git status` lists only `AGENTS.md` as untracked.
- The backtest replays read their historical inputs with `git show ebb21d9:data/rc1/historical/…`. That commit exists in
  this repository only on the local branch `research/rc1-historical`; no remote branch contains it. Publishing the
  submission without that branch (or the object) would make the replays unreproducible; their outputs stay
  checksummed.
- No separate checkout was created to test this, as the workspace policy requires. The check is the tracked-input
  inventory above plus the forced rebuild in this checkout.

## 7. Final validation

Full logs: [`data/release02/foundry.log`](../../data/release02/foundry.log) and
[`data/release02/validation.log`](../../data/release02/validation.log). Node 22.21.0, Foundry 1.7.1, Python 3.11.8.

| Command | Result |
| --- | --- |
| `forge fmt --check` | exit 0 |
| `forge build --force --offline` | exit 0 (lint notes only) |
| `forge test --offline` | 155 suites: 1,134 passed, 0 failed, 177 skipped (environment-gated fork, gas and research tests; same totals as the ROUTER-01B regression) |
| `npm --prefix sdk run abi:check` and `npm --prefix frontend/rc1-dashboard/live run abi:check` | pass against the forced rebuild (after the §6 fix) |
| `npm --prefix sdk test` / `typecheck` / `build` / `test:fork` | 25 pass / pass / pass / 5 pass |
| `npm --prefix frontend/rc1-dashboard/live test` / `build` | 35 pass / pass |
| `npm --prefix frontend/website run lint` / `test` / `build` | pass / 6 pass / pass |
| `node frontend/rc1-dashboard/check.mjs` | 100/100 |
| `python3 -I -m unittest discover -s test/backtest03` | 5 pass |
| `python3 -I test/live02/ledger_guard_test.py` | 0 failed |
| `script/live02/ledger.py validate` (LIVE-02 manifest, schema v3) | valid |
| DEMO-01 judge journey (`test:e2e:judge`) and APP-05 regression (`test:e2e:fork`), isolated fork, last run during DEMO-01 (before its final "estimated gas" wording change). RELEASE-02 changed no frontend code | 16 steps and 15 steps pass ([DEMO-01 validation](../demo01/VALIDATION_REPORT.md)) |
| Funding workflow rehearsal (`script/demo01/test-fund-judge.sh`) | 26/26 |

## 8. Commits

All on `feat/live02-deployment-readiness`, on top of `89a0ec0`, with no push:

| Commit | Contents |
| --- | --- |
| `67362c4` | feat(router): replacement `LegacyScanRouter` (existing frozen source), tests, ROUTER-01 reports and evidence |
| `f438967` | data(router02): Sepolia cutover, public acceptance, manifests v1 and v2 |
| `f264ee2` | feat(sdk): SDK-04, including the §6 artifact-check fix |
| `526ad15` | feat(demo): DEMO-01 sizing, funding workflow, docs and evidence |
| `d71e69f` | feat(app,site): APP-04/05, WEB-01 and the DEMO-01 frontend |
| `042d91d` | data(backtest): BACKTEST-01 to 03 |
| this commit | docs(release): README, status, limitations, development guide, this report and its evidence |

## 9. Vercel configuration (not deployed)

| | Website | Dashboard |
| --- | --- | --- |
| Root directory | `frontend/website` | `frontend/rc1-dashboard/live` |
| Framework / Node | Vite / 22 (`.node-version`) | Vite / 22 (`.node-version`) |
| Install | `npm ci` | `npm ci --prefix ../../../sdk && npm ci` (`vercel.json`) |
| Build / output | `npm run build` / `dist` | `npm run build` / `dist` (`/` RC1 replay, `/live/` Sepolia app) |
| Routing | one page, hash links, no rewrite | `cleanUrls: false`, `trailingSlash: true`, no SPA rewrite |
| Environment | `DASHBOARD_URL` = dashboard origin with a trailing slash. Required when `VERCEL=1`; rejected if it contains credentials. | none. The public RPC is in `deployments.js`; no `VITE_` variables, keys or private RPC |
| Do not set | `NODE_ENV=production`, COOP/COEP headers, a Node version other than 22.x | same |

Steps and the preview checklist: [Vercel readiness](../web01/VERCEL.md). Creating the projects, any preview and any
production promotion need the owner's authorization. MetaMask signing over HTTPS is validated only after that.

## 10. Remaining items for the owner

- Push or publish the submission branch, including `research/rc1-historical` if the backtest replays should be
  reproducible elsewhere.
- Authorize the Vercel projects and a preview; then check MetaMask over HTTPS.
- Authorize each judge funding transfer (preview hash, keystore signature).
- Public LP withdrawals become possible from 2026-12-04 05:12 UTC; none was sent in this release.
- After submission: patch `vite` to 7.3.8 and review a `viem` minor upgrade.

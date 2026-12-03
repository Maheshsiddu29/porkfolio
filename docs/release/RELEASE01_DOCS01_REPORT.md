# RELEASE-01 and DOCS-01 — version-controlled release and documentation accuracy

**Status: PARTIAL.** Everything needed to resolve AUDIT-01's two P0 blockers is prepared and verified in the working
tree. The blockers close only when the owner reviews and commits this work, and then decides what to push and which
revision to submit. Nothing was committed, staged, pushed or published.

| | |
| --- | --- |
| Branch / base | `feat/live02-deployment-readiness` at `161f8b405c8dcca6371c63f9ba8c96af8db7b338` (also the deployed `sourceCommit`) |
| Solidity changed | None. `git diff --stat 161f8b4 -- src lib foundry.toml foundry.lock remappings.txt .gitmodules` is empty ([log](../../data/release01/source-provenance.log)). |
| Logs | `data/release01/` |

## Findings

| Item | Status | Summary |
| --- | --- | --- |
| A01-M1 Repository reproducibility | **PARTIAL** (prepared; closes on owner commit) | The SDK, live app, reports and public evidence are ready to track. 311 files, 8.17 MB, no dependencies or build output. Builds and tests reproduce from clean lockfile installs. |
| A01-M2 Documentation accuracy | **PASS** (in the working tree) | README, STATUS, KNOWN_LIMITATIONS, DEVELOPMENT, ARCHITECTURE, frontend READMEs and LIVE-02 docs now describe the deployment, the provenance and every confirmed audit limitation. |
| Sanitized public manifest and transaction evidence | **PASS** | 62 structured JSON files copied byte-for-byte from the ignored cache to `data/live02/public/execution/`, with `SHA256SUMS`. Raw logs and previews were excluded. The manifest validates against schema v3. |
| Tracked dependencies and lockfiles | **PASS** | Three lockfiles (v3) carry integrity hashes for every package (16 / 77 / 149), all from `registry.npmjs.org`. `npm ci` and `npm ls --all` are clean. Submodules are pinned as before. |
| Build reproducibility | **PARTIAL** | Clean `npm ci` + build and `forge build --force` pass, and every relative import in the SDK and app resolves to a trackable file. Not verified in a fresh clone, because a separate checkout is outside the workspace policy. |
| SDK tests and ABI checks | **PASS** | typecheck, build, 12/12 tests, `abi:check`, and `abi:check -- --manifest` (regenerated from the tracked evidence; identical) |
| Frontend tests and ABI checks | **PASS** | Live app 19/19 tests, build, `abi:check`. RC1 replay 100/100. Website lint, 4/4 tests, build. |
| Evidence integrity | **PASS** | 62/62 copies match. The LIQ-01 preservation inventory is 138/138 OK (cache and schema unchanged since LIQ-01). |
| Secrets and unrelated files | **PASS** | No keys, mnemonics (other than anvil's public one), keyed RPC URLs or raw signed transactions. Left out: `.codex/` (now ignored), `AGENTS.md`, the unused `live/generate-abi.mjs`. |
| Router vulnerability (A01-H1) | Not remediated (out of scope) | Disclosed in README, STATUS and KNOWN_LIMITATIONS |

## What changed

**Evidence (RELEASE-01).**

- `data/live02/public/execution/` (new): the 62 top-level JSON records from `cache/live01/live02-public/`:
  - the receipt-backed manifest and the operator ledger;
  - dual-provider receipts;
  - settlement, round-trip and acceptance records;
  - revert diagnoses, pre-signing reviews and refusals;
  - `SHA256SUMS`.

  Raw forge logs, previews, prechecks, broadcast copies and `.out` files were not copied: they contain local paths and
  duplicate the JSON.
- Envelope check: every transaction envelope with signature fields is an already-mined transaction read back from RPC
  (trader nonces 13 and 21, consumed). Review "envelopes" are unsigned field sets, and refusals carry only hashes.
  Nothing replayable is published.
- `data/live02/public/README.md` (new): index, provenance and the mapping from the old cache path.
- `docs/live02/manifest.schema.v3.json` (pre-existing change, now required): `gasUsed.minimum` 21,000 → 1. Against
  the committed schema the manifest fails on the 19,816-gas EIP-7702 revocation ([log](../../data/release01/manifest-validation.log)).
- `sdk/scripts/gen-live02.mjs`, `sdk/scripts/verify-live02.mjs`: read the tracked evidence instead of the cache.
- `docs/liq01/VALIDATION_REPORT.md`: two broken links repointed to the tracked copies. Recorded commands and findings
  are unchanged.
- `.gitignore`: `.codex/`.

**Documentation (DOCS-01).**

- `README.md`: the deployment, addresses, what ran publicly and what is pending, testnet and PR-1 disclosure, deployed
  source versus submission revision with a check command, and the router flaw.
- `docs/STATUS.md`: lineage RC2 → GAS-01 → LIVE-01 → LIVE-02, post-deployment validations with their results
  (APP trades marked as local-fork), latest suite counts, and which gas figure applies where.
- `docs/KNOWN_LIMITATIONS.md`: every AUDIT-01 finding (H1, L1–L5, I1–I6), deployment-specific limits (PR-1, single
  EOA control, oracle, gas schedule, pending withdrawals, stale "not deployed" NatSpec), economic behaviour, and the
  earlier RC2 results.
- `data/live02/README.md`: removed the false "nothing here records a public-network transaction" and linked `public/`.
- `docs/live02/GLAMSTERDAM_RECOVERY.md`: a superseded-status note above the historical status.
- `docs/DEVELOPMENT.md`, `docs/ARCHITECTURE.md`, `frontend/README.md`, `frontend/rc1-dashboard/README.md`: SDK, live
  app and Sepolia fork commands, the `jsonschema` requirement, Hook B and the claim gateway, and live versus replay.

Reports, logs and evidence from LIQ-01, LEND-01, SDK-03, APP-01 to APP-03 and AUDIT-01 are released as they were, apart
from the two LIQ-01 links.

## Validation

| Command | Result | Log |
| --- | --- | --- |
| `npm --prefix sdk ci --ignore-scripts --no-audit --no-fund`; `npm --prefix sdk ls --all` | exit 0; exit 0 | [ci](../../data/release01/sdk-ci.log) · [ls](../../data/release01/sdk-ls.log) |
| `npm --prefix frontend/rc1-dashboard/live ci …`; `… ls --all` | exit 0; exit 0 | [ci](../../data/release01/live-ci.log) · [ls](../../data/release01/live-ls.log) |
| `npm --prefix frontend/website ci …` | exit 0 | [ci](../../data/release01/website-ci.log) |
| Lockfile integrity (script in the log) | 0 packages without integrity; single registry host | [log](../../data/release01/lockfile-integrity.log) |
| `forge fmt --check`; `forge build --force` | exit 0; exit 0 | [fmt](../../data/release01/forge-fmt.log) · [build](../../data/release01/forge-build.log) |
| `PATH=/opt/anaconda3/bin:$PATH npm --prefix sdk run abi:check -- --manifest` | exit 0; schema-valid; projection identical | [log](../../data/release01/sdk-abi-check-manifest.log) |
| `npm --prefix sdk run abi:check` / `typecheck` / `build` / `test` | exit 0 / 0 / 0 / 12 passed, 0 failed | [abi](../../data/release01/sdk-abi-check.log) · [typecheck](../../data/release01/sdk-typecheck.log) · [build](../../data/release01/sdk-build.log) · [test](../../data/release01/sdk-test.log) |
| `npm --prefix frontend/rc1-dashboard/live test` / `run build` / `run abi:check` | 19 passed, 0 failed / built / exit 0 | [test](../../data/release01/live-test.log) · [build](../../data/release01/live-build.log) · [abi](../../data/release01/live-abi-check.log) |
| `node frontend/rc1-dashboard/check.mjs` | 100/100 | [log](../../data/release01/replay-check.log) |
| `npm --prefix frontend/website run lint` / `test` / `run build` | exit 0 / 4 passed / built | [lint](../../data/release01/website-lint.log) · [test](../../data/release01/website-test.log) · [build](../../data/release01/website-build.log) |
| `/opt/anaconda3/bin/python3 -I script/live02/ledger.py validate --manifest data/live02/public/execution/manifest.json --schema docs/live02/manifest.schema.v3.json` | valid (exit 0); against HEAD's schema: exit 1 as expected | [log](../../data/release01/manifest-validation.log) |
| `shasum -a 256 -c` on `execution/SHA256SUMS` and `data/liq01/live02-preserved.sha256` | 62/62 and 138/138 OK | [log](../../data/release01/evidence-integrity.log) |
| Relative-import closure over SDK and app sources | All app and SDK runtime imports resolve to trackable files; see residuals | [log](../../data/release01/import-closure.log) |
| Relative links in edited documents | All resolve | [log](../../data/release01/doc-links.log) |

The Foundry suite was not re-run: no Solidity, test or configuration file changed since AUDIT-01's run at the same
commit (1,121 passed, 0 failed, 131 skipped).

## Residuals

- **No fresh-clone verification.** A clone would be a second checkout, which the workspace policy forbids without
  owner approval. The closure check and the clean `npm ci` installs are the substitute.
- **`jsonschema` is undeclared.** `abi:check -- --manifest` and the manifest validation need it in the `python3` that
  `python3 -I` resolves. It is documented in DEVELOPMENT; plain `abi:check` does not need it.
- **Legacy SDK-02 references.** `sdk/test/anvil.test.ts` and `sdk/examples/read-local.ts` reference
  `cache/sdk02-local/`, which the legacy, known-blocked `test:anvil` generates. They are not part of `npm test`.
- **Local paths in released logs.** Released evidence logs keep the owner's home path (`/Users/…`) in Foundry and
  RPC output. They are left byte-identical for integrity; there are no secrets.
- **NatSpec not corrected.** The deployed contracts' "not deployed" NatSpec stays as it is (no Solidity changes) and is
  listed in KNOWN_LIMITATIONS.
- **Gaps that remain open.**
  - The live app still lacks the PR-1 disclosure text (A01-L4; the README now has it).
  - A01-H1, L1, L2, L3 and L5 are disclosed, not fixed.
- **`origin` unchanged.** `origin/main` remains at `98ab197` until the owner publishes.

## Proposed commits (for owner review; not executed)

Four commits on `feat/live02-deployment-readiness`. File lists: `data/release01/release-untracked-files.txt` and
`data/release01/release-modified-files.txt`.

1. **`data(live02): public Sepolia execution evidence and schema fix`**: `data/live02/public/`,
   `docs/live02/manifest.schema.v3.json`, `data/live02/README.md`, `docs/live02/GLAMSTERDAM_RECOVERY.md`.
2. **`feat(sdk,app): SDK-03 and the LIVE-02 live app`**: `sdk/`, `frontend/rc1-dashboard/live/` except
   `generate-abi.mjs`, `frontend/rc1-dashboard/{README.md,check.mjs,lib/render.js}`, `frontend/README.md`.
3. **`docs(validation): LIQ-01, LEND-01, SDK-03, APP-01..03, AUDIT-01 reports and logs`**:
   - reports: `docs/{liq01,lend01,sdk,app,audit}/`;
   - logs: `data/{liq01,lend01,sdk03,app01,app02,app03,audit01}/`.
4. **`docs: LIVE-02 status, limitations and release record`**: `README.md`, `docs/{STATUS,KNOWN_LIMITATIONS,DEVELOPMENT,ARCHITECTURE}.md`,
   `docs/release/RELEASE01_DOCS01_REPORT.md`, `data/release01/`, `.gitignore`.

Not to be committed: `AGENTS.md` (owner's agent configuration; add it separately if wanted), `.codex/`,
`frontend/rc1-dashboard/live/generate-abi.mjs` (unused earlier generator), and all build output.

## Next action requiring owner approval

1. Review the working-tree changes and approve, amend or reject the four commits.
2. Decide what to push, whether to merge into `main`, and which commit or tag is the submission revision.
3. Separately decide on A01-H1: disclosure plus an eviction keeper during judging, or a router change (requires
   redeployment).

STOPPED: no push, merge, PR, deployment, or publication performed.

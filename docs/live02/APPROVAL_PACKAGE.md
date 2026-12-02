# LIVE-02 — Approval package (Ethereum Sepolia public deployment)

**Status: prepared, stopped. No transaction has been sent to Ethereum Sepolia or any public network; nothing has been
pushed, merged, published or verified on an explorer.**

## 1. What the owner approves

| Item | Value |
| --- | --- |
| Code | branch `feat/live02-deployment-readiness`; `src/` identical to `497a76d` (no core change); deployment and operator tooling `script/live02/` at `eb70821` + `c06c6df` (rehearsal wait margin) |
| Network | Ethereum Sepolia, chain id 11155111 (L1: no sequencer feed is needed; no waiver) |
| **Configuration hash** | **`0x8f9d548f5daffbbb3c97ac61dca778226016d756a7528a77fad27375c9a5bd61`** (rechecked live on 2026-12-02; unchanged from LIVE-01B) |
| Canonical contracts | PoolManager `0xE03A…3543`, UniversalRouter v2.1.2 `0x7E4f…43f3`, Permit2 `0x0000…8BA3`, CREATE2 deployer `0x4e59…956C` (`RECHECK.md` §2) |
| Assets | pUSD (6 decimals, 10,000,000) and pETH (18 decimals, 4,000): existing fixed-supply `PorkfolioDemoToken`, whole supply to D |
| Valuation | fixed reference retained (V-a), disclosed; open production requirement **PR-1** (`PRODUCTION_READINESS.md`) |
| Accounts | five testnet-only accounts D, L1, L2, L3, T (addresses supplied by the owner at `ledger.py init`) |
| Funding | 1.51 Sepolia ETH to the five accounts, 0.99 ETH reserve (`FUNDING_PLAN.md`) |
| Transactions | `TRANSACTION_PLAN.md`: session 1, 43 transactions (15 deployment, 5 funding, 12 deposit, 1 router join, 10 trader); session 2 (≥ 24 h later), 10 exit transactions; then judge top-ups on request (2 each, budget 40 judges) and housekeeping recoveries |
| Signing | D by route A (MetaMask through `forge --browser`) or a forge keystore; L2's deposit and T's second hook-B sale by route B (MetaMask hex data); the rest by route A or keystore |

## 2. Readiness checklist (requested before deployment)

| # | Request | Done | Where |
| --- | --- | --- | --- |
| 1 | Correct the 59/60 transaction inconsistency | Yes: 60 rehearsed (59 forge + 1 hex data); the hex-data sale and `recover(1, 3)` are a dependent optional pair, so 58 without it. Committed separately (`7364742`) | `docs/live01b/APPROVAL_PACKAGE.md` §3, `METAMASK_RUNBOOK.md` §2/§4 |
| 2 | Recheck canonical contracts, live oracle freshness, source agreement, deployment bytecode, configuration hash | Yes, live and read-only | `RECHECK.md`, `data/live02/recheck/` |
| 3 | Five-wallet funding plan with current gas estimates | Yes: rehearsal receipt gas, live and 30-day sampled fees | `FUNDING_PLAN.md` |
| 4 | Verify the MetaMask signing workflow | Route A (forge's wallet API, creations and calls) and route B (hex data, checked against the printout) exercised on a fork with a stand-in for MetaMask; MetaMask's own confirmation screen **not** exercised (a zero-value dry run is offered) | `METAMASK_WORKFLOW.md` |
| 5 | Resumable stages so a failed transaction does not require redeploying successful contracts | Yes: seven deployer stages and idempotent operator stages; three injected failures each resumed sending only what was missing; one defect (duplicate hook on re-run) found and fixed | `RESUMABLE_DEPLOYMENT.md` |
| 6 | Receipt-backed deployment manifest for Codex | Yes: schema 3, built only from RPC-fetched receipts, re-checked at write time | `RESUMABLE_DEPLOYMENT.md` §7, `manifest.schema.v3.json`, `data/live02/rehearsal/manifest.json` (rehearsal, `local-fork`) |
| 7 | Keep liquidity after the withdrawal demonstration for judges on both pools | Yes: L3 (100,000 pUSD) stays; L1 exits fully, L2 half; ≈ 97,600 pUSD capacity projected after the exits (measured 115,395 before) | `TRANSACTION_PLAN.md` §6 |
| 8 | Record the fixed valuation as an unresolved production-readiness requirement | Yes: PR-1, with acceptance criteria; also in `docs/KNOWN_LIMITATIONS.md` | `PRODUCTION_READINESS.md` |

## 3. Decisions requested

| Id | Decision | Recommendation |
| --- | --- | --- |
| A-1 | Approve the configuration hash above and the transaction plan for public broadcast on Ethereum Sepolia | — (required to proceed) |
| A-2 | Liquidity sizes: L1 10,000 / L2 20,000 / L3 100,000 pUSD; L1 full exit, L2 half exit, L3 stays | as proposed |
| A-3 | Judge tokens: D tops judges up on request, 2,000 pUSD + 1 pETH each, up to 40 judges | as proposed; no faucet contract (would be new code) |
| A-4 | Signing route for D | route A (MetaMask via forge `--browser`), after the zero-value dry run in `METAMASK_WORKFLOW.md` §4 |
| A-5 | RPC for the public run | the owner's own Sepolia endpoint (public gateways rate-limit; the URL is never written to a file by the tools) |
| A-6 | Who operates sessions 1 and 2 | the owner at the keyboard (MetaMask confirmations); the agent prepares commands only |
| D-8 | Publication: manifest, addresses, explorer links, explorer source verification, adding the manifest to the dashboard | separate approval after deployment |

## 4. Validation

| Check | Result | Evidence |
| --- | --- | --- |
| LIVE-02 unit tests (`corePlan`, `mineHook`) | 9 passed (2 fuzz, 1,000 runs each) | `data/live02/final/live02_unit.log` |
| Whole project, `forge test` without fork RPCs | 1,121 passed, 0 failed, 131 skipped (the 30 extra skips are RPC-gated fork tests) | `data/live02/final/full_project.log` |
| Whole project with public read-only fork RPCs (`UNICHAIN_RPC_URL`, `UNICHAIN_SEPOLIA_RPC_URL`, `ETHEREUM_SEPOLIA_RPC_URL`; pinned blocks) | **1,151 passed, 0 failed, 101 skipped** (LIVE-01B: 1,142/0/101; +9 LIVE-02 tests; the 101 are the same environment-gated tests) | `data/live02/final/full_project_fork.log` |
| Format | `forge fmt --check script/live02 test/live02` clean | |
| Live preflight and oracle reading | pass; hash `0x8f9d…bd61`; 2 sources; uncertainty 2,205 pips | `data/live02/recheck/` |
| Rehearsal at `c06c6df` (anvil fork of Sepolia at block 12,258,368, 12 s blocks, real time, no clock changes) | 46 operator transactions, 46 succeeded, 24,767,050 receipt gas; all 24 ledger stages complete; both MetaMask routes; three injected failures resumed sending only what was missing; guard refusals; judge path; pUSD and pETH supplies conserved exactly; schema-3 manifest valid | `data/live02/rehearsal/` |

## 5. Residual risks and limits

| Id | Risk |
| --- | --- |
| R-1 | PR-1: fixed 3,000 USD/ETH valuation in the ledger (open; demonstration mitigations only) |
| R-2 | Sepolia feeds: if either provider stops updating, both hooks refuse to trade until it resumes (fail closed). Chainlink ETH/USD updates hourly, allowed 5,400 s |
| R-3 | forge's browser wallet is marked "early development" by forge and its page only works on port 9545. MetaMask's confirmation screen has since been exercised by the owner on a local fork with disposable accounts (`METAMASK_WORKFLOW.md` §4a): routes A and B work; a MetaMask rejection does not stop forge (operator interrupts); MetaMask must have the owner's Sepolia RPC as the network's default |
| R-4 | forge `--slow` waits indefinitely for a transaction that never lands; the operator must interrupt it (nothing is lost; `RESUMABLE_DEPLOYMENT.md` §6) |
| R-5 | Session 2 (exits after 24 h) and the post-exit capacity were not rehearsed in LIVE-02 (no clock manipulation); exit gas and mechanics come from LIVE-01B's rehearsal and the fork tests; post-exit capacity is a projection |
| R-6 | D is factory admin, curator and treasury in one testnet EOA (LIVE-01B B-5) |
| R-7 | Anyone can initialize the two pool keys or deploy the hooks' exact init code first; the stages treat both as done and `finalize` verifies the result. Anyone can call `recover` on expired quotes (intended) |
| R-8 | UniversalRouter v2.2 is also listed for Sepolia; the plan stays on v2.1.2 (still the unversioned default) |
| — | LIVE-01 L-4…L-11 and LIVE-01B B-2…B-5 still apply. No audit, no formal proof |

## 6. Next action requiring the owner

Approve A-1 (and A-2…A-6), supply the five addresses, fund them, optionally run the MetaMask dry run, then run session 0
and session 1 of `TRANSACTION_PLAN.md`.

STOPPED: no push, merge, PR, deployment, or publication performed.

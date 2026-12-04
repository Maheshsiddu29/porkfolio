# DEMO-01: Validation report

All runs: 2026-12-03/04 (UTC), HEAD `89a0ec0` with the uncommitted SDK-04, APP-05 and WEB-01 work and the DEMO-01
changes, Node 22.21.0, anvil/cast/forge 1.7.1, Python 3.11.8, headless Google Chrome. No Solidity changed. Nothing was
broadcast to a public network. The only public-network traffic was read-only RPC calls: the sizing script, a
read-only funding preview that was abandoned unsigned, and anvil's fork reads. Full command log:
[`data/demo01/validation.log`](../../data/demo01/validation.log).

## 1. Judge journey on an isolated Sepolia fork

`npm --prefix frontend/rc1-dashboard/live run test:e2e:judge` (`scripts/e2e-judge.mjs`):

- It builds the dashboard, and builds the website with `DASHBOARD_URL` pointing at the local dashboard.
- anvil forks Ethereum Sepolia at a finalized block and aligns the fork clock with wall time.
- Headless Chrome's requests to the public Sepolia RPC are answered by the fork. Every other external request is
  blocked and recorded: **none were made**.
- The judge is a fresh address (`keccak("demo01-e2e-judge")`, no key exists) driven through an injected EIP-6963 test
  wallet with impersonation.

Final run: fork block 12,267,256. **16 steps passed, 33 screenshots, 0 console errors, 0 blocked external requests.**
Evidence: [`data/demo01/e2e/`](../../data/demo01/e2e/) (`results.json` and screenshots).

| Required case | Result | Evidence |
| --- | --- | --- |
| Website quickstart and links into the dashboard | 6 steps, token disclaimer, `…/live/#lp` resolves to the served dashboard | `desktop-website-quickstart`, `mobile-website-quickstart` |
| Read-only visitor | checklist explains each step; both hooks quote; Review disabled; 6 confirmed receipts | `desktop-readonly-*`, `desktop-why`, `desktop-receipts` |
| Quote above fundable capital | 113,815 pUSD Hook B request refused: "exceeds fundable liquidity" | results.json step 2 |
| Correct and incorrect network | chain 1: step 3 "Check", LP actions hidden ("Switch to Ethereum Sepolia"); restored on 11155111 | `desktop-start-wrong-network` |
| Insufficient gas | 0 ETH: approval refused before the wallet ("Insufficient native ETH for the maximum estimated fee") | `desktop-insufficient-gas`, `desktop-start-empty-wallet` |
| Insufficient tokens | 0.05 ETH, no tokens: Hook A sale refused in preflight ("Insufficient pETH balance…") | `desktop-insufficient-tokens` |
| Token distribution | `fund_judge.py` (fork mode): 3,000 pUSD and 1 pETH, each previewed, signed, re-checked, broadcast and two-RPC verified with exact balance deltas; checklist all green | `desktop-start-ready`, results.json `funding` |
| Approvals | four exact approvals (7-day Permit2 expiry) confirmed and verified | results.json |
| Deposit below the minimum | 500 pUSD refused before any transaction | `desktop-deposit-below-minimum` |
| Wallet rejection | rejection reported; nothing recorded | `desktop-wallet-rejected` |
| Successful deposit | 1,000 pUSD in four verified steps; lot matures at block time + 86,400 s | `desktop-deposit-success` |
| Maturity countdown | countdown in block time; early withdrawal refused with its reason | `desktop-lp-countdown`, `desktop-withdraw-refused` |
| Hook A swap and recycle | 0.5 pETH → 793.570604 pUSD; Committed +793.570604 and Fundable −793.570604 (exact); judge among funders; recycle credited each original funder; Committed back to its prior value | `desktop-hook-a-*`, `desktop-committed-capital` |
| Hook B swap and recycle | 500 pUSD exact output, size-dependent edge, maximum payment; recycled to original funders | `desktop-hook-b-*` |
| Stale oracle | after 86,401 s of fork time: "Oracle: Unavailable" with guidance, hook cards "Pricing unavailable", quote refused; receipts still shown | `desktop-stale-oracle` |
| Eligible withdrawal and claim redemption | preview with exact simulated payout, executed (without the oracle), claims converted to pUSD | `desktop-lp-mature`, `desktop-withdraw-success`, `desktop-claims-converted` |
| RPC failure | public RPC requests failed at the browser: status "Unavailable · could not return a verified snapshot. Retrying automatically."; receipts and checklist still rendered; recovered on reload | `desktop-rpc-failure` |
| Desktop and mobile | no horizontal overflow at 1280 px (website, read-only and connected dashboard) or 390 × 844 (dashboard, website) | `mobile-*`, results.json `overflow` |

## 2. Funding workflow

- `bash script/demo01/test-fund-judge.sh`: **26 of 26 checks passed** (refusals, two full pipelines, abandon,
  shortfall-only top-up). See [TOKEN_ALLOCATION §5](TOKEN_ALLOCATION.md#5-funding-workflow-scriptdemo01fund_judgepy).
  Log: `data/demo01/funding-rehearsal/rehearsal.log`.
- Read-only preview against public Sepolia (PublicNode and Tenderly agree at block 12,267,218; D nonce 36; estimate
  141,486 gas). It was abandoned unsigned, so no key or keystore was used.

## 3. Regression of existing safeguards

| Command | Result |
| --- | --- |
| `npm --prefix sdk test` | 25 pass |
| `npm --prefix sdk run typecheck`, `abi:check`, `build` | pass |
| `npm --prefix frontend/rc1-dashboard/live test` | 35 pass (29 existing + 6 new in `test/guide.test.js`) |
| `npm --prefix frontend/rc1-dashboard/live run abi:check`, `build` | pass |
| `APP05_OUT=<scratch> npm --prefix frontend/rc1-dashboard/live run test:e2e:fork` | APP-05 browser test 15 steps pass, written to scratch so the recorded APP-05 evidence is unchanged (`data/demo01/app05-regression-results.json`) |
| `npm --prefix frontend/website run lint`, `test`, `build` | pass; 6 tests (1 new) |
| `git status --short src` | only the pre-existing untracked `src/rc2/LegacyScanRouter.sol`; no Solidity edited |

The APP-05 regression run found one DEMO-01 defect, which was fixed. Two new navigation entries made the dashboard
header 90 px wider than a 1280 px window. The navigation is now unchanged from APP-05; the **Start here** button sits in
the overview heading. The judge test now asserts the 1280 px width as well.

`guide.test.js` checks the onboarding states (no wallet, wrong network, funded, low gas, partial tokens, delegated
account, failed read), checks that the dashboard allocation equals the funding tool's, and re-reads every confirmed
receipt figure from the recorded receipts.

## 4. Not covered

- **Native MetaMask over HTTPS** after an authorized Vercel preview: deferred by the task.
- **Glamsterdam gas on the fork.** anvil 1.7.1 prices with the older schedule. For example, the Hook A recycle used
  338,481 gas on the fork against 444,547 on public Sepolia, and a token transfer 51,126 against an estimated 141,486.
  The fork runs are functional evidence only. Judge gas figures come from public receipts. The withdrawal steps'
  Sepolia gas is unmeasured.
- **Real-time maturity.** Maturity was reached by moving fork time; no wall-clock 24 h run.
- **Queued exits** (`request` and `complete`) remain outside the UI (APP-05 limitation).
- **Screenshots predate one wording change** ("uses about 6.3 million gas" became "needs an estimated 6.3 million gas");
  unit tests and builds were re-run after it.

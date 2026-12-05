# DEMO-01: Judge experience and testnet token distribution

Prepares the verified Ethereum Sepolia deployment (LIVE-02 with the ROUTER-02 replacement release) for Hookathon judges
to explore on their own. No protocol feature, Solidity, token contract or faucet was added. Nothing was broadcast,
committed, pushed or published.

| Document | Contents |
| --- | --- |
| [JUDGE_QUICKSTART.md](JUDGE_QUICKSTART.md) | The six onboarding steps and the LP, trader and read-only paths, written for judges |
| [TOKEN_ALLOCATION.md](TOKEN_ALLOCATION.md) | Fresh-quote sizing, the approved 3,000 pUSD + 1 pETH allocation, gas needs, and the owner-controlled funding workflow |
| [GUIDED_DEMO.md](GUIDED_DEMO.md) | Presenter walkthrough: LP, trader, differentiators, read-only and the receipt-based fallback |
| [RECORDING_CHECKLIST.md](RECORDING_CHECKLIST.md) | Preparation and a timed five-minute script |
| [VALIDATION_REPORT.md](VALIDATION_REPORT.md) | Fork end-to-end, funding rehearsal and regression results |

## What changed

- **Website** (`frontend/website`): a **Try it on Sepolia** section with six visual steps, the test-token disclaimer,
  LP, trader and read-only paths with links into the live dashboard (`liveLink`), and the stale-oracle fallback. The
  FAQ no longer says the dashboard is read-only, and adds maturity and lending answers.
- **Dashboard** (`frontend/rc1-dashboard/live`):
  - **Start here**: a six-step checklist driven by the wallet session and snapshot (`guide.js`), reached from a button
    in the overview heading.
  - **What this demo shows**: the five differentiators, with lending marked research-only.
  - **Confirmed receipts**: six public receipts with per-LP funding and credits (`evidence.js`, checked against
    recorded evidence).
  - A "Why does a new deposit mature over 24 hours?" panel in the LP section.
  - Stale-oracle guidance in Trade.
  - `npm run test:e2e:judge`.
- **Scripts** (`script/demo01/`): `judge-allocation.ts` (read-only sizing), `fund_judge.py` (one-transfer-at-a-time
  owner workflow), `test-fund-judge.sh` (fork rehearsal).
- `scripts/e2e-fork.mjs` accepts `APP05_OUT` so regression runs do not overwrite the recorded APP-05 evidence.

## Status by requirement

| # | Requirement | Status | Notes |
| --- | --- | --- | --- |
| 1 | Demo token distribution | **PASS (prepared)** | Fixed supply and no mint confirmed; D holds 9,820,000 pUSD and 3,995 pETH. Allocation sized from fresh quotes and approved by the owner; keystore-signed, individually approved, receipt-verified workflow rehearsed 26/26 on a fork; real-network preview read-only. No funding broadcast, as required. |
| 2 | Judge quickstart | **PASS** | Website section, live checklist, `JUDGE_QUICKSTART.md`; tokens labelled non-redeemable everywhere. |
| 3 | LP demonstration | **PASS (fork)** | Deposit, position, free/committed, 24 h countdown, refusal before maturity, eligible withdrawal preview, claims to ERC-20; the maturity rationale is explained without promising unconditional withdrawals; maturity not shortened. |
| 4 | Trader demonstration | **PASS (fork)** | Hook A exact input with minimum output; Hook B exact output with size edge and maximum input; commitments, recycles and original-funder settlement through the replacement release; legacy recovery path preserved (APP-05 regression 15/15). |
| 5 | Differentiators | **PASS** | Shared reserve, exact committed/fundable movement, Rule-X funding and credits, eligibility; lending shown as disabled live and as research in the replay. |
| 6 | Read-only and fallback | **PASS** | No-wallet checklist, quotes, receipts, replay; fallback script in `GUIDED_DEMO.md` §5 and `RECORDING_CHECKLIST.md`. |
| 7 | Validation | **PARTIAL** | Every listed case passes on the isolated fork (16 steps, desktop and mobile). Not covered: native MetaMask over HTTPS (deferred by the task), Glamsterdam gas on the fork, a wall-clock 24 h maturity. |
| 8 | Deliverables | **PASS** | Documents above; evidence in `data/demo01/`. |

## Remaining release blockers and owner decisions

| ID | Item | Needed |
| --- | --- | --- |
| O-1 | Per-judge allocation | **Approved (RELEASE-02): 3,000 pUSD + 1 pETH**, owner-controlled, no automated faucet, no public funding until each transfer is authorized |
| O-2 | The channel through which judges send addresses | **Decided (DEMO-02): a public GitHub issue**, opened prefilled by **Request demo tokens** in the app, website and docs; distribution stays manual ([TOKEN_ALLOCATION §6](TOKEN_ALLOCATION.md#6-judge-request-handling)) |
| O-3 | Whether D also sends Sepolia ETH to judges who cannot use a faucet (not built; plain ETH transfer) | owner decision |
| B-1 | Each funding transfer: owner approval of its preview hash and keystore signing | per transfer |
| B-2 | Authorized Vercel preview deployment, then native MetaMask signing over HTTPS | owner authorization |
| B-3 | Oracle freshness: trades pause when either provider is stale (Chainlink ETH/USD about hourly); record near an update or use the fallback | operational |
| B-4 | 29 free LP slots (`lpCap` 32, 3 used): the 30th concurrent judge LP gets `ShardFull` | accept, or ask judges to withdraw after the demo |
| B-5 | PR-1: pETH deposits valued at the fixed 3,000 reference (disclosed in the LP panel; the demo deposits pUSD only) | open, as before |
| B-6 | Commit plan: DEMO-01 edits share files with the uncommitted SDK-04, APP-05 and WEB-01 work | owner-approved commit grouping |
| B-7 | Faucet availability unverified; withdrawal-step gas on public Sepolia unmeasured | accept or measure with the first judge |

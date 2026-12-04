# UX-01 — Sepolia app information architecture and visual redesign

Branch `feat/frontend-ux-redesign`, based on the submitted release commit `08acfb9` (left unchanged). Frontend only: no
Solidity, contract, deployment, accounting, oracle, slippage or withdrawal-policy change. Nothing was broadcast to a
public network.

## 1. Usability assessment of the submitted dashboard (`08acfb9`)

Observed in the recorded demonstration and in `data/ux01/before-*.jpg`:

| Problem | Effect |
| --- | --- |
| One long page with eight navigation entries (Overview, Liquidity, Hooks & Curators, Lending & Earnings, Network, Trade, Liquidity provider, Wallet) | Users scrolled past contract tables to reach a task. Two entries were both called "Liquidity". |
| Contract addresses, pool IDs, registry IDs and oracle internals showed by default | The overview opened with hex strings before the reserve figures. |
| Trade used one `<select>` with six strategies, including recycle and legacy recovery | Opening a trade and settling a commitment looked like the same action. |
| The approval steps, quote and wallet review were in separate sections | It was hard to tell which section was waiting for the user. |
| Historical acceptance receipts were labelled "Confirmed receipts" next to live actions | They could be read as the connected wallet's own history. |
| The research walkthrough and setup guide sat in the live page | Recorded simulation and live testnet state were mixed together. |

## 2. Revised information architecture

| View | Contents | Collapsed by default |
| --- | --- | --- |
| **Overview** | Total shared reserve (pUSD equiv. at the oracle mid); available trading liquidity; committed capital; active liquidity providers; a Hook A / Hook B → shared reserve diagram; Trade and Add liquidity actions | *Reserve accounting*: physical backing, available inventory, committed capital, open commitments, risk-restricted inventory, capacity awaiting activation, queued exit locks, lent capital. *Contracts, pricing & network*: hooks, curators, pools, registry IDs, oracle, lending sleeve, legacy release, manifest |
| **Trade** | Strategy selector (Hook A exact input / Hook B exact output), pay/receive field, estimated output or payment, slippage, Get quote → Review transaction; open commitments seen in this session with *Review settlement* | Execution details (hook, release, pool ID, edge, quote block, deadline); market conditions; *Find a commitment* (hook/release, quote ID, optional settlement hash) for recycle and legacy recovery |
| **Liquidity** | One-sentence maturity policy; Deposit and Withdraw; once connected: deposited, free and committed balances; countdown and progress bar to full maturity; withdrawal status; trading proceeds and lending income | Maturity rationale; deposit lots with block times |
| **Activity** | Wallet transactions confirmed in this page session, with an explorer link per receipt | *Recorded deployment evidence*: the LIVE-02 / ROUTER-02 acceptance receipts, now titled "Historical acceptance receipts" |
| Wallet (header button) | Connection, transaction review, wallet confirmation and receipt verification | Balances and exact token approvals |
| Research & demo (footer) | Link to the RC1 recorded replay, with its simulation disclosure | What the demo shows; Sepolia setup guide |

The four categories are kept separate and never summed. **Committed capital** is funding assigned to open
commitments. **Available inventory** is active pUSD capacity at the snapshot block. **Risk-restricted inventory** has no
SDK value, so the app explains it and shows no number. **Lent capital** is read from the lending sleeve, which is not
enabled.

Old hash links still work. `#lp` and `#deposit` open Liquidity, `#receipts` opens Activity with the evidence expanded,
`#start` and `#why` open Research & demo, and `#hooks`, `#network`, `#lending` and `#legacy` open Overview with the
contracts section expanded. At the dashboard root, a request with no hash now redirects to `live/`. Replay links that
carry a hash (`#/overview`, `#/monitor?stage=…`, `#/walkthrough/…`) still open the replay. The website's "Open
dashboard" became "Open app" and links to `live/#overview`.

## 3. Implementation

- `live/view.js`, `live/app.js`, `live/index.html`, `live/live.css`: four-route app bar, the overview hero and metrics,
  expandable advanced sections, and route aliases. Open disclosures and focus survive the periodic re-render.
- `live/trade.js`: a compact swap form plus a separate settlement lookup. Both reuse the same quote, validation and
  review path (`mountQuote`), and the six strategies are unchanged.
- `live/lp.js`: the portfolio summary, maturity progress, Deposit and Withdraw disclosures, and the earnings rows.
- `live/activity.js` (new): records a receipt only after the transaction manager has verified it. It drops receipts
  invalidated by a reorg and derives the open-commitment list and the session's verified trading proceeds.
- `live/wallet.js`: routes to Wallet while a review is open and returns to the previous view afterwards. Addresses
  move into a *Transaction addresses* disclosure. A stale LP read from a previous account is discarded.
- No change to the SDK, the transaction manager (`transaction.js`), preflight, simulation, wallet confirmation or
  receipt verification.

## 4. Screenshots

`data/ux01/before-{desktop,tablet,mobile}-{overview,trade}.jpg` come from the `08acfb9` build.
`data/ux01/after-{desktop,tablet,mobile}-{overview,trade,liquidity,activity}.jpg` come from the final build. Desktop is
1440×960, tablet 834×1112 and mobile 390×844. Both sets were captured with external requests blocked, so live values
show as *Unavailable* and the layouts can be compared like for like. The populated states (fork data, a connected
wallet, LP countdown, commitments, recovery) are in the browser-journey screenshots under `cache/ux01/` (not
committed). No capture shows horizontal overflow (scrollWidth ≤ innerWidth at all 12 combinations).

## 5. Validation (final tree)

| Check | Command | Result |
| --- | --- | --- |
| Frontend unit | `npm test` (live) | 37/37 pass |
| Website | `npm test`, `npm run lint`, `npm run build` (website) | 6/6, clean, built |
| SDK unit | `npm test` (sdk) | 25/25 pass |
| SDK types | `npm run typecheck` | pass |
| ABI | `npm run abi:check` | pass |
| Dashboard production build | `npm run build` (live) | built; existing >500 kB viem chunk warning |
| Solidity | `forge fmt --check`; `forge build`; `forge test` | clean; no changes; 1,134 passed, 0 failed, 177 skipped |
| Invariants | `forge test --match-path 'test/invariant/*'` | 74/74 |
| Browser fork journey (APP-05) | `npm run test:e2e:fork` | pass: 15/15 steps at fork block 12,268,477; no console errors; no unexpected external request |
| Browser judge journey (DEMO-01) | `npm run test:e2e:judge` | pass: 16/16 steps at fork block 12,268,506; no console errors; no unexpected external request |
| Responsive capture | headless Chrome, 3 viewports × 4 views | no overflow, no page exceptions |

Both journeys run against an anvil fork on 127.0.0.1. The only ignored browser error is the undeclared `favicon.ico`.
The recorded `eth_call` reverts (`InsufficientSources(uint256,uint256)`, 5 in the fork run, 7 in the judge run) come from
oracle reads that are expected to fail on the fork. Two journey assertions changed for the redesign: the
RPC-outage message is now read from `.status-note`, and the website step waits for the document to finish parsing.
The first judge run failed at that website step even though the screenshot showed the disclaimer, and a rerun passed.
Earlier in this milestone the SDK fork suite (`npm run test:fork`) passed 5/5 at its recorded acceptance block. At the
latest Sepolia block, two state-dependent assertions failed because chain state moved on. The SDK is unchanged in UX-01.
`npm run test:anvil` could not run because its fixture test and Foundry profile are absent from this tree.

## 6. Remaining UX limitations (not invented around)

- **No commitment discovery.** The SDK reads a commitment by hook and quote ID (`getLive02Commitment`). It cannot list a
  trader's commitments. *Open commitments* therefore shows only those opened from this page session. Older trades
  are looked up by quote ID.
- **Activity is session-scoped.** It lists receipts verified in the current page session and is lost on reload.
- **LP earnings are partial.** Trading proceeds count only recycle receipts verified in this session that credited the
  connected LP. There is no verified history of settlements made by others or before the session.
- **Risk-restricted inventory** has no isolated SDK value.
- **Lending** is not enabled on Sepolia and is labelled inactive. No lending income is shown.
- The `name` attribute that groups the Deposit and Withdraw disclosures is ignored by browsers without exclusive
  `<details>` support, so both can be open at once. Nothing breaks.

## 7. Proposed UX-02 plan

Each step starts with an SDK capability check. Nothing is designed until the data source is verified.

1. **Commitment discovery.** Check whether the hook or router events index the trader (or a trader-recoverable key)
   so that `getLogs` over the deployment window can rebuild open commitments. Then add an SDK read, such as
   `getLive02Commitments(pf, trader)`, that cross-checks each result with `getLive02Commitment` at one block.
   Range, rate-limit and reorg handling need the same care as the existing deposit-log replay. If the events lack the
   trader, report it. Do not use local storage as the source of truth.
2. **Durable account activity.** Rebuild history from chain logs (deposits, trades, recycles, recoveries, claims) and
   verify each entry the way the session receipts are verified now. Decide with the owner whether an indexer is
   acceptable. Keep historical evidence visibly separate.
3. **Complete LP earnings.** Needs per-LP settlement events or a verified replay of the Rule-X allocation for every
   recycle since the LP's first deposit. Show realised trading proceeds and unrealised committed value as separate
   figures. Lending stays inactive until a lending deployment exists.
4. **Risk-restricted inventory.** Add an SDK read only if the contracts expose the value. Otherwise keep the
   explanatory row.
5. Usability check with first-time users on the fork harness before any public release decision.

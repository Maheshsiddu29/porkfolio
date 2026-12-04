# UX-02: guided trading and commitment management

Branch `feat/frontend-ux-redesign`, continuing from `b9fb706`. The submitted revision `08acfb9` is unchanged. There are
no Solidity, deployment, accounting, exposure-limit or policy changes, no automatic signing and no public
transactions.

## 1. Guided token approvals

**What the SDK and manager already did.** `encodeLive02Approval` builds exact, never-unlimited approvals.
`validateLive02Approval` and `verifyLive02Approval` preflight and verify them (event plus exact end-of-block
allowance). `validateLive02Trade` refuses a trade unless the ERC-20 allowance to Permit2 and the unexpired Permit2
allowance to the UniversalRouter cover the order's maximum payment. The single transaction manager handles preview,
explicit wallet confirmation, polling, reorg checks and effect verification.

**Added.**

- `planLive02Approvals` (SDK) is a pure planner. From a wallet snapshot it returns only the missing steps, in Permit2
  order. Both steps use the exact maximum payment. A router authorization expires 30 minutes after the snapshot,
  so the refreshed quote's deadline is covered. A low or expired authorization is renewed at the trade amount. An
  insufficient balance returns no steps.
- The Trade quote shows four steps: approve token → authorize trading → review swap → confirm. Each approval is one
  explicit wallet confirmation through the unchanged manager. The guide advances only after the manager verifies the
  receipt and a fresh wallet read shows the new allowance. Review swap fetches a new quote at the latest block before
  preparing the trade, and `validateLive02Trade` checks it again. Reviews, rejections and results stay inside Trade.
- Messages are in plain language. The original SDK or wallet text is kept under Details. Manual approvals remain on
  the Wallet page, linked from "Manual approvals".

**Trade-off.** Permit2 consumes both allowances when it pulls tokens, so exact amounts mean each trade asks for up to
two approvals. That is the bounded-allowance requirement working as intended. A larger bounded amount could be
offered later as an explicit choice.

## 2. Commitment discovery: what the chain can and cannot prove

| Source | Records |
| --- | --- |
| Hook A `Routed(k, q, a, legs, visits)` | Quote `k` opened, pUSD out, pETH in |
| Hook B `Sold(k, q, aIn, legs, visits, edge)` | Same, for Hook B |
| Hooks `Recycled(k, …)` | Quote `k` recycled |
| Router `Leg(hook, k, shard, …)`, shard `Funded`/`Reserved(hook, k, …)` | Funding, keyed by hook and `k` |
| Shard `recover`, `lapse` | **No event** (the ledger emits none) |
| Storage `commitmentOf(hook, k)` | State, amounts, funders, deadline; **no trader** |

Commitments have no on-chain owner, and anyone can recycle or (after the deadline) recover them.
`discoverLive02Commitments` therefore defines "the trader's commitments" as those opened by transactions whose
**sender** is the account. That is verifiable, and it is the only defensible definition with these contracts.

- **Identity:** chain, hook address and quote ID. Release and hook letter come from the pinned manifests. Quote IDs
  repeat across hooks: on Sepolia, both replacement hooks have a quote #2.
- **Scan:** hook logs for both releases from the deployment's first event block to the latest block, in 2,000-block
  ranges. A rejected range is retried, then halved down to 125 blocks. A range that still fails is reported as a gap.
- **Duplicates and reorgs:** duplicate logs (same block hash and log index) are dropped. Every log's block hash is
  compared with the canonical header, and logs from replaced blocks are dropped. Confirmation depth is reported.
- **Current state:** read with `commitmentOf` at one snapshot block. A failed read marks that commitment "unverified".
- **Settlement:** a settled commitment is "recycled" if a hook `Recycled` log exists. Otherwise it is "cleared"
  (recovered or lapsed); no event distinguishes the two.
- **Completeness:** `complete` is false when any range, header or sender could not be read. The app always states the
  scanned range and that relayed trades are excluded.

**Limitations reported, not worked around.**

- Trades sent through a relayer or a smart account are not found, because their transaction sender is another
  address. The app refuses smart accounts for signing anyway.
- Recovery and lapse cannot be told apart from logs.
- Commitment state is read from the single Sepolia shard the manifests pin.
- The scan grows with the chain: roughly four requests per day of blocks, five today. No indexer or log cache was
  added.

A read-only run against public Sepolia for the public test trader found 13 commitments in five requests, complete. Two
of them were the expired replacement quotes #2 on Hook A and Hook B.

## 3. Simplified recycling

Trade lists the discovered commitments as cards, with settled ones collapsed. Each card shows:

- the strategy;
- the amounts paid and received;
- the status from current state;
- the time left (block time of the scan plus elapsed time; the transaction itself is checked against the chain);
- the eligible actions: Recycle while open or expired, Recover once expired, Release for an expired reservation.

Recycle fills in the hook, release and quote ID and fetches a fresh settlement quote, which then goes through the
guide. Recover and Release open the existing review. Nothing settles automatically. Hook address, quote ID, registry
ID, opening transaction and deadline are under Details. "Find a commitment" by quote ID remains as the manual
fallback.

## 4. Persistent wallet activity

- Verified receipts are saved in `localStorage` per chain ID and wallet address (at most 200 per wallet).
- After a reload each record is re-verified before display: its receipt must exist in a canonical block, with the
  saved status and a transaction sent by the wallet. Records that are missing, from a replaced block or mismatched are
  not shown. Unreachable ones are retried every two minutes and stay hidden until verified.
- Activity has three clearly separated sources:
  - "From this browser": this session, or saved and re-verified;
  - "Found on-chain": the discovery scan, with its range and scope;
  - the recorded deployment evidence, unchanged.
- Switching wallets shows only that wallet's records.

## 5. Validation

| Check | Result |
| --- | --- |
| `npm --prefix sdk test` | 36/36: 25 existing and 11 new for approvals and discovery (missing, partial, expired and sufficient allowances; insufficient balance; identical IDs on different hooks and releases; open, expired, recycled, cleared and unverified states; legacy; pagination with RPC range limits and gaps; duplicates; reorgs; sender filtering; unreadable senders; confirmation depth) |
| SDK `typecheck`, `abi:check`, `examples:check` | Pass |
| Live app `npm test` | 50/50: 38 existing and 12 new (guide states, rejection, stale quote, RPC failure, insufficient balance, oracle outage, messages, cards, reload, wallet switch, unverifiable and incomplete history) |
| Website `npm test`, `npm run lint` | 14/14 (the docs API test checks the two new exports), clean |
| `test:e2e:guided` | 14/14 on a loopback Sepolia fork ([results](../../data/ux02/journeys/guided-results.json)) |
| `test:e2e:fork` | 15/15 ([results](../../data/ux02/journeys/fork-results.json)) |
| `test:e2e:judge` | 16/16 ([results](../../data/ux02/journeys/judge-results.json)) |
| Solidity | No diff from `08acfb9` under `src`, `test`, `script`, `foundry.toml` or `lib` |

All three journeys ran with no console errors and no unexpected external requests. They used the publicnode RPC as
the fork source, because the Tenderly gateway was rate-limiting during this work.

The existing journeys were updated for the new UI, with no assertion removed:

- settlement selectors are scoped to the lookup, because cards also carry recover actions;
- the read-only and no-token quotes now expect the guide's explanation instead of a disabled review button;
- the over-capacity and stale-oracle checks match the plain message and still check the original text;
- inline reviews are read in Trade.

The harness now awaits its interceptor replies and ignores only Chrome's rejection for a request cancelled by
navigation. That rejection had crashed one fork run after all of its steps had passed.

Observed on the fork: the test trader's pUSD allowance to Permit2 already covered the recycle, so the guide asked only
for the router authorization. The pETH steps were both required and each was verified to be exactly the trade amount.

## Screenshots

`data/ux02/screenshots/`:

- guide: approve, authorize, rejected and confirmed states;
- commitment cards on desktop and mobile;
- recycle confirmed from a card;
- Activity after a reload and during an RPC outage;
- the oracle-outage message;
- the mobile guide.

## Remaining limitations and decisions for the owner

- Discovery covers only directly sent trades, and full scans grow with the chain. A log cache or indexer is a separate
  decision.
- Recovery versus lapse cannot be shown, because the contracts emit no event for either.
- Exact approvals mean two wallet confirmations per trade. Offering a larger bounded allowance is a product choice.
- The two expired public commitments (replacement Hook A #2 and Hook B #2) are still open on Sepolia. They were
  recovered only on forks.

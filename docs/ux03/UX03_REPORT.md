# UX-03: liquidity provider experience

Branch `feat/frontend-ux-redesign`, continuing from `a567803`. The submitted revision `08acfb9` is unchanged. There are
no Solidity, deployment, accounting, exposure-limit or maturity-policy changes, no automatic signing and no public
transactions. Time was advanced only on local anvil forks.

## 1. What the contracts let the app verify

The Liquidity view must not invent numbers, so it starts from what the shared shard (`RuleXShard` / `RuleXLedger`)
records. Checked against the source at `src/rc/`:

| Fact | Where it comes from |
| --- | --- |
| Free, locked (queued exit) and committed balances | `lpState(lp)` at one block |
| Unexpired-lot value floor | `lotFloor(lp)`, value units at the fixed admission reference |
| What a withdrawal pays now | `simulateContract(redeem(f))` from the LP at the same block |
| Each deposit (lot) | `Deposited(lp, a0, a1)` logs; lot expiry = block timestamp + 86,400 s |
| Every payment from the shard to the LP | ERC-6909 `Transfer(caller, shard, lp, id, amount)` on the PoolManager: `redeem`, `complete`, `claimOwed` and displacement all pay through `manager.transfer`. Only `redeem` and `displace` also emit a shard event. |
| Every commitment | `Reserved(hook, k, q)`: `reserveUpTo` is the only way a commitment starts |
| The LP's part of an open commitment | `partOf(hook, k, lp)` and `commitmentOf(hook, k)` at the snapshot |
| Lending | `sleeve()` is the zero address on Sepolia, so lending is off |
| **Per-LP settlement result** | **No event.** `_settle` changes balances silently. |

Because settlement emits nothing per LP, a per-trade earnings history cannot be rebuilt from logs. With lending off, an
account's balances change only through deposits, payouts and settlements. So the **net** settlement result over the
scanned blocks is exact by accounting identity:

```
pUSD:  free0 + committed + owed0 + paid0 - deposited0     (committed counted at the pUSD it took)
pETH:  free1 + owed1 + paid1 - deposited1
```

It is reported in token quantities, per token, never as one "earnings" number. It mixes recycles (pUSD back, a gain or
loss against the funding), in-kind recoveries and leaver releases (pUSD exchanged for pETH: a conversion, not
necessarily a loss) and lapses (zero). It is shown only when every log range, header and block was read; otherwise the
app says which blocks are missing and shows nothing.

## 2. SDK additions (`sdk/src/live02-lp-portfolio.ts`)

- **`getLive02LpPortfolio(releases, lp)`** reads everything at one block:
  - Capital in non-overlapping parts per token: unlocked, queued exit, committed (pUSD), unclaimed leaver payment. They
    add up to the position.
  - The exact `redeem(100%)` simulation. The part of the unlocked balance held back by unexpired lots
    (`maturityRestricted`) is reported separately; it overlaps "unlocked" and is never added.
  - Lots rebuilt from `Deposited` logs. They are marked `verified` only if their unexpired reference value equals
    `lotFloor` exactly at that block.
  - Exposures from `Reserved` logs and `partOf`. They are marked `verified` only if the parts add up to the committed
    balance.
  - The net settlement result (above), or `incomplete` / `unsupported` (if a lending sleeve existed).
  - pUSD-equivalent values only at the oracle reference of the same block, and only when it is valid there and within
    the hook uncertainty limit. The adapter reverts when its sources are stale; that is reported as a refused price
    (`reference-invalid`), not as a read failure. The fixed admission reference (1 pETH = 3,000 pUSD) is never used
    as a price.
  - Logs are scanned with the discovery scanner, generalised to any filter (2,000-block ranges, retry, split to 125,
    gaps reported), then deduplicated and checked against canonical headers.
- **`planLive02Deposit`** returns every deposit step with `required` taken from wallet state. It reuses claims
  already held (mints only the shortfall) and existing allowances, uses exact amounts, and flags below-minimum and
  short balances. Rebuilt after any interruption, it asks only for what is still missing.
- **`planLive02ClaimConversion`**: the ERC-6909 gateway allowance (only if missing), then the conversion.
- **`eligibleWithdrawalFraction(share, unlocked, instant)`** turns "x% of what you can withdraw now" into the contract's
  `redeem` fraction (ppm of the unlocked balance). A smaller request is paid in full rather than scaled by the floor,
  so it pays about x% of the eligible amount. A 400-case property test against a port of `_want`/`_limit`, with the
  floor binding in many cases, measured the payout at no more than 1 raw unit over the exact share and at most about
  one ppm of the unlocked balance under it. It never exceeds the eligible amount. The preview simulation of the
  chosen fraction is what the app shows.
- **`previewLive02Withdrawal`**: the exact claims a `redeem(f)` pays at one block.
- **`planLive02Approvals(..., cap?)`** (trading): optional explicit cap, at least the trade's maximum payment and at
  most the wallet balance. Exact stays the default. The return shape is unchanged.

A read-only check against public Sepolia (block 12,269,184, no transaction) for the existing public LP
`0xac0a…6e36` returned the following:

- The lot list reproduced `lotFloor`.
- The two open exposures, replacement Hook A #2 and Hook B #2 (59.325565 + 15.384615 pUSD), reconciled exactly to
  the committed 74.71018 pUSD.
- The scan was complete in 10 log requests.
- Net settlement was −271.180841 pUSD / +0.174841763220136926 pETH, which is what in-kind recoveries produce.

## 3. Liquidity view

All amounts come from one verified snapshot, named by block at the top.

- **Summary tiles.** Position, withdrawable now, committed to open trades, next maturity. Token quantities are shown
  separately; a combined value appears only at a valid oracle reference, with the method and status stated.
- **Capital allocation.** One thin segmented bar per token (unlocked, queued exit, committed, leaver payment), each
  part listed with its amount and share. The maturity hold is a separate textured bar on the same scale, labelled
  "part of Unlocked, not added". The palette is categorical slots 1–4, dark steps, validated against the panel surface
  with the dataviz validator: all checks pass, worst adjacent CVD ΔE 8.4, so every part is also named in text.
- **Deposit lots.** Each lot shows its own deposit block, deposit and maturity time, remaining time and a progress bar.
  Countdowns use the newest verified block timestamp, never the device clock. The text says a matured lot is not
  automatically withdrawable.
- **Maturity vs commitments.** A disclosure explains that the holding period ends on its own, while committed capital
  returns only when its trade settles, possibly as pETH.
- **Open trades your capital funds.** Release, hook, quote, state, deadline, your part, and your in-kind share now
  (rounded down). After the deadline, "Recover in kind" opens the existing recovery review.
- **Earnings,** in four separate rows:
  - the verified net settlement result, with its block range and scope;
  - change in market value: "Not computed" (needs historical prices);
  - lending income: "None", because the deployment has no lending sleeve (read at the snapshot block);
  - research results: "Not realized", with a link to the simulations.

  A disclosure lists the deposits and payouts found and whether the scan was complete.

### Guided deposit

1. The user picks the assets (pUSD and/or pETH) and enters amounts. Below-minimum and short balances are explained
   before any wallet request.
2. The plan lists only the required steps, in plain words. Technical names, contract addresses and the wallet
   snapshot block are under "Advanced details". Steps already satisfied show "Already in place"; claims already held
   are used first, and a "Deposit my claims" shortcut appears when the wallet holds claims.
3. Each step is one review inside the Liquidity page. The existing transaction manager re-verifies the contracts,
   preflights and simulates, then waits for an explicit wallet confirmation and a verified receipt. The next step
   appears only after the receipt is verified and balances are read again.
4. A final **verify** step waits for a new portfolio snapshot that contains a lot from the deposit transaction, then
   shows its maturity: block time + 86,400 s.
5. The unfinished plan (amounts and confirmed step hashes, nothing else) is kept in `localStorage` per chain and
   account. After a reload or reconnection, the remaining steps are rebuilt from chain state; another account never
   sees it. A transaction restored after a reload rejoins its panel instead of waiting on the Wallet page.
6. "Forget this deposit plan" explains that confirmed approvals and claims stay in the wallet. A rejection says that
   nothing was sent and that confirmed steps and tokens are unaffected.

### Withdrawal and claims

- **Withdraw.** The panel shows:
  - free balance;
  - eligible now (the simulation);
  - held by maturity, until when (block time);
  - committed to open trades, with the earliest deadline;
  - queued-exit locks and unclaimed leaver payments, when present;
  - the transactions needed and the ETH balance for gas.

  The user picks 25/50/75/100% or a custom share of the eligible amount. The payout is simulated before review and
  simulated again at review. When nothing is eligible, review is disabled and the panel says why. After confirmation
  the panel shows the claims paid and links to conversion.
- **Convert claims to tokens.** Available at any time, without a withdrawal. The gateway's ERC-6909 allowance is
  requested only when missing (exact amount), then the conversion.

### Optional bounded trading approval

The trade guide offers **Exact (recommended)**, which is the default, or **Custom cap**. A custom cap must cover the
trade's maximum payment and may not exceed the wallet balance; otherwise no approval is offered. The guide shows
amount, token, spender address and expiry. It states that only the Permit2 authorization expires, after 30 minutes,
and that the ERC-20 allowance to Permit2 has no expiry. There are no unlimited approvals, and `validateLive02Trade`
and the manager's checks are unchanged.

### Errors

Plain messages, with the original text under Details, cover:

- insufficient balance and below-minimum deposits;
- steps out of order (a missing allowance);
- wallet rejection and interrupted deposits;
- existing claims;
- unmatured deposits and outstanding commitments;
- a failed withdrawal simulation;
- shard admission limits (`ShardFull`, `PendingCap`, `LotCap`);
- wrong network;
- RPC outages: the last verified snapshot stays, labelled with its block;
- stale or refused prices: no combined value, quantities unaffected.

## 4. Validation

| Check | Result |
| --- | --- |
| `npm --prefix sdk test` | 51/51: 36 existing and 15 new. The new tests cover: a new LP; a mature LP; multiple lots with different maturities and the `lotFloor` cross-check; partially committed liquidity, with exposures that must reconcile; negative and verified settlement; lending, gaps and reorgs withholding the result; stale, uncertain, refused and unreadable prices; simulation failure; withdrawal preview; deposit plans after an interruption at each step; claims reuse; minimum and balance shortfalls; claim conversion with missing and sufficient allowances; the eligible-share mapping (400-case property test with a binding floor); the bounded cap. |
| SDK `typecheck`, `abi:check`, `examples:check`, `build` | Pass (exit 0) |
| Live app `npm test` | 58/58: 50 existing, of which 3 LP view tests were rewritten for the portfolio shape with the same assertions (block-time countdowns, no rewind by an older block, mature tag, distinct loading, error and no-position states), and 8 new. The new tests cover: capital parts and the separate maturity hold; valuation only at a valid oracle; the four earnings rows and the incomplete scan; multiple lots and exposure reconciliation; the withdraw panel and its explanations; per-account draft storage; restored-transaction routing; bounded cap UI. |
| Live app `npm run build` | Pass (the existing single bundle is over Vite's 500 kB advisory size) |
| Website `npm test`, `npm run lint`, `npm run build` | 14/14 (the docs API test checks every new function name is a real SDK export), clean, pass |
| `test:e2e:lp` (new) | **26/26 steps**, 22 screenshots, fork of Sepolia block 12,269,854 ([results](../../data/ux03/journeys/lp-results.json)) |
| `test:e2e:guided` | 14/14 ([results](../../data/ux03/journeys/guided-results.json)) |
| `test:e2e:fork` | 15/15 ([results](../../data/ux03/journeys/fork-results.json)) |
| `test:e2e:judge` | 16/16 ([results](../../data/ux03/journeys/judge-results.json)) |
| Solidity | No diff from `08acfb9` under `src`, `test`, `script`, `foundry.toml` or `lib` |
| Read-only Sepolia portfolio | [`data/ux03/sepolia-readonly-portfolio.json`](../../data/ux03/sepolia-readonly-portfolio.json); see section 2 |

All four journeys ran with no console errors and no blocked external requests. The LP and guided journeys used
publicnode as the fork source. The first fork and judge runs on publicnode crashed in their unchanged warm-up read
(`pruned history unavailable`, before any browser step) and passed on their default source, the Tenderly gateway.
The LP journey's 27 `InsufficientSources` reverts are the price adapter failing closed after the fork-only time
advances. Its 87 `pruned history unavailable` replies were retried or split by the scanner.

**Fork-only time advances (LP journey):** 7,200 s (second deposit), 79,099–79,103 s (first lot matures), about 7,232 s
(second lot matures). They are recorded in the results file, and screenshots after them carry a fork-only label.

**How the existing journeys changed.** No assertion was removed:

- deposit, withdrawal and claim reviews are signed inside Liquidity;
- the new lot's maturity is asserted from the chain-verified deposit row instead of the receipt view;
- the early-withdrawal refusal is asserted before any review (eligible zero, review disabled, reason shown);
- the 0% input error is checked on desktop while a withdrawal is possible, because review is disabled when nothing is
  eligible;
- the below-minimum message is matched in plain words, and the original text is still checked.

**Found and fixed during validation:**

- A reload that landed between a verified LP receipt and the automatic advance left the confirmed result parked on the
  Wallet page. A restored LP transaction now rejoins its panel.
- The adapter's fail-closed revert was labelled as an unreadable price. It is now a refused price (commit
  `a9eeed3`).

## 5. Screenshots

`data/ux03/screenshots/`, from the LP fork journey. Screenshots taken after a fork-only time advance carry a visible
orange label added by the test script, not by the app.

| State | File |
| --- | --- |
| Existing public LP: mature, two open trades, verified net settlement (read-only) | `desktop-lp-existing-public.jpg` |
| New LP, no position | `desktop-lp-new.jpg` |
| Guided deposit plan | `desktop-deposit-plan.jpg` |
| Resumed after a reload | `desktop-deposit-resumed.jpg` |
| Wallet rejection | `desktop-deposit-rejected.jpg` |
| Deposit verified with maturity | `desktop-deposit-verified.jpg` |
| Before maturity, withdrawal not offered | `desktop-withdraw-before-maturity.jpg` |
| Partially committed liquidity | `desktop-lp-committed.jpg` |
| Two lots, different maturities | `desktop-lp-two-lots.jpg` |
| First lot mature, stale price | `desktop-lp-partially-mature.jpg` |
| In-kind recovery, negative pUSD settlement | `desktop-lp-settlement.jpg` |
| 50% withdrawal preview | `desktop-withdraw-preview.jpg` |
| Claims: missing approval, then converted | `desktop-claims-plan.jpg`, `desktop-claims-converted.jpg` |
| Full withdrawal | `desktop-withdraw-full.jpg` |
| Deposit from existing claims | `desktop-deposit-existing-claims.jpg` |
| RPC outage, last verified snapshot kept | `desktop-lp-rpc-down.jpg` |
| Wrong network | `desktop-lp-wrong-network.jpg` |
| Tablet 820 px | `tablet-lp.jpg`, `tablet-withdraw.jpg` |
| Mobile 390 px | `mobile-lp.jpg`, `mobile-withdraw.jpg` |

## 6. Findings and limitations

- **No per-trade LP earnings.** Settlement emits no per-LP event, so the app shows a net result over the scanned blocks,
  not a list per trade. Change in market value is not computed.
- **In-kind shares are rounded down** (floor of pool × part / funded); the shard's largest-remainder split can give one
  more raw unit.
- **Unclaimed leaver payments** (`owedTo`) are shown, but `claimOwed` is not offered in the app.
- **Scan cost grows with the chain:** two log queries per 2,000 blocks per refresh (10 requests at block 12,269,184).
  The portfolio is read at most every five minutes, after every LP receipt, when a lot matures in block time, and on
  "Refresh balances".
- **Fork source flakiness (test infrastructure).** publicnode intermittently answers `eth_getLogs` for early blocks with
  `pruned history unavailable`. The final LP journey run met 87 such replies; the scanner retried or split them, and every
  settlement result it displayed came from a complete scan (asserted). The harness does not record which scan each
  error belonged to. The fork and judge journeys crashed in their unchanged `getLive02Lp` warm-up on the same error
  and passed on their default fork source (see Validation). If a public RPC prunes these logs, the live app shows the
  settlement result as incomplete rather than wrong.
- **Pre-existing harness bug, not fixed here.** `scripts/e2e-guided.mjs` hard-codes pUSD as
  `0x49d5…ecebaa52f9cc39`. The token is `0x49d5…eceaba52f9cc39`, so its fork-only "clear the trader's pUSD approvals"
  step calls an address with no code and does nothing. This matches UX-02's note that the trader's pUSD allowance
  already covered the recycle. Fixing it would make that journey ask for pUSD approvals; the owner should decide.

## 7. Requirements for UX-04

1. **Per-trade settlement attribution.** Index each settlement's per-LP credit. This needs either a shard event (a
   Solidity change, out of scope here) or archive reads of `lpState` before and after every `Recycled` / recovery /
   lapse transaction, which cannot be found from logs for recover and lapse.
2. **Valuation change.** Read the oracle reference at each deposit, payout and settlement block. That needs archive
   access, and a defined policy for blocks where the adapter refuses a price.
3. **Log cache or indexer.** Avoid rescanning from the deployment block on every refresh, and keep history readable when
   a provider prunes old logs.
4. **`claimOwed` action** for leaver payments, with verification by the ERC-6909 `Transfer`.
5. **Queued exits** (`request` / `complete`) are shown as locks but not offered as an action.
6. Fix (or confirm intent of) the guided-journey pUSD address above.

## 8. Commits (local, not pushed)

| Commit | Content |
| --- | --- |
| `152e7df` | SDK: LP portfolio snapshot, deposit and claim plans, eligible-share withdrawals, bounded approval cap, tests |
| `a9eeed3` | SDK fix: adapter revert classified as a refused price |
| `33f18cd` | App: Liquidity portfolio, guided resumable deposit, withdrawal and claims, bounded trading approval, messages, tests |
| `715c5d1` | Journeys: new LP fork journey; fork and judge journeys signed inline |
| (this commit) | Report, evidence, docs portal and README updates |

# UX-04: on-chain indexing, capital analytics and RPC reliability

Branch `feat/frontend-ux-redesign`, continuing from `e3a4dd8`. The submitted revision `08acfb9` is unchanged. No
Solidity, deployment, accounting, risk-policy or transaction-safeguard changes (`git diff 08acfb9 -- src test script
foundry.toml lib` is empty). No public transaction was sent: every transaction in this milestone ran on local anvil forks;
the only public-network traffic was read-only RPC calls (probes, a storage-layout check, the measurements' fork sources).

**Status: PASS (local), with the limitations in §9.**

## 0. Guided-journey pUSD address (fixed first)

`scripts/e2e-guided.mjs` cleared pUSD approvals at `0x49d5…ecebaa…` (no code), so the reset was a no-op and the recycle
reused an existing allowance. The journey now takes token, Permit2, Universal Router and hook addresses from the pinned
replacement manifest; asserts both tokens have code; records the prior allowances (pUSD had 1,033.085986 on both layers);
asserts both approval layers are zero after the reset; and requires the recycle guide to ask for exactly `erc20` then
`permit2` for pUSD, each verified on-chain to equal the reviewed exact amount. Commit `2085c60`; run 15/15
([results](../../data/ux04/journeys/guided-fix-results.json)).

## 1. What the chain lets the app index (event coverage)

| Need | Source | Indexed as |
| --- | --- | --- |
| Deposits, withdrawals, displacement | shard `Deposited`, `Exited`, `Displaced` | `core` stream |
| Commitments started / funded | shard `Reserved`, `Funded` (keyed by hook **address** and quote ID) | `core` |
| Sales (trades) | Hook A `Routed(k, q, a, …)`, Hook B `Sold(k, q, aIn, …)`, both releases | `core` |
| Recycles | hooks' `Recycled(k, aOut, bIn, …)` | `core` |
| Claim conversions | gateway `ClaimsMinted` / `ClaimsRedeemed` | `core` |
| Every change of the shard's physical claims; every payout to an LP | PoolManager ERC-6909 `Transfer` from / to the shard | `claims-out`, `claims-in` |
| A wallet's approvals | ERC-20 `Approval`, ERC-6909 `Approval`/`OperatorSet`, Permit2 `Approval`/`Permit`/`Lockdown` with that owner | `account-<address>` |
| Trader of a sale, payer of a recycle, kind of payout | transaction `from`, `to`, selector | cached per transaction |
| **Recovery, lapse** | **no event, no transfer** | not indexable; only browser-observed receipts |
| **Per-LP settlement result** | **no event** | not indexable (see §5) |
| **Queued exits** (`request`) | **no event, no view** | not indexable (see `LP_ACTIONS_PROPOSAL.md`) |

All streams start at the manifest's `eventStartBlock` (12,259,313). Approvals made before that block are outside the
account stream; the feed says which blocks it covers.

## 2. Incremental index (`sdk/src/live02-index.ts`, `frontend/rc1-dashboard/live/index-store.js`, `history.js`)

- **Persistence.** IndexedDB database `porkfolio-index` (streams, logs, final headers, final transactions, saved
  snapshot, settled-commitment set). If the browser refuses IndexedDB, a session-only memory store is used and the
  Overview says so. No hosted database or backend was needed.
- **Scope.** Stream ID = chain ID + pinned ROUTER-02 manifest hash + stream name + hash of the filter. Another chain,
  deployment, filter or account never shares a stream. Reset clears only this deployment's scope.
- **Coverage.** Each stream stores the block ranges it has scanned completely; a sync requests only
  `[start, tip] − covered`. Each range and its logs are committed in one IndexedDB transaction, so an interrupted sync
  resumes exactly where it stopped. Logs are keyed by transaction hash and log index (duplicates stored once).
- **Reorganizations.** Blocks at or below the `finalized` tag are treated as final. The covered part above it (the
  tentative tail) records the hash of its last block; since each hash commits to its parent, an unchanged hash proves the
  tail unchanged. A changed hash drops the tail's coverage and logs and scans them again. Above `finalized`, the tail's
  hash is read before and after the log read and must match; every stored log's block hash equals the canonical header.
- **Bounded, adaptive requests.** Ranges start at 2,000 blocks, double after success up to 50,000, halve after a
  failure down to 125; at most 40 log requests per stream per sync. A range that still fails is reported as a gap (by
  block numbers and reason class) and retried next sync; it is never skipped or filled in.
- **Shared incremental path.** When every stream only needs a short new tail, the tip hash is read once before and once
  after the streams' concurrent log reads, and each block header once (commit `0ffaee8`).
- **Historical, not authoritative.** Cached data feed only display. Trade and LP reviews still verify the deployment,
  read state at a fresh block, simulate and verify receipts exactly as before; `tradableSnapshot` never hands a stale or
  saved snapshot to trading.
- The LP portfolio and commitment discovery take their logs from the index (new `history` option, tests prove identical
  results to their own scans), so they no longer rescan from the deployment block on every refresh.

## 3. Activity (`activity.js`)

One compact row per transaction: type, title, hook and release, quote ID, token amounts with direction, block time,
status, provenance and an explorer link. Filters: type, hook (A/B/none), status (confirmed/pending/reverted) and date
(24 h, 7 days, all).

- On-chain rows: trades and recycles the wallet **sent**, its deposits, withdrawals, payouts (queued-exit completion and
  leaver claims named from the selector), claim conversions and approvals.
- Receipts confirmed in this browser are merged into the on-chain row by transaction hash ("On-chain · This session" /
  "· Saved in this browser · re-verified"), never shown twice. A browser receipt without a matching log stays a separate
  row with its reason: reverted (no logs), recovery/lapse (no event exists), newer than the indexed blocks.
- Commitment **status** (open, expired, recycled, "recovered or released (no event records which)") is a separate
  section, read from the shard; it is inferred state, not a transaction list. Recorded deployment evidence stays in its
  own disclosure.
- The page states that relayed or smart-account trades are not found (the trader is the transaction sender) and that
  recoveries, lapses and reverted transactions appear only when this browser saw the receipt.

## 4. Shared liquidity analytics (`analytics.js`, Overview)

- **Shared capital, at one verified block:** fundable now, committed to open trades, LPs (of 32 slots), open
  commitments; committed vs free pUSD (utilization) with fundable capacity drawn on a separate row as "part of free
  pUSD, not added"; per-token composition of the physical claims (LP unlocked, queued exits, open commitment pools,
  leaver payments, unallocated). The parts are non-overlapping and must add up to the physical balance; if any part
  would be negative the bar is withheld. pUSD and pETH are never added; the only combined figure is the existing hero
  value at a valid oracle mid.
- **Hook A and Hook B on one reserve:** pUSD each hook drew from the shared reserve (one bar), per-hook trades, pUSD paid,
  pETH received, fills, recycles and open commitments, and trades per period stacked by hook; table view. Totals are
  keyed by hook address, so quote #2 on Hook A and on Hook B are different trades.
- **Reserve balances over time:** pUSD and pETH on separate charts, rebuilt from every ERC-6909 transfer into and out of
  the shard, shown only when the rebuilt balances equal `balanceOf` at the sync block exactly with no missing blocks.
  Committed capital and utilization over time are **not** shown: recovery and lapse change them without any event.
- **Periods** 24 h / 7 days / all appear only when the index is complete and reaches back the whole period. On
  2026-12-04 the deployment's history spans about 44 hours, so 7 days is not offered.
- States: indexing (with progress), incomplete (names the missing blocks, withholds history), stale or saved snapshot
  (block and time), oracle refused (separate from connectivity), empty period.
- Colours: categorical slots 1–5 of the validated dark palette; `validate_palette.js` on surface `#181518`: all six
  checks pass (worst adjacent CVD ΔE 8.4, normal-vision ΔE 19.8). Every mark has a hover/focus tooltip and every chart a
  legend or caption plus a table view.

## 5. LP settlement analytics

The UX-03 verified net result per token is kept and is now computed from the index (the UX-04 journey checks it equals a
full direct scan: −271.180841 pUSD / +0.174841763220136926 pETH for the public LP on the fork).

Per-trade attribution was investigated (`sdk/scripts/investigate-lp-attribution.mjs`, read-only): binary-search each
commitment's settlement block with archive `commitmentOf` reads, then difference the LP's holdings (`lpState`, `owedTo`)
across that block, netting its own deposits and payouts in the block. For the public LP `0xac0a…6e36` (read-only, Tenderly
archive, block 12,271,641; [data](../../data/ux04/lp-attribution-investigation.json)):

| Commitment | Settled in block | How | LP result |
| --- | --- | --- | --- |
| legacy Hook A #1 | 12,261,857 | recovered or lapsed (no event) | −60.549542 pUSD, +0.038461538314952058 pETH |
| legacy Hook B #1 | 12,261,869 | recovered or lapsed | −153.846154 pUSD, +0.097918686343810508 pETH |
| legacy Hook A #2 | 12,262,384 | recovered or lapsed | −59.268859 pUSD, +0.03846153856137436 pETH |
| legacy Hook A #3 | 12,262,494 | recycled | +0.300458 pUSD |
| legacy Hook B #2 | 12,262,569 | recycled | +0.294052 pUSD |
| replacement Hook A #1 | 12,266,756 | recycled | +0.098038 pUSD |
| replacement Hook B #1 | 12,266,786 | recycled | +0.749769 pUSD |
| replacement Hook A #3 | 12,267,821 | recycled | +0.430291 pUSD |
| replacement Hook B #3 | 12,267,883 | recycled | +0.071046 pUSD |
| replacement Hook A #4 | 12,267,922 | recycled | +0.445562 pUSD |
| replacement Hook B #4 | 12,267,938 | recycled | +0.094498 pUSD |

Two of the LP's 13 commitments were still open at that block. The eleven results add up **exactly** to the verified
net result (−271.180841 pUSD, +0.174841763220136926 pETH), no two of the LP's commitments settled in the same block, and
the run took 359 archive requests.

Conclusion: per-commitment LP results **can** be rebuilt without a contract change, but only from archive state.
publicnode, the primary, keeps about 4,600 blocks of state; the Tenderly gateway serves archive state but rate-limits
bursts (HTTP 429 "Request exceeds defined limit" twice today; the script now sends one request at a time). It is
therefore **not shipped** in the app: the Liquidity view keeps the verified per-token net result. Ambiguity remains
possible when two of an LP's commitments settle in one block (detected and flagged by the script). A protocol event per
settlement would make this cheap and exact (see §9).

Separated rows stay as in UX-03: settlement result (verified net), change in market value (not computed), lending
income (none: the deployment has no sleeve), research simulations (not realized).

## 6. RPC reliability (`sdk/src/live02-transport.ts`, `read.js`)

Measured first (§7). Findings before the change: no retries; identical concurrent and repeated reads; every LP and
discovery refresh rescanned all logs from block 12,259,313; and publicnode, the only endpoint, now answers
`pruned history unavailable` for logs below ~12,259,733 and state older than ~4,600 blocks, so on 2026-12-04 the live
app could not complete an LP settlement result or an activity search at all.

- **Endpoints.** Primary publicnode; secondary the Tenderly public gateway, used only after it proves chain ID 11155111,
  the manifest's anchor block hash and the exact runtime code of the shard and replacement router. Both are
  credential-free (unit-tested). Probed and rejected: drpc (free plan refuses Sepolia), 1rpc (50-block log limit, 429),
  rpc.sepolia.org (HTML), Blast (retired), subquery and therpc (unreachable).
- **Retries.** Rate limits and unavailability are retried twice with exponential backoff and jitter (rate limits wait
  twice as long); reverts, range errors and history errors are not retried on the same endpoint.
- **Deduplication.** Identical concurrent reads share one request; writes are never shared or retried. Batching stays
  JSON-RPC batches of 8 per endpoint.
- **Consistency.** State reads stay on one endpoint per attempt; when it fails, the next attempt runs entirely on the
  next verified endpoint (the primary is preferred again after 30 s). Only self-identifying reads (logs, blocks,
  transactions: checked against block hashes) and history errors fail over inside one call. A snapshot whose block hash
  changed during the read is discarded.
- **Stale data.** An unreachable RPC keeps the last verified snapshot with its block and read time; a reload during an
  outage shows the snapshot saved in this browser, labelled as not current and not usable for transactions. Only a
  deployment that answers differently from the manifest discards it. Oracle refusal (adapter revert), unreadable oracle,
  expired and too-uncertain references are reported separately from chain connectivity.
- Found and fixed: a failed LP portfolio read said "Retrying automatically" but waited five minutes; it now retries at
  the next one-minute wallet refresh.
- The wallet now reuses the Overview reader's deployment verification instead of verifying separately.

## 7. Measurements (before vs after, same conditions)

`scripts/measure-rpc.mjs` drives the production build in headless Chrome against an anvil fork of block 12,270,832 with
the public LP `0xac0a…6e36` (read-only wallet), counting every JSON-RPC call at the browser's network boundary. "Pruned"
runs make the primary answer `pruned history unavailable` below block 12,259,733, as publicnode did on 2026-12-04.
Before: app code at `e3a4dd8` (measured before any app change). After: final code. Raw data in
[`data/ux04/measure/`](../../data/ux04/measure/).

| Phase (calls / HTTP requests) | Before | After | Before, pruned | After, pruned |
| --- | --- | --- | --- | --- |
| Overview, cold load | 114 / 22 | 115 / 24 | 114 / 22 | 115 / 24 |
| First 130 s on Overview (after: includes the one-time history build) | 58 / 12 | 173 / 56 | 58 / 12 | 180 / 60 |
| Next 130 s, steady state (two 60 s refreshes) | 58 / 12 ¹ | 82 / 28 | — | 82 / 28 |
| Connect account, open Liquidity and Activity | 117 / 28 | 149 / 38 | 174 / 49 (54 errors) | 156 / 39 |
| Reload (same browser profile) | 300 / 52 | **238 / 43** | 356 / 67 | **241 / 45** |
| `eth_getLogs` in that reload | 18 | **4** | 75 | **8** |
| Identical repeated calls in that reload | 107 | 69 | 133 | 53 |

| Timing (ms) | Before | After | Before, pruned | After, pruned |
| --- | --- | --- | --- | --- |
| Overview live, cold | 798 | 801 | 608 | 791 |
| LP view resolved after connecting | 6,590 | **1,781** | 6,598 | **1,773** |
| LP view resolved after reload | 257 | **7** | 2,027 | **8** |
| LP settlement verified / activity complete | yes / yes | yes / yes | **no / no** | **yes / yes** |

¹ The baseline had no history, so its first idle phase is already steady state; the steady-state phase was added to the
script for the after runs.

Reading: the index removes the full rescans (log reads per reload 18 → 4, 75 → 8 with pruning) and makes the LP view
about 3.7× faster cold and near-instant on reload; on a provider that prunes history, LP settlement and activity go from
never complete to complete. The cost is keeping the history current: about 24 more calls per 130 s in steady state
(58 → 82, +41 %) and a one-time history build of about 90 calls on a new browser profile (173 − 82 in the first
130 s). Cold Overview is unchanged. Timings come
from one run per configuration on a shared machine; treat differences under ~0.5 s as noise.

Conditions that differ: the forked block's oracle sources were fresh during the before runs and stale during the after
runs (fork blocks carry wall-clock timestamps, and the after runs were ~2.5 h later), so the after runs include the
adapter's fail-closed reverts (1–2 per phase). Live-network measurement was not run, to avoid load on public endpoints
beyond the probes above.

## 8. Validation

Full log: [`data/ux04/validation.log`](../../data/ux04/validation.log) (HEAD `e323ffd`).

| Check | Result |
| --- | --- |
| `npm --prefix sdk test` | 78/78 (51 existing + 27 new: index 13, transport 7, history 5, portfolio and discovery equivalence 2) |
| SDK `typecheck`, `abi:check`, `examples:check` (includes `build`) | exit 0 |
| `npm --prefix sdk run test:fork` | 5/5 |
| Live app `npm test` | 69/69 (58 existing + 11 new). Two existing tests were changed with the same intent: the activity test asserts the new "Your commitments" section instead of the old "Found on-chain" heading; the transport test asserts the failover client's public, credential-free endpoints instead of a single `transport.url`. (Commit `ea4286a`'s message says three; it is two.) |
| Live app `npm run build`, `abi:check` | pass; the live bundle is 681 kB (188 kB gzip), over Vite's 500 kB advisory, as before |
| Website `npm test`, `lint`, `build` | 14/14, clean, pass |
| Solidity | no diff from `08acfb9` under `src`, `test`, `script`, `foundry.toml`, `lib`; Foundry suite not re-run (nothing it covers changed) |
| Palette | `validate_palette.js` dark, surface `#181518`: all checks pass |

**Browser journeys (isolated anvil forks of Sepolia, final code):**

| Journey | Result | Fork block |
| --- | --- | --- |
| `test:e2e:ux04` (new) | **11/11**, 16 screenshots, 0 console errors, 0 blocked requests | 12,271,404 |
| `test:e2e:guided` | 15/15 | 12,271,256 |
| `test:e2e:lp` | 26/26 | 12,271,487 |
| `test:e2e:fork` | 15/15 | 12,271,316 |
| `test:e2e:judge` | 16/16 | 12,271,316 |

Results: [`data/ux04/journeys/`](../../data/ux04/journeys/). The UX-04 journey proves: history built through the
verified secondary while the primary refuses old blocks; per-hook trades and pUSD volume equal an independent count of
the same hook logs read straight from the node (Hook A 5,443.991931 pUSD, Hook B 6,600 pUSD); one row per transaction;
hook filter; an approval confirmed in the browser and found in the logs appears once with both labels; after a
fork-only `anvil_reorg` the replaced approval disappears and the cache reports the handled reorganization; a reload reads
4 log ranges instead of 12; LP settlement from the index equals a full direct scan (−271.180841 pUSD,
+0.174841763220136926 pETH); wrong network hides the feed and another wallet sees only its own rows; during an outage the
last verified snapshot stays with block and time, trading has no market data, and a reload shows the saved snapshot;
with the secondary down and the primary pruned, the missing blocks are named and historical charts withheld; no
horizontal overflow at 820 and 390 px.

**Not first-time passes; what failed on the way, and why:**
- Guided, LP: the fork block first used (12,270,832) fell in a window where the price adapter refused a price
  (`InsufficientSources`); trading journeys were moved to the current finalized block. Not a code issue.
- Guided, LP, judge: in their simulated outages the app now tries the secondary endpoint, which the older harnesses did
  not route (console error from a blocked request). The harnesses now answer both URLs from the fork and take both down.
- Judge: two assertions changed with the new UI: the feed writes "Hook B · Replacement · #5" (was "Replacement · Hook B
  · #5"), and a reload during an outage now shows the saved stale snapshot instead of an empty "Unavailable" page (the
  required UX-04 behaviour).
- LP: "Refresh balances" right after the deposit's own verification read the same latest block (correct: the
  portfolio is read at the index's newest block); the helper now mines one fork block first. This run also found a real
  defect, fixed before the final runs: a forced refresh could join a sync that started before the receipt.
- UX-04 journey: three runs stalled when anvil stopped answering every request for minutes (last log line an upstream
  `eth_getCode`); the shared harness now gives anvil 4 × 15 s upstream retries instead of 8 × 45 s. Other failed runs
  were my own journey's timing (two waits added), a BigInt in a log line, and a hidden-text check.
- One LP diagnostic run timed out waiting for "live" after a reload before the unanswered-request tracking existed;
  the cause was not captured. It did not recur in the final runs.
- A stray anvil from a failed run held a port once (older scripts only send SIGTERM); the final runner kills leftovers.

**Screenshots** (`data/ux04/screenshots/`, from the final UX-04 run): `desktop-overview`, `desktop-overview-indexing`,
`desktop-shared-capital`, `desktop-hook-activity` (with a hover tooltip), `desktop-reserve-history`, `desktop-activity`,
`desktop-activity-hook-b`, `desktop-activity-reconciled`, `desktop-lp-settlement`, `desktop-overview-stale`,
`desktop-overview-restored`, `desktop-history-incomplete`, `tablet-overview`, `tablet-activity`, `mobile-overview`,
`mobile-activity`. All are fork-only states; the oracle-refused note in several of them is the real adapter state at the
forked block.

## 9. Limitations and UX-05 recommendations

**Limitations (current release, no contract change):**
- Recovery, lapse and per-LP settlement emit no event: recoveries appear in Activity only from this browser's receipts;
  historical committed capital and utilization are not shown; per-commitment LP results need archive state (§5).
- Queued exits cannot be listed through the ABI (`request` has no event or view); `claimOwed` is feasible now. See
  [`LP_ACTIONS_PROPOSAL.md`](LP_ACTIONS_PROPOSAL.md).
- Trades sent through relayers or smart accounts are not attributed to the user.
- The secondary endpoint is a public gateway with burst rate limits; there is no third endpoint. Keyless public
  endpoints with full history were scarce (§6).
- Steady-state RPC calls rose ~41 % to keep history current. The history build on a new browser profile costs about
  90 calls once.
- While offline, historical charts are not drawn from the cache (they need a completed sync); the saved snapshot is.
- The IndexedDB store itself is exercised in the browser journey (persistence across reload, reset), not by unit
  tests (Node has no IndexedDB); its in-memory counterpart shares the index tests.
- Fork journeys depend on the Tenderly gateway as fork source and were intermittent under today's load (above).
- Timings are single runs on a shared machine.

**Recommendations for UX-05 (each needs owner approval):**
1. Implement `claimOwed` (proposal §2) and decide on queued exits.
2. Per-commitment LP results from archive reads, computed lazily per LP and cached once final (§5); or a protocol
   release that emits per-settlement events, plus `ExitQueued`/`ExitCompleted` and recovery/lapse events.
3. Reduce steady-state cost: skip the history sync when the tip has not advanced past the last synced block and the
   page is not visible; read open-commitment state only for commitments whose deadline or events changed.
4. Draw cached historical charts while offline, labelled with the cache's last block.
5. A second archive-capable public endpoint (or an owner-run read endpoint without browser-exposed credentials) to
   reduce reliance on one rate-limited gateway.
6. Code-split the live bundle (681 kB).

## 10. Commits (local, not pushed)

| Commit | Content |
| --- | --- |
| `2085c60` | Guided journey: manifest addresses, proven pUSD approval reset |
| `20e6840` | Shared fork harness and RPC measurement, with the pre-UX-04 baseline |
| `cb0e2c8` | SDK: incremental log index, failover transport, history derivations; portfolio and discovery `history` option |
| `0ffaee8` | SDK: shared tail check for incremental multi-stream syncs; feed wording |
| `ea4286a` | App: IndexedDB cache, activity feed, shared-capital analytics, RPC failover and stale snapshot handling |
| `29a7270` | Journeys: UX-04 journey; older journeys route the secondary RPC |
| `e323ffd` | Harness diagnostics and stability fixes from the journey runs |
| (this commit) | Report, proposal, LP attribution investigation, measurements, journey results, screenshots |


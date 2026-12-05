# UX-05 — Glass visual design implementation

Branch `feat/frontend-ux-redesign`, on top of the v2 design reference (`afa402e`). Frontend only: no Solidity, SDK, contract,
deployment or manifest change. Nothing was pushed, deployed or published; no public transaction was sent.

## 1. What was asked and what the spec was

- **Visual specification:** the v2 reference (`docs/ux05/design-reference/`: `kit.css`, `mockups.js`, 26 frames, guide PDF).
- **Functional specification:** the addendum names "the existing UX-05 implementation prompt" as authoritative for
  functionality, reliability, security and validation. No such prompt exists in the repository or in earlier sessions;
  the only UX-05 documents are the design-reference brief and the v2 guide's own rules (Acceptance and Handoff pages,
  Design 11 states), plus the UX-04 report's "Recommendations for UX-05". This implementation used, as the functional
  spec: the v2 guide's "Rules the interface must keep" and "Acceptance" pages, the addendum's correctness list, and the
  release gates used for UX-01…UX-04 (unit tests, SDK tests, ABI check, builds, replay check, fork journeys). The UX-04
  recommendations (claimOwed, queued exits, archive LP results, code splitting) each need owner approval and were not
  implemented. **Owner action:** confirm whether a separate UX-05 functional prompt was intended.

## 2. Architecture of the change

| Area | Before | After |
| --- | --- | --- |
| Styles | `styles.css` (replay) + three stacked layers in `live.css` | `live.css` rewritten as the UX-05 system: kit tokens, dark glass, pink glass, coin, buttons, chips, recessed fields, kv, bars/hatch, charts, dialogs/sheets, banners, skeletons, responsive rules, opaque fallbacks. `styles.css` untouched (the RC1 replay keeps its look); its variables are remapped |
| Shared pieces | inline markup | `ui.js`: icons (24 grid, 1.7 stroke), token badges, coin, hook tag, chips, banners, cut-toward-zero number display, UTC times |
| Transaction flows | inline under the quote / on the Wallet page | `dialogs.js`: native `<dialog>` + `showModal()`; bottom sheets ≤ 760 px |
| Overview | hero + capital panel + hook panel + history | v2 layout: pink hero with coin, "One reserve, two hooks" diagram, metric strip, allocation, reserve balance, trading activity, network snapshot |
| Trade | form + inline guide | ticket (strategy cards, recessed amount wells with balances and Max, quote facts with a live countdown, one CTA), approval/review/receipt dialog, commitment cards |
| Liquidity | tiles + disclosures | pink position hero, allocation with hatched maturity-hold well, maturity / open trades / results columns; deposit, withdraw and claim conversion as dialogs |
| Activity | list + recorded evidence disclosure | wallet / deployment-evidence tabs, type chips, day-grouped rows with icon, signed amounts, status, explorer link, expandable details, Load more |

The dialog layer keeps every element where it was in the DOM: `showModal()` lifts the dialog into the top layer, makes
the page inert and handles Escape, while the panel's delegated click handlers and element IDs (which the fork journeys
use) keep working. Rules: a dialog never opens over a hidden page (the inert page would trap the user); closing it only
hides it — a request being prepared, awaiting the wallet or pending keeps running and the ticket offers **View
transaction**; a panel's dialog comes forward again when its request starts or reaches a result; route changes close
the dialogs of the page being left; focus goes to the dialog on open and back to the opener on close. Requests outside
a guided panel (in-kind recovery and lapse, manual approvals, a request restored after reload) open one body-level
wallet dialog instead of redirecting to the Wallet page.

No data source, SDK call, safeguard or transaction rule changed: quotes are still re-quoted at review, preflight still
re-verifies contracts, simulates and checks the block before the wallet opens, receipts are still verified, approvals are
still exact by default.

## 3. Correctness checks requested by the addendum

Each was checked against the deployed contracts' source (`src/rc/RuleXShard.sol`, `src/rc/RuleXLedger.sol`,
`src/rc2/FairShardHook.sol`) and the SDK, then against the copy on screen.

| Item | Contract / SDK behaviour (observed) | On screen |
| --- | --- | --- |
| Recycling after expiry | `RuleXLedger._recycle` requires only state 2 (filled, unsettled); neither the shard's `recycle` nor `FairShardHook._recycle` checks the deadline. `recover`/`lapse` revert until `block.timestamp > deadline` | Expired cards offer **Recycle** and **Recover in kind**: "Anyone can recover it in kind for its funders. Recycling still works until then." |
| Free vs withdrawable | free = unlocked + queued exit (portfolio); withdrawable = the simulated instant redeem at the snapshot block | Hero shows Free and Committed in tokens and **Withdrawable now** separately; allocation status names the limit |
| 24-hour maturity floor | each lot keeps a value floor at the fixed admission reference (1 pETH = 3,000 pUSD) for 86,400 s of block time from its own block | Hold drawn hatched, "part of Unlocked · not added", with "each deposit keeps a value floor … until it is 24 hours old; the hold shrinks as deposits mature". **Deviation:** the mockup's "stay until the newest deposit is 24 hours old" was wrong and was not used |
| Permit2 vs ERC-20 allowance | the ERC-20 allowance to Permit2 has no expiry; only the Permit2 authorization (30 min window) expires | Request summary: "Expiry · None: an ERC-20 allowance does not expire" for the token step; "Authorization expires · <date> (30 min)" for Permit2; custom-cap copy says which one expires |
| Settlement vs profit | the portfolio's net settlement is per token over the indexed blocks (balances + payouts − deposits) | Results: per-token result, "Change in market value · Not computed", "Not a dollar profit and not an APY" |
| History coverage | the index withholds periods it does not fully cover; reserve history only when it equals `balanceOf` | Periods offered only when covered; "Some history couldn’t be read · History incomplete. Blocks a–b …" banner; "Not shown until history is complete" in place of charts; coverage lines under Activity |
| Oracle-dependent values | pUSD-equivalent needs a valid oracle mid at the block | Hero chip "Oracle mid · valid" or "No valid oracle mid" with "—"; network snapshot "No valid price"; oracle-refused banner keeps chain data live |
| Permissionless recovery | `recover`/`lapse` have no caller restriction | Cards and the quote-ID lookup offer recovery to anyone; the info note says commitments are not owned by the trader |

## 4. Deviations from the visual reference

| Frame | Deviation | Reason |
| --- | --- | --- |
| All | Summary amounts are cut toward zero and marked "≈" (exact value in the tooltip and in every table) | The fixture's round numbers do not exist on chain; live values have 6/18 decimals. Never rounded up |
| All | Status chips show the transaction manager's words ("Confirmed success", "User rejected", "Ready to confirm") | The fork journeys read these words; they are also the verified state |
| 01 Overview | Hero caption also says "Testnet-equivalent value at the oracle mid" | Existing rule and test: the combined value is a testnet equivalent, not USD |
| 01 Overview | Network snapshot adds "Shared funding path" | Execution availability (paused, inactive, no capacity, pricing) was previously visible only in the hook details |
| 01 Overview | One period selection drives both history charts | One shared state; avoids two charts disagreeing about the window |
| 01 / 11 | Without a verified snapshot the hero is dark glass, not pink | Pink glass is reserved for a real lead value (v2 rule) |
| 02 Trade | Step labels stay "Approve token / Authorize trading / Review swap / Confirm" | The guided journey asserts them; the 4-column bar still fits |
| 03 Approval | Two clicks per approval: the step button previews and simulates, then **Approve/Authorize in wallet** opens the wallet | Existing safety rule (explicit preview); the mockup implies one click |
| 04 Review | "Quote valid for" counts down in the dialog; **Back** is offered next to **Confirm swap** | A reviewed request can be abandoned without the wallet |
| 05 Receipt | "Commitment · Hook A · #5 · Open · awaiting settlement" instead of "open until 14:44" | The verified result carries no deadline; the card list shows it |
| 06 Commitments | Commitments stay on the Trade page (no separate route); cards show the discovery limit and a not-owned note | Existing information architecture; no new route was asked for |
| 08 Deposit | Asset choice is two toggles (pUSD, pETH; both = "Both") | Existing form fields that the deposit planner and journeys use |
| 08 Deposit | Steps list every operation (approve, convert, approve claims, deposit, verify) | The planner's real steps, each one wallet confirmation |
| 09 Withdraw | Preview text keeps "Estimated payout … as claims (simulated at block N)" | Journeys compare the preview with the paid amount |
| 10 Activity | Sources ("On-chain", "Saved in this browser · re-verified") stay visible in each row, not only when expanded | The guided journey reads them; they tell the user where a row came from |
| 10 Activity | Hook, status and date filters are selects; type is a chip row | Existing filter form contract |
| 11 States | Rejection, expiry and liquidity texts come from the existing plain-message rules | Single source of user-facing error wording |
| 12 Mobile | In-flow panels have no backdrop blur on phones; the tab bar, top bar and sheets keep it | Measured (§6): blur on every panel roughly doubled to tripled rendering work during scroll |
| 12 Mobile | Top bar has no backdrop blur | A backdrop filter makes the bar the containing block of the fixed tab bar inside it |

## 5. Validation

All commands from the repository root unless noted; all on 2026-12-04, Node 22.21.0, headless Chrome, anvil forks of
Ethereum Sepolia (fork source: the public Tenderly gateway, as in UX-04). Nothing was sent to a public network.

| Gate | Command | Result |
| --- | --- | --- |
| Live app unit tests | `npm --prefix frontend/rc1-dashboard/live test` | **77/77 pass** (69 before UX-05; 8 new in `test/ux05.test.js`; 6 assertions in existing tests updated for the new layout, listed below) |
| SDK tests | `npm --prefix sdk test` | **78/78 pass** |
| ABI check | `npm --prefix frontend/rc1-dashboard/live run abi:check` | pass (generated ABIs match) |
| Live build | `npm --prefix frontend/rc1-dashboard/live run build` | pass (the existing > 500 kB chunk warning remains) |
| RC1 replay check | `node frontend/rc1-dashboard/check.mjs` | **100/100** (replay untouched) |
| Solidity | `forge build`, `forge test` | build ok; **1,134 passed, 0 failed, 177 skipped** (same as the UX-01 baseline; no Solidity changed: `git diff afa402e..HEAD -- src sdk` is empty) |
| Fork journey (APP-05) | `npm --prefix frontend/rc1-dashboard/live run test:e2e:fork` | **pass, 15 steps** (run 2; run 1 failed on a screenshot of a closed dialog, fixed in the harness) |
| Guided journey (UX-02) | `… run test:e2e:guided` | **pass, 15 steps** (final tree; also passed in run 1) |
| LP journey (UX-03) | `… run test:e2e:lp` | **pass, 26 steps** (run 3; run 1 closed-dialog screenshot, run 2 found a real 7 px overflow at 820 px, fixed) |
| UX-04 journey | `… run test:e2e:ux04` | **pass, 11 steps** incl. 820/390 px overflow (run 4; run 1 found the same 820 px overflow, runs 2–3 stopped on fork-source stalls with requests unanswered for ~238 s) |
| Judge journey (DEMO-01) | `… run test:e2e:judge` | **pass, 16 steps** (run 2; run 1 found the liquidity refusal no longer in `#trade-message`, fixed in the app) |
| UX-05 state walk | `… run capture:ux05` | 12 sections, every one passed in at least one run (`data/ux05/capture/*.json`); overflow checked at 1440, 820 (with and without a connected wallet) and 390 px on every page: none |
| Comparison | `… run compare:ux05` | 24/24 sheets in `data/ux05/comparison/` |
| Glass cost | `… run measure:glass` | §6 |

Journey logs (steps only) and per-run summaries: `data/ux05/journeys/`. Full logs, screenshots and anvil logs are under
`cache/ux05/` (git-ignored).

Problems the gates found and that were fixed before the commits: a temporal-dead-zone error in `wallet.js` (shadowed
`status`), horizontal overflow on phone Activity (hidden labels positioned against the page) and at 820 px (header with
a connected wallet; hook totals grid using `1fr` tracks), the liquidity refusal missing from the status line, the
mobile key/value rows stacking (replay stylesheet rule), the rate row printing "≈ ≈", and a duplicated rejection
message.

Test changes (each because the layout moved, not because a rule changed): `ux04.test` reads the raw metric values from
the new metric strip; `live.test` counts "Funding path available" three times (two hook cards plus the network
snapshot); `lp.test` reads lot countdowns from cards instead of table cells and the next maturity from the hero;
`guided.test` reads card amounts as "0.5 pETH → 771.23234 pUSD" with the sentence kept as the accessible label. Journeys:
the guided and judge journeys open the collapsed "Full receipt" before reading receipt text; screenshots of closed
dialogs open them first; `reveal` selects the Activity tab of a hidden panel.

Side-by-side review (24 sheets): layout, proportions, type scale, materials, hierarchy and the designed states match
the frames; the differences are the deviations in §4 and live data (6/18-decimal amounts, real block numbers, real
history). Not compared: the guide's design-system boards (they are the kit itself; token parity is a unit test).

## 6. Glass rendering cost on a phone-sized viewport

`npm run measure:glass` (read-only public Sepolia; nothing sent) — 390 × 844 at device scale 3, 4× CPU throttling, a
scripted 360-frame scroll of the Overview, three runs per variant. Rendering work is the sum of paint, layerize, raster and
draw/composite events in a Chrome trace during the scroll (ms of thread time). Headless Chrome uses software compositing:
compare the variants with each other, not with a phone. Evidence: `data/ux05/measure/glass-performance.json`.

| Variant (Overview scroll) | Rendering work per run, ms | Of which `Display::DrawAndSwap` (run 2) | Frame intervals |
| --- | --- | --- | --- |
| Shipped: no blur on in-flow panels; header tab bar and sheets blurred | 51.9 · 31.4 · 28.4 | 17.1 | 16.7 ms median, 0 frames > 33 ms |
| Kit as drawn: 24 px blur on every glass panel | 118.4 · 87.9 · 79.9 | 66.6 | 16.7 ms median, 0 frames > 33 ms |
| No backdrop blur at all | 21.1 · 29.4 · 49.1 | 9.1 | 16.7 ms median, 1 frame > 33 ms |

- Blurring every panel cost about 2.5–3× the rendering work of the shipped CSS during scroll; the shipped CSS is within
  the run-to-run noise of no blur at all. Hence the phone rule: in-flow panels use a 78 % opaque fill instead of a
  backdrop filter; the fixed tab bar and the dialogs/sheets keep it (they sit over moving content, where the blur is
  visible). Desktop keeps the kit's 24 px panel blur.
- `requestAnimationFrame` intervals stayed pinned at 16.7 ms in every variant (headless frame pacing), so frame rate
  alone does not show the difference; the trace does.
- The sheet-open runs scrolled a sheet whose content was too short to scroll for a read-only visitor, so they recorded
  almost no drawing (< 1 ms) and say nothing about sheets; not repeated with a connected wallet.
- At rest on a phone the only element with a backdrop filter is the tab bar (dialogs are not rendered until opened).

Contrast (WCAG 2.x formula, computed in `test/ux05.test.js` from the built `live.css` tokens; dark glass = 5.5 % rose-white
over the canvas, #181316):

| Pair | Ratio |
| --- | --- |
| Text / secondary / captions on canvas | 18.36 · 10.42 · 5.86 |
| Text / secondary / captions on dark glass | 16.84 · 9.56 · 5.38 |
| Action, confirmed, warning, danger on dark glass | 9.70 · 11.15 · 11.13 · 8.90 |
| Plum on pink glass (lightest · middle · darkest stop) | 13.97 · 10.52 · 6.57 |
| Secondary plum on pink glass (lightest · middle · darkest stop) | 10.12 · 7.62 · 4.76 |
| Button ink on the darkest stop of the primary button | 8.28 |
| Control edge on canvas (non-text) | 4.99 |

The test also requires the app's tokens to equal the kit's, and the SVG chart series to equal the kit's validated series
(rose, iris, jade, amber), so the palette validation behind the guide applies unchanged.

## 7. Findings, residual risks and tests not run

Findings outside this change (reported, not fixed here):
- **Saved snapshot after a cache reset (pre-existing, UX-04; cause found and fixed in UX-05B, §9.4).** After **Clear
  cached history and rebuild**, the Overview snapshot was written to IndexedDB about 39 s after a successful read
  (`data/ux05/capture/walk-outage-rerun.json`, `snapshotStoredMs`). The guess here, that the write queued behind the
  rebuild's own writes, was wrong: the reset deleted the snapshot and the next 60 s poll wrote it again. Going offline and reloading inside that window
  shows "Can’t reach Sepolia" instead of the saved snapshot. Nothing wrong is shown; the saved snapshot is just missing.
- **Fork journeys are sensitive to the fork source.** Several journey runs stopped at different fork-dependent waits
  (LP settlement, live after reload, anvil "fetch failed") that pass on rerun; this matches UX-04's note about the
  Tenderly gateway stalling the fork. Every journey has a passing run listed in §5; failures and reruns are listed too.

Residual risks:
- Dialogs depend on `<dialog>`/`showModal()` and `:has()` (radio cards, toggles); both are supported by current Chrome,
  Safari and Firefox. Older browsers would show radio inputs unstyled; no polyfill was added.
- Headless Chrome only: no real phone, no Safari/Firefox run, no screen-reader session. Focus handling (focus into the
  dialog, Escape, focus return) is implemented by the platform plus `dialogs.js` but was not tested with a screen reader.
- Glass measurements are relative (software compositing). Mobile blur on the tab bar and sheets was kept, not measured
  on a device.
- Side-by-side comparison is visual review by the implementer, not a pixel-diff gate; live values differ from the fixture
  by design.
- The live app bundle is still one 680 kB chunk (UX-04 recommendation 6, not in scope).
- Minor layout nit seen in the comparison: in "Open trades you fund" the hook and release label wraps tightly next to long
  18-decimal in-kind amounts at 1440 px. Fixed in UX-05B (§9.2).
- Intermediate commits were not tested separately; the gates above ran on the final tree.

Not done (each needs owner approval): claimOwed, queued-exit listing, archive-based per-trade LP results, a third RPC
endpoint, code splitting (UX-04 recommendations 1–6).

## 8. Commits (local, not pushed)

| Commit | Content |
| --- | --- |
| `08c062e` | Design system (`live.css`, `ui.js`, `dialogs.js`), app shell and Overview |
| `80e6f5a` | Trade, Liquidity, Activity and transaction dialogs; `test/ux05.test.js` |
| `5c526cb` | Capture, comparison and glass measurement scripts; journey adjustments; README |
| `e43856e` | This report and `data/ux05/` evidence (comparison sheets, capture and measurement results, journey logs) |
| `1a75fd2` | Capture lets a restored request settle before the Liquidity frame |

UX-05B commits are listed in §9.8.

## 9. UX-05B release qualification

Scope as set by the owner. The visual design is accepted in principle; this pass only closes the outstanding
qualification items. Not done, by instruction: claimOwed, queued exits, archive-based per-trade earnings, major
architectural changes. No Solidity, contract, deployment or manifest change. `git diff 08acfb9..HEAD -- src script
foundry.toml` is empty. The Hackathon submission `08acfb9` is still the tip of `main`, and this branch only adds
commits on top of it. All runs were on 2026-12-05 with Node 22.21.0 and headless Chrome. Fork runs used anvil forks of
Ethereum Sepolia; live runs read public Sepolia only. Nothing was signed or sent to a public network.

### 9.1 Background processes

Four background "processes" from the UX-05 session were still running. They were wait loops, not validation runs:
each one waited with `pgrep -f "capture-ux05.mjs"`, and that pattern matched the loop's own command line, so none of
them could ever exit. They were stopped. The runs they waited for had already finished, and their results are the
ones recorded in §5 (each journey has a passing run; failures and reruns are listed there). The final UX-05 commit
was `1a75fd2`. Nothing else was running except a website development server (`vite` on port 4175, started on
2026-12-04 03:14 for earlier website work), which was left alone.

### 9.2 Wrapped label and widths

- **Open trades you fund:** each row now shows the hook label and the committed amount on one line, with the state
  and in-kind detail on full-width lines below (`lp.js`, `live.css`). The hook label no longer wraps beside 18-decimal
  amounts.
- **Widths:** `npm run qualify:ux05b` (section `widths`) opens Overview, Trade, Liquidity, Activity, Wallet and
  Research with a connected LP account at 1440, 1024, 820, 390 and 320 px. At each width it checks for horizontal
  overflow and for any element sticking out of its panel or dialog. It also opens the deposit and withdraw sheets at
  320 px.
- The first run found problems only at 320 px. A status tag stuck out of its panel by 15 px on Overview and 19 px on
  Liquidity, which widened the page to 323 px. Visual review of the screenshots found three more: activity titles
  squeezed into a one-word column, metric numbers breaking mid-number ("≈112,855.9 5"), and the Liquidity hero coin
  sitting under the status chip.
- Fixes: panel tags wrap at spaces only. At ≤ 360 px, activity amounts and status move under the title, metrics stack
  in one column and the hero coin shrinks.
- **Final run: 32/32 width checks pass** (`data/ux05/ux05b/qualify-fork-final.json`). Contact sheets per width are
  in `data/ux05/ux05b/screenshots/` (`width-1440.jpg` … `width-320.jpg`, `320-deposit-sheet.jpg`,
  `320-withdraw-sheet.jpg`). At 1024 and 820 px the header is compact and the layouts follow the tablet rules; at 390
  and 320 px the tab bar and sheets are used.

### 9.3 Keyboard, dialogs and labels

Real key events sent through the Chrome DevTools protocol (`qualify:ux05b`, sections `keyboard`, `dialogs`, `names`):

| Check | Result |
| --- | --- |
| First Tab on `/live/` reaches the skip link; Enter moves focus to the main region | pass, after a fix (below) |
| 40 Tab stops on Overview: all visible, all with a focus indicator | pass, after a fix (below) |
| Enter on a navigation link opens the page; Activity tabs follow ←/→; strategy cards follow ↑/↓; slippage settings open and close with Enter | pass |
| Deposit, withdraw and swap-review dialogs opened by keyboard: focus moves into the dialog | pass |
| Tab and Shift+Tab stay inside each dialog (29 presses each) | pass |
| Every focus stop inside each dialog shows a focus indicator | pass, after a fix (below) |
| Escape closes the dialog (deposit, swap review); Enter on the × button closes it (withdraw) | pass |
| Focus returns to the button that opened the dialog | pass |
| Accessibility tree of every page and open dialog: no unnamed control, every field labelled, no duplicate IDs, no broken `aria-labelledby`/`for` references | pass (6 pages, 3 dialogs; 13–25 controls and up to 8 fields per page) |

Defects found and fixed (`fbbbe1e`):

- **Skip link bypassed on load.** The router focused the main region on the first load as well as on route changes,
  so the first Tab skipped the skip link and the navigation. Focus now moves to the main region only on a route
  change. (A URL with a fragment, such as `/live/#overview`, still starts Tab at that section. That is standard
  browser behaviour.)
- **No focus indicator on chart points.** SVG chart marks were focusable (for their tooltips), but outlines do not
  render on SVG children. They now show a stroke ring.
- **Weak focus ring in input wells.** The ring was a 35 % pink glow, about 2.3:1 against the well, below the 3:1
  needed for a focus indicator. Keyboard focus now draws a solid ring in the action colour (9.7:1). The soft ring stays
  for pointer focus.

The results of the final fork run are in §9.6 (`data/ux05/ux05b/qualify-fork-final.json`).

### 9.4 History rebuild after clearing the cache

- **Cause.** **Clear cached history and rebuild** empties every store of this deployment's scope, including the saved
  Overview snapshot. Nothing saved the snapshot again until the next scheduled refresh, up to 60 s later. The 39 s in
  §7 was the time left until that poll. The rebuild itself was not slow.
- **Fix** (`acf0c13`): `history.reset(account, { afterClear })` runs a callback after the store is empty and before
  the rebuild starts. The app uses it to save the verified snapshot on screen again. A snapshot restored from an
  earlier visit is never saved again. Unit test: `ux04.test.js` "history reset: the store is emptied first, afterClear
  writes before the rebuild, and what it writes survives".
- **Result** (section `rebuild`, three resets per run):

  | Run | Snapshot saved again | History ready and complete |
  | --- | --- | --- |
  | Public Sepolia, read-only (`--live`) | 102 · 103 · 104 ms | 5.9 · 5.4 · 5.6 s, complete each time |
  | Fork (anvil), final run | 114 · 104 · 105 ms | 4.1 · 3.9 · 4.8 s, complete each time |
  | Fork (anvil), earlier run with three other forks on the same upstream | 104 · 105 · 110 ms | 33.3 · 33.9 · 33.9 s, complete each time |

  The slow fork run is an artefact of the environment: anvil fetches each pre-fork block header and transaction from
  its upstream, which was shared with three other fork runs at that time. On
  the public endpoints the full rebuild (the deployment's logs, the header of every block with an event, the sender of
  every trade, and the balance check) takes under 6 s.
- **Not changed:** coverage rules, canonical-chain checks, reorg handling, the request budget per sync, and the
  verified-balance comparison. Evidence: `data/ux05/ux05b/qualify-live-rebuild.json`, `qualify-fork-final.json`.

### 9.5 RPC polling and refresh efficiency

- **Method.** `npm run measure:rpc` (UX-04) counts every JSON-RPC call by phase: Overview cold load, two 130 s idle
  phases, connecting the LP account (Liquidity and Activity until resolved), and a warm reload.
- **Comparable conditions.** The baseline (`1a75fd2`) and the current code were built into separate folders and
  measured at the same time. Both ran on one fork block (12,275,208, same block hash), with the same account and
  script. The harness gained a `dist` option to serve a given build. A first sequential attempt was discarded: its
  pinned block's oracle went stale during the later run, which changes which reads happen.
- **Finding the duplicates.** A temporary instrumented build, not committed, recorded the call stack of every request.
  Avoidable repeats:
  - Connecting a wallet read the LP portfolio and LP wallet twice at the same block: once from the wallet read and
    once when the history sync finished.
  - Commitment discovery re-read the header of every block with a hook event on every run, including finalized blocks
    the log index had already verified. With a wallet connected, that is once a minute.
- **Deliberate repeats (kept).** Some repeated reads are checks: a block header read before and after a group of calls
  proves the block did not change in between, the deployment is verified for both releases, and the tentative tail is
  re-checked for reorganizations.
- **Changes** (`acf0c13`):
  - LP reads are single flight. A caller that accepts recent data joins the read in flight; one that needs data from
    after now (a confirmed deposit, a maturity) queues one read after it.
  - Discovery accepts canonical headers of finalized blocks from the index and still reads, and checks, every newer
    block (SDK `discoverLive02Commitments({ history: { headers } })`, documented). SDK test: "discovery reuses
    supplied finalized headers and reads only the other blocks". A supplied header is authoritative, and a log that
    disagrees with it is dropped as reorganized.
- **Results** (no RPC errors in either run; LP verified and activity complete in both):

  | Phase | HTTP posts before → after | JSON-RPC calls before → after | Identical repeats before → after |
  | --- | --- | --- | --- |
  | Overview cold | 25 → 23 | 116 → 115 | 9 → 9 |
  | Overview idle (130 s) | 59 → 61 | 175 → 176 | 19 → 20 |
  | Overview steady (130 s) | 28 → 28 | 82 → 82 | 16 → 16 |
  | Connect LP account | 39 → 31 | **156 → 86** | **65 → 15** |
  | Warm reload | 44 → 37 | **241 → 196** | 53 → 47 |
  | **All phases** | 195 → 180 | **770 → 655 (−15 %)** | 162 → 107 |

  Repeats on a warm reload depend on where block boundaries fall (2 s fork blocks), so the call total is the better
  measure there. Without a wallet nothing changed: the Overview poll already made no avoidable repeats. Its remaining
  repeats are the before/after header checks and the history's own balance cross-check at the sync block.
- **Preflight unchanged.** Transaction preflight, quotes, reviews and receipts do not use any of these paths. They
  still read the chain at a fresh block, simulate, and compare block hashes before the wallet opens.
- Evidence: `data/ux05/ux05b/measure/rpc-pair-before.json`, `rpc-pair-after.json`.

### 9.6 Functionality and regression

| Gate | Command | Result |
| --- | --- | --- |
| Live app unit tests | `npm --prefix frontend/rc1-dashboard/live test` | **78/78** (77 + reset test) |
| SDK tests | `npm --prefix sdk test` | **79/79** (78 + discovery headers test) |
| SDK typecheck | `npm --prefix sdk run typecheck` | pass |
| ABI check | `npm --prefix sdk run abi:check` | pass |
| RC1 replay check | `node frontend/rc1-dashboard/check.mjs` | **100/100** |
| Website | `npm --prefix frontend/website run lint`, `test`, `build` | lint pass, **14/14**, build pass |
| Live build | `npm --prefix frontend/rc1-dashboard/live run build` | pass; the one-chunk warning remains (`live` chunk 722 kB, 201 kB gzip) |
| Fork journey: trades in both releases, recovery in kind in both releases, deposit refusal and four-step deposit, maturity refusal, withdrawal, claims conversion, rejection | `… run test:e2e:fork` | **pass, 15 steps**, first run |
| Guided trading journey: approval, Permit2 authorization, rejection, swap, discovery, recycle, recovery, activity restore, outage, stale oracle | `… run test:e2e:guided` | **pass, 15 steps**, first run |
| LP journey: guided resumable deposit, per-lot maturity, withdraw presets and preview, claims conversion, 820/390 px | `… run test:e2e:lp` | **pass, 26 steps**, first run |
| Indexing and activity journey: log index, feed, filters, history coverage, RPC failover, 820/390 px | `… run test:e2e:ux04` | **pass, 11 steps**, first run |
| Judge journey: fresh account funded on the fork, start-here checklist, trade, LP, receipts, website and dashboard at 390 px | `… run test:e2e:judge` | **pass, 16 steps**, first run |
| UX-05B qualification (fork) | `… run qualify:ux05b` | **66/66 checks** (keyboard 8, dialogs 15, accessible names 9 (6 pages, 3 dialogs), rebuild 2, widths 32); no console errors, no blocked external requests (`data/ux05/ux05b/qualify-fork-final.json`) |
| Solidity (unchanged) | `forge build`, `forge test` | build ok; **1,134 passed, 0 failed, 177 skipped** (same as before) |

Journey logs are in `data/ux05/ux05b/journeys/`.

### 9.7 Vercel preview checklist

[`VERCEL_PREVIEW_CHECKLIST.md`](VERCEL_PREVIEW_CHECKLIST.md) covers:
- preconditions;
- environment variables per project and environment (`DASHBOARD_URL` required on the website; `WEBSITE_URL` optional
  on the dashboard; no `VITE_` variables or keys);
- website and documentation navigation;
- dashboard responsiveness at the five widths;
- MetaMask on HTTPS (connect, network switch, rejection, the guided trade, deposit and withdraw prompts, restore after
  reload, MetaMask Mobile; there is no WalletConnect);
- RPC and oracle failure drills with DevTools request blocking;
- security spot checks;
- production promotion and rollback.

The promotion order matters because `DASHBOARD_URL` and `WEBSITE_URL` are baked in at build time: `vercel promote`
reuses a preview build with its preview values, so the website should be built for production rather than promoted,
unless its preview value already names the production dashboard. [Vercel readiness](../web01/VERCEL.md) now points to
the checklist.

### 9.8 Commits, release candidate and remaining limitations

| Commit | Content |
| --- | --- |
| `acf0c13` | Saved snapshot kept across a cache reset; single-flight LP reads; discovery reuses finalized headers (app, SDK, tests) |
| `fbbbe1e` | Keyboard focus on load, focus rings (chart marks, input wells), open-trade rows, 320 px layout |
| `970271d` | `qualify:ux05b`, harness `dist` option, paired RPC measurement |
| (the commit that adds this section) | This section, the Vercel preview checklist, the Vercel readiness pointer, `data/ux05/ux05b/` evidence |

**Release candidate:** the tip of `feat/frontend-ux-redesign` at the commit that adds this section. Its code is identical to `970271d`: that commit adds only documents and evidence. Every gate in §9.6 ran on this code.

Remaining limitations:
- No Vercel preview exists, so nothing has been checked over HTTPS with a real MetaMask, a real phone, Safari or
  Firefox, or a screen reader. The checklist covers these for the owner.
- Glass rendering cost was measured relative to other variants, under software compositing (§6); there are no device
  timings.
- The live bundle is still one chunk (722 kB, 201 kB gzip); code splitting was not in scope.
- Fork journeys depend on the Tenderly gateway as the fork source; stalls there cause timeouts unrelated to the app
  (§7).
- RPC counts were measured on a fork with 2 s blocks. On Sepolia (12 s blocks) more reads share a block, so in-flight
  deduplication saves somewhat more.
- After a long session the oracle on a pinned fork goes stale and the app correctly pauses quoting. Qualification runs
  therefore use a fresh fork block.
- Not implemented, by instruction: claimOwed, queued exits, archive-based per-trade LP earnings.

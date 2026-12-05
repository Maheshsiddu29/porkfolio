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
- **Saved snapshot after a cache reset (pre-existing, UX-04).** After **Clear cached history and rebuild**, the
  Overview snapshot was written to IndexedDB about 39 s after a successful read (`data/ux05/capture/walk-outage-rerun.json`,
  `snapshotStoredMs`), apparently queued behind the rebuild's own writes. Going offline and reloading inside that window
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
  18-decimal in-kind amounts at 1440 px. Not fixed.
- Intermediate commits were not tested separately; the gates above ran on the final tree.

Not done (each needs owner approval): claimOwed, queued-exit listing, archive-based per-trade LP results, a third RPC
endpoint, code splitting (UX-04 recommendations 1–6).

## 8. Commits (local, not pushed)

| Commit | Content |
| --- | --- |
| `08c062e` | Design system (`live.css`, `ui.js`, `dialogs.js`), app shell and Overview |
| `80e6f5a` | Trade, Liquidity, Activity and transaction dialogs; `test/ux05.test.js` |
| `5c526cb` | Capture, comparison and glass measurement scripts; journey adjustments; README |
| (this commit) | This report and `data/ux05/` evidence (comparison sheets, capture and measurement results, journey logs) |

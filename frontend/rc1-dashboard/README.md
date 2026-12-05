# Porkfolio RC1 dashboard

A static, read-only replay of the RC1 demo recorded by `script/rc/demo.sh` on a private local anvil chain. Every
figure comes from the selected recording or from arithmetic on its fields that the page states next to the figure. No
build step, no dependencies, no network access at runtime, no wallet connection.

## Run

```sh
cd frontend/rc1-dashboard
./sync-data.sh                 # copies demo_run.json, demo_run_fork.json and (if present) the release manifest into data/
python3 -m http.server 8000    # then open http://127.0.0.1:8000/
```

The page must be served over HTTP (it fetches `data/demo_run.json`); opening `index.html` from disk does not work.

## Live Sepolia

The dashboard's **Live Sepolia** link opens the validated LIVE-02 deployment view. Use the Vite app to serve both pages with the shared style and navigation. From the repository root:

```sh
npm --prefix sdk ci
npm --prefix frontend/rc1-dashboard/live ci
npm --prefix frontend/rc1-dashboard/live run dev
```

Open the local server's `/live/` route. The live page uses public Sepolia RPC reads through SDK-03. Its **Wallet** section lists injected Ethereum wallets such as MetaMask. Connecting displays balances and allowances. An approval requires a separate preview and confirmation in the wallet. The **RC1 Replay** link returns to the recorded dashboard.

Use **Trade** for Hook A exact-input and Hook B exact-output sales. Get a quote, then **Review swap**: a dialog (a bottom sheet on phones) asks only for the missing approvals, reviews and simulates the trade at a fresh block, and then requests wallet confirmation. Deposits, withdrawals, claim conversion and in-kind recovery use the same dialogs; closing one never cancels a request in progress. To recycle, select the original hook and enter its quote ID. A cleared commitment can be classified by checking its settlement transaction hash.

The live app imports the SDK's TypeScript sources directly, so `npm --prefix sdk ci` must run first. Checks and production build, from the repository root:

```sh
npm --prefix frontend/rc1-dashboard/live test
npm --prefix frontend/rc1-dashboard/live run abi:check   # needs `forge build` artifacts
npm --prefix frontend/rc1-dashboard/live run build       # writes frontend/rc1-dashboard/live/dist (replay and live pages)
```

The live app signs only from a direct account (no smart account or EIP-7702 delegation) and verifies trades against the single manifest shard. Its limitations are listed in [known limitations](../../docs/KNOWN_LIMITATIONS.md).

The production build of this Vite app is the hosted dashboard: the RC1 replay at `/` and Live Sepolia at `/live/`. `vercel.json` installs the SDK from its lockfile, then this package. `live/deployments.js` holds the public RPC and the pinned LIVE-02 and ROUTER-02 manifests. New trades use the accepted replacement router and hooks. Legacy hooks are offered only to recycle their own commitments, and Liquidity covers the LP lifecycle from one verified snapshot: position, capital allocation, per-deposit maturity in block time, open trades the capital funds, and the net settlement result over the scanned blocks; a guided, resumable deposit (only the exact steps the wallet still needs), withdrawals chosen as a share of what is withdrawable now and previewed by simulation, and claims back to tokens. `npm run test:e2e:lp` drives the whole LP journey on an isolated fork, with time advanced only on the fork. Expired commitments from either release can be recovered in kind from the Trade panel. `npm run test:e2e:fork` drives these flows in headless Chrome against an isolated Sepolia fork. For judges, **Start here** (button in the overview heading) is a six-step checklist driven by the connected wallet, **What this demo shows** lists the differentiators, and **Confirmed receipts** lists public Sepolia transactions that stay readable without a wallet, oracle or RPC. `npm run test:e2e:judge` walks a fresh judge account through the whole journey on a fork, including funding through `script/demo01/fund_judge.py` (see [DEMO-01](../../docs/demo01/README.md)). Hosting steps are in [Vercel readiness](../../docs/web01/VERCEL.md).

The visual design follows the UX-05 v2 reference ([`docs/ux05`](../../docs/ux05/)). `npm run capture:ux05` captures every designed state on a fork at the reference viewports, `npm run compare:ux05` puts each next to its reference frame, and `npm run measure:glass` measures the rendering cost of the glass effects on a phone-sized viewport.

## Check

```sh
node check.mjs                 # Node 20 or later; exits non-zero on any failure
```

For each recording present, it checks that the data copy matches the recorder's file, that every recorded stage renders on every page for every
demo wallet, that the environment banner carries every environment string from the JSON, that the app source contains
no hard-coded amounts (comma-grouped digits such as `50,000` or bare integers of five or more digits), and that the
recorded accounting and arithmetic cross-checks pass.

## Pages

| Route | Contents |
| --- | --- |
| `#/walkthrough/N` | Step-through of the recorded stages in eight chapters: wallet and deposit, position, swaps through two hooks, allocation and utilization, lending, lending income and trading results, LP C's exit, final portfolio and history. Back/Next buttons and the arrow keys move one frame. |
| `#/overview` | Default landing page. Recorded USDC backing, reserve snapshot, capital allocation, recent activity, per-asset custody and the reserve diagram. |
| `#/lending` | Lending and earnings. Reuses sleeve positions and the LP earnings breakdown, including simulated income and scripted trading results. |
| `#/position` | The selected demo wallet's position, earnings breakdown, parts of open quotes and history over all stages. |
| `#/hooks` | Hooks and curators. A shared-shard map and pool cards. Expand a pool for its contract, pool ID and swap receipts. |
| `#/monitor` | Liquidity (Capital Monitor): backing, exposures and utilization (with a per-stage chart), lending sleeve, roles. |
| `#/activity` | Every transaction with block, gas used, status and hash; filter by stage or by the selected wallet. |
| `#/security` | Network and recording details, with expandable contract parameters, simulated safeguards, balance reconciliation, and a link to the recorded release manifest. |

`lp=A|B|C` and `stage=<index>` in the hash select the demo wallet and the recorded stage; `rec=fork` selects the
second recording.

## Recordings

- `data/demo_run.json` (required): private local anvil chain, chain id 31337, PoolManager deployed by the demo.
- `data/demo_run_fork.json` (optional): the same walkthrough on a private anvil fork of Unichain mainnet (chain 130)
  using the canonical PoolManager. Its transactions exist only in the local fork. When the file is present a
  "Recording" selector appears; the banner and provenance lines name the fork.

## What is simulated or scripted

- The chain is a private anvil instance (chain id 31337), or a private anvil fork of Unichain mainnet for the fork
  recording. Signers are anvil's public development keys. The "Demo
  wallet" selector only chooses which LP's view to highlight.
- TEST USDC and TEST WETH are mintable test tokens with no value.
- The lending vault is `MockLendingVault`. Its income is a deterministic mint of TEST USDC (stage `accrue`), labelled
  "simulated" wherever it appears. It is not annualized.
- The hook price is admin-set. The 3,000 → 3,100 move is a scripted input, so the trading result is produced by the
  script, not by a market.
- The clock advances (stages `clock`) are `evm_increaseTime` calls.
- The recorded contracts are RC1 release-candidate code: not audited, and that version was never deployed to a public
  network. The later LIVE-02 code is deployed on Ethereum Sepolia and is shown by the separate Live Sepolia page.

## Files

- `index.html`, `styles.css`, `app.js`: shell, charcoal glass theme, routing and events.
- `assets/`: locally served Google Sans Flex Latin variable font and its SIL Open Font License.
- `lib/num.js`: lossless JSON parsing (all integers become BigInt) and exact unit formatting.
- `lib/model.js`: derived values (partitions, trading result, lending income, settlement price) with their formulas.
- `lib/render.js`: HTML-string renderers for every page, shared by the browser and `check.mjs`.
- `sync-data.sh`, `check.mjs`, `data/` (copied recording).

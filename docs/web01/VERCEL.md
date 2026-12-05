# Vercel readiness

The website and the dashboard are two static Vite projects. This repository does not contain a linked Vercel project, and nothing here has been deployed. Create the projects only after the preview checklist below passes and the owner approves migration.

The live client reads the LIVE-02 deployment on Ethereum Sepolia, chain id 11155111. After the replacement passed finalized public acceptance, the owner made the replacement router `0x2e6b4f69ee5b02d0e49f0b6bac9d8f4f7d7891ab` and its hooks the default for new trades. The [ROUTER-02 manifest v2](../../data/router01/release/router02-sepolia.manifest.v2.json) records `clientDefault: "replacement"`. The legacy router and hooks stay in the client for settling and recovering their own commitments. [SDK-04 integration](../router01/SDK04_INTEGRATION.md)

## Projects

| | Website | Dashboard |
| --- | --- | --- |
| Vercel root directory | `frontend/website` | `frontend/rc1-dashboard/live` |
| Framework | Vite | Vite |
| Node.js | 22 (`.node-version`; `engines` allows 22.12 or newer) | 22 (same) |
| Install command | `npm ci` | `npm ci --prefix ../../../sdk && npm ci` |
| Build command | `npm run build` | `npm run build` |
| Output directory | `dist` | `dist` |

Both commands run with the project root as the working directory. Vercel checks out the whole repository, so the website build can read `frontend/rc1-dashboard/data/demo_run.json`, and the dashboard build can import `sdk/src`. Those paths are relative to the source files. The production bundles do not contain a `/Users/...` path.

The dashboard Vite root is the parent `frontend/rc1-dashboard` directory. Its build writes `frontend/rc1-dashboard/live/dist`, which is `dist` relative to the Vercel root. The output contains:

| URL | Page |
| --- | --- |
| `/` | RC1 replay, including `#/overview`, `#/monitor`, `#/walkthrough/...` and `rec=fork` |
| `/live/` | Live Sepolia |
| `/data/demo_run.json` | Local Anvil recording |
| `/data/demo_run_fork.json` | Unichain-fork recording |

`vercel.json` in the dashboard project sets `cleanUrls: false` and `trailingSlash: true`. The live page's script and style URLs are relative (`../assets/...`). A rewrite of every path to `index.html` would hide `/live/` and the recording JSON, so there is no SPA rewrite. Hash routes do not need one.

The website is a landing page plus static documentation pages at `/docs/`, `/docs/app/`, `/docs/protocol/`, `/docs/sdk/`, `/docs/hooks/`, `/docs/evidence/` and `/docs/reference/`. Each is its own `index.html` in `dist`, so direct navigation works without a rewrite. Figures and their editable sources are served from `/docs/figures/`. The landing page's section links are hashes (`#protocol`, `#judges`, `#demo`, `#questions`). The judge quickstart links to `<DASHBOARD_URL>live/#start`, `#lp`, `#trade` and `#receipts`. It has no SPA rewrite. `DASHBOARD_URL` is read only while Vite builds the HTML. It is not a `VITE_` variable, and it is rejected when it contains a username or password.

## Environment

Set these in the Vercel project for Production, Preview, and Development. Do not commit values.

Website, `frontend/website/.env.example`:

| Name | Required on Vercel | Example | Browser-visible |
| --- | --- | --- | --- |
| `DASHBOARD_URL` | Yes | `https://<dashboard-project>.vercel.app/` | The built HTML contains the public origin only |

A Vercel build with `VERCEL=1` and no `DASHBOARD_URL` fails. A local build without that variable still links to `http://127.0.0.1:8764/`.

Dashboard, `frontend/rc1-dashboard/live/.env.example`:

No variable is required. Reads use `https://ethereum-sepolia-rpc.publicnode.com`, written in `frontend/rc1-dashboard/live/deployments.js`. Do not add a private RPC URL, API key, mnemonic, deployer key, or any `VITE_` variable. Vite copies `VITE_` values into the browser bundle.

| Name | Required on Vercel | Example | Browser-visible |
| --- | --- | --- | --- |
| `WEBSITE_URL` | No | `https://<website-project>.vercel.app/` | The public website origin, used for the Docs, Developers and Website links |

`WEBSITE_URL` is read only while Vite builds. It is not a `VITE_` variable, and it is rejected when it contains a username or password. A Vercel build without it succeeds and leaves the website and docs links out. A local build links to the website preview at `http://127.0.0.1:4175/`.

Also leave these unset on both projects:

- `NODE_ENV=production` as a project variable. Vite is a devDependency. A production install would omit it and the build would fail.
- A Node.js version in Project Settings other than 22.x. A dashboard setting overrides `.node-version`.

Do not set `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy`. Those headers can stop an injected wallet from communicating with its prompt.

## Local build

From the repository root, with Node 22.21.0:

```sh
npm ci --prefix sdk
npm ci --prefix frontend/rc1-dashboard/live
npm ci --prefix frontend/website
npm --prefix sdk run typecheck
npm --prefix sdk test
npm --prefix sdk run abi:check
npm --prefix frontend/website run lint
npm --prefix frontend/website test
npm --prefix frontend/website run build
node frontend/rc1-dashboard/check.mjs
npm --prefix frontend/rc1-dashboard/live test
npm --prefix frontend/rc1-dashboard/live run build
```

Observed on 2026-12-04: SDK typecheck passed. SDK tests 12 passed. `abi:check` passed. Website lint passed. Website tests 5 passed. Website production build wrote `frontend/website/dist`. Dashboard `check.mjs` passed 100/100, including the local recording and the Unichain-fork recording. Live tests 20 passed. Live build wrote `frontend/rc1-dashboard/live/dist` (replay, live page, both recordings, and the font).

`VERCEL=1` without `DASHBOARD_URL` failed the website build. `VERCEL=1` with `https://user:pass@dash.example/` failed. `VERCEL=1 DASHBOARD_URL=https://dash.example/` wrote links to `https://dash.example/#/overview` and `https://dash.example/#/monitor?stage=N`.

`npm ci` reported high-severity advisories in the existing lockfiles. The lockfiles were not changed. RELEASE-02 triaged them: `vite` 7.3.6 development-server advisories (production output is static) and `ws` through `viem`'s unused WebSocket transport. [Triage](../release/RELEASE02_REPORT.md#npm-advisories) The same install printed an npm warning that esbuild's install script is outside `allow-scripts`. The Vite build still completed with the local esbuild binary. If a Vercel install skips that script, the build log fails before emitting `dist`.

## Deployment

Do not run these until the owner approves a preview. They create a Vercel deployment.

1. Install the Vercel CLI and authenticate as the owner. Do not put a token in the repository.
2. From the repository, create two projects. Set each root directory to the table above and leave the install, build, and output commands to the tracked `vercel.json`.
3. On the website project, set `DASHBOARD_URL` to the dashboard project's preview origin, with a trailing slash and no credentials.
4. Deploy a preview, not production: `vercel` from the project root after linking, or the Git preview for a non-production branch. Do not run `vercel --prod`.
5. Walk the checklist below on the HTTPS preview URLs.

## Test tokens for judges

pUSD (`0x49d5E60035e13b3736e5D26ef7ecEAbA52f9cC39`, 6 decimals) and pETH (`0x38293A5D8A879Af5e2Eb2D3eb80121CA82f6acC1`, 18 decimals) are fixed-supply contracts. The whole supply was minted in the constructor. There is no owner, minter, or public mint, and this repository does not ship a funding server or a deployer key.

- The website and the RC1 replay need no wallet. Their figures are the recorded Anvil run. TEST USDC and TEST WETH in that recording are not Sepolia balances and have no value.
- The live page can be read with no wallet. A transaction needs Sepolia ETH for gas. Get that ETH from a public Sepolia faucet the judge chooses. Do not ask for or publish a project key.
- Judges request tokens with **Request demo tokens** (dashboard Wallet page and Start here, website quickstart, docs). It opens a prefilled public GitHub issue on `Maheshsiddu29/porkfolio`; nothing is sent automatically. See [DEMO-01 §6](../demo01/TOKEN_ALLOCATION.md#6-judge-request-handling).
- pUSD and pETH move only by an ordinary ERC-20 transfer from an existing holder. There is no unrestricted funding endpoint. The approved allocation is 3,000 pUSD and 1 pETH per judge, sent by the owner one transfer at a time with `script/demo01/fund_judge.py` (preview, approval hash, keystore signing, re-checked broadcast, two-RPC receipt verification). See [DEMO-01 token allocation](../demo01/TOKEN_ALLOCATION.md).
- The live page signs only from a direct account on chain 11155111. It can request a switch to Sepolia. It does not add another network and it does not accept a smart-account or EIP-7702 sender for approvals.

## Preview checklist

On the HTTPS preview, not on a file URL:

- Website: hero, **Try it on Sepolia** quickstart (six steps, test-token disclaimer, LP/trader/no-wallet links into `/live/`), recorded stage switch (Deposit, Swap, Lend, Recall), FAQ, and pause control. At about 1280px and 390px the page does not scroll sideways. "Open dashboard" and each stage link go to the dashboard origin, never `127.0.0.1`, and the URL has no username or password.
- Dashboard `/`: overview loads both recordings. The recording selector reaches the Unichain fork. `#/monitor`, `#/walkthrough/0`, and the other hash pages render. "Live Sepolia" opens `/live/`.
- Dashboard `/live/`: **Start here** (button in the overview heading) shows six steps that follow the wallet's state; **What this demo shows** and **Confirmed receipts** (six Etherscan links) render without a wallet. Status becomes Live, Stale, or Unavailable. An RPC failure or a two-minute-old snapshot stays labelled and does not fall back to RC1 numbers. An expired or missing oracle shows "Pricing unavailable" while backing, capital, and lending stay visible. The hook cards show the replacement hooks (`0x2bA6…4888` and `0x1a89…c888`, registry IDs 3 and 4). The Legacy settlement panel shows the LIVE-02 hooks (`0xcac2…f4888` and `0x5867…0888`).
- Wallet: MetaMask connects on HTTPS, shows Sepolia, and offers a switch when the wallet is on another chain. Rejecting the prompt leaves the page usable. No private RPC host appears in the network panel; reads go to `ethereum-sepolia-rpc.publicnode.com`.
- View the built JavaScript. It must not contain a private key, keystore, mnemonic, or keyed RPC URL. `git ls-files` must not list `.env` other than the website example, `*.key`, or `keystore/`.
- Desktop and phone widths: the live nav is a row at 1280px and, since UX-05, a fixed tab bar at 390px. The trade form stacks on a narrow screen. The RC1 tables become labelled rows.
- The full UX-05 preview checklist (widths, dialogs, MetaMask, RPC and oracle failures, promotion and rollback) is [docs/ux05/VERCEL_PREVIEW_CHECKLIST.md](../ux05/VERCEL_PREVIEW_CHECKLIST.md).

## Later checks (DEMO-01, RELEASE-02)

The judge journey ran end to end in headless Chrome against an isolated Sepolia fork, served from the production builds of both projects (`npm --prefix frontend/rc1-dashboard/live run test:e2e:judge`, 16 steps; [report](../demo01/VALIDATION_REPORT.md)). Final test and build results for the submission are in the [RELEASE-02 report](../release/RELEASE02_REPORT.md#final-validation). These are still local checks, not a Vercel preview.

## What was checked here

Local static previews, not a Vercel URL:

- Website at `http://127.0.0.1:4175/`, widths 1280 and 390. No horizontal overflow. Deposit stage and FAQ opened. The hosted proof build linked to `https://dash.example/`. Localhost is a secure context.
- Dashboard static `dist` at `http://127.0.0.1:4176/`. `/`, `/live/`, `/live` (redirects to `/live/`), both recording files, and the replay script returned 200. Hash navigation reached Liquidity. The fork recording changed the banner to "Private Unichain fork". Live Sepolia verified block 12,266,701 against the public RPC, showed Live, and showed oracle "Available". Document overflow was 0 at 390 and 1280. The desktop nav ended at x=1229 inside a 1280px viewport. The page text did not include the replacement router.
- The automation browser had no injected wallet. The live page asked for MetaMask or another Ethereum wallet. A real MetaMask prompt on the HTTPS preview is still unchecked.
- `sdk` `test:anvil` was not run.

## Remaining blockers

- No Vercel project is linked and no preview URL exists. Production promotion is a separate owner decision.
- Judges cannot mint pUSD or pETH from this deployment. Reading the live page does not require those tokens. Trading does, and obtaining them is an ordinary transfer, not a faucet in this repo.
- Confirm the first Vercel build log if esbuild's install script is skipped or if `NODE_ENV=production` was set in the project.

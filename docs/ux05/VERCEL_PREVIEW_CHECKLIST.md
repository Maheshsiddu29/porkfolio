# Vercel preview checklist (UX-05B)

For the owner, after approval to create a preview. Nothing in this repository has been deployed: no Vercel project is
linked, and no preview or production URL exists. Project settings, the build, and the environment rules are in
[Vercel readiness](../web01/VERCEL.md); this page lists what to check on the HTTPS preview of the UX-05 release candidate,
and how to promote and roll back.

The release candidate commit and its local results are in [UX05_REPORT.md §9](UX05_REPORT.md#9-ux-05b-release-qualification).
The Hackathon submission is commit `08acfb9`. It is the tip of `main`, and the release candidate branch only adds commits
on top of it. Do not deploy from `main` expecting the UX-05 design, and do not move `main` as part of a preview.

## 0. Before the preview

- [ ] The owner approved a preview (not production) for both projects.
- [ ] The preview builds the release candidate commit, from the branch `feat/frontend-ux-redesign`.
- [ ] The local gates in the report pass on that commit: live tests, SDK tests, ABI check, website lint, tests and build,
      dashboard build, replay check.
- [ ] Node.js 22.x in both projects. `NODE_ENV` is not set as a project variable, because Vite is a devDependency.

## 1. Environment variables

Set them per environment (Preview and Production) in each project. Do not commit values. Both are read only when Vite
builds, so a change needs a new build. Promoting a deployment does not rebuild it (§7).

| Project | Name | Preview value | Production value | Required |
| --- | --- | --- | --- | --- |
| Website | `DASHBOARD_URL` | dashboard preview origin, with a trailing slash | production dashboard domain, with a trailing slash | Yes. A Vercel build without it fails |
| Dashboard | `WEBSITE_URL` | website preview origin | production website domain | No. Without it, the Docs, Developers and Website links are left out |

- [ ] No other variables. No `VITE_` variable, RPC key, private RPC URL, mnemonic, keystore or deployer key: the
      dashboard reads only the credential-free endpoints written in `live/deployments.js`.
- [ ] Neither value contains a username or password (the build rejects one).
- [ ] No `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy` header. They can cut an injected wallet off
      from its prompt.

## 2. Website and documentation navigation

- [ ] `/` loads over HTTPS. The hero, the **Try it on Sepolia** quickstart, the recorded stage switch, the FAQ and the
      pause control work.
- [ ] Every "Open dashboard", quickstart and stage link goes to `DASHBOARD_URL` (never `127.0.0.1`).
- [ ] Each docs page opens by direct URL and by link: `/docs/`, `/docs/app/`, `/docs/protocol/`, `/docs/sdk/`,
      `/docs/hooks/`, `/docs/evidence/`, `/docs/reference/`. Figures load from `/docs/figures/`.
- [ ] Dashboard header: Docs, Developers and Website go to `WEBSITE_URL` (or are absent when it is unset). **Live
      Sepolia** is reachable from the RC1 replay at `/`.
- [ ] Browser back and forward move between dashboard pages (hash routes): Overview, Trade, Liquidity, Activity, Wallet.

## 3. Dashboard responsiveness (UX-05 glass design)

Check at 1440, 1024, 820, 390 and 320 px wide, and on one real phone if possible. Local results at these widths are in
the report (§9.2).

- [ ] No sideways scroll on any page. Nothing is cut off at a panel edge.
- [ ] Desktop: a header with navigation. 1024 and 820 px: compact header, network chip shown as a dot. 390 and 320 px:
      a fixed tab bar at the bottom.
- [ ] Transaction dialogs (approval, review, receipt, deposit, withdraw, claims) are centred dialogs on desktop and
      bottom sheets on phones. Each closes with Escape, its × button or a backdrop tap, and focus returns to the button
      that opened it.
- [ ] Pink glass appears only on the lead value or receipt of each page.
- [ ] With "Reduce transparency" on (macOS, iOS), or in a browser without `backdrop-filter`, panels are opaque and text
      stays readable.
- [ ] Scrolling Overview and Liquidity on a phone stays smooth. Phone panels have no backdrop blur by design; only the
      tab bar and sheets blur.

## 4. MetaMask on HTTPS

Real browser and extension. Sepolia only: never approve a transaction on another network or with an account that
holds value.

- [ ] Desktop Chrome or Brave with the MetaMask extension: **Connect** lists MetaMask (EIP-6963, or the injected
      provider as a fallback). Connecting shows the account and "Ethereum Sepolia".
- [ ] With the wallet on another chain, the app offers **Switch to Sepolia** and does not sign anything. Rejecting the
      switch leaves the page usable.
- [ ] Rejecting a connection or a signature prompt shows a plain "rejected" message and keeps the page usable. Nothing
      is retried automatically.
- [ ] A guided trade with a funded judge account: approve token (exact amount by default), Permit2 authorization
      (30 min expiry shown), review swap (quote countdown), confirm in MetaMask, then a verified receipt. Each wallet
      prompt matches the app's preview: spender, amount, chain 11155111.
- [ ] Deposit, withdraw and claims conversion each show the planned steps; the wallet prompt matches each step.
- [ ] Reload during a pending transaction: the request is restored and the receipt is verified once it confirms.
- [ ] MetaMask Mobile in-app browser: connect, read balances, open a sheet. (There is no WalletConnect: a phone browser
      without an injected wallet can read but not sign.)
- [ ] Disconnect, then reconnect.
- [ ] **Request demo tokens** (Wallet page): **Copy** puts the connected address on the clipboard (HTTPS allows the
      Clipboard API). The button opens `github.com/Maheshsiddu29/porkfolio/issues/new` in a new tab with the title,
      the address and the four acknowledgements filled in. Do not submit test issues from the preview unless intended:
      every issue is public.

## 5. RPC and oracle failure handling

In browser DevTools (Network → request blocking) on the dashboard preview:

- [ ] Block `ethereum-sepolia-rpc.publicnode.com`. Reads fail over to `sepolia.gateway.tenderly.co` only after it
      proves the same chain and deployment. The Overview stays Live, and the network details show the switch.
- [ ] Block both endpoints. The status becomes Stale, with the last verified block and time and a **Try again**
      button. No RC1 or example numbers appear. Unblock both: it returns to Live without a reload.
- [ ] Block both, then reload. The snapshot saved in this browser is shown, labelled as saved, and it never enables
      trading or LP actions. With no saved snapshot: "Can’t reach Sepolia".
- [ ] **Clear cached history and rebuild** (Overview → network details), then block both endpoints and reload. The
      saved snapshot is still shown (fixed in UX-05B: it used to be missing for up to a minute).
- [ ] Oracle: while the adapter refuses or the mid is outside the hook limit, pUSD-equivalent values show "—" with "No
      valid oracle mid". Backing, capital and history stay visible, and quoting pauses with an explanation. (On the
      preview this happens only if the Sepolia sources go stale; the fork check is `capture:ux05` section
      `oracle-stale`.)
- [ ] Throttle the network to "Slow 3G". Skeletons show while loading, then data. Nothing is labelled Live before a
      verified read.
- [ ] The network panel shows reads only to the two public endpoints, and no key in any URL.

## 6. Security spot checks on the built output

- [ ] Search the deployed JavaScript (Sources) for `privateKey`, `mnemonic`, `keystore` and `infura.io/v3/`, and for
      `alchemy.com/v2/` or other keyed RPC hosts: none.
- [ ] `git ls-files` lists no `.env` other than the examples, and no `*.key` or `keystore/`.
- [ ] No source maps that expose local paths. The bundles contain no `/Users/` path.

## 7. Production promotion (owner decision, after the preview passes)

The owner approves production in a separate decision. Order matters because each `*_URL` value is baked in at build
time:

1. Set the Production values of `DASHBOARD_URL` and `WEBSITE_URL` to the production domains (§1).
2. Dashboard first: `vercel promote <dashboard-preview-url>` from the linked dashboard project, or **Promote to
   Production** in the dashboard UI. Its Preview `WEBSITE_URL` is baked in, so either the Preview value already names
   the production website domain, or deploy production from the commit with `vercel --prod` instead of promoting.
3. Website: promoting a preview would keep the preview `DASHBOARD_URL`. Build production instead, from the same commit
   with the Production environment (`vercel --prod`), or promote only if the Preview `DASHBOARD_URL` already names the
   production dashboard domain.
4. Repeat §2–§5 quickly on the production domains: navigation, Live status, one connect, one RPC block.
5. Record the deployment URLs, commit SHA and time in the release notes.

## 8. Rollback

The site is static and reads the chain directly. A rollback changes only the served files: no contract, chain state or
user funds are involved. Saved browser history is scoped by chain and deployment hash, so an older build reads it
safely or ignores it.

1. `vercel rollback` (the previous production deployment) or `vercel rollback <deployment-url>` from the linked
   project. **Instant Rollback** in the Vercel dashboard does the same. Roll back each project on its own.
2. After a rollback, Vercel stops assigning the production domain to new deployments automatically until a deployment is
   promoted again. Confirm the current behaviour in the Vercel docs at the time.
3. Check the production domains: `/`, `/live/`, docs pages, Live status.
4. Roll forward with `vercel promote <fixed-deployment-url>` once a fixed preview passes this checklist.

If the website's `DASHBOARD_URL` must change (for example, the dashboard domain changed), the website needs a rebuild;
a rollback alone does not change it.

## 9. Record

| Item | Value |
| --- | --- |
| Release candidate commit | |
| Website preview URL | |
| Dashboard preview URL | |
| Checked by / date | |
| Browsers and devices | |
| Failures and follow-ups | |

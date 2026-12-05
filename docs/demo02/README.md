# DEMO-02: Test token request experience

Judges and developers request the per-judge allocation (3,000 pUSD and 1 pETH) through a prefilled, public GitHub issue.
The owner reviews each request and sends the tokens by hand with the DEMO-01 workflow
([TOKEN_ALLOCATION §6](../demo01/TOKEN_ALLOCATION.md#6-judge-request-handling)).

The app has no backend, bot, key or automatic transfer for this. No Solidity or contract changed. Nothing was pushed,
deployed or sent to a public network, and no test issue was opened.

## What the user sees

| Where | What |
| --- | --- |
| Dashboard, **Wallet** page | A **Demo tokens** panel: the connected address in a labelled, read-only field with **Copy**; **Request demo tokens** (opens the issue in a new tab with the address filled in); four conditions. Without a wallet the link has a placeholder address. On another network it notes that the tokens arrive on Sepolia at the same address. |
| Dashboard, **Start here** step 5 | The request button (address filled in on Sepolia), shown until the wallet holds the tokens, and a one-line summary of the conditions. |
| Website, **Try it on Sepolia** | A **Request 3,000 pUSD and 1 pETH** card after the six steps: the conditions, the button (placeholder address; a static site has no wallet), and a link to the app's Wallet page to fill in the address. Step 5 is renamed **Request Porkfolio test tokens**. |
| Docs, **Using the app** | A **Request test tokens** section with the button and the conditions. The SDK guide's install section points to it. |

The conditions, worded the same everywhere, come from `TOKEN_REQUEST_TERMS`:

1. The request is a public GitHub issue: your address and GitHub username are visible to everyone. You need a GitHub
   account.
2. Tokens are sent by hand after the Porkfolio team reviews the request. It is not instant and nothing is sent
   automatically.
3. Sepolia ETH for gas is not included. Get it separately from a public Sepolia faucet.
4. Never post a secret key, recovery phrase or password. Porkfolio will never ask for one.

## The issue

`frontend/rc1-dashboard/live/token-request.js` (no imports; used by the app and the website build) builds
`https://github.com/Maheshsiddu29/porkfolio/issues/new?title=…&body=…`, percent-encoded:

- **Title:** "Demo tokens: 3,000 pUSD and 1 pETH for 0x1234…abcd". Without a valid address it ends "for my Sepolia
  address".
- **Body:** the network (Ethereum Sepolia, 11155111), the address (or "<paste your Sepolia wallet address>"), the
  amounts, and four checkboxes: public, manual approval, Sepolia ETH separate, direct account. Then a warning never to
  post secrets.
- **Not used:** an issue template. A template takes effect only once it is on the default branch, and this work is
  not pushed. Labels in the link are also left out, because GitHub applies them only for users with triage rights.

Only a 0x address of 40 hex characters is placed in the link. Any other value gets the placeholder.

**GitHub Issues availability** (`gh api repos/Maheshsiddu29/porkfolio`, 2026-12-05): `has_issues: true`,
`visibility: public`, not archived, 0 open issues. Opening an issue requires a GitHub sign-in.

## Validation (2026-12-05)

| Gate | Result |
| --- | --- |
| Live app unit tests | 84/84 (78 + 6 in `test/demo02.test.js`) |
| Website tests, lint | 16/16 (14 + quickstart card + docs section), lint clean |
| Website build, also with `VERCEL=1 DASHBOARD_URL=https://dash.example/`; live build; RC1 replay check | pass; the hosted build contains the issue link on `/` and `/docs/app/`; 100/100 |
| `npm --prefix frontend/rc1-dashboard/live run check:demo02` (fork, fresh account without tokens; production website build served locally) | **23/23** (`data/demo02/check-results.json`) |
| Judge, fork and guided journeys | pass, 16, 15 and 15 steps |
| UX-05B keyboard and accessible-name checks | 14/14 |

What `check:demo02` covers:
- Before connecting: the link carries a placeholder address and there is no copy button.
- After connecting:
  - the link opens `github.com/Maheshsiddu29/porkfolio/issues/new` in a new tab with `noopener`;
  - the issue carries the address, the allocation and the public notice;
  - the address field is labelled;
  - **Copy** writes the address to the clipboard and announces "Address copied".
- Layout: the Wallet panel and Start here step 5 at 1440, 820, 390 and 320 px; the website card and the docs section at
  1280, 390 and 320 px. Nothing overflows the page or its panel.
- No console errors. No request left the machine except the fork RPC: GitHub was never contacted.

Screenshots: `data/demo02/screenshots/`.

Fixed along the way:
- the request button was 9 px too wide in Start here at 320 px;
- the docs button inherited the article link style (pink text on pink);
- the check initially measured the website before its stylesheets had loaded.

## Limits

- The request is public by design. Anyone can see which addresses asked, and anyone can open a request for any
  address: the owner checks the account before sending (TOKEN_ALLOCATION §6).
- Where the browser blocks the Clipboard API (an insecure origin or a denied permission), **Copy** selects the address
  for a manual copy instead.
- Not checked on a real phone, in MetaMask Mobile, Safari or Firefox, or over HTTPS on a Vercel preview. The preview
  checklist has an item for it.

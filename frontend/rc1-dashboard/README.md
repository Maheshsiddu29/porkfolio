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
- The contracts are release-candidate code: not audited, not deployed to a public network.

## Files

- `index.html`, `styles.css`, `app.js`: shell, charcoal glass theme, routing and events.
- `assets/`: locally served Google Sans Flex Latin variable font and its SIL Open Font License.
- `lib/num.js`: lossless JSON parsing (all integers become BigInt) and exact unit formatting.
- `lib/model.js`: derived values (partitions, trading result, lending income, settlement price) with their formulas.
- `lib/render.js`: HTML-string renderers for every page, shared by the browser and `check.mjs`.
- `sync-data.sh`, `check.mjs`, `data/` (copied recording).

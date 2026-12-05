# Porkfolio

Porkfolio is a shared liquidity reserve for Uniswap v4 custom-curve hooks. LPs deposit into a Rule-X shard.
Independent hooks fund quotes from that one reserve. The shard records exactly which LPs funded each quote, and it
settles the proceeds, or the inventory, back to those original funders. A fair router decides which shard funds each
quote; neither the trader nor the hook can choose.

> **Testnet demonstration, unaudited.** pUSD and pETH are fixed-supply test tokens with no value; they cannot be
> redeemed for USDC, ETH or anything else. Trades are priced from live Chainlink and RedStone USD feeds. The shard's
> minimum-deposit, displacement and lock-up checks, however, value pETH at a fixed 3,000 USD, not at the market price.
> At today's prices this admits smaller pETH deposits and lets a pETH-holding LP withdraw part of its principal before
> its 24-hour lock ends. Payouts and accounting are unaffected. This must be resolved before any deployment that holds
> value. Nothing here is a liquidity guarantee: withdrawals depend on maturity, open commitments and queued exits, and
> settlement can return pETH in kind. No mainnet returns have been realized, and no lending income is earned on the
> public deployment. See [known limitations](docs/KNOWN_LIMITATIONS.md).

## Try Porkfolio

**[Launch App](https://porkfolio-phi.vercel.app/live/)** ·
**[Website](https://porkfoliowebsite.vercel.app/)** ·
**[Documentation](https://porkfoliowebsite.vercel.app/docs/)**

Explore the shared liquidity reserve on Ethereum Sepolia.
No wallet is required for read-only exploration.

| Feature | Description |
| --- | --- |
| Overview | Shared reserve, liquidity, capital utilisation and analytics |
| Trade | Guided swaps across two independent hooks |
| Liquidity | Deposits, portfolio, maturity countdowns and eligible withdrawals |
| Activity | Transaction history and verified on-chain receipts |

### Getting started

1. Launch the app and connect MetaMask.
2. Switch to Ethereum Sepolia.
3. Get Sepolia ETH for gas from a public faucet, then request **3,000 pUSD and 1 pETH** with **Request demo tokens**
   (on the app's Wallet page, in Start here, or in the website quickstart). It opens a prefilled **public** GitHub issue
   with your Sepolia address; the team reviews it and sends the tokens by hand. Nothing is sent automatically, and
   Sepolia ETH is not included.
4. Follow the guided trading or liquidity workflow.

See the [Judge Quickstart](docs/demo01/JUDGE_QUICKSTART.md)
for detailed instructions.

### For developers

- [Protocol architecture](https://porkfoliowebsite.vercel.app/docs/protocol/)
- [TypeScript SDK tutorial](https://porkfoliowebsite.vercel.app/docs/sdk/)
- [Hook integration guide](https://porkfoliowebsite.vercel.app/docs/hooks/)

Both frontends are hosted on Vercel. For local development,
see [Development](docs/DEVELOPMENT.md).

## What is deployed

**Ethereum Sepolia (chain 11155111).** One shared shard, used by two releases of the hooks, on the canonical Uniswap
v4 PoolManager (`0xE03A1074c86CFeDd5C142C4F04F1a1536e203543`), UniversalRouter v2.1.2
(`0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3`) and Permit2.

| Role | Contract | Address |
| --- | --- | --- |
| **New trades (client default)** | `LegacyScanRouter` (replacement router, depth 7, 128 positions) | `0x2E6B4F69Ee5b02d0E49F0b6baC9d8f4f7d7891Ab` |
| | Hook A, `FairShardHook`: exact-input sell, oracle mid widened by uncertainty and a fixed edge; registry ID 3 | `0x2bA6917A877C01081023003f1fFB64443D364888` |
| | Hook B, `ImpactShardHook`: exact-output sell, size-dependent edge; registry ID 4 | `0x1a898E6626E6123BA48d97c0567a1984A773C888` |
| **Legacy (settlement of its own commitments only)** | `FairRouter` | `0x27E50cFb75CF66eA57623814efeA0a824123fD1c` |
| | Hook A, registry ID 1 / Hook B, registry ID 2 | `0xcac2f07af4687660513483ef4dF6AD38611f4888` / `0x586768A703150915cf8065f0fCb21f9978750888` |
| **Shared** | Rule-X shard (`RuleXShard` clone) | `0xEfE420a72F39A365f1583Fff8539674F8f08be06` |
| | `ShardFactory` / `PriceRiskAdapter` / `ClaimGateway` | `0xf581662414Da28C6f6857412264bA61A42103CA8` / `0x2BCCf8a0D2e2f22a939AfE2C8Ef8aeB88cc59629` / `0x4B293c106efaDFF1eA599b625ee872093a53F1b4` |
| | pUSD (6 decimals) / pETH (18 decimals) test tokens | `0x49d5E60035e13b3736e5D26ef7ecEAbA52f9cC39` / `0x38293A5D8A879Af5e2Eb2D3eb80121CA82f6acC1` |

Manifests with runtime code hashes:

- [ROUTER-02 v2](data/router01/release/router02-sepolia.manifest.v2.json) (`clientDefault: "replacement"`);
- [LIVE-02](data/live02/public/execution/manifest.json);
- their SDK projections in [`sdk/src/deployments/`](sdk/src/deployments/).

At block 12,267,396 all 17 runtime code hashes matched on two independent RPCs
([log](data/release02/onchain-verify.log)).

**What ran publicly.** Every transaction was individually approved by the owner and receipt-verified.

| Run | Transactions | Result |
| --- | --- | --- |
| LIVE-02 deployment and demonstration, 2026-12-02/03, blocks 12,259,328–12,262,569 | 57 | 54 succeeded. They cover deployment, three LP deposits (10,000, 20,000 and 100,000 pUSD), a router join, Hook A and Hook B sales open together on the shard, recycles to the original funders, and two in-kind recoveries. The reverts were one out-of-gas token creation under Sepolia's new gas schedule and two trader slippage limits. [Evidence](data/live02/public/README.md) |
| ROUTER-02B cutover, 2026-12-03, blocks 12,266,153–12,266,486 | 8 | All succeeded: replacement router, two hooks, two registrations, two pools, shard join. LP balances, lots and commitments were unchanged. [Plan](docs/router01/CUTOVER_PLAN.md) · [Ledger](data/router01/cutover/ledger.json) |
| ROUTER-02 public acceptance, blocks 12,266,623–12,266,786 | 7 | All succeeded: approvals, then a Hook A sale and recycle and a Hook B buy and recycle through the replacement router. Each recycle credited the three original funders in their 1 : 2 : 10 funding proportion. [Evidence](data/router01/acceptance/router02-acceptance.json) |

**Not yet run publicly:**

- LP withdrawals. The first lots mature from 2026-12-04 05:12 UTC.
- Judge token distribution. Requests arrive as public GitHub issues; each transfer is approved and sent by the owner
  (see [DEMO-01](docs/demo01/TOKEN_ALLOCATION.md#6-judge-request-handling)). None has been sent yet.

No lending sleeve is attached to the public shard.

## Security remediation

- **A01-H1, router liveness (high), fixed for new trades.** The independent review found that nine paused shards
  could make every routed sale revert, and that the revert undid the cleanup that would have removed them.
  - `LegacyScanRouter` removes the early stop: a route checks up to the configured 128 positions, and a check below the
    weight floor consumes no funding visit or pass charge.
  - Targeted gas qualification at 128 positions stayed under 15 M per swap (largest 13,588,358, Cancun rules). The
    256-position configuration exceeds 15 M and is not supported.
  - It was deployed by the ROUTER-02B cutover and accepted publicly.
  - The legacy `FairRouter` keeps the flaw, but clients only use it to recycle or recover legacy commitments, which do
    not route.
  - [Root cause](docs/router01/ROOT_CAUSE.md) · [Implementation](docs/router01/IMPLEMENTATION_REPORT.md) ·
    [Qualification](docs/router01/RELEASE_QUALIFICATION.md) · [Independent review](docs/router01/INDEPENDENT_REVIEW.md)
- **AUDIT-01 medium findings (reproducibility and documentation).** The deployed sources, manifests, evidence and
  these documents are now committed. AUDIT-01 counts them resolved once the owner also publishes them.
  [RELEASE-02 report](docs/release/RELEASE02_REPORT.md)
- **Client safeguards.** SDK-04 and APP-05 work in the SDK and dashboard:
  - every transaction is preflighted, exactly simulated, reviewed, wallet-confirmed and receipt-verified;
  - approvals are exact by default; optional spending caps are bounded, never unlimited;
  - an ERC-6909 claim allowance is required before converting claims back to tokens;
  - signing only happens from direct accounts on chain 11155111.

  [SDK-04](docs/router01/SDK04_INTEGRATION.md) · [APP-05](docs/router01/APP05_LP_LIFECYCLE.md)

Open findings are listed in [known limitations](docs/KNOWN_LIMITATIONS.md). This is an engineering review, not a
formal audit.

## Integrations

| Partner | How it is used | Evidence |
| --- | --- | --- |
| Uniswap v4 | Canonical PoolManager, hooks with `beforeSwap` return deltas, UniversalRouter v2.1.2 and Permit2 for every trade | Sepolia receipts above |
| Chainlink | ETH/USD and USDC/USD feeds on Sepolia (first price source, 5,400 s and 88,200 s maximum age) | [LIVE-02 recheck](docs/live02/RECHECK.md) |
| RedStone | ETH/USD and USDC/USD on Sepolia (second source; both must agree, or trades refuse) | [LIVE-02 recheck](docs/live02/RECHECK.md) |
| Euler | eUSDC-1 vault on a Unichain mainnet fork for the optional lending sleeve; fork only, not on Sepolia | [LEND-01](docs/lend01/VALIDATION_REPORT.md) · [MAINNET-01](docs/mainnet01/VALIDATION_REPORT.md) |
| viem | TypeScript SDK and dashboard | [SDK](sdk/README.md) |
| Vercel | Static hosting for the website and dashboard | [Vercel readiness](docs/web01/VERCEL.md) |

Unichain mainnet was exercised on forks only. A public deployment there is blocked by the absence of a supported L2
sequencer uptime feed.

## Research results

All results are simulations or historical replays, not realized returns.

- **Shared vs isolated reserves.** In the historical replay of 199,178 Unichain USDC/ETH swaps (BACKTEST-03), at the
  recorded 8,082-pip oracle band only 8 prints had a competitive, fundable quote, and every reserve structure filled the
  same volume. Only under a zero-band assumption with every competitive print routed did sharing raise modeled fill,
  from 6.58% to 19.62% of notional. [BACKTEST-01](docs/backtest01/VALIDATION_REPORT.md) ·
  [BACKTEST-02](docs/backtest02/VALIDATION_REPORT.md) · [BACKTEST-03](docs/backtest03/VALIDATION_REPORT.md)
- **Lending.** The sleeve works mechanically with Euler's real vault code on a fork. Fixed lending lost net value in
  every reproduced comparison. Conditional lending found almost no qualifying windows, and showed no evidence of a
  positive incremental result. [LEND-01](docs/lend01/VALIDATION_REPORT.md)
- **Gas.** GAS-01's packed ledger measured 727,766 gas for the W1 benchmark on a Unichain fork (Cancun rules). Sepolia's
  newer schedule costs more. Public receipts: Hook A sale about 790,000–970,000, recycle about 445,000, later LP deposit
  785,628. [Status](docs/STATUS.md)

## Source provenance

| | Revision |
| --- | --- |
| LIVE-02 contracts (shard, factory, legacy router, adapter, gateway, hooks, tokens) | built from `161f8b405c8dcca6371c63f9ba8c96af8db7b338` (LIVE-02 manifest `sourceCommit`) |
| Replacement router | `src/rc2/LegacyScanRouter.sol`, SHA-256 `49887d61…e390`, pinned in the ROUTER-02 manifest with artifact fingerprints ([fingerprints](data/router01/release/fingerprints.json)) |
| Replacement hooks | the same `FairShardHook` / `ImpactShardHook` source as LIVE-02, with new constructor arguments |
| Submission | the original Hackathon submission at `08acfb9`. Relative to `161f8b4`, `src/` only adds `LegacyScanRouter.sol`; `lib/`, `foundry.toml`, `foundry.lock`, `remappings.txt` and `.gitmodules` are identical |

To check:

1. `git diff --stat 161f8b4 -- src lib foundry.toml foundry.lock remappings.txt .gitmodules` lists only the router
   file.
2. `forge build`, then `npm --prefix sdk ci && npm --prefix sdk run abi:check`, checks the locally compiled ABIs
   and creation and runtime bytecode against the pinned fingerprints and manifests. The runtimes are compared with
   immutables masked. The artifact files' debug data, which changes with every added source file, is not compared.

## Documentation

- [Status](docs/STATUS.md): which validation covers what, and its result.
- [Known limitations](docs/KNOWN_LIMITATIONS.md).
- [Architecture](docs/ARCHITECTURE.md) and [Development](docs/DEVELOPMENT.md).
- [Independent review (AUDIT-01)](docs/audit/AUDIT01_INDEPENDENT_REVIEW.md): an engineering review, not a formal audit.
- [Judge experience (DEMO-01)](docs/demo01/README.md).
- [Release readiness (RELEASE-02)](docs/release/RELEASE02_REPORT.md).

Earlier generations, research and the original reports are kept in the local `Porkfolio-Archive` and in Git history.

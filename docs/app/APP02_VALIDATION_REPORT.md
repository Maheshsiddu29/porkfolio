# APP-02 Wallet Integration and Transaction Lifecycle

**Status: PASS for direct-account wallet connectivity and approvals.** The built dashboard passed desktop and mobile browser checks. The ERC-20 and Permit2 approval paths each verified a successful receipt on the isolated Sepolia fork. A deliberately reverted approval left both allowances unchanged.

## Wallet integration

The Live Sepolia page keeps the APP-01 overview and adds a **Wallet** section. It discovers MetaMask and other EIP-6963 injected providers and falls back to an EIP-1193 browser wallet when available. Disconnect clears the local session and its remembered connector. Existing wallet site permissions remain under wallet control. Reopening the page can restore a previously authorized connection using `eth_accounts` without showing a connection prompt. Sepolia switching is a separate button. Account and network changes clear the previous account’s values and require a valid Sepolia session for approvals. [Wallet session](../../frontend/rc1-dashboard/live/wallet-session.js) · [Wallet panel](../../frontend/rc1-dashboard/live/wallet.js) · [EIP-6963](https://eips.ethereum.org/EIPS/eip-6963)

The panel shows native Sepolia ETH, pUSD and pETH balances, each token’s allowance to Permit2, the stored Permit2 allowance to Universal Router, its expiry, and the effective allowance. The SDK pins these reads to one block and checks its hash before returning. Effective allowance is the lower of the two approval layers through the recorded Permit2 expiry second and zero after it. Failed refreshes label previously loaded balances stale and disable a new preview. Account, block, and transaction links use Sepolia Etherscan. [Wallet SDK reads](../../sdk/src/live02-approvals.ts) · [Allowance SDK reads](../../sdk/src/live02-reads.ts) · [Pinned Permit2 logic](../../lib/v4-periphery/lib/permit2/src/AllowanceTransfer.sol)

## Approval verification

| Action | On-chain destination | Spender and bounds |
| --- | --- | --- |
| ERC-20 approval | Selected LIVE-02 pUSD or pETH token | Permit2 `0x000000000022d473030f116ddee9f6b43ac78ba3`. The user enters a positive exact amount bounded by the token’s fixed supply. This ERC-20 approval has no on-chain expiry. |
| Permit2 approval | Verified Permit2 | Universal Router v2.1.2 `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3`. An equal or larger ERC-20 allowance to Permit2 is required. The user enters the exact amount and an expiry in the future relative to the preflight block. |

The SDK derives token and spender addresses from the pinned LIVE-02 manifest and verifies the receipt anchor and the runtimes of the selected token, Permit2, and Universal Router. The approval preview shows account, network, token, spender, destination, amount, expiry, estimated gas units, and the maximum estimated fee. A separate button asks the wallet to confirm. The app then rechecks identity, freshness, calldata, prerequisites, simulation, gas, and sufficient native balance against the displayed fee cap. The cap uses the RPC fee estimate and a gas limit of 125% of the preview estimate, rounded up. A higher required gas limit, an expired review, or a base fee plus tip above the reviewed cap requires a new preview. [Approval calldata and verification](../../sdk/src/live02-approvals.ts) · [Transaction manager](../../frontend/rc1-dashboard/live/transaction.js)

## Transaction lifecycle coverage

| State | Verified behavior |
| --- | --- |
| Preparing and Simulating | Checks account, chain, pinned addresses, exact request, allowance prerequisites, fee affordability, and a fresh block. Runs a read-only call and current gas estimate. |
| Review and Awaiting wallet confirmation | Separate preview and signing actions. One in-flight request per tab. The application never submits or retries from connection, a simulation, or an unresolved wallet response. |
| User rejected | Handles the EIP-1193 rejection code and releases the in-flight action for a fresh review. |
| Submitted and Pending | Saves the returned hash to the tab’s session journal. Tracking can resume on reload and continues after a wallet disconnect. A canonical receipt needs two confirmations before the app reports success or revert. |
| Confirmed success | Independently fetches the actual transaction and receipt. Requires a supported direct transaction whose sender, destination, calldata, and native value match, a canonical successful receipt, and both the expected approval event and exact end-of-block allowance. Refreshes balances and shows actual gas used and fee. |
| Confirmed revert | A canonical reverted receipt for the matching request shows failure and actual gas used and fee. |
| Replaced or cancelled | If the original sender and nonce were observed, the tracker can locate a canonical replacement by checking up to 12 recent blocks. A zero-value transfer from the sender to itself with empty calldata is classified as a cancellation. A replacement links to its own hash and receives its own status. |
| Confirmation invalidated | While tracked, the app checks the recorded inclusion block’s hash. A reorganization invalidates the prior result, refreshes the balances, and resumes tracking. Two confirmations leave residual reorganization risk. |
| Requires review | Covers an unavailable RPC, a non-verifiable request or receipt, missing effect, and a missing hash or canonical receipt. Hash-bearing requests remain tracked. With no wallet hash, the app retains the unresolved state and leaves reconciliation to the operator in the wallet. |

## EIP-7702 and judge demo

The LIVE-02 MetaMask workflow demonstrated that a wallet sends through its own selected RPC. Its preserved public ledger records a type-4 revocation at transaction nonce 7 with the self-authorization at nonce 8, advancing the trader’s nonce to 9. The app cannot reuse direct nonce or calldata assumptions for Smart Account wrappers. It reads sender code before submission and at receipt verification, recognizes the `0xef0100` delegation indicator, and checks the on-chain envelope and exact calldata. A delegated account, authorization-bearing transaction, or unsupported wrapper cannot produce a confirmed approval. APP-02 supports read-only wallet views for smart accounts. The initial judge demo uses a direct EOA for approvals. [LIVE-02 MetaMask workflow](../live02/METAMASK_WORKFLOW.md) · [LIVE-02 preserved ledger](../../data/live02/public/ledger.json) · [LIVE-02 recovery assessment](../live02/GLAMSTERDAM_RECOVERY.md) · [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702)

## Isolated fork evidence

Anvil forked the genuine public deployment at Sepolia block **12,264,404** using distinct local chain ID **31338** and a loopback RPC. A disposable account was generated in memory and funded on the fork only. The application’s transaction manager drove the flow with a local wallet adapter. The test verified both deployment bindings and the state changes and refused insufficient ETH, missing upstream ERC-20 allowance, and an expired Permit2 deadline before sending. Concurrent submit calls produced one send per intent. [Fork script](../../data/app02/fork-check.mjs) · [Measured receipts and allowance reads](../../data/app02/fork.json)

| Fork action | Amount requested | Receipt status | Gas used | Resulting allowances |
| --- | ---: | --- | ---: | --- |
| ERC-20 pUSD to Permit2 | 7.000001 pUSD | Success | 45,795 | ERC-20 7.000001 pUSD, Permit2 0 pUSD |
| Permit2 pUSD to Universal Router | 5.000001 pUSD | Success | 47,578 | ERC-20 7.000001 pUSD, Permit2 5.000001 pUSD |
| ERC-20 pUSD, with test-only 24,000 gas limit | 7.000002 pUSD | Reverted | 24,000 | Both prior allowances retained |

The forked Permit2 expiry was stored exactly as Unix second `1796321639` (2026-12-03 18:13:59 UTC). These receipts and gas measurements are local fork evidence. Browser balance reads were public and read-only. [Fork results](../../data/app02/fork.json)

To reproduce the fork check, run these from the repository root in separate terminals using the installed APP-01 dependencies.

```sh
anvil --fork-url https://ethereum-sepolia-rpc.publicnode.com \
  --fork-block-number 12264404 --chain-id 31338 --host 127.0.0.1 --port 8738 \
  --accounts 0 --no-storage-caching --quiet
```

```sh
node data/app02/fork-check.mjs
```

## Browser and build results

Chrome tested the built app at 1440 × 1000 and 390 × 844 with no horizontal overflow or runtime exceptions. An injected EIP-6963 stand-in exercised wallet discovery, wrong chain, explicit switch, account change, silent reconnect, disconnect, live balances and allowances, the Permit2 expiry control, the ERC-20 review, and an explicit rejection. The screenshots show read-only balance results at Sepolia block **12,264,489**. The preview test supplied a synthetic ETH balance only after the screenshots so it could reach the review and rejection paths. The stand-in made no wallet writes during connection and refused the one explicitly requested send. The native MetaMask confirmation window was outside this browser test. [Browser checks](../../data/app02/browser.json) · [Desktop wallet](../../data/app02/wallet-desktop.png) · [Mobile wallet](../../data/app02/wallet-mobile.png)

| Command | Result |
| --- | --- |
| `npm --prefix frontend/rc1-dashboard/live run build` | PASS. Live and replay entries built. [Log](../../data/app02/frontend-build.log) |
| `npm --prefix frontend/rc1-dashboard/live test` | PASS. 15 tests, including nine wallet and transaction tests. [Log](../../data/app02/frontend-test.log) |
| `node frontend/rc1-dashboard/check.mjs` | PASS. 100/100 replay checks. [Log](../../data/app02/replay-test.log) |
| `npm --prefix frontend/rc1-dashboard/live run abi:check` | PASS. [Log](../../data/app02/abi-check.log) |
| `npm --prefix sdk run typecheck`, `npm --prefix sdk run build`, `npm --prefix sdk test` | PASS. 12 SDK tests. [Typecheck](../../data/app02/sdk-typecheck.log) · [Build](../../data/app02/sdk-build.log) · [Tests](../../data/app02/sdk-test.log) |
| `node data/app02/browser-check.mjs` against the Vite preview on port 4731 | PASS. The plain JavaScript frontend has no separate lint or typecheck script. [Log](../../data/app02/browser.log) |
| `forge fmt --check`, `forge build` | PASS. The workspace sandbox prevented a signature-cache write. [Log](../../data/app02/foundry.log) |
| `forge test -vvv` | PASS. 1,121 passed, 0 failed, 131 skipped in the default local run. [Log](../../data/app02/foundry.log) |
| `forge test -vvv --match-contract 'RcInvariantTest\|Rc2InvariantTest'` | PASS. Six invariant tests passed. [Log](../../data/app02/foundry.log) |

## Changed files and APP-03 handoff

- `frontend/rc1-dashboard/live/` adds the wallet session and panel, transaction manager, and tests. The Live Sepolia entry, navigation, and styles integrate the new panel. The dashboard README explains local use.
- `sdk/src/live02-approvals.ts`, `live02-reads.ts`, and `index.ts` add approval encoding and verification, wallet balances, and a shared relevant allowance reader.
- `docs/app/APP02_VALIDATION_REPORT.md` and `data/app02/` record results, scripts, screenshots, and the preservation check.

The only wallet connectors in scope are injected providers, including compatible mobile wallet browsers. Pending protection and the journal apply per tab. Replacements outside the observed nonce and block window require wallet review. Public RPC outages can delay confirmation or refresh. APP-03 needs separately authorized, swap-specific quoting, allowance checks, calldata, and effect verification. The judge wallet should complete a direct-EOA popup smoke test before a separately authorized public approval.

Work stayed on `feat/live02-deployment-readiness` at `161f8b405c8dcca6371c63f9ba8c96af8db7b338`. No local commits. All 138 preserved LIVE-02 hashes verified, and production Solidity is unchanged. [Preservation check](../../data/app02/live02-preservation.log)

STOPPED: no push, merge, PR, deployment, or publication performed.

# APP-05 LP lifecycle

The live dashboard now covers the LP lifecycle on the verified replacement deployment:

- deposits, with each step reviewed in Wallet;
- withdrawal previews and execution;
- converting claims back to tokens;
- maturity countdowns and withdrawal-status explanations;
- in-kind recovery or lapse of expired commitments from either release.

Every action goes through the existing transaction manager: preflight, exact simulation, review, wallet confirmation, two confirmations and a verified receipt. No Solidity changed, no public transaction was sent, and the WEB-01 Vercel files are unchanged. [SDK-04 integration](SDK04_INTEGRATION.md) · [Browser evidence](../../data/router01/app05/) · [Validation log](../../data/router01/app05/validation.log)

## SDK (`sdk/src/live02-lp.ts`)

| Action | Call | Preflight | Receipt check |
| --- | --- | --- | --- |
| `approve-gateway` | `token.approve(ClaimGateway, amount)` | contract runtimes | `Approval` event and exact allowance |
| `mint-claims` | `ClaimGateway.mintClaims(token, amount, owner)` | balance and gateway allowance | `ClaimsMinted`; claims rise and tokens fall by exactly the amount |
| `approve-claims` | `PoolManager.approve(shard, id, amount)` | contract runtimes | ERC-6909 `Approval` and exact allowance |
| `deposit` | `shard.deposit(a0, a1)` | minimum value, claims and claim allowance; lot maturity if mined now | `Deposited`; claims fall exactly; lot matures at receipt block time + 86,400 s |
| `redeem` | `shard.redeem(fraction ppm)` | exact simulated payout; refused with the reason when nothing is withdrawable | `Exited`; claims rise exactly as paid |
| `approve-claims-gateway` | `PoolManager.approve(ClaimGateway, id, amount)` | contract runtimes | ERC-6909 `Approval` and exact allowance |
| `redeem-claims` | `ClaimGateway.redeemClaims(token, amount, owner)` | claims and gateway claim allowance | `ClaimsRedeemed`; claims fall and tokens rise exactly |
| `recover` / `lapse` | `shard.recover` or `lapse(hook, k)` for the commitment's own release | state 2 or 1, and block time past the deadline | state goes from 2 (or 1) to 0 at the receipt block, after the deadline |

`nextDepositStep` chooses the next deposit transaction from a `getLive02LpWallet` snapshot. Existing claims reduce the amount to mint. `nextClaimsStep` does the same for converting claims back to tokens. Approvals are exact, never unlimited. Deposits below 1,000 pUSD at the reference price (1 pETH = 3,000 pUSD) are refused before the first step, because the shard would refuse them at the last.

The browser run found that `redeemClaims` needs an ERC-6909 claim allowance to the gateway, because the PoolManager burns the claims on the gateway's call. Without it, the simulation reverted with an arithmetic underflow. The separate exact approval step now precedes the conversion, and the preflight explains the missing approval instead of reverting.

## Dashboard

- **Liquidity provider** section, a new nav entry:
  - per-lot maturity, with countdowns as of the latest block timestamp, never the device clock;
  - withdrawal status and its reasons: unexpired lots, open commitments or queue locks;
  - the simulated instant redeem, the full-exit time, and when a queued exit started now would complete;
  - a four-step deposit plan with one transaction per review;
  - a withdrawal percentage previewed in the review before the wallet prompt;
  - claims in the PoolManager, with two-step conversion back to tokens.
- **Trade panel:** once the checked block's timestamp passes a commitment's deadline, a "Review in-kind recovery" (filled) or "Review lapse" (reserved) action appears. It works for replacement commitments and, through the legacy options, for legacy ones.
- **Wallet:** LP intents carry their release and pass through the same journal, restore, review and verification flow as trades. The deposit form clears after a confirmed deposit. On mobile, lots stack into labelled rows.

## Isolated fork browser test

`npm --prefix frontend/rc1-dashboard/live run test:e2e:fork` builds the production bundle, forks Sepolia at a finalized block on a loopback anvil, aligns the fork clock with wall time and warms the fork state. It then drives headless Chrome through the DevTools protocol:

- The page's requests to the public Sepolia RPC are answered by the fork.
- Every other external request is blocked and recorded; the final run recorded none.
- An injected EIP-6963 test wallet sends transactions to the fork as the impersonated trader. No key is used.

The final run forked block 12,267,080 (`0x6eb0a446…`) and passed 15 steps:

1. The overview verified both releases and reached Live. The wallet connected.
2. Wrong network: LP actions are hidden, with "Switch to Ethereum Sepolia".
3. A replacement Hook A sale opened commitment #2. A legacy Hook A commitment (#4) was opened through the SDK as a fork-only fixture.
4. No recovery action before the deadline. After 601 s of fork time, the replacement commitment was recovered in kind, then the legacy commitment through the Legacy Hook A option. Both receipts were verified as settled in kind.
5. A 500 pUSD deposit was refused before any transaction.
6. A wallet rejection was reported and nothing was recorded.
7. The four-step 1,500 pUSD deposit was confirmed and verified. The new lot matures at its block time + 86,400 s.
8. A withdrawal of the new lot was refused: "Nothing is withdrawable until the unexpired lots mature."
9. After 86,401 s of fork time and a reload, the withdrawal preview showed the simulated payout, then executed and was verified.
10. Claims went back to pUSD through the exact gateway claim approval and the conversion.
11. At 390 × 844 px (mobile) there was no horizontal overflow, and an out-of-range percentage showed its error. Desktop at 1280 px also had no overflow.

The run had no console errors. Chrome's default `/favicon.ico` request returns 404 because the page declares no icon; that is pre-existing, and the harness records it as ignored. The only reverting reads were the adapter's `InsufficientSources` after the day-long warp left the oracle stale. The dashboard shows "Pricing unavailable" in that state, and the LP actions do not use the oracle.

## Validation

All runs used Node 22.21.0 at HEAD `89a0ec0`, with the changes uncommitted.

| Command | Result |
| --- | --- |
| `npm --prefix sdk test` | 25 pass (6 new LP tests) |
| `npm --prefix sdk run typecheck` | pass |
| `npm --prefix sdk run abi:check` | pass |
| `npm --prefix sdk run build` | pass |
| `npm --prefix sdk run test:fork` | 5 pass |
| `npm --prefix frontend/rc1-dashboard/live test` | 29 pass (4 new) |
| `npm --prefix frontend/rc1-dashboard/live run abi:check` | pass |
| `npm --prefix frontend/rc1-dashboard/live run build` | pass |
| `npm --prefix frontend/rc1-dashboard/live run test:e2e:fork` | 15 steps pass, 16 screenshots |
| `npm --prefix frontend/website test` | 5 pass |
| `npm --prefix frontend/website run build` | pass |

## Limitations

- **Queued exits:** `request` and `complete` are not offered, because `request` emits no event and the dashboard cannot list request IDs afterwards. The panel shows queue locks and when a request started now would complete.
- **Forked time:** the browser test uses anvil 1.7.1 and moves fork time forward. It provides no gas evidence and no evidence for real wallets such as MetaMask.
- **Fork state:** warming the fork and aligning its clock are test fixtures. They make a lazily loaded fork behave like the live chain for the dashboard's deliberate 8 s timeout and 120 s freshness rule, and neither rule was changed.

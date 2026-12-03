# APP-03 Two-Hook Swap and Recycling Interface

| Path | Status | Verified result |
| --- | --- | --- |
| Hook A exact-input sale | **PASS** | A disposable wallet sold exactly 0.5 pETH through the verified Universal Router and received 800.167579 pUSD. |
| Hook B exact-output sale | **PASS** | The wallet received exactly 2,000 pUSD and paid 1.249760706402693953 pETH through Hook B. Both sales remained open on the shared shard simultaneously. |
| Hook A and Hook B recycling | **PASS** | Each recycle bought the entire counter inventory of its original commitment, cleared that commitment, and reconciled the three original-funder credits. |

The table reports local fork results. Public Sepolia was used for read-only browser quotes and commitment lookup. [Independent first-sale run](../../data/app03/fork-sales.json) · [Final fork receipts, calldata, and reconciliation](../../data/app03/fork.json)

## Interface and controls

The existing Live Sepolia page has a **Trade** section with two sale strategies and two recycle strategies. Hook A uses the SDK’s exact-input v4 action `0x06`. Hook B uses the exact-output action `0x08` and passes its maximum input and deadline to the hook as well as to the router. Both recycling modes use exact-output action `0x08`, name the shared shard, and specify the selected hook’s quote ID. Pool keys are sorted by currency address. LIVE-02 has pETH as currency0 and pUSD as currency1. The four preserved successful public transaction inputs still reproduce byte for byte with the SDK. [SDK encoding](../../sdk/src/live02-transactions.ts) · [Historical calldata fixtures](../../sdk/test/fixtures/live02-calldata.json) · [SDK-03 verification](../sdk/SDK03_VALIDATION_REPORT.md)

The quote reads a single block’s fundable capital, oracle reference and hook price. It displays the fixed A edge and the B edge returned by the deployed `edgeOf`. For recycling, B uses the selected leg’s original pUSD funding as its size reference. The initial slippage is **50 bps** and the control accepts whole values from 0 to 500 bps. For exact input, the minimum is `ceil(quote × (10000 − bps) / 10000)`. For exact output, the maximum is `floor(quote × (10000 + bps) / 10000)`. Both round inward at raw token precision. The quote’s transaction deadline is the quote-block timestamp plus 120 seconds. [Quote and bound checks](../../sdk/src/live02-trades.ts)

The trade and approval forms share the APP-02 transaction manager. Before signing, it refreshes the exact intent, checks the account and chain, verifies the relevant contract fingerprints, checks the input token balance, checks both approval layers through the trade deadline, simulates the pinned router call, and estimates current gas and maximum fees against the native balance. The user reviews the encoded bounds before the wallet prompt. A quote outside those bounds, movement larger than the reviewed tolerance, a changed recycle inventory amount, or an expired deadline requires a new quote and review. A fresher quote inside the reviewed bounds keeps the original calldata. The preview explains that later chain state can change before inclusion. [Trade interface](../../frontend/rc1-dashboard/live/trade.js) · [Shared transaction lifecycle](../../frontend/rc1-dashboard/live/transaction.js)

The receipt verifier requires two confirmations, the exact direct transaction envelope, the expected pool and hook events, and matching token transfers between the trader and PoolManager. A sale additionally requires the shard’s matching `Funded` event and a filled commitment at the receipt block. A recycle requires the `Recycled` event, a cleared commitment, and no fresh shard funding event in that receipt. The result shows the actual input, output, gas, fee, block, hook, pool, scoped quote ID, and resulting shared claims. Allocation comes from slot enumeration and on-chain parts at the receipt block. Recycle credits require parent-block parts, release of each recorded exposure, and matching free or owed balance deltas under the ledger’s rounding rule. The UI marks per-LP amounts unavailable when those observations cannot be reconciled. [Receipt and allocation checks](../../sdk/src/live02-trades.ts) · [LIQ-01 settlement rules](../liq01/LIQUIDITY_GUARANTEES.md)

## Isolated fork reconciliation

Anvil used a read-only archive upstream at genuine Sepolia block **12,264,404** and distinct local chain ID **31339**. The harness verified the pinned contracts on the fork. It generated the signer in memory and funded native gas locally. Test-token setup redistributed balances between the source holder and the disposable wallet via the verified balance mapping, keeping the combined balances and fixed supply. The source holder never signed. Sales and recycles then executed through the deployed Token, Permit2, Universal Router, PoolManager, hooks, and shard code. [Fork harness](../../data/app03/fork-check.mjs)

| Action | Scoped quote ID | Local receipt block | Actual input → output | Reviewed bound | Estimated / used gas |
| --- | --- | ---: | --- | --- | ---: |
| Hook A sale | A #4 | 12,264,413 | 0.5 pETH → 800.167579 pUSD | Min. 796.166742 pUSD | 471,069 / 439,175 |
| Hook B sale | B #3 | 12,264,415 | 1.249760706402693953 pETH → 2,000 pUSD | Max. 1.256009509934707422 pETH | 456,560 / 425,129 |
| Hook A recycle | A #4 | 12,264,417 | 803.700210 pUSD → 0.5 pETH | Max. 807.718711 pUSD | 365,186 / 331,799 |
| Hook B recycle | B #3 | 12,264,419 | 2,008.902044 pUSD → 1.249760706402693953 pETH | Max. 2,018.946554 pUSD | 367,162 / 328,927 |

The local receipt hashes in order were `0xec6c4071fe8ef15efbca81238d87da6dc9003b465f99742495d7b0c06ca4742e`, `0x94025236ebde83dc45c20193365415dd52f01c509675977c6d28fc82df629a72`, `0x813a824c0860bf30e2a420c56b761de6175b2fb3bf45f27fd35ad2c6f54bfc49`, and `0xd6b3631026a5f3748795d35f60b98a841e749af7ae2b1a0a5fbf070ce23e082d`. Full receipts include effective gas prices and logs. These gas figures apply to the local fork. [Exact receipt evidence](../../data/app03/fork.json)

| Checkpoint | Physical pUSD raw | Physical pETH raw | Open commitments |
| --- | ---: | ---: | ---: |
| Initial | 126450089411 | 2272942921196593689 | 0 |
| After A sale | 125649921832 | 2772942921196593689 | 1 |
| After B sale | 123649921832 | 4022703627599287642 | 2 |
| After A recycle | 124453622042 | 3522703627599287642 | 1 |
| After B recycle | 126462524086 | 2272942921196593689 | 0 |

Fundable pUSD fell from **113,805.080469** to **111,004.912890** while both commitments were open. At each trade, physical claims equaled accounted backing and moved by the amount opposite to the wallet’s measured token delta. After the two recycles, pETH returned exactly to its initial balance and the shard held 12.434675 more pUSD. These are test-token balances on the fork. [Capital and wallet snapshots](../../data/app03/fork.json)

| Original funder | A committed raw pUSD | A recycle credit raw pUSD | B committed raw pUSD | B recycle credit raw pUSD |
| --- | ---: | ---: | ---: | ---: |
| `0xac0A549A286Bb3b1037e66a026847C35fc1d6e36` | 61551352 | 61823093 | 153846154 | 154530927 |
| `0x17C86FC823d1dFc04905214C40ab048CFdd263dd` | 123102705 | 123646187 | 307692308 | 309061853 |
| `0x7A2Dc5e677e6e15364fDE967A878aC3eD2586192` | 615513522 | 618230930 | 1538461538 | 1545309264 |
| **Total** | **800167579** | **803700210** | **2000000000** | **2008902044** |

The harness exercised insufficient fundable liquidity, the B edge cap, insufficient token balance, missing ERC-20 allowance, insufficient and expired Permit2 allowances, changed quote, expired deadline, wallet rejection, repeat recycling, and oracle unavailability. An intentionally gas-limited sale reverted on the fork and left the wallet balances, backing, and open count unchanged. A separate Hook A commitment then tested expiry and recovery. A local clock advance beyond its deadline left the commitment filled and unsettled until `recover` succeeded. The app classified the confirmed direct recovery receipt as **Recovered in kind**. Fork clock changes were confined to evidence setup and expiry tests. The interface verifies recovery receipts without providing a recovery button. [Negative cases and recovery receipt reference](../../data/app03/fork.json)

The first upstream rejected historical state, so the harness switched to the public Tenderly archive endpoint. The fork also exposed a polling race where a receipt arrived after the head used for that poll. The manager now keeps that receipt pending until a subsequent head check. The final proof waited for setup receipts before proceeding. [First-sale attempts](../../data/app03/fork-sales.log) · [Final fork attempts](../../data/app03/fork.log)

## Browser, build, and tests

Headless Chrome inspected the built page at **1440 × 1000** and **390 × 844**. Both strategies quoted against public Sepolia block **12,264,594** and displayed 50 bps, exact trade units, liquidity, oracle availability, and the review gate. The mobile lookup showed Hook A quote #1 as having no open commitment and left settlement unverified without a receipt. Both layouts had no horizontal overflow or runtime exceptions. The browser check used public reads and did not attach a signer. [Browser observations](../../data/app03/browser.json)

[Hook A desktop](../../data/app03/hook-a-desktop.png) · [Hook B mobile](../../data/app03/hook-b-mobile.png) · [Commitment lookup mobile](../../data/app03/commitment-mobile.png)

| Command | Result |
| --- | --- |
| `npm --prefix frontend/rc1-dashboard/live run build` | PASS. Built live and replay entries. [Log](../../data/app03/frontend-build.log) |
| `npm --prefix frontend/rc1-dashboard/live test` | PASS. 19 tests, including trade bounds, result rendering, and the receipt-head polling regression. [Log](../../data/app03/frontend-test.log) |
| `node frontend/rc1-dashboard/check.mjs` | PASS. 100/100 replay checks. [Log](../../data/app03/replay-test.log) |
| `npm --prefix frontend/rc1-dashboard/live run abi:check` | PASS. [Log](../../data/app03/abi-check.log) |
| `npm --prefix sdk run typecheck`, `npm --prefix sdk run build`, `npm --prefix sdk test` | PASS. 12 SDK tests, including all four recorded calldata comparisons. [Typecheck](../../data/app03/sdk-typecheck.log) · [Build](../../data/app03/sdk-build.log) · [Tests](../../data/app03/sdk-test.log) |
| `node data/app03/browser-check.mjs` | PASS against Vite preview on port 4731. The JavaScript frontend has no separate typecheck command. [Log](../../data/app03/browser.log) |
| `forge fmt --check`, `forge build` | PASS. The user-level signature cache could not be written under the sandbox. [Log](../../data/app03/foundry.log) |
| `forge test -vvv` | PASS. 1,121 passed, 0 failed, and 131 skipped in the default local run. [Log](../../data/app03/foundry.log) |
| `forge test -vvv --match-contract 'RcInvariantTest\|Rc2InvariantTest'` | PASS. Six invariant tests. [Log](../../data/app03/foundry.log) |

For the fork run, start Anvil and run the Node harness from the canonical repository root in separate terminals.

```sh
anvil --fork-url https://sepolia.gateway.tenderly.co --fork-block-number 12264404 \
  --chain-id 31339 --host 127.0.0.1 --port 8739 --accounts 0 --no-storage-caching \
  --compute-units-per-second 120 --quiet
```

```sh
node data/app03/fork-check.mjs
```

## Changed files and remaining limits

- `sdk/src/live02-trades.ts`, `live02-reads.ts`, and `index.ts` add quote, preflight, receipt, and commitment verification and reuse the LP slot scan.
- `frontend/rc1-dashboard/live/` adds the trade panel and integrates it with the existing wallet and transaction manager. The dashboard README describes the entry points.
- `docs/app/APP03_VALIDATION_REPORT.md` and `data/app03/` record the verification, receipts, browser screenshots, and test logs.

The verified route covers the single LIVE-02 demo shard. Oracle and RPC availability still govern quotes and reconciliation. Historical settlement proof and original-funder reconciliation require the relevant parent-block state. The app leaves amounts unverified when archive reads fail or intervening state changes make attribution ambiguous. The initial judge demo uses a direct EOA. Native wallet popup verification and a public trade require separate owner authorization. Work remained local and uncommitted on `feat/live02-deployment-readiness` at `161f8b405c8dcca6371c63f9ba8c96af8db7b338`. Production Solidity is unchanged. All 138 preserved LIVE-02 hashes verified. [Preservation check](../../data/app03/live02-preservation.log)

STOPPED: no push, merge, PR, deployment, or publication performed.

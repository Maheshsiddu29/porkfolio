# ROUTER-01B Sepolia cutover plan

This plan covers preparation only. The target is Ethereum Sepolia, chain ID 11155111. The eight candidate actions ran in a loopback fork. Their receipts carry local block hashes and are rehearsal evidence. A later public execution requires explicit owner authorization of a fresh plan hash and signing envelope. [LIVE-02 receipt-backed manifest](../../data/live02/public/execution/manifest.json) · [Release qualification](RELEASE_QUALIFICATION.md) · [Rehearsal previews and receipts](../../data/router01/release/amsterdam-preview.json)

## State and deployment sequence

Reuse the LIVE-02 PoolManager, factory, existing shard clone, pUSD, pETH, oracle adapter, ClaimGateway, UniversalRouter and Permit2. The new router binds the factory, depth 7 and minimum weight of 1,000 pUSD. Both hooks bind the new router, the existing manager, registry, adapter and currencies. Retain eight funded legs, 12 visits, the 20,000-pip uncertainty cap and the existing per-hook price parameters. Do not alter the shard's curator, acceptance, balances, LP ownership, tranche ring, lots, queued requests or commitments. [Existing parameters and bindings](../../data/live02/public/execution/manifest.json)

| Step | Unsigned transaction envelope | Required receipt and state after the step |
| --- | --- | --- |
| 1. Router | CREATE from the reviewed deployer and tracked nonce. Depth 7 and `minWeight = 1_000_000_000`. | Successful receipt names the predicted CREATE address. Runtime fingerprint and factory, depth, size and minimum weight match. |
| 2. Hook A | Zero-value call to the LIVE-02 CREATE2 deployer, with stable salt and exact frozen initialization code. | Code at predicted A address matches the bound runtime fingerprint. Permission bits equal 2,184. Confirm manager, registry, adapter, assets, new router and pricing limits. |
| 3. Hook B | Same CREATE2 deployer with B's own salt and initialization code. | Same checks on B and its price curve and limits. A and B are distinct from each other and from both old hooks. |
| 4. Register A | Factory admin calls `registerHook(newA)`. | The confirmed registry assigns A the expected next ID. Confirm previous registrations and A's identity. |
| 5. Register B | Factory admin calls `registerHook(newB)`. | The confirmed registry assigns the planned next ID after A. Verify both IDs and their bindings at one block. |
| 6. Pool A | PoolManager `initialize` with pETH as currency0, pUSD as currency1, fee 0, tick spacing 60, new A, and `sqrtPriceX96 = 2^96`. | Match the `Initialize` event and verify the computed ID and initial slot. Keep the old A pool identity for historic settlement. |
| 7. Pool B | Same pool key parameters with new B. | Match the distinct B pool ID and slot. Verify both legacy pools and both replacement pools. |
| 8. Enroll shard | Zero-value `join(existingShard)` on the replacement router. | Verify factory membership, `acceptAll`, unpaused state and minimum live weight before the call. Verify enrollment and the live position after it. Reconcile shard accounts, commitments and physical claims through the transition. |

The local preview used the same EOA for the eight actions with nonces 28–35 and observed new registry IDs 3 and 4. Nonces and next hook IDs are observations at the preview pin. A future authorization must verify and freeze the actual starting nonce and registry state. The plan uses unsigned type-2 envelopes with zero native value and no EIP-7702 authorization entries. [Local envelopes](../../data/router01/release/amsterdam-preview.json) · [LIVE-02 envelope incident](../live02/RECHECK.md)

## Receipt-backed resumption

1. Use a separate cutover ledger and versioned manifest. Bind the chain ID, base LIVE-02 manifest hash, release fingerprints, stage order, sender, starting nonce, unsigned calldata hashes, counterparty addresses, salts and pool IDs to one approval hash. Mine the first salt satisfying the permissions from the init-code hash, independent of whether code already exists. Record both old and replacement deployments. [LIVE-02 receipt and salt pattern](../live02/RESUMABLE_DEPLOYMENT.md)
2. Before preparing the next envelope, compare confirmed and pending account nonces against the ledger. If an action is pending, wait for confirmation. If a nonce was consumed outside the ledger, fetch and reconcile that transaction first. A reverted transaction consumes a nonce and stays in the ledger, so regeneration of an unsigned envelope requires review against the resulting state.
3. Fetch the transaction and matching successful receipt directly from a permitted node. Verify the chain, canonical block hash, sender, nonce, transaction type, empty authorization list, target, zero value and exact calldata hash. For CREATE check the receipt's contract address. For CREATE2 verify code at the mined address and the frozen binding-specific runtime hash. For registration, initialization and join check the corresponding recorded event and the post-state at the receipt block. A receipt hash or observed code alone cannot advance a stage.
4. Resume from the first action with missing receipt-backed confirmation. If the state already achieved the action, reconcile its canonical receipt and validate its parameters before skipping it. If the state differs from the frozen plan, stop for review. After router creation, all hook payloads must use the receipt-backed router address. Never mine a replacement salt merely because a correct hook is already present.
5. At completion, pin one finalized block with all eight matching confirmations. Verify old and new hook bindings, pools and shard enrollment. Check an independent RPC for the receipts, code hashes, configuration and block hash before treating the replacement manifest as eligible for client use. The test preview manifest and its local receipts stay out of that public verification step.

For the shard reconciliation, compare stored tranche and lot timestamps and quote parts. Derived pending counts and lot floors can change as time passes even when the corresponding storage is untouched. If independent LP activity or old-market swaps occur between receipts, reconcile those transactions separately from the cutover actions.

## Sepolia gas previews

The numeric preview ran with Anvil 1.10.1 under Amsterdam execution rules on the Sepolia state at finalized block 12,265,828 as observed during the preparation. Anvil was checksum-verified and used only as a loopback simulation engine, separate from the compiler and Cancun benchmark toolchain. The legacy router creation estimate reproduced the archived public receipt's 12,865,801 gas. Each row below came from a fresh `eth_estimateGas` on the local fork after the preceding local receipt. [Amsterdam preview and receipt hashes](../../data/router01/release/amsterdam-preview.json) · [Sepolia header](../../data/router01/release/sepolia-headers.log) · [Glamsterdam activation](https://blog.ethereum.org/en/2026/09/17/glamsterdam-testnet-announcement)

| Step | Amsterdam fork estimate | Illustrative ceil(125%) limit | Fork receipt gas used |
| --- | ---: | ---: | ---: |
| Router | 13,262,958 | 16,578,698 | 13,262,958 |
| Hook A | 16,187,812 | 20,234,765 | 15,940,769 |
| Hook B | 17,216,859 | 21,521,074 | 16,957,948 |
| Register A | 252,633 | 315,792 | 252,633 |
| Register B | 252,645 | 315,807 | 252,645 |
| Initialize pool A | 133,735 | 167,169 | 133,735 |
| Initialize pool B | 133,747 | 167,184 | 133,747 |
| Join | 927,257 | 1,159,072 | 927,257 |

The illustrative 2 gwei max fee and 0.01 gwei priority fee yield a combined maximum fee envelope of 0.120919122 ETH at those limits. These are examples for review. Amsterdam separates execution and state creation gas, so the hook deployment rows measure a different operation and gas schedule from the historical 15M swap gate. Every transaction was accepted by the local Amsterdam fork. Before future public execution, request current, independent `eth_estimateGas` estimates for the exact value-zero envelope and dependency state, check the node's transaction constraints and confirm the fee and nonce in the signing preview. Estimates from the local fork are tied to its state and client version. [Gas repricing](https://eips.ethereum.org/EIPS/eip-8007) · [LIVE-02 gas checks](../live02/GLAMSTERDAM_RECOVERY.md)

## SDK, frontend and market support

- Add a versioned replacement deployment manifest and connector. Include chain ID, parent LIVE-02 manifest hash, finalized verification block/hash, verified runtime hashes, profile, adapter configuration, receipt references, registry IDs, pool keys/IDs, shared shard and a pointer to the legacy settlement manifest. Preserve the existing LIVE-02 manifest and ABI exports for old clients. Adapt the SDK binding checks to the new build and registry IDs before trusting prices or preparing approvals. [SDK verifier](../../sdk/src/live02.ts) · [Existing SDK manifest](../../sdk/src/deployments/live02-sepolia.json)
- Keep commitment identity as `(chainId, hookAddress, quoteId, shardAddress)`. Resolve receipts and original legs with the candidate router's `Leg` events, corroborate each leg with the factory and shard commitment reads, and use the matching old or new pool key for recycle. Exclude zero-funded visits from recycle inputs. Current SDK and frontend encoding select one manifest shard, so multi-shard quotes require a reviewed leg resolver and versioned transaction encoders. Preserve direct recovery, lapse and LP withdrawal visibility when old frontends or priced paths are unavailable. [Existing one-shard encoder](../../sdk/src/live02-transactions.ts) · [App deployments](../../frontend/rc1-dashboard/live/deployments.js) · [App trade logic](../../frontend/rc1-dashboard/live/trade.js)
- Once the replacement manifest is verified and separately approved, set it as the default for **new trades**. Keep an explicit legacy settlement and recovery entry point, historical links and reads for both old hook addresses. The old hooks and pools still exist and can accept direct trades when protocol conditions permit. The shared shard's `acceptAll` and router-local passes mean frontend support policy cannot give the new routes exclusive on-chain access. Avoid changing old hook acceptance or pausing the shared shard as a client cutover mechanism. [Coexistence and immutable bindings](DEPLOYMENT_IMPLICATIONS.md) · [Independent review](INDEPENDENT_REVIEW.md)

Before a client switch, exercise both hook directions, multi-leg receipt and recycle generation, explicit legacy selection, recovery, quote-ID collisions across versions, stale prices, wallet chain changes and partial deployment failure with the replacement manifest. No SDK or frontend behavior changes are included in this preparation.

STOPPED: no push, merge, PR, deployment, or publication performed.

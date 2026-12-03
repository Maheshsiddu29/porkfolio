# SDK API

## Solidity

| Symbol | Behavior |
| --- | --- |
| `IRc1Factory`, `IRc1CapitalShard` | Typed registry and capacity views. The shard interface extends RC1's original `IRcShard`. |
| `Rc1Capital.Reserve` | Trusted manager, factory, optional router and two currencies, named by economic role. |
| `Rc1Capital.Execution` | One shard, one hook-local quote ID, two raw token amounts and a deadline in Unix seconds. |
| `validate`, `admits`, `available` | Verify deployment bindings, read current new-commitment admission and preview active funded units. |
| `sell` | Exact reservation, mint counter claims to the shard, fill under the calling hook's identity, burn funded claims and sync the configured router. Partial execution reverts. |
| `recyclable`, `recycle` | Read the live quote's remaining counter inventory, mint funded proceeds and recycle to original funders, then burn counter claims and sync. |
| `Rc1HookAdapter` | Single-pool constructor validation, exact callback pool check, liquidity-add rejection and a pricing/execution override. |

The library uses internal functions, so the shard sees the integrating hook as the sender. It does not replace the shard's acceptance checks, claim transfers or accounting. Library callers own the callback and calldata checks and must pair claim changes with matching deltas. The adapter rejects callbacks from any caller except its configured PoolManager and any pool outside its one full key.

## TypeScript

| Export | Behavior |
| --- | --- |
| `parseManifest`, `connect` | Validate `porkfolio-deployment/1`, RC1 source, chain ID, optional mandatory-for-forks anchor, manager hash, supported factory/shard builds and immutable deployment relationships. |
| `getReserve`, `listRegistry` | Currency pair, registry counts and paged factory discovery. Registry pages have at most 32 entries. |
| `getShard` | Active capacity, post-activation hint, pause, LP slots, open commitments, backing, physical claims, pools and owed balances. |
| `getLpPosition` | LP index, free, locked and exposed amounts, leaving status, lot floor, pending tranche count and owed claims. Index zero means the address has no slot. |
| `getCommitment` | State 0 absent or closed, 1 reserved, 2 filled. Provides current funded total, both inventories, original funder count, deadline and optional remaining part for one LP. |
| `getHookAdmission` | Hook ID, current acceptance, whether new reservations are admitted, and active capacity when admitted. Pause permits an otherwise accepted hook to settle an existing quote. |
| `simulateShardAction` | Simulate deposit, redeem, request, complete, claimOwed, lapse, recover or release. A request names exact calldata and return types from the generated ABI. |
| `simulateClaimApproval` | Simulate an exact per-currency ERC-6909 allowance on the verified manager for a verified shard. Amount zero revokes the allowance. |
| `decodeEvent`, `decodeRevert` | Decode the chosen contract's log, or decode custom errors including the inner v4 ERC-7751 reason. Unknown revert payloads return `undefined`. |
| Generated ABI constants | Typed `as const` ABI entries for the RC1 contracts, PoolManager, and local examples, with fingerprints checked by the ABI script. |

Each grouped read uses a block number read from the RPC at the start of that call. Separate calls can see different blocks. A shard read checks both registry membership and the exact clone target. Active capacity is a point-in-time upper bound, before per-order size, state, slippage and deadline checks. Router weights can differ from active capacity. The SDK exposes shard-local positions and commitment IDs; it does not synthesize transferable LP shares, reserve-wide executable liquidity or a list of all quotes from storage.

Simulation requires an explicit account and returns Viem's `request` and `result`. It validates current state at a block and cannot guarantee later execution. Deposits require existing PoolManager claims and sufficient per-currency allowances. The example swap functions use v4's test router and test ERC-20s. Wallet submission is outside the package API.

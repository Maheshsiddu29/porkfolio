# Solidity quickstart

Use Solidity 0.8.26, Cancún and the pinned v4-core dependency. From a dependency-ready checkout, run the shared-reserve example on an in-memory PoolManager.

```sh
forge test test/sdk/Sdk02.t.sol --match-test test_independentHooksShareBackingAndOriginalFunders -vvv --threads 2
```

The [existing hook call](../../test/sdk/Sdk02.t.sol) supplies mode 0 and one `RoutedShardHook.Leg`. The [independent hook](../examples/FixedPriceRc1Hook.sol) has a different constructor, calldata format and pricing implementation. Both route swaps through the real PoolManager and name the same factory-created shard. The test funds one quote through each hook, checks both LPs' original parts, recycles each quote and checks the physical claims.

## Integrate your own curve

1. Use [`Rc1HookAdapter`](../../src/sdk/Rc1HookAdapter.sol) for a single zero-fee custom-curve pool, or call [`Rc1Capital`](../../src/sdk/Rc1Capital.sol) from your own authenticated callback. Supply the trusted RC1 factory, PoolManager, funded and counter currencies, and the corresponding router if you need to maintain its weights. `validate` binds this configuration to the factory at construction. The adapter also binds the full pool key and checks the caller on every swap.
2. Implement pricing, direction and exact-input/output checks. The example takes exactly three ABI words, a quote ID, a funded-amount limit and a Unix deadline. Quote ID zero requests a new sale. A nonzero quote ID requests an exact-output buyback of a filled quote. The hook allocates sale IDs from its own increasing nonce. A real curve can use a different format and must authenticate any off-chain authorization it accepts.
3. Supply the two raw amounts and the deadline to `Rc1Capital.sell` or `Rc1Capital.recycle`. Return v4 deltas for those same amounts. Keep mint, fill or recycle, burn and router sync within the same unlock. For a sell of 1 counter token (18 decimals) at 3,000 funded tokens (6 decimals) per counter token, the fixed-price example mints `10^18` counter claims to the shard, burns `3,000 × 10^6` funded claims and returns a positive specified delta and negative unspecified delta. Recycle reverses the direction and the signs for exact output.
4. Mine a CREATE2 address with the adapter's three permission bits and initialize `poolKey()` on the configured PoolManager. The test fixture mines the address from the actual init code, then registers that hook through the factory admin. The curator must accept its hook ID, or use an existing accept-all shard. Keep the configured shard address explicit, and use the real shard in tests.
5. Verify state after both hooks trade. Compare original funder parts, the second quote's independence, token inventory and physical ERC-6909 balances. Test the actual router settlement with a failing payer and confirm that the quote and nonce roll back.

`available` is an advisory view. The sell path avoids scanning the LP set twice by calling RC1's `reserveUpTo` and reverting on partial funding. Active capacity depends on activation, locks, exposure and other quotes. The test uses two deposits, waits 13 seconds for the 12-second activation delay and begins with 27,000 funded tokens of active capacity. Each helper reaches one shard and uses no lending entry points.

The example's trader deadline is exclusive. Its sell deadline also governs the shard's permissionless recovery window and must fit RC1's one-day maximum. Its recycle path accepts a quote through the commitment deadline provided the separate trader deadline is still live. After the commitment deadline, `recover` can settle the remaining filled inventory in kind. A leaver release can change the inventory before recycle, so the supplied amount must equal the remaining inventory.

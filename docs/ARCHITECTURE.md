# RC2 architecture

`FairShardHook` receives the swap callback from the configured Uniswap v4 PoolManager. It reads a fixed G04 risk adapter, computes a band-edge execution price, and accepts a routed sell or a recycle under its strict hook-data format. `FairRouter` assigns each sell leg to the active shard with the least normalized routed volume. The hook limits the quote to eight legs by default and rolls back the swap if the quote cannot be funded.

`ShardFactory` registers hooks and creates Rule-X shards. A curator can pause new commitments or restrict the registered hooks a shard accepts. The shard holds the funded and counter assets as PoolManager ERC-6909 claims. Its ledger allocates each fill across eligible LPs, keeps the original parts with the hook-scoped quote, and distributes proceeds or recovered inventory using those parts. The RC2 routing change retains RC1's ledger, shard, factory and optional lending sleeve bytecode.

The LIVE-02 deployment adds a second, independent hook on the same router and shard, plus a claim gateway:

- `ImpactShardHook` (Hook B) sells exact pUSD output at a size-dependent edge on the same adapter. It enforces the
  trader's maximum input and deadline inside the hook data.
- `ClaimGateway` converts tokens to and from the PoolManager ERC-6909 claims that shards take and pay.

Both hooks key commitments by (hook, quote id), so they compete for one reserve without sharing commitments. The
deployed ledger is the GAS-01 packed layout, with outputs identical to RC2.

Each v4 unlock reconciles its currency deltas. During a sell the hook mints counter claims to the funded shard, fills the reservation, then burns the funded claims. Recycle pays funded claims first and settles the remaining inventory to original funders. Some state updates require a permissionless `poke` before a dormant shard can route again.

- `src/rc2` contains the fair router and hook.
- `src/rc` contains shared custody and accounting, the factory, and the RC1 reference hook and router.
- `src/oracle` and `src/risk` contain the existing pricing and risk boundary.
- `test/rc2` and `test/rc` contain real PoolManager, pricing, accounting, fork and invariant evidence. Older protocol generations remain available for cross-version regressions.

[Router design and proof assumptions](release/RC2_ROUTER.md) · [Preregistered thresholds and amendments](release/RC2_PREREGISTRATION.md)

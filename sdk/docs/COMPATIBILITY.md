# Version compatibility

| Lineage or build | Status in SDK 02 | Evidence |
| --- | --- | --- |
| RC1 gate source `242815523d26a9a428b697b5f0b1b7b8ac32d74f` | Supported | The generator checks all five core runtime templates against the recorded gate hashes. |
| RC1 release branch head at audit `3f0a97d7312669add1195af00f490b3de2dc4328` | Same RC1 contract and test trees | Release metadata and gate scripts changed after the gate revision. |
| RC1 release/default optimizer mix and all-200-run local build | Supported fingerprints for factory and shard | Solc 0.8.26, Cancún, via-IR, metadata hash disabled. The shard is compiled at 200 runs in both. The generated ABIs agree across the supported builds. |
| Anvil fixture and a local fork pinned by block number and hash | Exercised | Loopback E2E verifies the factory, clone, manager, currency pair and fork anchor. |
| SDK-01 `bcd644f966194a27b0b9e9602f8a9bff665957d8` | Earlier AtomicVault V2 generation | Reused the ABI extraction approach, immutable masking, npm dependency pins and build/typecheck setup. Vault positions and write operations use different semantics. |
| RC2 | Unverified | Final interfaces and release evidence are needed. |

Pinned dependencies are forge-std `77041d2ce690e692d6e03cc812b57d1ddaa4d505`, v4-periphery `c6e4754dab11bd38c6f08ac51c3c868569e93d64` and nested v4-core `59d3ecf53afa9264a16bba0e38f4c5d2231f80bc`.

## RC1-to-RC2 migration checklist

- [ ] Obtain the final RC2 source revision, compiler profiles, dependency pins, gate results and deployment evidence. Add a distinct compatibility entry and reject a manifest with an unsupported revision.
- [ ] Diff shard and factory ABIs, clone layout and deployment bindings. Revisit hooks' caller identity, quote namespace and monotonicity, role checks, pause behavior and mask semantics.
- [ ] Trace the actual reserve and fill flow against the pinned PoolManager. Confirm funded/counter ordering, claims and delta signs, prepayment and backing checks, bounded calls, deadline and recovery behavior, and attribution after a leaver release.
- [ ] Check router membership, registry validation, weight freshness, caps and error selectors. If RC2 changes the scope of a quote or its routing policy, adapt SDK execution types only after reviewing the new accounting.
- [ ] Generate RC2 ABIs and runtime fingerprints from its approved build. Review new events or errors and rerun wrong-deployment and fork-anchor tests.
- [ ] Repeat two-hook reserve sharing, last-capacity contention, unauthorized or paused hooks, partial settlement failures, stale or replayed quotes, LP exits, attribution and comparable gas tests. Decide how legacy open quotes finish before directing users to the new release.

The SDK required no changes to RC1 interfaces. To support future cross-shard quoting with the same guarantees, the RC2 interface review needs explicit bounds and verified membership for each leg, hook-local quote identity through settlement, deterministic attribution and a precise statement of what each capacity view measures. RC1's hint is a raw shard figure, and per-hook admission combines a registry read with pause and the curator mask. If RC2 makes those reads insufficient, coordinate a direct per-hook admissibility/capacity view instead of deriving admission from aggregate router weight.

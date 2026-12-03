# SDK 02 implementation and validation

**Status: PASS for the RC1 SDK and the tested local workflows.** RC1's upstream release status remains PARTIAL. RC2 interfaces are unverified.

## Source and isolation

SDK 02 is based on release gate revision `242815523d26a9a428b697b5f0b1b7b8ac32d74f` in branch `impl/sdk02`. The gate log's `data/rc1/gates/commit.txt` and the generated release manifest's `git.gatesRunAtCommit` agree. The release metadata head at inspection was `3f0a97d7312669add1195af00f490b3de2dc4328`. Its contract, dependency and test trees match the gate revision. SDK-01 was read from its historical revision `bcd644f966194a27b0b9e9602f8a9bff665957d8`. At inventory time the RC2 worktree was on `release/rc2-capital-routing` at `94e6d9a7480426adec03d587a17a787c113ae3ad`. SDK changes and build outputs used the SDK worktree.

Local copies of the pinned forge-std, v4-periphery and nested v4-core trees were checked against Git blob identities. Forge 1.7.1, Solc 0.8.26 and Cancún were used. The rebuilt shard, sleeve, factory, existing hook and router runtime templates match all five release-manifest hashes. A comparison of core artifacts produced before and after the SDK changes also matched their ABIs and init and runtime bytecode. The SDK profile adds a write permission scoped to the ignored local fixture directory. Core protocol source files and Foundry compiler settings retain their RC1 versions.

The upstream release gate recorded 1,031 passed, 2 failed and 43 skipped project-wide. Both failures were older share-vault fork tests and are recorded in the release evidence as reproducible on the pre-RC1 baseline. RC1's routed fairness finding CE-5, slot holding CE-4 and fragmented useful capacity remain relevant to installations using those mechanisms.

## Execution evidence

The new hook uses an exact single-shard reserve and fill, and recycles only filled quotes under its own namespace. Its fixed-price curve is specific to the example. The SDK inlines protocol calls under the integrating hook's identity, leaves custody and funder assignment in RC1, and pairs minted and burned claims with v4 swap deltas. The TypeScript SDK checks the deployment and exposes advisory reads, unsigned transaction preparation, and event and error decoding.

The two-hook integration starts with 20,000 and 10,000 funded units (display units) in two LP accounts. On the verified local fixture, the existing hook sold 6,000 and the independent hook sold 3,000. Quote 1 of the existing hook attributed 4,000 and 2,000 to the original funders. Quote 1 of the new hook attributed 2,000 and 1,000. Shard claims moved from 30,000 funded and zero counter to 21,000 funded and three counter. Independently recycling both quotes restored 30,000 funded and zero counter, with the original 20,000 and 10,000 LP balances. The tests also checked the router weight and zero remaining hook claims.

The permission tests exercised incorrect caller and pool, unregistered and masked hooks, curator pause, a revoked hook's attempted recycle, reserve shortfall, expiry, malformed calldata, price limit, replay and a payer failure after the callback. The raw-unit rounding case conserved the extra unit and allocated it by Rule X. Recovery in kind paid the remaining inventory to the recorded funders. The first test run exposed that v4 wraps hook reverts in ERC-7751 data. The tests were corrected to check the exact wrapper and inner reason.

## Reproduction

Run from the repository root. All RPC traffic for this SDK run was loopback. The Anvil suite used 18632 and 18633, with node state derived from Foundry and with no deployment transactions. Anvil tests submitted trades with one impersonated, fixture-funded account. The SDK itself simulated calls and returned unsigned requests.

| Exact command | Observed result |
| --- | --- |
| `forge fmt --check src/rc test/rc script/rc src/sdk test/sdk sdk/examples/FixedPriceRc1Hook.sol` | Passed. |
| `bash sdk/scripts/build-abi.sh` | Builds both artifact profiles in isolated directories. Both passed. |
| `npm --prefix sdk run abi:check` | Generated ABIs match and the core contracts match the gate runtime templates. |
| `forge test test/sdk/Sdk02.t.sol --match-contract Sdk02IntegrationTest -vvv --threads 2` | 7 passed. Real PoolManager with the SDK hook and the existing hook. |
| `forge test test/sdk/Sdk02.t.sol --match-contract Sdk02GasTest --isolate -vv --threads 2` | 4 passed. Last-call measurements below. |
| `env -u UNICHAIN_RPC_URL -u UNICHAIN_FORK_BLOCK sh script/rc/test_rc.sh -vvv --threads 2` | 47 passed, 8 skipped. Includes all 3 default invariants (64 × 64, zero unexpected reverts), the 15,000-operation model differential and the 17,635-record replay. The 8 skips are 4 RPC fork tests and 4 opt-in RC1 gas tests. |
| `npm --prefix sdk run typecheck` and `npm --prefix sdk run build` | Passed. Includes the examples in typecheck and builds package declarations. |
| `npm --prefix sdk test` | 4 offline tests passed. |
| `npm --prefix sdk run test:anvil` | Fixture export, read/simulation example and 2 E2E tests passed. Includes wrong-deployment refusal and a pinned fork of the base Anvil fixture. |

The ABI script uses these two Forge invocations.

```sh
forge build src/rc sdk/examples/FixedPriceRc1Hook.sol lib/v4-periphery/lib/v4-core/src/test/PoolSwapTest.sol --out cache/sdk02-abi/rc1 --cache-path cache/sdk02-abi/cache-rc1 --threads 2
forge build src/rc sdk/examples/FixedPriceRc1Hook.sol lib/v4-periphery/lib/v4-core/src/test/PoolSwapTest.sol --optimizer-runs 200 --out cache/sdk02-abi/demo --cache-path cache/sdk02-abi/cache-demo --threads 2
```

## Gas

Both paths use the same adapter, curve, hook data, pool fee and tick spacing, funded amounts, two LPs, prestate and synchronized router. Each hook has its own pool. The direct reference uses the same RC1 operations and omits the library's additional checks. The benchmark measures the complete v4 test-router call using the fixture's 200-run compilation and isolated calls. A recycle includes state and remaining-inventory verification in the SDK path. These measurements apply only to this fixture.

| Scenario | Direct RC1 call path | SDK call path | Increase |
| --- | ---: | ---: | ---: |
| Sell 3,000 funded for 1 counter | 481,816 | 486,102 | 4,286 (0.89%) |
| Recycle that filled quote | 290,291 | 297,535 | 7,244 (2.50%) |

## Integration time and complexity

The independent example is 99 physical Solidity lines including documentation. Integrator-owned pieces are the curve and amount checks, hook-data decoding, a quote nonce, and matching v4 delta construction. Fixture wiring performs CREATE2 address mining, initialization, factory registration, curator admission and LP activation. No core contract or test helper edits were required.

The first passing integration run finished 3 minutes 36 seconds after the first successful build of the new hook. This is the observed elapsed integration and test-debugging interval after compilation, excluding the preceding design and implementation. The cold-artifact replay used the command below. It measures the supplied fixture on this machine with the pinned compiler and dependencies already present.

```sh
/usr/bin/time -p forge test test/sdk/Sdk02.t.sol --match-test test_independentHooksShareBackingAndOriginalFunders -vvv --threads 2 --out out/sdk02-onboarding --cache-path cache/sdk02-onboarding
```

The cold-artifact run completed in 53.05 seconds wall clock and passed. The 15-minute target for a developer new to the SDK remains unmeasured. The fixture result excludes dependency acquisition, operator approval, and development of a new pricing model.

## Limits and owner review

The project-wide suite, deep invariant campaign, opt-in RC1 gas suite and public-RPC Unichain forks were outside this local validation run while RC2 was active. The fixed-price hook is a local example. SDK admission reads can go stale and v4 simulation results depend on execution state. The SDK supports the one-shard execution primitive and RC1's verified deployment families. RC2 compatibility, migration of existing commitments and production price design require owner review before any release decision.

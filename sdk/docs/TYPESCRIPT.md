# TypeScript quickstart

From the repository root, with Node 22.6 or later, Foundry and the pinned libraries available, install the locked dependencies and start the independent local fixture.

```sh
npm --prefix sdk ci
bash sdk/scripts/local-fixture.sh
```

The script exports the Foundry test state as Anvil genesis allocations. It writes the deployment manifest and fixture addresses into `cache/sdk02-local/`. Anvil listens on loopback port 18632 by default and has zero generated accounts. Set `SDK02_PORT` if that port is occupied. The commands start a foreground process, which you can stop with Ctrl-C.

In another terminal, run the [read and simulation example](../examples/read-local.ts).

```sh
node --disable-warning=ExperimentalWarning --experimental-strip-types sdk/examples/read-local.ts
```

The example verifies the generated manifest, queries the reserve and the LP, then simulates a one-counter-token input through the independent hook. The returned integer is v4's packed signed `BalanceDelta`. The example checks a funded-output limit of `3000n * 10n ** 6n`. Keep raw balances, allowances, quote IDs and timestamps as `bigint`. Use Viem's `parseUnits` and `formatUnits` with verified token decimals at the UI boundary.

To regenerate the ABIs after checking out the pinned source and build settings, run the following commands.

```sh
bash sdk/scripts/build-abi.sh
npm --prefix sdk run abi
npm --prefix sdk run abi:check
npm --prefix sdk run typecheck
npm --prefix sdk run build
```

## Use a pinned Anvil fork

Use an operator-supplied manifest for the actual fork. Set `environment` to `anvil-fork`, `chainId` to the local RPC's chain ID, and `fork.blockNumber` and `fork.blockHash` to the decimal string block number and full hash of the fork anchor. The other fields describe the RC1 instances installed in the fork, including the exact PoolManager runtime code hash. The SDK validates the anchor on connect and reads current local fork state thereafter. The local end-to-end test creates a fork of the base Anvil fixture and verifies that its state remains pinned after trades on the base chain.

The deployment manifest identifies code and relationships within the RPC's state. Treat the manifest and RPC as trusted inputs. A correct chain ID alone cannot identify a fork. RC1 has no published deployment manifest with Porkfolio addresses, and the SDK does not bundle any.

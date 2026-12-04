# Development

Use Foundry 1.7.1, Solidity 0.8.26 and Node 22.12 or later. The checkout pins forge-std and Uniswap v4; in a fresh checkout, initialize the dependency submodules.

```sh
git submodule update --init --recursive
forge fmt --check src/rc src/rc2 test/rc test/rc2 script/rc
forge build src/rc src/rc2 --sizes
sh script/rc2/test_rc2.sh -vvv
forge test -vvv
FOUNDRY_PROFILE=deep sh script/rc2/test_rc2.sh --match-contract 'RcInvariantTest|Rc2InvariantTest'
```

The deployed LIVE-02 network has its own pinned fork suites (Ethereum Sepolia block 12,255,388, both currency orders):

```sh
ETHEREUM_SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com forge test -vvv \
  --match-contract 'Live01DemoEthereumSepolia(ForkTest|ReversedForkTest)|Live01EthereumSepoliaForkTest'
```

For pinned fork coverage set `UNICHAIN_RPC_URL` to a read-only archive endpoint and `UNICHAIN_FORK_BLOCK=64201758`. The RC1 real-vault fixture pins block 65368411. Fork tests execute transactions only inside Foundry's local simulation. The [RC2 release report](release/RC2_RELEASE_REPORT.md) lists the recorded checks and the live-feed gas result. The historical demo runner creates local fixture contracts and is separate from the normal suite. It writes to a scratch
directory and never into a committed recording; recordings are versioned directories (`data/rc1/demo`, the RC1
recording read by the dashboard, and `data/gas01/demo`).

```sh
MODE=local sh script/rc/demo.sh                                        # writes cache/demo/run
python3 -I script/rc/demo_repro.py check --baseline data/gas01/demo --state-reference data/rc1/demo
python3 -I script/rc/demo_repro.py record --version <name>              # new recording; never overwrites
```

```sh
node frontend/rc1-dashboard/check.mjs
npm --prefix frontend/website ci
npm --prefix frontend/website run lint
npm --prefix frontend/website test
npm --prefix frontend/website run build
```

The dashboard is static and must be served over HTTP. For local preview commands see the [frontend guide](../frontend/README.md). The checked-in recordings are sufficient for the frontend checks.

## SDK and live app (LIVE-02)

The SDK and the live app install exactly from their lockfiles. The app imports the SDK's TypeScript sources, so install
the SDK first. Both ABI checks compare the generated bindings with the `forge build` artifacts and the deployed runtime
fingerprints, so run `forge build` before them.

```sh
forge build
npm --prefix sdk ci
npm --prefix sdk run abi:check
npm --prefix sdk run typecheck
npm --prefix sdk run build
npm --prefix sdk test
npm --prefix frontend/rc1-dashboard/live ci
npm --prefix frontend/rc1-dashboard/live test
npm --prefix frontend/rc1-dashboard/live run abi:check
npm --prefix frontend/rc1-dashboard/live run build
```

`npm --prefix sdk run abi:check -- --manifest` also validates the receipt-backed public manifest against its JSON
Schema, then regenerates the SDK's public projection from it and compares the result. It calls `python3 -I`, which needs
the `jsonschema` package in that interpreter. The read-only public verifier
(`node --experimental-strip-types sdk/scripts/verify-live02.mjs`) uses public Sepolia RPCs and the evidence in
`data/live02/public/execution/`.

Public evidence integrity:

```sh
(cd data/live02/public/execution && shasum -a 256 -c SHA256SUMS)
python3 -I script/live02/ledger.py validate --manifest data/live02/public/execution/manifest.json \
  --schema docs/live02/manifest.schema.v3.json
(cd data/router01/acceptance && shasum -a 256 -c SHA256SUMS)
```

## Fork tests of the clients and the judge journey (ROUTER-02, APP-05, DEMO-01)

These need anvil, cast and Google Chrome. They fork Ethereum Sepolia at a finalized block on 127.0.0.1 and read the
fork source over a credential-free public RPC. No key is used and nothing is sent to a public network.

```sh
npm --prefix sdk run test:fork                               # SDK against both releases (impersonation)
npm --prefix frontend/rc1-dashboard/live run test:e2e:fork   # APP-05 LP lifecycle and recovery in the browser
npm --prefix frontend/rc1-dashboard/live run test:e2e:judge  # DEMO-01 judge journey, writes data/demo01/e2e/
bash script/demo01/test-fund-judge.sh                        # judge funding workflow rehearsal and refusals
```

`APP05_OUT=<dir>` sends the APP-05 run's evidence elsewhere, so a regression run does not overwrite
`data/router01/app05/`. The judge-token workflow itself (`script/demo01/fund_judge.py`) signs only with the owner's
Foundry keystore and only after the owner approves each transfer's preview hash; see
[DEMO-01 token allocation](demo01/TOKEN_ALLOCATION.md).

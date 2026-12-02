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

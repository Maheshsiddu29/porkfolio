#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p cache/sdk02-local
FOUNDRY_PROFILE=sdk02 SDK02_EXPORT_FIXTURE=true \
  forge test test/sdk/Sdk02.t.sol --match-contract Sdk02SnapshotTest -vv --threads 2
node --disable-warning=ExperimentalWarning --experimental-strip-types sdk/scripts/fixture-manifest.mjs
exec anvil --host 127.0.0.1 --port "${SDK02_PORT:-18632}" --chain-id 31337 --accounts 0 \
  --hardfork cancun --threads 2 --init cache/sdk02-local/genesis.json

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
# Separate outputs prevent artifact name/profile selection from depending on the last test command.
common=(src/rc sdk/examples/FixedPriceRc1Hook.sol lib/v4-periphery/lib/v4-core/src/test/PoolSwapTest.sol)
forge build "${common[@]}" --out cache/sdk02-abi/rc1 --cache-path cache/sdk02-abi/cache-rc1 --threads 2
forge build "${common[@]}" --optimizer-runs 200 --out cache/sdk02-abi/demo --cache-path cache/sdk02-abi/cache-demo --threads 2

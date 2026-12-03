#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
sdk_port=${SDK02_PORT:-18632}
fork_port=${SDK02_FORK_PORT:-18633}
[[ "$sdk_port" != "$fork_port" ]]
mkdir -p cache/sdk02-local
local_pid=
fork_pid=
trap 'if [[ -n "$fork_pid" ]]; then kill "$fork_pid" 2>/dev/null || true; fi
      if [[ -n "$local_pid" ]]; then kill "$local_pid" 2>/dev/null || true; fi' EXIT

wait_anvil() {
  local pid=$1 port=$2 logfile=$3
  for ((attempt=0; attempt<180; ++attempt)); do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    if grep -q "Listening on 127.0.0.1:${port}$" "$logfile"; then return; fi
    sleep 1
  done
  cat "$logfile" >&2
  return 1
}

SDK02_PORT="$sdk_port" bash sdk/scripts/local-fixture.sh > cache/sdk02-local/anvil.log 2>&1 &
local_pid=$!
wait_anvil "$local_pid" "$sdk_port" cache/sdk02-local/anvil.log
local_rpc="http://127.0.0.1:$sdk_port"
cast rpc anvil_mine 1 --rpc-url "$local_rpc" >/dev/null
anchor=$(cast block-number --rpc-url "$local_rpc")
anvil --host 127.0.0.1 --port "$fork_port" --chain-id 31338 --accounts 0 --hardfork cancun --threads 2 \
  --fork-url "$local_rpc" --fork-block-number "$anchor" --no-storage-caching > cache/sdk02-local/fork.log 2>&1 &
fork_pid=$!
wait_anvil "$fork_pid" "$fork_port" cache/sdk02-local/fork.log
SDK02_PORT="$sdk_port" node --disable-warning=ExperimentalWarning --experimental-strip-types sdk/examples/read-local.ts
SDK02_PORT="$sdk_port" SDK02_FORK_PORT="$fork_port" SDK02_ANCHOR="$anchor" \
  node --disable-warning=ExperimentalWarning --experimental-strip-types --test sdk/test/anvil.test.ts

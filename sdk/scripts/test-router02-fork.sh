#!/usr/bin/env bash
# Isolated ROUTER-02 flow test: a loopback anvil fork of Ethereum Sepolia at a finalized block. Accounts are
# impersonated on the fork; no key is used and nothing is sent to a public network. The fork source defaults to the
# credential-free Tenderly gateway; override with ROUTER02_FORK_URL (never commit a keyed URL).
set -euo pipefail
cd "$(dirname "$0")/../.."
port=${ROUTER02_FORK_PORT:-18640}
source_url=${ROUTER02_FORK_URL:-https://sepolia.gateway.tenderly.co}
mkdir -p cache/router02-fork
# ROUTER02_FORK_BLOCK pins the fork to one block so a run can be reproduced against the same public state; by
# default the suite runs at the latest finalized block.
block=${ROUTER02_FORK_BLOCK:-$(cast block finalized --field number --rpc-url "$source_url")}
echo "ROUTER-02 fork block: $block"
pid=
trap 'if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi' EXIT
anvil --host 127.0.0.1 --port "$port" --accounts 0 --fork-url "$source_url" --fork-block-number "$block" \
  --auto-impersonate --no-storage-caching --retries 8 --timeout 45000 > cache/router02-fork/anvil.log 2>&1 &
pid=$!
for ((attempt=0; attempt<120; ++attempt)); do
  if grep -q "Listening on 127.0.0.1:${port}$" cache/router02-fork/anvil.log; then break; fi
  if ! kill -0 "$pid" 2>/dev/null; then cat cache/router02-fork/anvil.log >&2; exit 1; fi
  sleep 1
done
ROUTER02_FORK_PORT="$port" ROUTER02_FORK_BLOCK="$block" \
  node --disable-warning=ExperimentalWarning --experimental-strip-types --test --test-concurrency=1 sdk/test/router02-fork.test.ts

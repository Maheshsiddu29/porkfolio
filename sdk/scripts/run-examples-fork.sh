#!/usr/bin/env bash
# Runs every examples/live02 program against a loopback anvil fork of Ethereum Sepolia, importing the built package
# exactly as an application would ('@porkfolio/sdk' resolves to dist/ through package.json exports). The fork source
# defaults to the credential-free Tenderly gateway; override with EXAMPLES_FORK_URL. EXAMPLES_FORK_BLOCK pins the block.
# Only anvil talks to the fork source; nothing is sent to a public network.
set -euo pipefail
cd "$(dirname "$0")/.."
port=${EXAMPLES_FORK_PORT:-18750}
source_url=${EXAMPLES_FORK_URL:-https://sepolia.gateway.tenderly.co}
out=../cache/sdk-examples
mkdir -p "$out"
npm run build --silent
block=${EXAMPLES_FORK_BLOCK:-$(cast block finalized --field number --rpc-url "$source_url")}
echo "Sepolia fork block: $block"
pid=
trap 'if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi' EXIT
anvil --host 127.0.0.1 --port "$port" --accounts 0 --fork-url "$source_url" --fork-block-number "$block" \
  --no-storage-caching --retries 8 --timeout 45000 > "$out/anvil.log" 2>&1 &
pid=$!
for ((attempt=0; attempt<120; ++attempt)); do
  if grep -q "Listening on 127.0.0.1:${port}$" "$out/anvil.log"; then break; fi
  if ! kill -0 "$pid" 2>/dev/null; then cat "$out/anvil.log" >&2; exit 1; fi
  sleep 1
done
for example in read-reserve prepare-trade lp-position execute-on-fork; do
  echo "== examples/live02/$example.ts"
  RPC_URL="http://127.0.0.1:${port}" node --disable-warning=ExperimentalWarning --experimental-strip-types \
    "examples/live02/$example.ts"
done

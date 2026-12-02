#!/bin/sh
# Porkfolio RC1 demo driver. Starts a private anvil chain, runs the DemoRC1 stages as real local transactions signed by
# anvil's public development keys, advances the anvil clock between stages, and records receipts and contract state
# after every stage into $DEMO_OUT/demo_run.json.
#
# DEMO_OUT (default cache/demo/run, not tracked) is the run directory. A run never writes into a committed recording:
# the script refuses a DEMO_OUT that holds a tracked demo_run.json (for example data/rc1/demo, the RC1 recording read
# by the dashboard). Versioned recordings are made from a finished run with
#   python3 -I script/rc/demo_repro.py record --version <name>        # writes data/<name>/demo, refuses to overwrite
# and checked with
#   python3 -I script/rc/demo_repro.py check --baseline data/<name>/demo --state-reference data/rc1/demo
#
#   MODE=local sh script/rc/demo.sh            # fresh chain (chain id 31337), PoolManager deployed by the demo
#   MODE=fork UNICHAIN_RPC_URL=... sh script/rc/demo.sh
#                                              # anvil fork of Unichain mainnet (chain 130) at the pinned block, using
#                                              # the canonical PoolManager there; still a private local chain
#
# Nothing is sent to a public network: every transaction goes to the local anvil process on 127.0.0.1.
set -eu
cd "$(dirname "$0")/../.."
MODE=${MODE:-local}
PORT=${DEMO_PORT:-8547}
RPC=http://127.0.0.1:$PORT
OUT=${DEMO_OUT:-cache/demo/run}
if git ls-files --error-unmatch "$OUT/demo_run.json" >/dev/null 2>&1; then
  echo "refusing to run into $OUT: it holds a committed recording (set DEMO_OUT to a scratch directory)"; exit 1
fi
export DEMO_OUT=$OUT
PIN_BLOCK=${UNICHAIN_DEMO_BLOCK:-64201758}  # the repository pin (test/rc/fork/RcForkPin.sol)
PIN_PARENT=0x41d76ec5991bbee468de35992f0949f1c94ead8f517003efb14f78ed90926e08
UNICHAIN_POOL_MANAGER=0x1F98400000000000000000000000000000000004
T0=1796112000
export FOUNDRY_OUT=cache/rc/out FOUNDRY_CACHE_PATH=cache/rc/fcache
mkdir -p "$OUT" cache/rc/demo
rm -f "$OUT"/demo_run.json "$OUT"/verify_*.json "$OUT"/addresses.json

if [ "$MODE" = fork ]; then
  : "${UNICHAIN_RPC_URL:?set UNICHAIN_RPC_URL for MODE=fork}"
  anvil --port "$PORT" --fork-url "$UNICHAIN_RPC_URL" --fork-block-number "$PIN_BLOCK" --silent > cache/rc/demo/anvil.log 2>&1 &
  export POOL_MANAGER=$UNICHAIN_POOL_MANAGER
else
  anvil --port "$PORT" --chain-id 31337 --timestamp "$T0" --silent > cache/rc/demo/anvil.log 2>&1 &
  export POOL_MANAGER=0x0000000000000000000000000000000000000000
fi
ANVIL_PID=$!
trap 'kill $ANVIL_PID 2>/dev/null || true' EXIT INT TERM
i=0
until cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; do i=$((i+1)); [ $i -gt 120 ] && { echo "anvil did not start"; exit 1; }; sleep 0.5; done
if [ "$MODE" = fork ]; then # fail closed on a wrong chain or a reorganised history
  [ "$(cast chain-id --rpc-url "$RPC")" = 130 ] || { echo "fork is not chain 130"; exit 1; }
  if [ "$PIN_BLOCK" = 64201758 ]; then
    [ "$(cast block $((PIN_BLOCK - 1)) -f hash --rpc-url "$RPC")" = "$PIN_PARENT" ] || { echo "parent hash differs from the pin"; exit 1; }
  fi
fi
# Deterministic block times: each new block is exactly 1 s after the previous one (plus any evm_increaseTime), whatever
# the wall clock does, so timestamps and every timestamp-derived value (quote deadlines, lot expiry) reproduce.
cast rpc --rpc-url "$RPC" anvil_setBlockTimestampInterval 1 >/dev/null
export DEMO_RPC=$RPC DEMO_MODE=$MODE

stage() { # $1 = function name, $2 = label
  forge script script/rc/DemoRC1.s.sol:DemoRC1 --sig "$1()" --rpc-url "$RPC" --broadcast --slow -q > "cache/rc/demo/$1.log" 2>&1 \
    || { echo "stage $1 failed"; tail -30 "cache/rc/demo/$1.log"; exit 1; }
  python3 -I script/rc/demo_collect.py "$1" "$2"
}
advance() { # $1 = seconds; the next block is stamped exactly $1 s after the latest one
  now=$(cast block latest -f timestamp --rpc-url "$RPC")
  cast rpc --rpc-url "$RPC" evm_setNextBlockTimestamp $((now + $1)) >/dev/null
  cast rpc --rpc-url "$RPC" evm_mine >/dev/null
  python3 -I script/rc/demo_collect.py "clock" "Clock advanced $1 s (anvil evm_setNextBlockTimestamp: local simulation)" --no-tx
}
verify() { # $1 = tag
  VERIFY_TAG=$1 forge script script/rc/DemoRC1.s.sol:DemoRC1 --sig "verifyRefusals()" --rpc-url "$RPC" -q > "cache/rc/demo/verify_$1.log" 2>&1 \
    || { echo "verify $1 failed"; tail -30 "cache/rc/demo/verify_$1.log"; exit 1; }
}

stage deploy   "Deploy the RC1 system: factory, router, two hooks and pools, lending shard and sleeve"
stage deposits "LPs A, B and C deposit 50,000 / 30,000 / 20,000 TEST USDC"
advance 13
stage trades   "Hook A sells 12,000 and hook B sells 9,000 TEST USDC from the shared shard"
verify after_trades
stage lend     "Controller lends 39,500 TEST USDC of idle capital to the ERC-4626 sleeve"
advance 86400
stage accrue   "SIMULATED vault income: 395 TEST USDC minted into the mock vault"
verify after_accrue
stage reprice  "Scripted price input: hook price 3,000 -> 3,100 TEST USDC per TEST WETH"
stage settle   "Buy-backs through both hooks settle both quotes to their funders"
stage recall   "Controller recalls all lent USDC to the shard"
stage exitC    "LP C exits its whole position"
python3 -I script/rc/demo_collect.py finalize "Final reconciliation" --no-tx
echo "demo complete: $OUT/demo_run.json"

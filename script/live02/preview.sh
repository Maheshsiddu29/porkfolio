#!/bin/bash
# Read-only preview of one stage, for the owner to check before signing: simulates the stage exactly as stage.sh would
# run it (same signer, environment and ledger, no --broadcast, no wallet), then prints every transaction it would send
# with signer, chain, target or creation, decoded function and arguments, value, gas limit and maximum cost.
#
# Usage: script/live02/preview.sh <role> "<signature>" [args...]      (environment as stage.sh)
#   LIVE02_MAXFEE_GWEI  max fee per gas to price the worst case (default 30, the funding plan's stress case); with
#                       LIVE02_GAS=rpc the max fee is LIVE02_MAX_FEE_WEI instead, and each transaction is also estimated
#                       by the RPC (and LIVE02_XRPC, an independent RPC, if set); see preview.py
set -euo pipefail
cd "$(dirname "$0")/../.."
role=$1; sig=$2; shift 2
: "${LIVE02_RPC:?}" "${LIVE02_DIR:?}"
L=$LIVE02_DIR/ledger.json
signer=$(jq -r ".accounts.$role" "$L")
chain=$(cast chain-id --rpc-url "$LIVE02_RPC")
mkdir -p "$LIVE02_DIR/preview"
log=$LIVE02_DIR/preview/${sig%%(*}.$(date +%s).log
t0=$(date +%s)
LIVE01_SIGNER=$signer LIVE02_LEDGER=$L forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "$sig" "$@" \
  --rpc-url "$LIVE02_RPC" --sender "$signer" -g 100 > "$log" 2>&1 || { grep -E "Error|revert" "$log" | head -5; exit 1; }
dry=broadcast/Live02Deploy.s.sol/$chain/dry-run/${sig%%(*}-latest.json
grep -E "^ +LIVE02 (NOTE|STAGE|QUOTE)|core plan" "$log" | sed 's/^ */   /' || true
if ! grep -q "LIVE02 TX\|SIMULATION COMPLETE" "$log" || [ ! -f "$dry" ] || [ "$(jq '.transactions | length' "$dry")" = 0 ]; then
  echo "=== nothing to send"; exit 0
fi
[ "$(stat -f %m "$dry")" -ge "$t0" ] || { echo "stale dry-run file: not written by this simulation" >&2; exit 1; }
echo "base fee now $(cast base-fee --rpc-url "$LIVE02_RPC") wei; node priority suggestion $(cast rpc eth_maxPriorityFeePerGas --rpc-url "$LIVE02_RPC" | tr -d '"') wei"
if [ "${LIVE02_GAS:-}" = rpc ]; then maxfee=${LIVE02_MAX_FEE_WEI:?}; else
  maxfee=$(python3 -I -c "print(int(float('${LIVE02_MAXFEE_GWEI:-30}') * 10**9))"); fi
python3 -I script/live02/preview.py "$dry" "$log" "$chain" "$maxfee"

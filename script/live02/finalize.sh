#!/bin/bash
# After the seven deployer stages: verifies the whole deployment in simulation (`Live02Deploy.finalize`, which writes
# the schema-2 manifest core), then writes the receipt-backed schema-3 manifest (`ledger.py manifest`, which re-fetches
# every receipt and code hash) and validates it against docs/live02/manifest.schema.v3.json. Sends nothing.
#
# Usage: script/live02/finalize.sh            (environment as stage.sh; LIVE01_SOURCE_COMMIT is recorded)
# Output: $LIVE02_DIR/manifest.core.json, $LIVE02_DIR/manifest.json
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${LIVE02_RPC:?}" "${LIVE02_DIR:?}"
export LIVE02_LEDGER=$LIVE02_DIR/ledger.json LIVE02_MANIFEST_CORE=$LIVE02_DIR/manifest.core.json
forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "finalize()" --rpc-url "$LIVE02_RPC" \
  > "$LIVE02_DIR/logs/finalize.log" 2>&1 || { tail -20 "$LIVE02_DIR/logs/finalize.log"; exit 1; }
grep "LIVE02 VERIFIED" "$LIVE02_DIR/logs/finalize.log"
python3 -I script/live02/ledger.py manifest --ledger "$LIVE02_LEDGER" --core "$LIVE02_MANIFEST_CORE" \
  --out "$LIVE02_DIR/manifest.json" --finalize-log "$LIVE02_DIR/logs/finalize.log"
python3 -I script/live02/ledger.py validate --manifest "$LIVE02_DIR/manifest.json" \
  --schema docs/live02/manifest.schema.v3.json

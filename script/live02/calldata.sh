#!/bin/bash
# MetaMask route B: prints the exact transactions of one operator stage (target and hex data, value 0) without sending
# anything, for sending from MetaMask (Send -> to -> amount 0 -> Hex data -> Confirm). After each one is mined, record
# it with the hash MetaMask shows; the ledger checks that the mined target and data equal the printed ones:
#   python3 -I script/live02/ledger.py add --ledger $LIVE02_DIR/ledger.json --stage <label> --role <role> \
#     --hash <0x...> --calldata-log <printed log> --index <0, 1, ...> [--complete on the last one]
# Run it immediately before sending: limits and deadlines are computed from the current block.
# Contract creation (the deployer stages) cannot be sent this way; use route A (browser) or a forge keystore.
#
# Usage: script/live02/calldata.sh <stage label> <role> "<signature>" [args...]   (environment as stage.sh)
set -euo pipefail
cd "$(dirname "$0")/../.."
label=$1; role=$2; sig=$3; shift 3
: "${LIVE02_RPC:?}" "${LIVE02_DIR:?}"
L=$LIVE02_DIR/ledger.json
signer=$(jq -r ".accounts.$role" "$L")
case $sig in stage*|finalize*) echo "deployer stages cannot be sent as hex data" >&2; exit 1 ;; esac
python3 -I script/live02/ledger.py check --ledger "$L" --role "$role"
# Refuses a completed stage whose signature is not idempotent, and tells lpRedeemR whether this stage already
# redeemed from the shard (a second redeem would exit a further fraction).
LIVE02_REDEEM_RECORDED=$(python3 -I script/live02/ledger.py guard --ledger "$L" --stage "$label" --sig "$sig")
export LIVE02_REDEEM_RECORDED
mkdir -p "$LIVE02_DIR/calldata"
out=$LIVE02_DIR/calldata/$label.$(date +%s).log
LIVE01_EMIT_CALLDATA=true LIVE01_SIGNER=$signer LIVE02_LEDGER=$L forge script \
  script/live02/Live02Deploy.s.sol:Live02Deploy --sig "$sig" "$@" --rpc-url "$LIVE02_RPC" > "$out" 2>&1
grep -A3 "TX from" "$out" | grep -v "^--$"
echo "printed: $out"

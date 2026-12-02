#!/bin/bash
# Runs one Live02Deploy stage between two ledger checks: before it, the signer must have no pending transaction and
# an on-chain nonce equal to the ledger's (`ledger.py check`); after it, the stage's mined transactions are recorded
# from receipts fetched from the RPC (`ledger.py sync`). A failed stage is retried by running the same command again:
# the stages skip what the ledger or the chain already shows as done.
#
# Usage: script/live02/stage.sh <stage label> <role> "<signature>" [args...]
#   role: deployer | lp1 | lp2 | lp3 | trader (address taken from the ledger)
# Environment:
#   LIVE02_RPC       RPC URL (not written anywhere)
#   LIVE02_DIR       deployment directory: ledger.json, logs/, broadcast/
#   LIVE02_SIGNING   keystore:<forge keystore name> | browser (MetaMask through forge's page on 127.0.0.1:9545)
#                    | unlocked (anvil rehearsals only)
#   LIVE01_NETWORK, LIVE01_ENV, LIVE01_APPROVED_CONFIG, LIVE01_PUBLIC_BROADCAST_APPROVED (public only),
#   LIVE01_MANIFEST (operator stages), LIVE01_SOURCE_COMMIT: as for Live01Deploy
#   LIVE02_FORGE_EXTRA  extra forge flags (rehearsals use --timeout)
set -euo pipefail
cd "$(dirname "$0")/../.."
label=$1; role=$2; sig=$3; shift 3
: "${LIVE02_RPC:?}" "${LIVE02_DIR:?}" "${LIVE02_SIGNING:?}"
L=$LIVE02_DIR/ledger.json
export LIVE02_LEDGER=$L
mkdir -p "$LIVE02_DIR/logs" "$LIVE02_DIR/broadcast"
signer=$(jq -r ".accounts.$role" "$L")
python3 -I script/live02/ledger.py check --ledger "$L" --role "$role"
# Refuses a completed stage whose signature is not idempotent, and tells lpRedeemR whether this stage already
# redeemed from the shard (a second redeem would exit a further fraction).
LIVE02_REDEEM_RECORDED=$(python3 -I script/live02/ledger.py guard --ledger "$L" --stage "$label" --sig "$sig")
export LIVE02_REDEEM_RECORDED
attempt=$(( $(jq -r ".stages[\"$label\"].attempts // 0" "$L") + 1 ))
log=$LIVE02_DIR/logs/$label.$attempt.log
case $LIVE02_SIGNING in
  keystore:*) wallet=(--account "${LIVE02_SIGNING#keystore:}") ;;
  browser) wallet=(--browser --browser-disable-open) ;; # open http://127.0.0.1:9545 in the browser with MetaMask
  unlocked)
    case $LIVE02_RPC in http://127.0.0.1:*) ;; *) echo "unlocked signing only on a local anvil node" >&2; exit 1 ;; esac
    wallet=(--unlocked) ;;
  *) echo "LIVE02_SIGNING must be keystore:<name>, browser or unlocked" >&2; exit 1 ;;
esac
chain=$(cast chain-id --rpc-url "$LIVE02_RPC")
bfile=broadcast/Live02Deploy.s.sol/$chain/${sig%%(*}-latest.json
t0=$(python3 -I -c 'import time; print(time.time())')
echo "== $label attempt $attempt ($role $signer) $sig $*"
set +e
# shellcheck disable=SC2086
LIVE01_SIGNER=$signer forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "$sig" "$@" \
  --rpc-url "$LIVE02_RPC" --broadcast --slow "${wallet[@]}" --sender "$signer" ${LIVE02_FORGE_EXTRA:-} > "$log" 2>&1
rc=$?
set -e
grep -E "^ +(LIVE02 (TX|NOTE|STAGE|FUNDED|REDEEMED|ROUTER|QUOTE)|core plan)|^Error" "$log" | sed 's/^/   /' || true
fresh=$(python3 -I -c 'import os,sys; print(int(os.path.exists(sys.argv[1]) and os.path.getmtime(sys.argv[1]) > float(sys.argv[2])))' "$bfile" "$t0")
if [ "$fresh" != 1 ]; then
  echo "   forge sent nothing (exit $rc); see $log"
  exit $(( rc == 0 ? 0 : 1 ))
fi
cp "$bfile" "$LIVE02_DIR/broadcast/$label.$attempt.json"
logarg=()
case $sig in stage*) logarg=(--log "$log") ;; esac
python3 -I script/live02/ledger.py sync --ledger "$L" --stage "$label" --role "$role" \
  --broadcast "$LIVE02_DIR/broadcast/$label.$attempt.json" ${logarg[@]+"${logarg[@]}"} || rc=1
exit $rc

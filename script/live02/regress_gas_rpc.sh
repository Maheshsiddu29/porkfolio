#!/bin/bash
# Checks how `stage.sh` with LIVE02_GAS=rpc sets gas and fees, on a private anvil fork of Ethereum Sepolia, through the
# browser-wallet route (forge's page API driven by browser_wallet_standin.py). Nothing is sent to the public network.
#
# What it proves (propagation only): for each transaction of a two-transaction stage,
#   - forge asked the node for eth_estimateGas before sending it, and for the second only after the first was mined;
#   - the gas limit forge handed to the wallet equals floor(node estimate at the parent block x LIVE02_GAS_MARGIN / 100);
#   - the max fee and priority fee handed to the wallet equal LIVE02_MAX_FEE_WEI and LIVE02_PRIORITY_FEE_WEI;
#   - the mined transaction carries exactly those values.
# What it does not prove: anything about Glamsterdam gas. anvil 1.7.1 does not implement EIP-8037/8038, so its estimates
# follow the older schedule; only the propagation of the node's estimate into the transaction is tested here.
#
# Usage: LIVE02_UPSTREAM=<Sepolia RPC> script/live02/regress_gas_rpc.sh   (the URL is passed to anvil only)
# Output: cache/live01/live02-gasrpc/ (ledger, logs, result.txt, rpc_methods.txt: the order of RPC methods anvil served)
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${LIVE02_UPSTREAM:?}"
PORT=${PORT:-8553}
RPC=http://127.0.0.1:$PORT
OUT=cache/live01/live02-gasrpc
DEPLOYER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
rm -rf "$OUT"; mkdir -p "$OUT/logs"
ALOG=$(mktemp) # anvil's log names the upstream URL in its banner: kept outside the evidence folder, methods extracted only
anvil --fork-url "$LIVE02_UPSTREAM" --port "$PORT" --block-time 12 > "$ALOG" 2>&1 &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null || true; rm -f "$ALOG"' EXIT
for _ in $(seq 1 60); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
[ "$(cast chain-id --rpc-url "$RPC")" = 11155111 ] || { echo "fork did not come up" >&2; exit 1; }

export LIVE01_NETWORK=ethereum-sepolia-demo LIVE01_ENV=local-fork LIVE01_SOURCE_COMMIT=$(git rev-parse HEAD)
export LIVE02_RPC=$RPC LIVE02_DIR=$OUT LIVE02_SIGNING=browser
export LIVE02_GAS=rpc LIVE02_GAS_MARGIN=125 LIVE02_MAX_FEE_WEI=2000000000 LIVE02_PRIORITY_FEE_WEI=10000000
HASH=$(forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "preflight()" --rpc-url "$RPC" | grep -A1 "CONFIG HASH" | tail -1 | tr -d ' ')
export LIVE01_APPROVED_CONFIG=$HASH
python3 -I script/live02/ledger.py init --ledger "$OUT/ledger.json" --network "$LIVE01_NETWORK" --chain-id 11155111 \
  --config-hash "$HASH" --environment local-fork --deployer $DEPLOYER --lp1 $DEPLOYER --lp2 $DEPLOYER --lp3 $DEPLOYER \
  --trader $DEPLOYER > /dev/null
MARK=$(wc -l < "$ALOG")
python3 -I script/live02/browser_wallet_standin.py "$RPC" $DEPLOYER 2 "$OUT/standin_tokens.json" > /dev/null 2>&1 &
STANDIN=$!
script/live02/stage.sh tokens deployer "stageTokens()" | tee "$OUT/logs/stage_tokens.out"
wait $STANDIN
sed -n "$((MARK + 1)),\$p" "$ALOG" | grep -oE '^(eth|anvil)_[A-Za-z]+' > "$OUT/rpc_methods.txt"

R=$OUT/result.txt; : > "$R"; FAILED=0
pass() { echo "PASS $*" | tee -a "$R"; }
fail() { echo "FAIL $*" | tee -a "$R"; FAILED=1; }
python3 -I - "$RPC" "$OUT/standin_tokens.json" <<'PY' | tee -a "$R"
import json, sys, urllib.request
rpc_url, standin = sys.argv[1], json.load(open(sys.argv[2]))
def rpc(method, params):
    req = urllib.request.Request(rpc_url, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method,
                                 "params": params}).encode(), headers={"Content-Type": "application/json"})
    out = json.loads(urllib.request.urlopen(req, timeout=60).read())
    if "error" in out:
        raise SystemExit(f"FAIL {method}: {out['error']}")
    return out["result"]
for n, s in enumerate(standin["transactions"]):
    tx = rpc("eth_getTransactionByHash", [s["hash"]])
    blk = int(tx["blockNumber"], 16)
    # The node's estimate at the state forge estimated against: the parent of the block the transaction landed in.
    call = {"from": tx["from"], "data": tx["input"], "value": tx["value"]}
    if tx.get("to"):
        call["to"] = tx["to"]
    est = int(rpc("eth_estimateGas", [call, hex(blk - 1)]), 16)
    want = est * 125 // 100
    gas, mf, pf = (int(tx[k], 16) for k in ("gas", "maxFeePerGas", "maxPriorityFeePerGas"))
    asked = s["forgeRequest"]
    print(("PASS" if gas == want else "FAIL") + f" tx {n}: gas limit {gas:,} vs floor(node estimate {est:,} at block {blk - 1} x 125%) = {want:,}")
    print(("PASS" if (mf, pf) == (2_000_000_000, 10_000_000) else "FAIL") + f" tx {n}: maxFeePerGas {mf}, maxPriorityFeePerGas {pf}")
    print(("PASS" if int(str(asked["gas"]), 0) == gas else "FAIL") + f" tx {n}: forge handed the wallet {asked}")
PY
# Order of RPC calls: an eth_estimateGas must precede each eth_sendTransaction, and the second estimate must follow a
# receipt lookup for the first transaction (so it was made on the state after the first was mined).
python3 -I - "$OUT/rpc_methods.txt" <<'PY' | tee -a "$R"
import sys
m = open(sys.argv[1]).read().split()
sends = [i for i, x in enumerate(m) if x == "eth_sendTransaction"]
ok = len(sends) == 2
ok &= any(x == "eth_estimateGas" for x in m[:sends[0]]) if sends else False
if len(sends) == 2:
    between = m[sends[0] + 1:sends[1]]
    last_rcpt = max((i for i, x in enumerate(between) if x == "eth_getTransactionReceipt"), default=-1)
    est_after = [i for i, x in enumerate(between) if x == "eth_estimateGas" and i > last_rcpt]
    ok &= last_rcpt >= 0 and bool(est_after)
print(("PASS" if ok else "FAIL") + " RPC order: estimate before each send; the second estimate after the first receipt")
PY
# An estimate that fails must not be sent: the deployer's balance is set to 0 on the fork (eth_estimateGas with the max
# fee then fails for insufficient funds). forge 1.7.1 does not exit in that case: it waits after "SKIPPING ON CHAIN
# SIMULATION" without sending, so the operator interrupts it (as for a dropped transaction). The watchdog does that
# after 120 s; the check is that nothing was sent or is pending.
cast rpc anvil_setBalance $DEPLOYER 0x0 --rpc-url "$RPC" > /dev/null
N0=$(cast nonce $DEPLOYER --rpc-url "$RPC")
python3 -I script/live02/browser_wallet_standin.py "$RPC" $DEPLOYER 1 "$OUT/standin_core_unestimatable.json" > /dev/null 2>&1 &
STANDIN=$!
script/live02/stage.sh core deployer "stageCore()" > "$OUT/logs/stage_core_unestimatable.out" 2>&1 &
STAGE=$!
for _ in $(seq 1 120); do kill -0 $STAGE 2>/dev/null || break; sleep 1; done
HUNG=no
if kill -0 $STAGE 2>/dev/null; then HUNG=yes; pkill -INT -f "sig stageCore\(\) --rpc-url $RPC" || true; fi
wait $STAGE && RC=0 || RC=$?
sleep 13
if [ "$(cast nonce $DEPLOYER --rpc-url "$RPC")" = "$N0" ] && [ "$(cast nonce $DEPLOYER --block pending --rpc-url "$RPC")" = "$N0" ]; then
  echo "PASS unestimatable: nothing sent, nonce unchanged ($N0), nothing pending (forge hung: $HUNG, interrupted by the watchdog; stage exit $RC)" | tee -a "$R"
else
  echo "FAIL unestimatable: nonce moved" | tee -a "$R"
fi
kill $STANDIN 2>/dev/null || true
grep -q "^FAIL" "$R" && FAILED=1
echo "failed: $FAILED" | tee -a "$R"
exit $FAILED

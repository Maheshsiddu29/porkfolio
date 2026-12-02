#!/bin/bash
# Local dress rehearsal of the demo-asset deployment (pUSD / pETH) and the full two-hook demonstration on an anvil fork
# of a public test network (default: Ethereum Sepolia, the qualifying network).
#
# Everything runs against a private anvil node on 127.0.0.1; nothing is sent to the public network. Unlike the
# USDC/WETH rehearsal there is no balance writing at all: the deployer receives the whole fixed supply of both demo
# tokens at deployment and funds every other wallet with ordinary ERC-20 transfers (`distribute`). The only fork-local
# action is advancing anvil's clock (activation 13 s, TTL 601 s, lot 86,400 s); a public run waits real time instead.
# Accounts are anvil's unlocked default accounts used through `--unlocked --sender`: no private key is read or printed.
#
# Usage: script/live01/rehearse-demo.sh            (UPSTREAM_RPC defaults to an archive-capable Sepolia gateway)
# Output: cache/live01/rehearsal-demo/ (stage logs, broadcast files, manifest, receipts summary, reconciliation).
set -euo pipefail
cd "$(dirname "$0")/../.."

NETWORK=${LIVE01_NETWORK:-ethereum-sepolia-demo}
CHAIN=${CHAIN:-11155111}
PIN=${PIN:-12255388}
PORT=${PORT:-8549}
RPC=http://127.0.0.1:$PORT
OUT=cache/live01/rehearsal-demo
UPSTREAM_RPC=${UPSTREAM_RPC:-https://sepolia.gateway.tenderly.co}
case "$RPC" in http://127.0.0.1:*) ;; *) echo "refusing non-loopback RPC $RPC" >&2; exit 1 ;; esac

DEPLOYER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
LP1=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
LP2=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
LP3=0x90F79bf6EB2c4f870365E785982E1f101E93b906
TRADER=0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65

rm -rf "$OUT"; mkdir -p "$OUT/broadcast"
anvil --fork-url "$UPSTREAM_RPC" --fork-block-number "$PIN" --port "$PORT" --silent > "$OUT/anvil.log" 2>&1 &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
[ "$(cast chain-id --rpc-url "$RPC")" = "$CHAIN" ] || { echo "anvil fork did not come up as chain $CHAIN" >&2; exit 1; }

export LIVE01_NETWORK=$NETWORK LIVE01_ENV=local-fork LIVE01_MANIFEST=$OUT/manifest.json
export LIVE01_SOURCE_COMMIT=$(git rev-parse HEAD)
HASH=$(forge script script/live01/Live01Deploy.s.sol:Live01Deploy --sig "preflight()" --rpc-url "$RPC" 2>&1 \
  | tee "$OUT/00_preflight.log" | grep -A1 "CONFIG HASH" | tail -1 | tr -d ' ')
echo "config hash $HASH"
export LIVE01_APPROVED_CONFIG=$HASH

n=0
stage() { # $1 name, $2 signer, $3 signature, rest: args
  name=$1; signer=$2; sig=$3; shift 3
  n=$((n + 1)); tag=$(printf "%02d_%s" "$n" "$name")
  echo "== $tag ($signer) $sig $*"
  LIVE01_SIGNER=$signer forge script script/live01/Live01Deploy.s.sol:Live01Deploy --sig "$sig" "$@" \
    --rpc-url "$RPC" --broadcast --unlocked --sender "$signer" --slow > "$OUT/$tag.log" 2>&1 \
    || { tail -30 "$OUT/$tag.log"; exit 1; }
  f=broadcast/Live01Deploy.s.sol/$CHAIN/$(echo "$sig" | cut -d'(' -f1)-latest.json
  cp "$f" "$OUT/broadcast/$tag.json"
}
scale() { python3 -I -c 'import sys; a, n, d = map(int, sys.argv[1:]); print(a * n // d)' "$1" "$2" "$3"; }
bal() { cast call "$1" "balanceOf(address)(uint256)" "$2" --rpc-url "$RPC" | cut -d' ' -f1; }
advance() { cast rpc evm_increaseTime "$1" --rpc-url "$RPC" >/dev/null; cast rpc evm_mine --rpc-url "$RPC" >/dev/null; echo "== fork-local time +$1 s"; }

stage deploy "$DEPLOYER" "deploy()"
PUSD=$(jq -r '.tokens.fundedAsset.address' "$OUT/manifest.json")
PETH=$(jq -r '.tokens.counterAsset.address' "$OUT/manifest.json")
HOOKA=$(jq -r '.contracts.hookA_FairShardHook.address' "$OUT/manifest.json")
HOOKB=$(jq -r '.contracts.hookB_ImpactShardHook.address' "$OUT/manifest.json")
SHARD=$(jq -r '.contracts.shard.address' "$OUT/manifest.json")
PM=$(jq -r '.poolManager.address' "$OUT/manifest.json")

# Funding by ordinary transfers from the treasury (the deployer).
stage fund_lp1 "$DEPLOYER" "distribute(address,uint256,uint256)" "$LP1" 10000000000 0
stage fund_lp2 "$DEPLOYER" "distribute(address,uint256,uint256)" "$LP2" 20000000000 0
stage fund_lp3 "$DEPLOYER" "distribute(address,uint256,uint256)" "$LP3" 30000000000 0
stage fund_trader "$DEPLOYER" "distribute(address,uint256,uint256)" "$TRADER" 50000000000 5000000000000000000

stage lp1_deposit "$LP1" "lpDeposit(uint256)" 10000000000
stage lp2_deposit "$LP2" "lpDeposit(uint256)" 20000000000
stage lp3_deposit "$LP3" "lpDeposit(uint256)" 30000000000
advance 13
stage join_router "$DEPLOYER" "joinRouter()"
stage trader_approve "$TRADER" "traderApprove(uint160,uint160,uint48)" 50000000000 5000000000000000000 3600

QA=$(cast call "$HOOKA" "sellQuote(uint256)(uint256)" 500000000000000000 --rpc-url "$RPC" | cut -d' ' -f1)
stage swap_hookA "$TRADER" "swapA(uint256,uint256,uint256)" 500000000000000000 "$(scale "$QA" 999 1000)" 120
AB=$(cast call "$HOOKB" "sellQuote(uint256)(uint256)" 2000000000 --rpc-url "$RPC" | cut -d' ' -f1)
stage swap_hookB "$TRADER" "swapB(uint256,uint256,uint256)" 2000000000 "$(scale "$AB" 1001 1000)" 120
stage recycle_hookA "$TRADER" "recycle(uint256,uint256,uint256,uint256)" 0 1 50000000000 120
stage recycle_hookB "$TRADER" "recycle(uint256,uint256,uint256,uint256)" 1 1 50000000000 120
AB2=$(cast call "$HOOKB" "sellQuote(uint256)(uint256)" 1500000000 --rpc-url "$RPC" | cut -d' ' -f1)
stage swap_hookB_2 "$TRADER" "swapB(uint256,uint256,uint256)" 1500000000 "$(scale "$AB2" 1001 1000)" 120
# MetaMask path: the same stage in calldata mode (nothing broadcast by forge), then the printed transaction sent raw
# with `cast send <to> <hex data>`, exactly what a wallet's "hex data" send does. It is hook B's quote 3.
AB3=$(cast call "$HOOKB" "sellQuote(uint256)(uint256)" 500000000 --rpc-url "$RPC" | cut -d' ' -f1)
LIVE01_EMIT_CALLDATA=true LIVE01_SIGNER=$TRADER forge script script/live01/Live01Deploy.s.sol:Live01Deploy \
  --sig "swapB(uint256,uint256,uint256)" 500000000 "$(scale "$AB3" 1001 1000)" 600 --rpc-url "$RPC" > "$OUT/16_metamask_calldata.log" 2>&1
TO=$(grep -A1 "TX from" "$OUT/16_metamask_calldata.log" | grep " to " | awk '{print $2}')
DATA=$(grep -A1 "hex data" "$OUT/16_metamask_calldata.log" | tail -1 | tr -d ' ')
echo "== 16_metamask_raw_send to $TO (${#DATA} hex chars)"
cast send "$TO" "$DATA" --from "$TRADER" --unlocked --rpc-url "$RPC" --json > "$OUT/16_metamask_raw_send.json"
[ "$(jq -r .status "$OUT/16_metamask_raw_send.json")" = "0x1" ] || { echo "raw send failed" >&2; exit 1; }
echo "   status ok, gasUsed $(cast to-dec "$(jq -r .gasUsed "$OUT/16_metamask_raw_send.json")")"
advance 601
stage recover_hookB_2 "$TRADER" "recover(uint256,uint256)" 1 2
stage recover_hookB_3 "$TRADER" "recover(uint256,uint256)" 1 3
advance 86400
stage lp1_exit "$LP1" "lpRedeem(uint256)" 1000000
stage lp2_exit "$LP2" "lpRedeem(uint256)" 1000000
stage lp3_exit "$LP3" "lpRedeem(uint256)" 1000000

echo "== verify (simulation)"
forge script script/live01/Live01Deploy.s.sol:Live01Deploy --sig "verify()" --rpc-url "$RPC" > "$OUT/99_verify.log" 2>&1 \
  || { tail -20 "$OUT/99_verify.log"; exit 1; }
grep -q "verified" "$OUT/99_verify.log"

echo "== reconcile"
{
  echo "pUSD $PUSD  pETH $PETH  (currency0: $(jq -r '.tokens.fundedAsset.currency0' "$OUT/manifest.json") for pUSD)"
  echo "shard totals (backing[2], pools[2], owed[2], open, lps):"
  cast call "$SHARD" "totals()(uint256[2],uint256[2],uint256[2],uint256,uint256)" --rpc-url "$RPC"
  echo "shard pUSD claims: $(cast call "$PM" "balanceOf(address,uint256)(uint256)" "$SHARD" "$(cast to-dec "$PUSD")" --rpc-url "$RPC" | cut -d' ' -f1)"
  echo "shard pETH claims: $(cast call "$PM" "balanceOf(address,uint256)(uint256)" "$SHARD" "$(cast to-dec "$PETH")" --rpc-url "$RPC" | cut -d' ' -f1)"
  for lp in "$LP1" "$LP2" "$LP3"; do echo "LP $lp pUSD $(bal "$PUSD" "$lp") pETH $(bal "$PETH" "$lp")"; done
  echo "trader pUSD $(bal "$PUSD" "$TRADER") pETH $(bal "$PETH" "$TRADER")"
  echo "treasury pUSD $(bal "$PUSD" "$DEPLOYER") pETH $(bal "$PETH" "$DEPLOYER")"
  echo "PoolManager pUSD $(bal "$PUSD" "$PM") pETH $(bal "$PETH" "$PM")"
  python3 -I - "$(bal "$PUSD" "$LP1")" "$(bal "$PUSD" "$LP2")" "$(bal "$PUSD" "$LP3")" "$(bal "$PUSD" "$TRADER")" "$(bal "$PUSD" "$DEPLOYER")" "$(bal "$PUSD" "$PM")" \
    "$(bal "$PETH" "$LP1")" "$(bal "$PETH" "$LP2")" "$(bal "$PETH" "$LP3")" "$(bal "$PETH" "$TRADER")" "$(bal "$PETH" "$DEPLOYER")" "$(bal "$PETH" "$PM")" <<'PY'
import sys
v = list(map(int, sys.argv[1:]))
print("supply check pUSD", sum(v[:6]), "== 10,000,000e6:", sum(v[:6]) == 10_000_000 * 10**6)
print("supply check pETH", sum(v[6:]), "== 4,000e18:", sum(v[6:]) == 4000 * 10**18)
PY
} | tee "$OUT/reconcile.txt"

python3 -I script/live01/receipts.py "$OUT/broadcast" > "$OUT/receipts.md"
tail -22 "$OUT/receipts.md"
echo "rehearsal complete: $OUT"

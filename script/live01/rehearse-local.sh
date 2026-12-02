#!/bin/bash
# Local dress rehearsal of the two-hook deployment and demonstration on an anvil fork of a public test network.
#
# Everything runs against a private anvil node on 127.0.0.1; nothing is sent to the public network. The only fork-local
# state edits are (a) USDC balances written into the token's balance mapping (slot 9 of Circle's FiatToken), labelled
# "fork-local funding", and (b) anvil time advances (activation 13 s, TTL 601 s, lot 86,400 s). A public run must
# obtain test USDC from a faucet and wait for real time instead. WETH is obtained genuinely, by wrapping ETH.
# Accounts are anvil's unlocked default accounts used through `--unlocked --sender`: no private key is read or printed.
#
# Usage: UPSTREAM_RPC=https://sepolia.unichain.org script/live01/rehearse-local.sh
# Output: cache/live01/rehearsal/ (stage logs, broadcast files, manifest, receipts summary).
set -euo pipefail
cd "$(dirname "$0")/../.."

NETWORK=${LIVE01_NETWORK:-unichain-sepolia}
PIN=${PIN:-69343252}
PORT=${PORT:-8547}
RPC=http://127.0.0.1:$PORT
OUT=cache/live01/rehearsal
UPSTREAM_RPC=${UPSTREAM_RPC:?set UPSTREAM_RPC to the public RPC to fork from (read-only)}
case "$RPC" in http://127.0.0.1:*) ;; *) echo "refusing non-loopback RPC $RPC" >&2; exit 1 ;; esac

USDC=0x31d0220469e10c4E71834a79b1f276d740d3768F
WETH=0x4200000000000000000000000000000000000006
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
[ "$(cast chain-id --rpc-url "$RPC")" = "1301" ] || { echo "anvil fork did not come up as chain 1301" >&2; exit 1; }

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
  f=broadcast/Live01Deploy.s.sol/1301/$(echo "$sig" | cut -d'(' -f1)-latest.json
  cp "$f" "$OUT/broadcast/$tag.json"
}
# Exact big-integer scaling (bash arithmetic is 64-bit): scale <amount> <num> <den> = amount * num / den.
scale() { python3 -I -c 'import sys; a, n, d = map(int, sys.argv[1:]); print(a * n // d)' "$1" "$2" "$3"; }
advance() { cast rpc evm_increaseTime "$1" --rpc-url "$RPC" >/dev/null; cast rpc evm_mine --rpc-url "$RPC" >/dev/null; echo "== fork-local time +$1 s"; }

stage deploy "$DEPLOYER" "deploy()"
HOOKA=$(jq -r '.contracts.hookA_FairShardHook.address' "$OUT/manifest.json")
HOOKB=$(jq -r '.contracts.hookB_ImpactShardHook.address' "$OUT/manifest.json")
SHARD=$(jq -r '.contracts.shard.address' "$OUT/manifest.json")

# Anvil's default addresses are public and may already hold test tokens on the network; record them first so the
# reconciliation reports what the demonstration changed. (The USDC writes below replace, not add to, a balance.)
bal() { cast call "$1" "balanceOf(address)(uint256)" "$2" --rpc-url "$RPC" | cut -d' ' -f1; }
for lp in "$LP1" "$LP2" "$LP3"; do echo "$lp $(bal "$WETH" "$lp")"; done > "$OUT/weth_before.txt"
echo "== fork-local funding: USDC balance writes (slot 9), WETH by wrapping ETH"
for a in "$LP1:10000000000" "$LP2:20000000000" "$LP3:30000000000" "$TRADER:50000000000"; do
  who=${a%%:*}; amt=${a#*:}
  cast rpc anvil_setStorageAt "$USDC" "$(cast index address "$who" 9)" "$(cast to-uint256 "$amt")" --rpc-url "$RPC" >/dev/null
done
cast send "$WETH" "deposit()" --value 5ether --from "$TRADER" --unlocked --rpc-url "$RPC" > "$OUT/fund_weth.log"

stage lp1_deposit "$LP1" "lpDeposit(uint256)" 10000000000
stage lp2_deposit "$LP2" "lpDeposit(uint256)" 20000000000
stage lp3_deposit "$LP3" "lpDeposit(uint256)" 30000000000
advance 13
stage join_router "$DEPLOYER" "joinRouter()"
stage trader_approve "$TRADER" "traderApprove(uint160,uint160,uint48)" 50000000000 5000000000000000000 3600

# Limits: 0.1% tolerance around the hooks' own quotes read just before (what a front end would do).
QA=$(cast call "$HOOKA" "sellQuote(uint256)(uint256)" 500000000000000000 --rpc-url "$RPC" | cut -d' ' -f1)
stage swap_hookA "$TRADER" "swapA(uint256,uint256,uint256)" 500000000000000000 "$(scale "$QA" 999 1000)" 120
AB=$(cast call "$HOOKB" "sellQuote(uint256)(uint256)" 2000000000 --rpc-url "$RPC" | cut -d' ' -f1)
stage swap_hookB "$TRADER" "swapB(uint256,uint256,uint256)" 2000000000 "$(scale "$AB" 1001 1000)" 120
stage recycle_hookA "$TRADER" "recycle(uint256,uint256,uint256,uint256)" 0 1 50000000000 120
stage recycle_hookB "$TRADER" "recycle(uint256,uint256,uint256,uint256)" 1 1 50000000000 120
AB2=$(cast call "$HOOKB" "sellQuote(uint256)(uint256)" 1500000000 --rpc-url "$RPC" | cut -d' ' -f1)
stage swap_hookB_2 "$TRADER" "swapB(uint256,uint256,uint256)" 1500000000 "$(scale "$AB2" 1001 1000)" 120
advance 601
stage recover_hookB_2 "$TRADER" "recover(uint256,uint256)" 1 2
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
  echo "shard totals (backing[2], pools[2], owed[2], open, lps):"
  cast call "$SHARD" "totals()(uint256[2],uint256[2],uint256[2],uint256,uint256)" --rpc-url "$RPC"
  echo "shard USDC claims: $(cast call 0x00B036B58a818B1BC34d502D3fE730Db729e62AC "balanceOf(address,uint256)(uint256)" "$SHARD" "$(cast to-dec "$USDC")" --rpc-url "$RPC")"
  echo "shard WETH claims: $(cast call 0x00B036B58a818B1BC34d502D3fE730Db729e62AC "balanceOf(address,uint256)(uint256)" "$SHARD" "$(cast to-dec "$WETH")" --rpc-url "$RPC")"
  echo "LP results (USDC deposited by each LP was its whole written balance; WETH shown net of the balance it held before):"
  while read -r lp w0; do
    echo "LP $lp USDC $(bal "$USDC" "$lp") WETH_gained $(python3 -I -c 'import sys; print(int(sys.argv[1]) - int(sys.argv[2]))' "$(bal "$WETH" "$lp")" "$w0")"
  done < "$OUT/weth_before.txt"
} | tee "$OUT/reconcile.txt"

python3 -I script/live01/receipts.py "$OUT/broadcast" > "$OUT/receipts.md"
cat "$OUT/receipts.md"
echo "rehearsal complete: $OUT"

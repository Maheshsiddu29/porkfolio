#!/bin/bash
# LIVE-02 dress rehearsal of the resumable deployment and session 1 of the demonstration, on a private anvil fork of
# Ethereum Sepolia at the current head. Nothing is sent to the public network.
#
# What it exercises, all through the same commands the public run uses (stage.sh, calldata.sh, finalize.sh, ledger.py):
#   - the seven deployer stages, the receipt-backed ledger and the schema-3 manifest;
#   - route A (forge --browser): forge's wallet page API driven by browser_wallet_standin.py instead of MetaMask, for
#     contract creations and calls;
#   - route B (MetaMask hex data): printed calldata sent raw and recorded with `ledger.py add`, which checks that the
#     mined target and data equal the printed ones;
#   - resumption: a transaction made to never land (inject.py drops it from the node's pool) in stageCore (the
#     factory), stageHooks (hook B) and an LP deposit (the deposit itself); forge, still waiting for it, is then
#     interrupted as an operator would (Ctrl-C), and a re-run sends only what is missing; an unrecorded deployer transaction, which both the runner and the Solidity guard refuse until
#     it is added to the ledger; re-runs of completed operator stages that send nothing.
# Real time only: no evm_increaseTime / evm_setNextBlockTimestamp. The fork mines a block every 12 s (as Sepolia does),
# so its clock follows the wall clock; activation (12 s) and the quote TTL (600 s) are waited out. Session 2 (exits >= 86,400 s after the deposits) is not rehearsed here.
#
# Usage: script/live02/rehearse.sh      (UPSTREAM_RPC defaults to an archive-capable Sepolia gateway)
# Output: cache/live01/live02-rehearsal/ (ledger, manifest, logs, broadcast copies, injection records, state).
set -euo pipefail
cd "$(dirname "$0")/../.."

PORT=${PORT:-8551}
RPC=http://127.0.0.1:$PORT
UPSTREAM_RPC=${UPSTREAM_RPC:-https://sepolia.gateway.tenderly.co}
OUT=cache/live01/live02-rehearsal
case "$RPC" in http://127.0.0.1:*) ;; *) echo "refusing non-loopback RPC" >&2; exit 1 ;; esac

DEPLOYER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
LP1=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
LP2=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
LP3=0x90F79bf6EB2c4f870365E785982E1f101E93b906
TRADER=0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65
JUDGE=0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc

rm -rf "$OUT"; mkdir -p "$OUT/inject" "$OUT/logs"
PIN=$(cast block-number --rpc-url "$UPSTREAM_RPC")
# A block every 12 s, as on Sepolia, so the chain's clock follows real time (with automine, time would only move when
# a transaction arrives, and waiting out the TTL would not be visible on chain).
export ANVIL_BLOCK_TIME=12
anvil --fork-url "$UPSTREAM_RPC" --fork-block-number "$PIN" --port "$PORT" --block-time $ANVIL_BLOCK_TIME --silent \
  > "$OUT/anvil.log" 2>&1 &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
[ "$(cast chain-id --rpc-url "$RPC")" = 11155111 ] || { echo "fork did not come up" >&2; exit 1; }
echo "fork of Ethereum Sepolia at block $PIN" | tee "$OUT/pin.txt"

export LIVE01_NETWORK=ethereum-sepolia-demo LIVE01_ENV=local-fork LIVE01_SOURCE_COMMIT=$(git rev-parse HEAD)
export LIVE02_RPC=$RPC LIVE02_DIR=$OUT LIVE02_FORGE_EXTRA="--timeout 20"
forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "liveReading()" --rpc-url "$RPC" > "$OUT/00_live_reading.log" 2>&1
HASH=$(grep -A1 "CONFIG HASH" "$OUT/00_live_reading.log" | tail -1 | tr -d ' ')
VALID=$(grep "adapter valid for s" "$OUT/00_live_reading.log" | awk '{print $NF}')
echo "config hash $HASH; oracle reading valid for $VALID s on the fork"
[ "$VALID" -ge 2700 ] || { echo "a feed is too close to its max age for a 40-minute rehearsal; rerun after its next update" >&2; exit 1; }
export LIVE01_APPROVED_CONFIG=$HASH
python3 -I script/live02/ledger.py init --ledger "$OUT/ledger.json" --network "$LIVE01_NETWORK" --chain-id 11155111 \
  --config-hash "$HASH" --environment local-fork --deployer $DEPLOYER --lp1 $LP1 --lp2 $LP2 --lp3 $LP3 --trader $TRADER

browser() { # $1 expected transactions; runs the stand-in for forge's wallet page in the background
  python3 -I script/live02/browser_wallet_standin.py "$RPC" "$2" "$1" "$OUT/inject/standin_$3.json" > /dev/null 2>&1 &
  STANDIN=$!
}
stage() { script/live02/stage.sh "$@"; }
expect_fail() { if "$@"; then echo "EXPECTED A FAILURE: $*" >&2; exit 1; else echo "   (failed as intended)"; fi; }
inject() { # $1 sender, $2 index to drop, $3 record name, $4 the stage's signature (to interrupt forge)
  python3 -I script/live02/inject.py "$RPC" "$1" "$2" "Live02Deploy --sig ${4%%(*}" > "$OUT/inject/$3.json" 2>&1 &
  INJ=$!; sleep 1
}
send_printed() { # $1 label, $2 role, $3 role address, $4 printed log: send each printed transaction raw, record it
  python3 -I - "$4" > "$OUT/inject/$1.txs" <<'PY'
import re, sys
for frm, to, data in re.findall(r"TX from (0x[0-9a-fA-F]{40})\s+to (0x[0-9a-fA-F]{40})\s+value 0, hex data:\s+(0x[0-9a-fA-F]*)", open(sys.argv[1]).read()):
    print(to, data)
PY
  i=0; n=$(wc -l < "$OUT/inject/$1.txs" | tr -d ' ')
  while read -r to data; do
    h=$(cast send "$to" "$data" --from "$3" --unlocked --rpc-url "$RPC" --json | jq -r .transactionHash)
    last=(); [ $((i + 1)) = "$n" ] && last=(--complete)
    python3 -I script/live02/ledger.py add --ledger "$OUT/ledger.json" --stage "$1" --role "$2" --hash "$h" \
      --calldata-log "$4" --index $i --label "hexdata#$i" ${last[@]+"${last[@]}"}
    i=$((i + 1))
  done < "$OUT/inject/$1.txs"
}
q() { cast call "$@" --rpc-url "$RPC" | cut -d' ' -f1; }
scale() { python3 -I -c 'import sys; a, n, d = map(int, sys.argv[1:]); print(a * n // d)' "$1" "$2" "$3"; }

echo "=== deployment (deployer stages)"
browser 2 $DEPLOYER tokens; LIVE02_SIGNING=browser stage tokens deployer "stageTokens()"; wait $STANDIN

echo "--- core: the factory transaction is made to never land"
inject $DEPLOYER 2 core_drop_factory "stageCore()"
expect_fail env LIVE02_SIGNING=unlocked script/live02/stage.sh core deployer "stageCore()"
wait $INJ || true
echo "--- core: re-run sends only the factory"
LIVE02_SIGNING=unlocked stage core deployer "stageCore()"

echo "--- an unrecorded deployer transaction: the runner and the Solidity guard both refuse"
STRAY=$(cast send $DEPLOYER --value 0 --from $DEPLOYER --unlocked --rpc-url "$RPC" --json | jq -r .transactionHash)
expect_fail env LIVE02_SIGNING=unlocked script/live02/stage.sh periphery deployer "stagePeriphery()"
expect_fail env LIVE01_SIGNER=$DEPLOYER LIVE02_LEDGER=$OUT/ledger.json forge script script/live02/Live02Deploy.s.sol:Live02Deploy \
  --sig "stagePeriphery()" --rpc-url "$RPC" > "$OUT/logs/guard_solidity.log" 2>&1
grep -o "ledger out of sync[^\"]*" "$OUT/logs/guard_solidity.log" | head -1
python3 -I script/live02/ledger.py add --ledger "$OUT/ledger.json" --stage stray --role deployer --hash "$STRAY" \
  --label "unrelated self-transfer" --complete

browser 3 $DEPLOYER periphery; LIVE02_SIGNING=browser stage periphery deployer "stagePeriphery()"; wait $STANDIN

echo "--- hooks: hook B's transaction is made to never land"
inject $DEPLOYER 1 hooks_drop_hookB "stageHooks()"
expect_fail env LIVE02_SIGNING=unlocked script/live02/stage.sh hooks deployer "stageHooks()"
wait $INJ || true
LIVE02_SIGNING=unlocked stage hooks deployer "stageHooks()"

browser 2 $DEPLOYER register; LIVE02_SIGNING=browser stage register deployer "stageRegister()"; wait $STANDIN
browser 2 $DEPLOYER pools; LIVE02_SIGNING=browser stage pools deployer "stagePools()"; wait $STANDIN
browser 1 $DEPLOYER shard; LIVE02_SIGNING=browser stage shard deployer "stageShard()"; wait $STANDIN
echo "--- every deployer stage re-run: nothing to send"
for s in "tokens stageTokens()" "core stageCore()" "hooks stageHooks()" "register stageRegister()" "pools stagePools()" "shard stageShard()"; do
  set -- $s; LIVE02_SIGNING=unlocked stage "$1" deployer "$2"
done
script/live02/finalize.sh
export LIVE01_MANIFEST=$OUT/manifest.json
PUSD=$(jq -r '.tokens.fundedAsset.address' "$OUT/manifest.json"); PETH=$(jq -r '.tokens.counterAsset.address' "$OUT/manifest.json")
HOOKA=$(jq -r '.contracts.hookA_FairShardHook.address' "$OUT/manifest.json"); HOOKB=$(jq -r '.contracts.hookB_ImpactShardHook.address' "$OUT/manifest.json")
SHARD=$(jq -r '.contracts.shard.address' "$OUT/manifest.json"); ROUTER=$(jq -r '.contracts.fairRouter.address' "$OUT/manifest.json")

echo "=== session 1"
export LIVE02_SIGNING=unlocked
stage fund_lp1 deployer "fund(address,uint256,uint256)" $LP1 10000000000 0
stage fund_lp2 deployer "fund(address,uint256,uint256)" $LP2 20000000000 0
stage fund_lp3 deployer "fund(address,uint256,uint256)" $LP3 100000000000 0
stage fund_trader deployer "fund(address,uint256,uint256)" $TRADER 50000000000 5000000000000000000
echo "--- funding re-run of a completed stage: refused by the ledger guard (fund tops up to a target)"
expect_fail script/live02/stage.sh fund_lp1 deployer "fund(address,uint256,uint256)" $LP1 10000000000 0

echo "--- LP1 deposit: the deposit transaction itself is made to never land; the re-run sends only the deposit"
inject $LP1 3 lp1_drop_deposit "lpDepositR(uint256)"
expect_fail script/live02/stage.sh lp1_deposit lp1 "lpDepositR(uint256)" 10000000000
wait $INJ || true
stage lp1_deposit lp1 "lpDepositR(uint256)" 10000000000
echo "--- LP1 deposit re-run after success: refused (already deposited)"
expect_fail script/live02/stage.sh lp1_deposit lp1 "lpDepositR(uint256)" 10000000000

echo "--- LP2 deposit through MetaMask route B (hex data), recorded and checked against the printed calldata"
script/live02/calldata.sh lp2_deposit lp2 "lpDepositR(uint256)" 20000000000 | tail -1
send_printed lp2_deposit lp2 $LP2 "$(ls -t "$OUT"/calldata/lp2_deposit.*.log | head -1)"
stage lp3_deposit lp3 "lpDepositR(uint256)" 100000000000
echo "--- waiting 13 s of real time for activation"; sleep 13
stage join_router deployer "joinIfNeeded()"
stage join_router deployer "joinIfNeeded()"

stage trader_approve trader "traderApprove(uint160,uint160,uint48)" 50000000000 5000000000000000000 3600
QA=$(q "$HOOKA" "sellQuote(uint256)(uint256)" 500000000000000000)
stage swap_hookA trader "swapA(uint256,uint256,uint256)" 500000000000000000 "$(scale "$QA" 999 1000)" 120
AB=$(q "$HOOKB" "sellQuote(uint256)(uint256)" 2000000000)
stage swap_hookB trader "swapB(uint256,uint256,uint256)" 2000000000 "$(scale "$AB" 1001 1000)" 120
P1A=$(cast call "$SHARD" "commitmentOf(address,uint256)(uint8,uint256,uint256,uint256,uint256,uint256)" "$HOOKA" 1 --rpc-url "$RPC" | sed -n 4p | cut -d' ' -f1)
RA=$(q "$HOOKA" "recycleQuote(uint256)(uint256)" "$P1A")
stage recycle_hookA trader "recycle(uint256,uint256,uint256,uint256)" 0 1 "$(scale "$RA" 1001 1000)" 120
read -r QB P1B <<< "$(cast call "$SHARD" "commitmentOf(address,uint256)(uint8,uint256,uint256,uint256,uint256,uint256)" "$HOOKB" 1 --rpc-url "$RPC" | sed -n '2p;4p' | cut -d' ' -f1 | tr '\n' ' ')"
RB=$(q "$HOOKB" "recycleQuote(uint256,uint256)(uint256)" "$P1B" "$QB")
stage recycle_hookB trader "recycle(uint256,uint256,uint256,uint256)" 1 1 "$(scale "$RB" 1001 1000)" 120
echo "--- second hook B sale through MetaMask route B; it is left open to be recovered after its TTL"
AB2=$(q "$HOOKB" "sellQuote(uint256)(uint256)" 1500000000)
script/live02/calldata.sh swap_hookB_2 trader "swapB(uint256,uint256,uint256)" 1500000000 "$(scale "$AB2" 1001 1000)" 300 | tail -1
send_printed swap_hookB_2 trader $TRADER "$(ls -t "$OUT"/calldata/swap_hookB_2.*.log | head -1)"
expect_fail script/live02/stage.sh recover_hookB_2 trader "recoverDue(uint256,uint256)" 1 2
# TTL 600 s plus margin: forge simulates on the latest block, whose timestamp trails the clock by up to one 12 s block,
# and recover needs block.timestamp > deadline (at exactly 610 s the latest block sat on the deadline and it refused).
echo "--- waiting 640 s of real time (quote TTL 600 s + margin)"; sleep 640
stage recover_hookB_2 trader "recoverDue(uint256,uint256)" 1 2
stage recover_hookB_2 trader "recoverDue(uint256,uint256)" 1 2

echo "=== judge path (not an operator account; not in the ledger): treasury top-up, approvals, one sale on each pool"
stage fund_judge deployer "fund(address,uint256,uint256)" $JUDGE 2000000000 1000000000000000000
J() { LIVE01_SIGNER=$JUDGE forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "$@" --rpc-url "$RPC" \
  --broadcast --slow --unlocked --sender $JUDGE >> "$OUT/logs/judge.log" 2>&1; }
J "traderApprove(uint160,uint160,uint48)" 2000000000 1000000000000000000 3600
QJ=$(q "$HOOKA" "sellQuote(uint256)(uint256)" 100000000000000000)
J "swapA(uint256,uint256,uint256)" 100000000000000000 "$(scale "$QJ" 999 1000)" 120
AJ=$(q "$HOOKB" "sellQuote(uint256)(uint256)" 100000000)
J "swapB(uint256,uint256,uint256)" 100000000 "$(scale "$AJ" 1001 1000)" 120
echo "judge pUSD $(q "$PUSD" "balanceOf(address)(uint256)" $JUDGE) pETH $(q "$PETH" "balanceOf(address)(uint256)" $JUDGE)"

echo "=== final state"
script/live02/finalize.sh > /dev/null
{
  echo "fork block $PIN; now $(cast block-number --rpc-url "$RPC")"
  echo "shard totals (backing[2], pools[2], owed[2], open, lps):"; cast call "$SHARD" "totals()(uint256[2],uint256[2],uint256[2],uint256,uint256)" --rpc-url "$RPC"
  echo "shard capacityHint (raw pUSD): $(q "$SHARD" "capacityHint()(uint256)")  routerWeight: $(q "$SHARD" "routerWeight()(uint256)")  fundable: $(q "$SHARD" "fundable()(uint256)")"
  echo "router isActive: $(cast call "$ROUTER" "isActive(address)(bool)" "$SHARD" --rpc-url "$RPC")  minWeight: $(q "$ROUTER" "minWeight()(uint256)")"
  for x in "lp1 $LP1" "lp2 $LP2" "lp3 $LP3"; do set -- $x
    echo "$1 lpState (free0, free1, lock0, lock1, E, leaving): $(cast call "$SHARD" "lpState(address)(uint256,uint256,uint256,uint256,uint256,bool)" "$2" --rpc-url "$RPC" | tr '\n' ' ')"
    echo "$1 lotFloor $(q "$SHARD" "lotFloor(address)(uint256)" "$2")"
  done
  echo "open quotes: A1 $(cast call "$SHARD" "commitmentOf(address,uint256)(uint8,uint256,uint256,uint256,uint256,uint256)" "$HOOKA" 1 --rpc-url "$RPC" | head -1), B1 $(cast call "$SHARD" "commitmentOf(address,uint256)(uint8,uint256,uint256,uint256,uint256,uint256)" "$HOOKB" 1 --rpc-url "$RPC" | head -1), B2 $(cast call "$SHARD" "commitmentOf(address,uint256)(uint8,uint256,uint256,uint256,uint256,uint256)" "$HOOKB" 2 --rpc-url "$RPC" | head -1)"
  PM=$(jq -r '.poolManager.address' "$OUT/manifest.json")
  python3 -I - $(for t in "$PUSD" "$PETH"; do for a in $LP1 $LP2 $LP3 $TRADER $DEPLOYER $JUDGE "$PM"; do q "$t" "balanceOf(address)(uint256)" "$a"; done; done) <<'PY'
import sys
v = list(map(int, sys.argv[1:]))
print("pUSD balances (lp1, lp2, lp3, trader, treasury, judge, PoolManager):", v[:7])
print("pETH balances:", v[7:])
print("supply check pUSD", sum(v[:7]) == 10_000_000 * 10**6, " pETH", sum(v[7:]) == 4000 * 10**18)
PY
} | tee "$OUT/state_end_session1.txt"
python3 -I script/live01/receipts.py "$OUT/broadcast" > "$OUT/forge_receipts.md" || true
python3 -I script/live02/ledger.py summary --ledger "$OUT/ledger.json" > "$OUT/gas_summary.md"
jq '.receiptBacked.stages' "$OUT/manifest.json"
jq '.receiptBacked.totals' "$OUT/manifest.json"
echo "rehearsal complete: $OUT"

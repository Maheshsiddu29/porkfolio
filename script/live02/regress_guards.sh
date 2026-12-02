#!/bin/bash
# Regression of the re-run guards (`ledger.py guard` in stage.sh / calldata.sh and LIVE02_REDEEM_RECORDED in
# `lpRedeemR`) on a private anvil fork of Ethereum Sepolia, with the real contracts and the real tooling. Real time
# only: no evm_increaseTime / evm_setNextBlockTimestamp. Nothing is sent to the public network.
#
# Exit stages are exercised before lot maturity, where `RuleXShard.redeem` succeeds and pays nothing (the unexpired
# lot floor holds the whole pUSD principal); that is enough to show whether a second `redeem` would be sent.
#
# Cases:
#   1. bypassing the guards (forge called directly, as before the fix): a second redeem is sent and mined;
#   2. a completed exit re-run through stage.sh: refused by the ledger guard, nothing sent;
#   3. the same with LIVE02_RERUN_COMPLETE=true: refused by lpRedeemR (redeem recorded), nothing sent;
#   4. the same through calldata.sh (MetaMask route B): refused, nothing printed;
#   5. a partial exit (redeem recorded, claims waiting): the re-run converts the claims and sends no redeem;
#   6. a completed swap or funding re-run: refused; an idempotent stage re-run (joinIfNeeded): allowed, sends nothing.
#
# Usage: LIVE02_UPSTREAM=<Sepolia RPC> script/live02/regress_guards.sh   (the URL is passed to anvil only)
# Output: cache/live01/live02-guards/ (ledger, logs, result.txt).
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${LIVE02_UPSTREAM:?}"
PORT=${PORT:-8552}
RPC=http://127.0.0.1:$PORT
OUT=cache/live01/live02-guards
DEPLOYER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
LP1=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
LP2=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
LP3=0x90F79bf6EB2c4f870365E785982E1f101E93b906
TRADER=0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65

rm -rf "$OUT"; mkdir -p "$OUT/logs"
PIN=$(cast block-number --rpc-url "$LIVE02_UPSTREAM")
anvil --fork-url "$LIVE02_UPSTREAM" --fork-block-number "$PIN" --port "$PORT" --block-time 12 --silent > /dev/null 2>&1 &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
[ "$(cast chain-id --rpc-url "$RPC")" = 11155111 ] || { echo "fork did not come up" >&2; exit 1; }

export LIVE01_NETWORK=ethereum-sepolia-demo LIVE01_ENV=local-fork LIVE01_SOURCE_COMMIT=$(git rev-parse HEAD)
export LIVE02_RPC=$RPC LIVE02_DIR=$OUT LIVE02_SIGNING=unlocked LIVE02_FORGE_EXTRA="--timeout 60"
HASH=$(forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "preflight()" --rpc-url "$RPC" | grep -A1 "CONFIG HASH" | tail -1 | tr -d ' ')
export LIVE01_APPROVED_CONFIG=$HASH
L=$OUT/ledger.json
python3 -I script/live02/ledger.py init --ledger "$L" --network "$LIVE01_NETWORK" --chain-id 11155111 \
  --config-hash "$HASH" --environment local-fork --deployer $DEPLOYER --lp1 $LP1 --lp2 $LP2 --lp3 $LP3 --trader $TRADER > /dev/null
stage() { script/live02/stage.sh "$@"; }
R=$OUT/result.txt; : > "$R"
pass() { echo "PASS $*" | tee -a "$R"; }
fail() { echo "FAIL $*" | tee -a "$R"; FAILED=1; }
FAILED=0
nonce() { cast nonce "$1" --rpc-url "$RPC"; }
refused() { # $1 case name, $2 address whose nonce must not move, then the command
  local name=$1 who=$2; shift 2
  local n0; n0=$(nonce "$who")
  if "$@" > "$OUT/logs/case_${name// /_}.log" 2>&1; then fail "$name: command succeeded"; return; fi
  sleep 13
  [ "$(nonce "$who")" = "$n0" ] && pass "$name: refused, nonce unchanged ($n0)" || fail "$name: nonce moved"
}

echo "=== deployment (unlocked anvil account)"
for s in "tokens stageTokens()" "core stageCore()" "periphery stagePeriphery()" "hooks stageHooks()" \
  "register stageRegister()" "pools stagePools()" "shard stageShard()"; do
  set -- $s; stage "$1" deployer "$2" > /dev/null
done
script/live02/finalize.sh > /dev/null
export LIVE01_MANIFEST=$OUT/manifest.json
SHARD=$(jq -r '.contracts.shard.address' "$OUT/manifest.json")
HOOKA=$(jq -r '.contracts.hookA_FairShardHook.address' "$OUT/manifest.json")
PM=$(jq -r '.poolManager.address' "$OUT/manifest.json")
PUSD=$(jq -r '.tokens.fundedAsset.address' "$OUT/manifest.json")
GW=$(jq -r '.contracts.claimGateway.address' "$OUT/manifest.json")
stage fund_lp1 deployer "fund(address,uint256,uint256)" $LP1 10000000000 0 > /dev/null
stage fund_lp3 deployer "fund(address,uint256,uint256)" $LP3 100000000000 0 > /dev/null
stage fund_trader deployer "fund(address,uint256,uint256)" $TRADER 50000000000 5000000000000000000 > /dev/null
stage lp1_deposit lp1 "lpDepositR(uint256)" 5000000000 > /dev/null
stage lp3_deposit lp3 "lpDepositR(uint256)" 100000000000 > /dev/null
redeems() { jq "[.transactions[] | select(.from == \"$(echo $1 | tr A-F a-f)\" and .selector == \"0xdb006a75\" and .status == 1)] | length" "$L"; }

echo "=== exit before maturity (redeem pays 0)"
stage lp1_exit lp1 "lpRedeemR(uint256)" 1000000 > "$OUT/logs/lp1_exit.out"
[ "$(jq -r '.stages.lp1_exit.status' "$L")" = complete ] && [ "$(redeems $LP1)" = 1 ] \
  && pass "lp1_exit complete with 1 redeem" || fail "lp1_exit setup"

echo "--- case 1: forge called directly, guards bypassed (the behaviour before the fix)"
LIVE01_SIGNER=$LP1 LIVE02_LEDGER=$L forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "lpRedeemR(uint256)" 1000000 \
  --rpc-url "$RPC" --broadcast --slow --unlocked --sender $LP1 > "$OUT/logs/case1.log" 2>&1
cp broadcast/Live02Deploy.s.sol/11155111/lpRedeemR-latest.json "$OUT/case1_broadcast.json"
python3 -I script/live02/ledger.py sync --ledger "$L" --stage unguarded_repeat --role lp1 --broadcast "$OUT/case1_broadcast.json" > /dev/null
[ "$(redeems $LP1)" = 2 ] && pass "case 1: without the guards a second redeem was sent and mined (hazard reproduced)" \
  || fail "case 1: expected a second redeem"

refused "case 2 stage.sh re-run of a complete exit" $LP1 stage lp1_exit lp1 "lpRedeemR(uint256)" 1000000
grep -q "is complete in the ledger" "$OUT/logs/case_case_2_stage.sh_re-run_of_a_complete_exit.log" && pass "case 2: refused by ledger guard" || fail "case 2 reason"
refused "case 3 override, lpRedeemR refuses" $LP1 env LIVE02_RERUN_COMPLETE=true script/live02/stage.sh lp1_exit lp1 "lpRedeemR(uint256)" 1000000
grep -q "already redeemed" "$OUT/logs/lp1_exit."*.log && pass "case 3: refused by lpRedeemR (redeem recorded)" || fail "case 3 reason"
refused "case 4 calldata.sh" $LP1 script/live02/calldata.sh lp1_exit lp1 "lpRedeemR(uint256)" 1000000
[ "$(redeems $LP1)" = 2 ] && pass "cases 2-4: still exactly 2 redeems on chain" || fail "cases 2-4 redeem count"

echo "--- case 5: partial exit, redeem recorded, claims waiting -> only the conversion is sent"
H=$(cast send "$SHARD" "redeem(uint256)" 1000000 --from $LP1 --unlocked --rpc-url "$RPC" --json | jq -r .transactionHash)
python3 -I script/live02/ledger.py add --ledger "$L" --stage lp1_exit_b --role lp1 --hash "$H" --label redeem > /dev/null
# Claims waiting as if the redeem had paid them: LP1 mints 100 pUSD of claims through the gateway (recorded as setup).
for c in "approve(address,uint256) $GW 100000000" "mintClaims(address,uint256,address) $PUSD 100000000 $LP1"; do
  set -- $c; to=$PUSD; [ "${1%%(*}" = mintClaims ] && to=$GW
  H=$(cast send "$to" "$@" --from $LP1 --unlocked --rpc-url "$RPC" --json | jq -r .transactionHash)
  python3 -I script/live02/ledger.py add --ledger "$L" --stage setup_claims --role lp1 --hash "$H" > /dev/null
done
C0=$(cast call "$PM" "balanceOf(address,uint256)(uint256)" $LP1 "$(cast to-dec "$PUSD")" --rpc-url "$RPC" | cut -d' ' -f1)
[ "$(jq -r '.stages.lp1_exit_b.status' "$L")" = partial ] && [ "$C0" = 100000000 ] && pass "case 5 setup: stage partial, 100 pUSD claims waiting" || fail "case 5 setup"
stage lp1_exit_b lp1 "lpRedeemR(uint256)" 1000000 > "$OUT/logs/case5.out"
SEL=$(jq -r '[.transactions[] | select(.stage == "lp1_exit_b") | .selector] | join(" ")' "$L")
C0=$(cast call "$PM" "balanceOf(address,uint256)(uint256)" $LP1 "$(cast to-dec "$PUSD")" --rpc-url "$RPC" | cut -d' ' -f1)
[ "$(redeems $LP1)" = 3 ] && [ "$C0" = 0 ] && pass "case 5: claims converted (selectors: $SEL), no further redeem" || fail "case 5 ($SEL, claims $C0)"

echo "--- case 6: completed swap re-run refused; idempotent fund re-run allowed"
sleep 13
stage join_router deployer "joinIfNeeded()" > /dev/null
stage trader_approve trader "traderApprove(uint160,uint160,uint48)" 50000000000 5000000000000000000 3600 > /dev/null
QA=$(cast call "$HOOKA" "sellQuote(uint256)(uint256)" 100000000000000000 --rpc-url "$RPC" | cut -d' ' -f1)
stage swap_hookA trader "swapA(uint256,uint256,uint256)" 100000000000000000 "$(python3 -I -c "print($QA*999//1000)")" 120 > /dev/null
[ "$(jq -r '.stages.swap_hookA.status' "$L")" = complete ] && pass "swap_hookA complete" || fail "swap_hookA setup"
refused "case 6 swap re-run" $TRADER stage swap_hookA trader "swapA(uint256,uint256,uint256)" 100000000000000000 "$(python3 -I -c "print($QA*999//1000)")" 120
# fund tops up to a target: LP1 has deposited, so a re-run of the completed fund_lp1 would send LP1 more pUSD.
refused "case 6 completed fund re-run after the LP deposited" $DEPLOYER stage fund_lp1 deployer "fund(address,uint256,uint256)" $LP1 10000000000 0
N0=$(nonce $DEPLOYER)
stage join_router deployer "joinIfNeeded()" > "$OUT/logs/case6_join.out" 2>&1 \
  && [ "$(nonce $DEPLOYER)" = "$N0" ] && pass "case 6: idempotent joinIfNeeded re-run allowed (exit 0, nothing sent)" || fail "case 6 join re-run"

echo "fork of Ethereum Sepolia at block $PIN; source $(git rev-parse --short HEAD) + working tree" >> "$R"
echo "failed: $FAILED" | tee -a "$R"
exit $FAILED

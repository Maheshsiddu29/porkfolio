#!/usr/bin/env bash
# Rehearses script/demo01/fund_judge.py end to end on an isolated anvil fork of Ethereum Sepolia, plus its refusals.
# Nothing reaches a public network except anvil's reads from its fork source. The fork-rehearsal signer is anvil's
# public development mnemonic; the owner's keystore is never touched. Run from the repository root:
#   bash script/demo01/test-fund-judge.sh            (needs anvil, cast, python3)
# Log: data/demo01/funding-rehearsal/rehearsal.log
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
OUT=data/demo01/funding-rehearsal
mkdir -p "$OUT"
LOG=$OUT/rehearsal.log
: > "$LOG"
FORK_SOURCE=${DEMO01_FORK_URL:-https://sepolia.gateway.tenderly.co}
PORT=${DEMO01_ANVIL_PORT:-18660}
PLAIN=$((PORT + 1))
STATE=$(mktemp -d "${TMPDIR:-/tmp}/demo01-funding.XXXXXX")
TOOL=(python3 -I script/demo01/fund_judge.py)
D=0xa5b709025224ba08b8efff1b0d1d28e970a34cf3
PUSD=0x49d5e60035e13b3736e5d26ef7eceaba52f9cc39
PETH=0x38293a5d8a879af5e2eb2d3eb80121ca82f6acc1
PASS=0; FAIL=0
log() { printf '%s\n' "$*" | tee -a "$LOG"; }
ok() { PASS=$((PASS + 1)); log "PASS  $*"; }
bad() { FAIL=$((FAIL + 1)); log "FAIL  $*"; }
cleanup() { kill "${A1:-}" "${A2:-}" 2>/dev/null || true; rm -rf "$STATE"; }
trap cleanup EXIT

BLOCK=$(cast block finalized --field number --rpc-url "$FORK_SOURCE")
anvil --host 127.0.0.1 --port "$PORT" --fork-url "$FORK_SOURCE" --fork-block-number "$BLOCK" --block-time 1 \
  --no-storage-caching --retries 8 --timeout 45000 > /dev/null 2>&1 & A1=$!
anvil --host 127.0.0.1 --port "$PLAIN" --block-time 1 > /dev/null 2>&1 & A2=$!
for _ in $(seq 120); do cast chain-id --rpc-url "http://127.0.0.1:$PORT" > /dev/null 2>&1 && break; sleep 0.5; done
for _ in $(seq 60); do cast chain-id --rpc-url "http://127.0.0.1:$PLAIN" > /dev/null 2>&1 && break; sleep 0.5; done
log "fork of Ethereum Sepolia at finalized block $BLOCK on 127.0.0.1:$PORT; plain anvil (chain 31337) on :$PLAIN"

export DEMO01_STATE_DIR=$STATE DEMO01_FORK_TEST=1
export DEMO01_RPC=http://127.0.0.1:$PORT DEMO01_XRPC=http://127.0.0.1:$PORT
SENDER=$(cast wallet address --mnemonic "test test test test test test test test test test test junk" --mnemonic-index 0)
# Fork-only fixture: the deployer (impersonated, no key) moves stock to the rehearsal sender.
cast rpc --rpc-url "$DEMO01_RPC" anvil_impersonateAccount "$D" > /dev/null
cast send --rpc-url "$DEMO01_RPC" --unlocked --from "$D" "$PUSD" "transfer(address,uint256)" "$SENDER" 100000000000 > /dev/null
cast send --rpc-url "$DEMO01_RPC" --unlocked --from "$D" "$PETH" "transfer(address,uint256)" "$SENDER" 20000000000000000000 > /dev/null
log "fixture: rehearsal sender $SENDER holds 100,000 pUSD and 20 pETH on the fork"

judge() { cast to-check-sum-address "0x$(cast keccak "demo01-judge-$1" | cut -c27-66)"; }
J1=$(judge 1); J2=$(judge 2)
expect_refusal() { # name, pattern, command...
  local name=$1 pattern=$2; shift 2
  local out
  if out=$("$@" 2>&1); then bad "$name (accepted)"; log "$out"; return; fi
  if grep -qE "$pattern" <<< "$out"; then ok "$name: $(grep -oE 'REFUSED: .*' <<< "$out" | head -1)"
  else bad "$name (wrong reason)"; log "$out"; fi
}
approval() { sed -n 's/^Approval SHA-256 *//p' <<< "$1"; }
fund() { # judge, asset -> runs the full pipeline, prints the tx hash
  local out hash
  out=$("${TOOL[@]}" preview --judge "$1" --asset "$2" --label "rehearsal $2")
  printf '%s\n' "$out" >> "$LOG"
  hash=$(approval "$out")
  "${TOOL[@]}" sign --approve "$hash" >> "$LOG"
  "${TOOL[@]}" broadcast --approve "$hash" >> "$LOG"
  "${TOOL[@]}" verify --timeout 120 | tee -a "$LOG"
}

# 1. Network and recipient validation
DEMO01_RPC=http://127.0.0.1:$PLAIN DEMO01_XRPC=http://127.0.0.1:$PLAIN \
  expect_refusal "wrong chain (31337)" "not Ethereum Sepolia" "${TOOL[@]}" preview --judge "$J1" --asset pUSD
DEMO01_FORK_TEST=1 DEMO01_RPC=https://ethereum-sepolia-rpc.publicnode.com \
  expect_refusal "fork rehearsal against a public RPC" "requires loopback" "${TOOL[@]}" preview --judge "$J1" --asset pUSD
expect_refusal "malformed address" "20-byte hex" "${TOOL[@]}" preview --judge 0x1234 --asset pUSD
BADSUM="0x${J1:2:1}$(tr 'A-Fa-f' 'a-fA-F' <<< "${J1:3:1}")${J1:4}"
[ "$BADSUM" != "$J1" ] && expect_refusal "wrong EIP-55 checksum" "checksum" "${TOOL[@]}" preview --judge "$BADSUM" --asset pUSD
expect_refusal "zero address" "zero address" "${TOOL[@]}" preview --judge 0x0000000000000000000000000000000000000000 --asset pUSD
expect_refusal "precompile" "precompile" "${TOOL[@]}" preview --judge 0x0000000000000000000000000000000000000004 --asset pUSD
expect_refusal "token contract as recipient" "Porkfolio contract" "${TOOL[@]}" preview --judge "$PUSD" --asset pUSD
expect_refusal "operator account as recipient" "operator" "${TOOL[@]}" preview --judge 0x3a0428c3eb806dbc2bb1816526c4374055013648 --asset pUSD
expect_refusal "contract with code (Permit2)" "Porkfolio contract|has code" "${TOOL[@]}" preview --judge 0x000000000022D473030F116dDEE9F6B43aC78BA3 --asset pUSD
expect_refusal "price feed as recipient" "feed" "${TOOL[@]}" preview --judge 0x694AA1769357215DE4FAC081bf1f309aDC325306 --asset pUSD
expect_refusal "unrelated contract (Sepolia WETH9)" "has code" "${TOOL[@]}" preview --judge 0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14 --asset pUSD

# 2. Full pipeline: pUSD then pETH to J1, one transfer at a time
fund "$J1" pUSD > /dev/null && ok "pUSD transfer previewed, signed, re-checked, broadcast and verified"
expect_refusal "second preview while none pending but already funded" "already received" "${TOOL[@]}" preview --judge "$J1" --asset pUSD
fund "$J1" pETH > /dev/null && ok "pETH transfer previewed, signed, re-checked, broadcast and verified"
B1=$(cast call --rpc-url "$DEMO01_RPC" "$PUSD" "balanceOf(address)(uint256)" "$J1" | cut -d' ' -f1)
B2=$(cast call --rpc-url "$DEMO01_RPC" "$PETH" "balanceOf(address)(uint256)" "$J1" | cut -d' ' -f1)
[ "$B1" = 3000000000 ] && [ "$B2" = 1000000000000000000 ] && ok "judge holds exactly 3,000 pUSD and 1 pETH" || bad "judge balances $B1 / $B2"
N=$(python3 -c "import json,sys;print(len(json.load(open(sys.argv[1]))['transfers']))" "$STATE/ledger.json")
[ "$N" = 2 ] && ok "ledger holds 2 receipt-verified transfers" || bad "ledger has $N entries"

# 3. One transfer at a time; tampering and wrong approvals
OUT1=$("${TOOL[@]}" preview --judge "$J2" --asset pUSD --label "judge two")
H=$(approval "$OUT1")
expect_refusal "second pending transfer" "already pending" "${TOOL[@]}" preview --judge "$J2" --asset pETH
expect_refusal "wrong approval hash" "does not match the pending scope" "${TOOL[@]}" sign --approve "0000$H"
expect_refusal "broadcast before signing" "not signed yet" "${TOOL[@]}" broadcast --approve "$H"
cp "$STATE/pending.json" "$STATE/pending.orig"
python3 - "$STATE/pending.json" <<'EOF'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d["scope"]["amountRaw"] = str(int(d["scope"]["amountRaw"]) * 10); json.dump(d, open(p, "w"))
EOF
expect_refusal "tampered amount after approval" "file modified" "${TOOL[@]}" sign --approve "$H"
mv "$STATE/pending.orig" "$STATE/pending.json"

# 4. State changes between signing and broadcast are refused
"${TOOL[@]}" sign --approve "$H" >> "$LOG"
cast send --rpc-url "$DEMO01_RPC" --unlocked --from "$D" "$PUSD" "transfer(address,uint256)" "$J2" 1 > /dev/null
expect_refusal "recipient balance changed before broadcast" "balance changed" "${TOOL[@]}" broadcast --approve "$H"
"${TOOL[@]}" abandon --approve "$H" --reason "rehearsal: state changed" >> "$LOG" && ok "abandoned a signed, unbroadcast transfer"
OUT2=$("${TOOL[@]}" preview --judge "$J2" --asset pUSD --label "judge two")
H2=$(approval "$OUT2")
grep -q "Amount           2,999.999999 pUSD" <<< "$OUT2" && ok "top-up amount is the shortfall to the allocation (2,999.999999)" || bad "shortfall amount"
"${TOOL[@]}" sign --approve "$H2" >> "$LOG"
cast rpc --rpc-url "$DEMO01_RPC" anvil_impersonateAccount "$SENDER" > /dev/null
cast send --rpc-url "$DEMO01_RPC" --unlocked --from "$SENDER" "$SENDER" --value 0 > /dev/null
expect_refusal "sender nonce changed before broadcast" "nonce changed" "${TOOL[@]}" broadcast --approve "$H2"
"${TOOL[@]}" abandon --approve "$H2" --reason "rehearsal: nonce changed" >> "$LOG"

# 5. Insufficient deployer stock (index 1 has no tokens on the fork)
DEMO01_FORK_INDEX=1 expect_refusal "deployer lacks the tokens" "less than" "${TOOL[@]}" preview --judge "$J2" --asset pETH

# 6. Allowed repeat needs a reason
expect_refusal "repeat without reason" "needs a --reason" "${TOOL[@]}" preview --judge "$J1" --asset pUSD --allow-repeat
"${TOOL[@]}" status | tee -a "$LOG"

log "RESULT: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]

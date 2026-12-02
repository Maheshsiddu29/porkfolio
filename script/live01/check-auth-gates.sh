#!/bin/bash
# Negative checks of Live01Deploy._authorize on a local anvil fork (port 8548). Each case must refuse before any broadcast.
cd "$(dirname "$0")/../.."  # repository root
RPC=http://127.0.0.1:8548
anvil --fork-url https://sepolia.unichain.org --fork-block-number 69343252 --port 8548 --silent > /dev/null 2>&1 &
A=$!; trap 'kill $A 2>/dev/null' EXIT
for _ in $(seq 1 60); do cast chain-id --rpc-url $RPC >/dev/null 2>&1 && break; sleep 1; done
D=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
GOOD=${GOOD:?set GOOD to the hash preflight() prints for unichain-sepolia}
run() { label=$1; shift; out=$(env LIVE01_NETWORK=unichain-sepolia LIVE01_SIGNER=$D LIVE01_MANIFEST=cache/live01/auth/manifest.json "$@" \
  forge script script/live01/Live01Deploy.s.sol:Live01Deploy --sig "deploy()" --rpc-url $RPC --broadcast --unlocked --sender $D 2>&1)
  r=$(echo "$out" | grep -oE "NotApproved\(\"[^\"]*\"\)|WrongChain[^ ]*|Script ran successfully" | head -1)
  n=$(cast nonce $D --rpc-url $RPC); echo "$label -> ${r:-$(echo "$out" | grep -i error | head -1)} ; deployer nonce $n"; }
mkdir -p cache/live01/auth
run "wrong config hash" LIVE01_ENV=local-fork LIVE01_APPROVED_CONFIG=0x$(printf '%064d' 1)
run "public-testnet on an anvil node" LIVE01_ENV=public-testnet LIVE01_APPROVED_CONFIG=$GOOD LIVE01_PUBLIC_BROADCAST_APPROVED=$GOOD
run "unknown environment" LIVE01_ENV=mainnet LIVE01_APPROVED_CONFIG=$GOOD
run "wrong network for the chain" LIVE01_ENV=local-fork LIVE01_APPROVED_CONFIG=$GOOD LIVE01_NETWORK=ethereum-sepolia
run "correct local-fork approval (control)" LIVE01_ENV=local-fork LIVE01_APPROVED_CONFIG=$GOOD

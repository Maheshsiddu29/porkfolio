#!/bin/sh
# GAS-01: opcode-level profile of the RC2 W1 routed sell's shard frames for several P (participating LPs).
# Usage: script/gas01/profile_sweep.sh OUTDIR [P ...]   (default P = 1 4 8 16 32)
# Each run: forge test --isolate --debug --dump (one transaction), then opcode_profile.py on reserveUpTo
# (0x0b1ce7a2) and fillReserved (0x50628a12). The dumps are large (about 50 MB per LP) and are deleted after use.
# GAS01_LAYOUT (name:slot,...) names the storage slots; default: the RC2 layout (opcode_profile.py). For the GAS-01
# ledger use GAS01_LAYOUT=$(cat script/gas01/layout_gas01.txt).
OUT=${1:?outdir}; shift
PS=${*:-"1 4 8 16 32"}
mkdir -p "$OUT"
for P in $PS; do
  GAS01_PROFILE=true GAS01_P=$P FOUNDRY_OUT=cache/g/out FOUNDRY_CACHE_PATH=cache/g/fc forge test \
    --match-path 'test/gas01/Gas01Profile.t.sol' --match-test test_profileSell --isolate -vv 2>&1 | grep 'RC2GAS' > "$OUT/tx_P$P.txt"
  GAS01_PROFILE=true GAS01_P=$P FOUNDRY_OUT=cache/g/out FOUNDRY_CACHE_PATH=cache/g/fc forge test \
    --match-path 'test/gas01/Gas01Profile.t.sol' --match-test test_profileSell --isolate --debug --dump "$OUT/dump.json" >/dev/null 2>&1
  python3 script/gas01/opcode_profile.py "$OUT/dump.json" --selector 0x0b1ce7a2 --json "$OUT/fund_P$P.json" > "$OUT/fund_P$P.txt"
  python3 script/gas01/opcode_profile.py "$OUT/dump.json" --selector 0x50628a12 --json "$OUT/fill_P$P.json" > "$OUT/fill_P$P.txt"
  rm -f "$OUT/dump.json"
  echo "P=$P $(cat "$OUT/tx_P$P.txt") $(head -1 "$OUT/fund_P$P.txt")"
done

#!/bin/sh
# Runs the RC1 release gates and writes one log per gate to cache/rc/gates/, then builds
# data/rc1/RC1_RELEASE_MANIFEST.json from those logs (script/rc/release_manifest.py). A gate's pass/fail/skip counts in
# the manifest are parsed from its log, never typed in. Fork gates need UNICHAIN_RPC_URL; without it they are recorded
# as NOT RUN (a skipped test is not a pass). The whole-project suite is slow under via-IR; FULL_SUITE=0 skips it (then
# recorded as NOT RUN).
set -u
cd "$(dirname "$0")/../.."
G=cache/rc/gates
mkdir -p "$G"
rm -f "$G"/*.log
git rev-parse HEAD > "$G/commit.txt"
[ -z "$(git status --porcelain)" ] || echo "WARNING: uncommitted changes; the manifest records them" >&2
gate() { # $1 name, rest: command
  name=$1; shift
  echo "== $name: $*"
  ( "$@" ) > "$G/$name.log" 2>&1
  echo "exit=$?" >> "$G/$name.log"
  grep -E "Ran [0-9]+ test suites|Suite result|exit=" "$G/$name.log" | tail -2
}
gate fmt forge fmt --check src/rc test/rc script/rc
gate build_sizes env FOUNDRY_OUT=cache/rc/out FOUNDRY_CACHE_PATH=cache/rc/fcache forge build src/rc --sizes
gate rc_default sh script/rc/test_rc.sh
gate rc_invariant_deep env FOUNDRY_PROFILE=deep sh script/rc/test_rc.sh --match-contract RcInvariantTest
gate rc_gas_bench env RC1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh script/rc/test_rc.sh --match-contract RcGasBench --isolate -vv
if [ -n "${UNICHAIN_RPC_URL:-}" ]; then
  gate rc_fork sh script/rc/test_rc.sh --match-contract "RcUnichainForkTest|RcUnichainVaultForkTest" -vv
fi
gate demo_local env MODE=local sh script/rc/demo.sh
gate demo_repro python3 -I script/rc/demo_repro.py
cp data/rc1/demo/demo_run.json "$G/demo_run_fresh.json"
git checkout -- data/rc1/demo/demo_run.json data/rc1/demo/addresses.json data/rc1/demo/verify_after_trades.json \
  data/rc1/demo/verify_after_accrue.json # keep the committed recording; the fresh run stays in the gate directory
if [ "${FULL_SUITE:-1}" = 1 ]; then
  gate full_project forge test
fi
python3 -I script/rc/release_manifest.py

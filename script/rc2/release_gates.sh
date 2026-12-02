#!/bin/sh
# Runs the RC2 release gates (docs/release/RC2_PREREGISTRATION.md section 9) and writes one log per gate to
# cache/rc2/gates/, then data/rc2/RC2_GATES.json (script/rc2/gates_manifest.py: counts parsed from the logs, never typed
# in; a gate is PASS only if it exited 0 with 0 failures; a gate without a log is NOT RUN; a skipped test is not a pass).
# GATES_DATA (default data/rc2, the RC2 release evidence) and GATES_JSON (default RC2_GATES.json) choose where the
# manifest and the copied logs go, so that a later run need not overwrite the RC2 evidence.
# Fork gates need UNICHAIN_RPC_URL (a public read-only RPC; nothing is broadcast). The whole-project suite forks at
# UNICHAIN_FORK_BLOCK (default: the repository pin 64,201,758). FULL_SUITE=0 skips it.
set -u
cd "$(dirname "$0")/../.."
G=cache/rc2/gates
mkdir -p "$G"
rm -f "$G"/*.log
git rev-parse HEAD > "$G/commit.txt"
[ -z "$(git status --porcelain src test script)" ] || echo "WARNING: uncommitted changes in src/test/script" >&2
gate() { # $1 name, rest: command
  name=$1; shift
  echo "== $name: $*"
  ( "$@" ) > "$G/$name.log" 2>&1
  echo "exit=$?" >> "$G/$name.log"
  grep -E "Ran [0-9]+ test suites|Suite result|exit=" "$G/$name.log" | tail -2
}
BIG=9223372036854775807
gate fmt forge fmt --check src/rc src/rc2 test/rc test/rc2 script/rc
gate build_sizes env FOUNDRY_OUT=cache/rc/out FOUNDRY_CACHE_PATH=cache/rc/fcache forge build src/rc src/rc2 --sizes
gate rc_default sh script/rc2/test_rc2.sh
gate invariant_deep env FOUNDRY_PROFILE=deep sh script/rc2/test_rc2.sh --match-contract "RcInvariantTest|Rc2InvariantTest"
gate invariant_deep_seed2 env FOUNDRY_PROFILE=deep FOUNDRY_FUZZ_SEED=0x52c2 sh script/rc2/test_rc2.sh --match-contract Rc2InvariantTest
gate invariant_deep_seed3 env FOUNDRY_PROFILE=deep FOUNDRY_FUZZ_SEED=0x9e3779b9 sh script/rc2/test_rc2.sh --match-contract Rc2InvariantTest
gate adversarial_isolated env FOUNDRY_GAS_LIMIT=$BIG sh script/rc2/test_rc2.sh --match-contract "Rc2RouterTest|Rc2PricingTest" --isolate -vv
gate gas_bench_rc1 env RC1_BENCH=true FOUNDRY_GAS_LIMIT=$BIG sh script/rc2/test_rc2.sh --match-contract RcGasBench --isolate -vv
gate gas_bench_rc2 env RC2_BENCH=true FOUNDRY_GAS_LIMIT=$BIG sh script/rc2/test_rc2.sh --match-contract Rc2GasBench --isolate -vv
gate fairness env RC2_BENCH=true FOUNDRY_GAS_LIMIT=$BIG sh script/rc2/test_rc2.sh --match-contract Rc2FairnessTest -vv
if [ -n "${UNICHAIN_RPC_URL:-}" ]; then
  gate fork_rc sh script/rc2/test_rc2.sh --match-contract "RcUnichainForkTest|RcUnichainVaultForkTest|Rc2UnichainForkTest" --isolate -vv
fi
# The demo runs into a scratch directory and is checked against the explicitly versioned recording of the current
# implementation (DEMO_BASELINE); every stage's state must also equal the original RC1 recording. Neither recording is
# written (script/rc/demo_repro.py).
DEMO_BASELINE=${DEMO_BASELINE:-data/gas01/demo}
gate demo_local env MODE=local DEMO_OUT=cache/demo/run sh script/rc/demo.sh
gate demo_repro python3 -I script/rc/demo_repro.py check --baseline "$DEMO_BASELINE" --state-reference data/rc1/demo \
  --run cache/demo/run
if [ "${FULL_SUITE:-1}" = 1 ]; then
  gate full_project env UNICHAIN_FORK_BLOCK=${UNICHAIN_FORK_BLOCK:-64201758} forge test
fi
python3 -I script/rc2/gates_manifest.py

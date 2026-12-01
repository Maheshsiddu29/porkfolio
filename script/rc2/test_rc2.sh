#!/bin/sh
# Builds and runs only the RC1 and RC2 tests (test/rc, test/rc2) with the compiler settings of foundry.toml (default profile unless
# FOUNDRY_PROFILE is set), skipping the rest of the project. Separate out/cache directories keep it from disturbing the
# whole-project build in out/.
FOUNDRY_OUT=${RC_OUT:-cache/rc/out} FOUNDRY_CACHE_PATH=${RC_CACHE:-cache/rc/fcache} forge test --match-path 'test/rc*' \
  --skip 'src/[A-Z]*' --skip 'src/governance/*' --skip 'src/hooks/*' --skip 'src/interfaces/*' --skip 'src/libraries/*' \
  --skip 'src/oracle/*' --skip 'src/pricing/*' --skip 'src/risk/*' --skip script --skip 'test/bench/*' \
  --skip 'test/fork/*' --skip 'test/gas/*' --skip 'test/governance/*' --skip 'test/integration/*' \
  --skip 'test/invariant/*' --skip 'test/oracle/*' --skip 'test/pricing/*' --skip 'test/research/*' --skip 'test/risk/*' \
  --skip 'test/script/*' --skip 'test/security/*' --skip 'test/unit/*' --skip 'test/utils/*' --skip 'test/model/*' \
  --skip 'test/p3*' "$@" 2>&1 | grep -vE "^fatal|Failed to clone|missing dependencies"

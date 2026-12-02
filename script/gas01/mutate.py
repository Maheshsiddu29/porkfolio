#!/usr/bin/env python3
"""GAS-01 mutation check: applies each (name, old, new) mutant to src/rc/RuleXLedger.sol, runs the ledger differential
suites, records whether any test failed (killed), and restores the file. Usage: mutate.py OUT.json"""
import json, subprocess, sys, shutil
P = "src/rc/RuleXLedger.sol"
MUTANTS = [
    ("fast path never reads ring", "if (ub > un || cap > un - ub) {", "if (false && (ub > un || cap > un - ub)) {"),
    ("pb rounded down", "if (m << e != x) {\n                ++m;", "if (m << e != x && false) {\n                ++m;"),
    ("4-per-word part bits 55", "if (q >> 56 == 0) return (2, 4, 56);", "if (q >> 56 == 0) return (2, 4, 55);"),
    ("3-per-word part bits 76", "if (q >> 77 == 0) return (1, 3, 77);", "if (q >> 77 == 0) return (1, 3, 76);"),
    ("2-per-word part bits 95", "return (0, 2, 96);", "return (0, 2, 95);"),
    ("free list not popped", "Q = (Q & ~(MAX_SID << 64)) | ((sparts[sid << 8] & MAX_SID) << 64);", "Q = Q;"),
    ("by-key fallback reads slot area", "return sid != 0 ? sparts[(sid << 8) | wi] : parts[key][wi];", "return sparts[(sid << 8) | wi];"),
    ("settle skips mayLock read", "uint256 lock0 = a & A_MAYLOCK != 0 ? acct2[idx] & M96 : 0;", "uint256 lock0 = 0;"),
    ("non-funder cursor not persisted", "if (a >> 255 != 0) acct[i + 1] = a & ((1 << 255) - 1);", "if (false) acct[i + 1] = a;"),
    ("release keeps sid", "c &= ~(uint256(3) | (MAX_SID << C_SID));", "c &= ~uint256(3);"),
]
orig = open(P).read()
res = []
try:
    for name, old, new in MUTANTS:
        assert orig.count(old) == 1, name
        open(P, "w").write(orig.replace(old, new))
        r = subprocess.run("FOUNDRY_OUT=cache/g/out FOUNDRY_CACHE_PATH=cache/g/fc forge test --match-path "
                           "'test/{rc/RcLedgerModelDifferential,gas01/Gas01Differential,gas01/Gas01Ledger}.t.sol'",
                           shell=True, capture_output=True, text=True)
        fails = [l.strip() for l in r.stdout.splitlines() if l.strip().startswith("[FAIL")]
        killed = len(fails) > 0
        res.append({"mutant": name, "killed": killed, "failing": fails[:6]})
        print(("KILLED  " if killed else "SURVIVED") , name, len(fails), flush=True)
finally:
    open(P, "w").write(orig)
json.dump(res, open(sys.argv[1], "w"), indent=1)

#!/usr/bin/env python3
"""GAS-01 mutation check: applies each (name, old, new) mutant to src/rc/RuleXLedger.sol, runs the ledger model
differentials, the GAS-01 ledger and boundary tests and the RC lending suite, records whether any test failed (killed),
and restores the file. Usage: mutate.py OUT.json (GAS01_MUTANTS=a,b runs only mutants whose name contains a or b)."""
import json, os, subprocess, sys, shutil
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
    # integration review: storage semantics
    ("tranche cursor mod 32", "return (a >> A_TRH) & 63;", "return (a >> A_TRH) & 31;"),
    ("lot cursor mod 32 when pruning", "uint256 h = (b >> B_LOH) & 63;", "uint256 h = (b >> B_LOH) & 31;"),
    ("request does not set mayLock", "if (p0 != 0) acct[idx] |= A_MAYLOCK;", "if (false) acct[idx] |= A_MAYLOCK;"),
    ("deposit keeps leaving", "a = (a & ~(A_LEAVING | A_MAYLOCK | M96)) | (un0 + a0);", "a = (a & ~(A_MAYLOCK | M96)) | (un0 + a0);"),
    ("lendCredit keeps leaving", "a = (a & ~(A_LEAVING | A_MAYLOCK | M96)) | (un0 + x);", "a = (a & ~(A_MAYLOCK | M96)) | (un0 + x);"),
    ("exit never sets leaving", "if (frac >= PPM && _floorValue(idx, t) == 0) a |= A_LEAVING;", "if (false) a |= A_LEAVING;"),
    ("prune keeps the old bound", "bound = h == l ? 0 : (pb > dropped ? pb - dropped : 0);", "bound = pb;"),
    ("slow path keeps the old bound", "a2 = _withPb(a2, tot);", "a2 = a2;"),
    ("shrink keeps the old bound", "return _withPb(_withTr(a, h, l), h == l ? 0 : tot);", "return _withTr(a, h, l);"),
    ("tranche add ignores the old bound", "return _withPb(a, bound + x);", "return _withPb(a, x);"),
    ("freed slot drops the list tail", "sparts[sid << 8] = (1 << 255) | ((Q >> 64) & MAX_SID);", "sparts[sid << 8] = 1 << 255;"),
    ("settle keeps open count", "cq = _freeSid(cq, c >> C_SID) - 1;\n        com[key] = 0;", "cq = _freeSid(cq, c >> C_SID);\n        com[key] = 0;"),
    ("4-per-word threshold 2^57", "if (q >> 56 == 0) return (2, 4, 56);", "if (q >> 57 == 0) return (2, 4, 56);"),
    ("release keeps the pool amount", "r1 = p1 * f / q;\n        p1 -= r1;", "r1 = p1 * f / q;"),
    ("lapse keeps pool USDC", "cq -= ((c >> C_Q) & M96) << 128;", "cq -= 0;"),
    ("seq field shifted", "seqs[i] = (a >> A_SEQ) & 0xffffffff;", "seqs[i] = (a >> (A_SEQ + 1)) & 0xffffffff;"),
]
# GAS01_MUTANTS=a,b runs only the mutants whose name contains one of the given substrings.
SEL = [x for x in os.environ.get("GAS01_MUTANTS", "").split(",") if x]
if SEL:
    MUTANTS = [m for m in MUTANTS if any(x in m[0] for x in SEL)]
orig = open(P).read()
res = []
try:
    for name, old, new in MUTANTS:
        assert orig.count(old) == 1, name
        open(P, "w").write(orig.replace(old, new))
        r = subprocess.run("FOUNDRY_OUT=cache/g/out FOUNDRY_CACHE_PATH=cache/g/fc forge test --match-path "
                           "'test/{rc/RcLedgerModelDifferential,gas01/Gas01Differential,gas01/Gas01Ledger,gas01/Gas01Boundary,rc/RcLending}.t.sol'",
                           shell=True, capture_output=True, text=True)
        fails = [l.strip() for l in r.stdout.splitlines() if l.strip().startswith("[FAIL")]
        killed = len(fails) > 0
        res.append({"mutant": name, "killed": killed, "failing": fails[:6]})
        print(("KILLED  " if killed else "SURVIVED") , name, len(fails), flush=True)
finally:
    open(P, "w").write(orig)
json.dump(res, open(sys.argv[1], "w"), indent=1)

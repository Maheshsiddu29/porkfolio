"""Demo reproducibility gate: compares the committed recording (git HEAD:data/rc1/demo/demo_run.json) with the run just
produced in the working tree. Equal state at every stage and equal transaction hashes pass; anything else fails."""

import hashlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def digests(run):
    h = lambda o: hashlib.sha256(json.dumps(o, sort_keys=True).encode()).hexdigest()
    return (h([(s["id"], s["timestamp"], s["state"]) for s in run["stages"]]),
            # The hash commits to sender, nonce and calldata (including creation bytecode). The function label is not
            # compared: for CREATE it is Foundry's artifact name, which depends on build-cache state ("X.vault" or "").
            h([(t["status"], t["gasUsed"], t["hash"]) for s in run["stages"] for t in s["transactions"]]))


committed = json.loads(subprocess.run(["git", "show", "HEAD:data/rc1/demo/demo_run.json"], capture_output=True,
                                      text=True, check=True, cwd=ROOT).stdout)
fresh = json.loads((ROOT / "data/rc1/demo/demo_run.json").read_text())
a, b = digests(committed), digests(fresh)
print(f"state digest committed {a[0][:16]} fresh {b[0][:16]}; tx digest committed {a[1][:16]} fresh {b[1][:16]}")
ok = a == b
print("Suite result:", "ok. 1 passed; 0 failed; 0 skipped" if ok else "FAILED. 0 passed; 1 failed; 0 skipped")
sys.exit(0 if ok else 1)

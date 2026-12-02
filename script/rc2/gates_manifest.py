"""Builds data/rc2/RC2_GATES.json from cache/rc2/gates/*.log (written by script/rc2/release_gates.sh). Counts are parsed
from the logs. A gate is PASS only if it exited 0 and no test failed; NOT RUN if it has no log. Failing tests are listed
by name. Gate logs are copied to $GATES_DATA/gates/ and the manifest written to $GATES_DATA/$GATES_JSON (defaults
data/rc2 and RC2_GATES.json)."""
import json
import os
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
G = ROOT / "cache/rc2/gates"
NAMES = ["fmt", "build_sizes", "rc_default", "invariant_deep", "invariant_deep_seed2", "invariant_deep_seed3",
         "adversarial_isolated", "gas_bench_rc1", "gas_bench_rc2",
         "fairness", "fork_rc", "demo_local", "demo_repro", "full_project"]


def parse(name):
    f = G / f"{name}.log"
    if not f.exists():
        return {"status": "NOT RUN"}
    t = f.read_text(errors="replace")
    m = re.findall(r"exit=(\d+)", t)
    code = int(m[-1]) if m else None
    tot = re.findall(r"(\d+) tests passed, (\d+) failed, (\d+) skipped", t)
    if tot:
        p, fl, sk = map(int, tot[-1])
    else:
        res = re.findall(r"Suite result: \w+\. (\d+) passed; (\d+) failed; (\d+) skipped", t)
        p, fl, sk = (sum(int(r[i]) for r in res) for i in range(3))
    fails = sorted(set(re.findall(r"\[FAIL[^\]]*\] (\w+\(\))", t)))
    status = "PASS" if code == 0 and fl == 0 else "FAIL"
    return {"status": status, "exit": code, "passed": p, "failed": fl, "skipped": sk, "failing": fails}


def main():
    out = {"commit": (G / "commit.txt").read_text().strip() if (G / "commit.txt").exists() else None,
           "gates": {n: parse(n) for n in NAMES}}
    data = ROOT / os.environ.get("GATES_DATA", "data/rc2")
    dst = data / "gates"
    dst.mkdir(parents=True, exist_ok=True)
    for f in G.glob("*.log"):
        shutil.copy(f, dst / f.name)
    (data / os.environ.get("GATES_JSON", "RC2_GATES.json")).write_text(json.dumps(out, indent=1) + "\n")
    for n, g in out["gates"].items():
        print(f"{n:22} {g['status']:8} {g.get('passed', '')}/{g.get('failed', '')}/{g.get('skipped', '')} "
              f"{' '.join(g.get('failing', []))}")


if __name__ == "__main__":
    main()

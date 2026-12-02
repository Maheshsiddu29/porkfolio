"""Demo recordings and the demo reproducibility gate.

A run (script/rc/demo.sh) writes its recording to a scratch run directory (DEMO_OUT, default cache/demo/run). Committed
recordings are versioned directories data/<version>/demo/ holding demo_run.json, addresses.json, verify_*.json and
PROVENANCE.json. data/rc1/demo is the original RC1 recording (no PROVENANCE.json; its provenance is its git history and
its build.gitCommit).

  record --version V [--run DIR]
      Copies a finished run into data/V/demo and writes PROVENANCE.json. Refuses if data/V/demo exists (a recording is
      never overwritten; remove it deliberately and commit that removal first), if the run was made from modified
      src/script or from a commit other than HEAD, or if any transaction failed.

  check --baseline data/V/demo [--state-reference data/rc1/demo] [--run DIR]
      The gate. Reads the baseline as committed at HEAD (git show), never from the working tree, and passes only if:
        1. the baseline's committed PROVENANCE.json digests match its committed demo_run.json;
        2. the run has the baseline's stages, and every stage's id, timestamp and state are equal;
        3. every transaction succeeded and the run has the baseline's transactions with equal status, gasUsed and hash;
        4. with --state-reference, every stage's id, timestamp and state also equal that recording's (committed);
        5. the committed recordings named on the command line are unchanged in the working tree.
      Prints one line per check and a `Suite result` line for script/rc2/gates_manifest.py.
"""

import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUN = "cache/demo/run"


def sha(o):
    return hashlib.sha256(json.dumps(o, sort_keys=True).encode()).hexdigest()


def stage_key(s):
    return (s["id"], s["timestamp"], s["state"])


def txs(run):
    return [t for s in run["stages"] for t in s["transactions"]]


def digests(run):
    # The tx digest commits to status, gasUsed and hash; the hash commits to sender, nonce and calldata (including
    # creation bytecode). The function label is not compared: for CREATE it is Foundry's artifact name, which depends on
    # build-cache state ("X.vault" or "").
    return {
        "stateDigest": sha([stage_key(s) for s in run["stages"]]),
        "txDigest": sha([(t["status"], t["gasUsed"], t["hash"]) for t in txs(run)]),
        "stageStateDigests": {s["id"]: sha(stage_key(s)) for s in run["stages"]},
        "stages": len(run["stages"]),
        "transactions": len(txs(run)),
        "totalGasUsed": sum(t["gasUsed"] for t in txs(run)),
    }


def git(*args):
    r = subprocess.run(["git", *args], capture_output=True, text=True, cwd=ROOT)
    if r.returncode != 0:
        raise SystemExit(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r.stdout


def committed_json(path):
    return json.loads(git("show", f"HEAD:{path}"))


def tool(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    return r.stdout.strip().splitlines()[0] if r.returncode == 0 and r.stdout.strip() else "unknown"


def record(version, run_dir):
    dst = ROOT / "data" / version / "demo"
    if dst.exists():
        raise SystemExit(f"refusing: {dst.relative_to(ROOT)} exists; recordings are never overwritten")
    src = ROOT / run_dir
    run = json.loads((src / "demo_run.json").read_text())
    head = git("rev-parse", "HEAD").strip()
    b = run["build"]
    if b["gitCommit"] != head or b["srcOrScriptModified"]:
        raise SystemExit(f"refusing: run made at {b['gitCommit']} (modified src/script: {b['srcOrScriptModified']}), "
                         f"HEAD is {head}")
    bad = [t["hash"] for t in txs(run) if t["status"] != 1]
    if bad:
        raise SystemExit(f"refusing: {len(bad)} failed transactions")
    dst.mkdir(parents=True)
    names = ["demo_run.json", "addresses.json"] + sorted(p.name for p in src.glob("verify_*.json"))
    for n in names:
        shutil.copy(src / n, dst / n)
    prov = {
        "version": version,
        "recordedAtCommit": head,
        "mode": run["environment"]["mode"],
        "command": f"MODE={run['environment']['mode']} DEMO_OUT={run_dir} sh script/rc/demo.sh && "
                   f"python3 -I script/rc/demo_repro.py record --version {version} --run {run_dir}",
        "tools": {"forge": tool(["forge", "--version"]), "anvil": tool(["anvil", "--version"]),
                  "python": sys.version.split()[0]},
        "files": {n: hashlib.sha256((dst / n).read_bytes()).hexdigest() for n in names},
        "digests": digests(run),
        "runtimeCodeKeccak": b["runtimeCodeKeccak"],
        "note": ("Recorded from the implementation at recordedAtCommit. Earlier recordings are kept unchanged in their "
                 "own directories (the RC1 recording is data/rc1/demo)."),
    }
    (dst / "PROVENANCE.json").write_text(json.dumps(prov, indent=1) + "\n")
    print(f"recorded {dst.relative_to(ROOT)}: {prov['digests']['stages']} stages, "
          f"{prov['digests']['transactions']} transactions, state {prov['digests']['stateDigest'][:16]}, "
          f"tx {prov['digests']['txDigest'][:16]}")


def check(baseline, reference, run_dir):
    results = []

    def ok(name, cond, detail=""):
        results.append(cond)
        print(f"[{'PASS' if cond else 'FAIL'}] {name}{': ' + detail if detail else ''}")

    base = committed_json(f"{baseline}/demo_run.json")
    prov = committed_json(f"{baseline}/PROVENANCE.json")
    fresh = json.loads((ROOT / run_dir / "demo_run.json").read_text())
    db, df = digests(base), digests(fresh)
    ok("baseline provenance matches its recording",
       all(prov["digests"][k] == db[k] for k in ("stateDigest", "txDigest", "stages", "transactions")),
       f"{baseline} recorded at {prov['recordedAtCommit'][:12]}")
    sb, sf = base["stages"], fresh["stages"]
    diff = [b["id"] for b, f in zip(sb, sf) if stage_key(b) != stage_key(f)]
    ok("every stage's state equals the baseline", len(sb) == len(sf) and not diff,
       f"{len(sf)}/{len(sb)} stages, state {df['stateDigest'][:16]} vs {db['stateDigest'][:16]}"
       + (f", first differing stage {diff[0]}" if diff else ""))
    failed = [t["hash"] for t in txs(fresh) if t["status"] != 1]
    tb, tf = txs(base), txs(fresh)
    ok("every transaction succeeded with the baseline's status", not failed and len(tb) == len(tf)
       and all(a["status"] == b["status"] for a, b in zip(tb, tf)), f"{len(tf)} transactions, {len(failed)} failed")
    ok("gasUsed and hashes equal the baseline", df["txDigest"] == db["txDigest"],
       f"tx {df['txDigest'][:16]} vs {db['txDigest'][:16]}; gas {df['totalGasUsed']:,} vs {db['totalGasUsed']:,}")
    paths = [baseline]
    if reference:
        ref = committed_json(f"{reference}/demo_run.json")
        rd = [r["id"] for r, f in zip(ref["stages"], sf) if stage_key(r) != stage_key(f)]
        ok(f"every stage's state equals {reference}", len(ref["stages"]) == len(sf) and not rd,
           f"state {digests(ref)['stateDigest'][:16]}" + (f", first differing stage {rd[0]}" if rd else ""))
        paths.append(reference)
    dirty = git("status", "--porcelain", "--", *paths).strip()
    ok("committed recordings unchanged in the working tree", not dirty, dirty.replace("\n", "; "))
    p = sum(results)
    f = len(results) - p
    print(f"Suite result: {'ok' if f == 0 else 'FAILED'}. {p} passed; {f} failed; 0 skipped")
    return f == 0


def main():
    a = sys.argv[1:]
    if not a or a[0] not in ("record", "check"):
        raise SystemExit(__doc__)

    def opt(name, default=None):
        return a[a.index(name) + 1] if name in a else default

    run_dir = opt("--run", os.environ.get("DEMO_OUT", RUN))
    if a[0] == "record":
        record(opt("--version") or sys.exit("--version required"), run_dir)
    else:
        sys.exit(0 if check(opt("--baseline") or sys.exit("--baseline required"), opt("--state-reference"), run_dir)
                 else 1)


if __name__ == "__main__":
    main()

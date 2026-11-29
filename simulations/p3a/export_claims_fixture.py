"""P3A differential fixture: one inspected P2-5B val3 world's claims-book log, encoded for Foundry.

Read-only use of the frozen research code. The V4SIM simulator is extracted with `git archive` at the P2-5B freeze
commit (2778d87) from the research worktree into a scratch directory, its Phase 2 code hash is checked against the
freeze (47ee1e645325...), and one world is run exactly as the P2-5B report stage ran it (`p5b_report` R2 settings:
frozen D3 of the group, rule X, 86,400 s holding period, the 25 cohorts, the M30 concurrent-lot attacker). Nothing in
the research worktree is written.

The world is val3 CORR rho 0.5 TTL 12, seed 0: an inspected development world (P2-5B R2; it is the M30 vs Ucirc
12.9% tail world of P2-6 Appendix A). No eval, adv, valid or holdout world is generated or read.

Output: test/fixtures/p3a/claims_val3_corr05_ttl12_s0.bin (128-byte records, see `encode`) and .meta.json
(provenance: commit, code hash, world, configuration, prefix length, sha256 of the full log and of the binary, and
the owner names in id order; ids follow str() order, the research tie-break order).

    <v4sim venv>/bin/python -I simulations/p3a/export_claims_fixture.py <v4sim worktree> [prefix_events] [out.bin]

The committed fixture is the first 19,000 events. The full log (64,865 events, with the leaver releases at the end of
the horizon) is written on demand to cache/p3a/ and replayed by the same test when P3A_FULL_FIXTURE is set.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import tarfile
import tempfile

FREEZE_COMMIT = "2778d87"
CODE_HASH = "47ee1e645325a29cf8cf651335f96fae0c6f7948c871d4a7a083867086bf8521"
WORLD = ("val3", ("CORR", 0.5, 12), 0)
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "test", "fixtures", "p3a",
                   "claims_val3_corr05_ttl12_s0.bin")

# record opcodes (word 0); words: [op, t, a, b, c, d, e, f]
SEED, DEP, EXIT, LOCK, COMPLETE, XFER, FUND, FUNDPART, NOFUND, FILL, RECYCLE, SETTLE, SETTLEPART, LAPSE, RECOVER, \
    RELEASE = range(1, 17)


def extract(worktree, dest):
    """git archive of the frozen commit (simulator and the dev3/val3 manifest and freeze it reads) into dest."""
    paths = ["simulations/v4sim", "docs/research/v4sim/phase2/p2-5b/partitions",
             "docs/research/v4sim/phase2/p2-5b/calibration", "docs/research/v4sim/phase2/p2-4s/partitions"]
    tar = os.path.join(dest, "src.tar")
    subprocess.run(["git", "-C", worktree, "archive", "-o", tar, FREEZE_COMMIT, *paths], check=True)
    with tarfile.open(tar) as t:
        t.extractall(dest, filter="data")
    return dest


def run_world(root):
    sys.path.insert(0, root)
    from simulations.v4sim.p2 import run_phase2 as RP
    if RP.code_hash() != CODE_HASH:
        raise SystemExit(f"code hash {RP.code_hash()} differs from the P2-5B freeze")
    from simulations.v4sim.p2 import calibrate as CAL
    from simulations.v4sim.p2 import engine as E
    from simulations.v4sim.p2 import p5b as P5
    from simulations.v4sim.p2.tools import p5b_report as PR
    fz = json.load(open(os.path.join(root, "docs/research/v4sim/phase2/p2-5b/calibration/selected_config.json")))
    part, cell, seed = WORLD
    d3 = fz["frozen"][CAL.group_of(cell)]["D3"]
    tp = P5.world_tape(part, cell, seed)
    kw = dict(PR.JIT, jit_budget_ppm=PR.BUDGETS["M30"], **PR.M30)
    cfg = P5.candidate_cfg(d3, cell, tp, log_claims=True, record_decisions=True, **kw)
    r = E.run_world(tp, cfg)
    assert not r["violations"], r["violations"][:3]
    return r["claims_log"]["shared"], {"d3": d3, "tape_digest": tp.digest, "u_max_ppm": cfg.u_max_ppm,
                                       "act_delay_s": cfg.act_delay_s, "tenure_s": cfg.tenure_s,
                                       "claims_funding": cfg.claims_funding, "release_after_s": cfg.release_after_s,
                                       "commit_max_s": cfg.commit_max_s}


def word0(op, t=0, a=0, e=0):
    assert op < 2**8 and t < 2**48 and a < 2**32 and e < 2**64, (op, t, a, e)
    return (op << 248) | (t << 200) | (a << 168) | (e << 104)


def pack(*vals):
    """(width in bytes, value) pairs, big-endian, concatenated (Solidity abi.encodePacked of fixed-size uints)."""
    return b"".join(v.to_bytes(w, "big") for w, v in vals)


def encode(log, n_events):
    """Encodes the seed and the first n_events book events as 128-byte records (four 32-byte words):
        w0 = op << 248 | t << 200 | a << 168 | e << 104
        w1 = b << 128 | c
        w2 = d << 128
        w3 = h   (sha256 digest of a funding map or a settlement, else 0)
    Fields per op are listed in ClaimsBookDifferential.t.sol. Commitment keys are numbered by first appearance; owners
    get ids in str() order so that a smaller id is the research tie-break winner."""
    prefix = [log[0]] + log[1:1 + n_events]
    names = set(prefix[0][1])
    for e in prefix[1:]:
        k = e[0]
        if k in ("dep", "exit"):
            names.add(e[2])
        elif k == "lock":
            names.add(e[3])
        elif k == "xfer":
            names.update((e[2], e[3]))
        elif k == "fund":
            names.update(e[4])
        elif k == "settle":
            names.update(e[3])
        elif k == "release":
            names.add(e[3])
    order = sorted(names)                    # every name is already a str in the log
    oid = {n: i + 1 for i, n in enumerate(order)}
    keys, out = {}, bytearray()

    def key(k):
        return keys.setdefault(repr(k), len(keys) + 1)

    def put(op, t=0, a=0, e=0, b=0, c=0, d=0, h=b"\0" * 32):
        assert b < 2**128 and c < 2**128 and d < 2**128
        out.extend(word0(op, t, a, e).to_bytes(32, "big"))
        out.extend(((b << 128) | c).to_bytes(32, "big"))
        out.extend((d << 128).to_bytes(32, "big"))
        out.extend(h)

    for o, a in sorted(prefix[0][1].items()):
        put(SEED, a=oid[o], b=a[0], c=a[1])
    counts = {}
    for ev in prefix[1:]:
        k, t = ev[0], ev[1]
        counts[k] = counts.get(k, 0) + 1
        if k == "dep":
            put(DEP, t, oid[ev[2]], ev[5] if len(ev) > 5 else 0, ev[4][0], ev[4][1])
        elif k == "exit":
            put(EXIT, t, oid[ev[2]], ev[3], ev[4][0], ev[4][1])
        elif k == "lock":
            put(LOCK, t, oid[ev[3]], ev[4], ev[5][0], ev[5][1], ev[2])
        elif k == "complete":
            put(COMPLETE, t, ev[2], 0, ev[3][0], ev[3][1])
        elif k == "xfer":
            put(XFER, t, oid[ev[2]], ev[4], ev[5][0], ev[5][1], oid[ev[3]])
        elif k == "fund":
            assert not ev[5], "proportional funding never uses pending capacity"
            parts = sorted((oid[o], x) for o, x in ev[4].items())
            h = hashlib.sha256(b"".join(pack((4, i), (16, x)) for i, x in parts)).digest()
            put(FUND, t, key(ev[2]), 0, ev[3], 0, len(parts), h)
        elif k == "nofund":
            put(NOFUND, t, 0, 0, ev[2])
        elif k == "fill":
            put(FILL, t, key(ev[2]), 0, ev[3])
        elif k == "recycle":
            put(RECYCLE, t, key(ev[2]), 0, ev[4])
        elif k == "lapse":
            put(LAPSE, t, key(ev[2]))
        elif k == "recover":
            put(RECOVER, t, key(ev[2]))
        elif k == "settle":
            paid = set(ev[4])
            parts = sorted((oid[o], p[0], p[1], 1 if o in paid else 0) for o, p in ev[3].items())
            h = hashlib.sha256(b"".join(pack((4, i), (16, u), (16, w), (1, f)) for i, u, w, f in parts)).digest()
            put(SETTLE, t, key(ev[2]), 0, 0, 0, len(parts), h)
        elif k == "release":
            put(RELEASE, t, key(ev[2]), 0, ev[4][0], ev[4][1], oid[ev[3]])
        elif k == "charge":
            continue                         # off-ledger gas in value units: no token moves (claims.charge)
        else:
            raise ValueError(k)
    return bytes(out), order, counts


def main():
    wt = os.path.abspath(sys.argv[1])
    n_events = int(sys.argv[2]) if len(sys.argv) > 2 else 19000
    out_bin = sys.argv[3] if len(sys.argv) > 3 else OUT
    with tempfile.TemporaryDirectory() as d:
        root = extract(wt, d)
        log, cfg = run_world(root)
    full = hashlib.sha256(json.dumps(log, default=str).encode()).hexdigest()
    n = min(n_events, len(log) - 1)
    data, order, counts = encode(log, n)
    meta = {"freeze_commit": FREEZE_COMMIT, "code_hash": CODE_HASH, "partition": WORLD[0], "cell": list(WORLD[1]),
            "seed": WORLD[2], "run": "P2-5B R2 M30 informed (p5b_report)", **cfg, "full_log_events": len(log) - 1,
            "full_log_sha256": full, "prefix_events": n, "event_counts_in_prefix": counts,
            "value_px": [10**18, 3 * 10**9], "record_bytes": 128, "records": len(data) // 128,
            "binary_sha256": hashlib.sha256(data).hexdigest(), "owners": order,
            "evidence": "inspected development world (P2-5B val3); not evaluation data"}
    os.makedirs(os.path.dirname(os.path.abspath(out_bin)), exist_ok=True)
    with open(out_bin, "wb") as f:
        f.write(data)
    with open(os.path.splitext(out_bin)[0] + ".meta.json", "w") as f:
        json.dump(meta, f, indent=1)
    print(json.dumps(meta, indent=1))


if __name__ == "__main__":
    main()

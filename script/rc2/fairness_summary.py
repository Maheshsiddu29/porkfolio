"""Summarises RC2FAIR rows (test/rc2/Rc2Fairness.t.sol) into data/rc2/RC2_FAIRNESS.json: probe capital-time CV and
max/min per design and workload, and the newcomer's volume share against its mean weight share (preregistration
rule 5c: CV <= 0.25 and newcomer ratio within [0.75, 1.25])."""
import json
import os
import statistics
import sys


def main(path):
    rows = {}
    for line in open(path):
        line = line.strip()
        if not line.startswith("RC2FAIR|"):
            continue
        parts = line.split("|")
        key = (parts[1], parts[2])
        d = rows.setdefault(key, {})
        for kv in parts[3:]:
            k, v = kv.split("=")
            d[k] = [int(x) for x in v.split(",")] if "," in v else int(v)
    out = []
    for (design, wl), d in sorted(rows.items()):
        ct = d["probeCapTime"]
        mean = statistics.fmean(ct)
        cv = statistics.pstdev(ct) / mean if mean else None
        mx, mn = max(ct), min(ct)
        share = d["newcomerVolume"] / d["volumeAfterJoin"] if d["volumeAfterJoin"] else 0.0
        wshare = d["newcomerMeanWeightPpm"] / 1e6
        ratio = share / wshare if wshare else None
        out.append({"design": design, "workload": wl, "probeCapTimeCV": cv,
                    "maxOverMin": (mx / mn) if mn else None, "served": d["served"], "refused": d["refused"],
                    "refusedIdle": d["refusedIdle"], "meanLegs": d["meanLegsMilli"] / 1000,
                    "newcomerVolumeShare": share, "newcomerWeightShare": wshare, "newcomerRatio": ratio,
                    "rule5c_cv_ok": cv is not None and cv <= 0.25,
                    "rule5c_newcomer_ok": ratio is not None and 0.75 <= ratio <= 1.25})
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    dst = os.path.join(root, "data", "rc2", "RC2_FAIRNESS.json")
    json.dump({"source": "test/rc2/Rc2Fairness.t.sol", "rows": out}, open(dst, "w"), indent=1)
    for r in out:
        print(f"{r['design']:8} {r['workload']:5} CV {r['probeCapTimeCV']:.3f} max/min "
              f"{r['maxOverMin'] if r['maxOverMin'] is None else round(r['maxOverMin'], 2)} served {r['served']} "
              f"refIdle {r['refusedIdle']} newcomer {r['newcomerVolumeShare']:.4f} vs {r['newcomerWeightShare']:.4f}"
              f" ratio {r['newcomerRatio']:.2f} cv_ok {r['rule5c_cv_ok']} nc_ok {r['rule5c_newcomer_ok']}")


if __name__ == "__main__":
    main(sys.argv[1])

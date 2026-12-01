"""Summarises RC2USEFUL rows (test/rc2/Rc2Useful.t.sol) into data/rc2/RC2_USEFUL.json and prints a table:
fill, refused-while-idle (share of demand, count), reach4 / reach8 at start, maximum admitted quote at the end, mean
legs, complete-swap gas (mean, max; call-frame gas of the swap). Verdict inputs: preregistration section 5 (USEFUL
CAPITAL: RC2-FP8 at 10,000 LPs refused-while-idle <= 1% of demand in every cell; CE-4: RC2-FP8 better than RC1-RH
in the 10,000 imbalanced Q-mixed cell and not worse by more than 1 point elsewhere)."""
import json
import os
import sys


def main(path):
    rows = {}
    for line in open(path):
        line = line.strip()
        if not line.startswith("RC2USEFUL|"):
            continue
        p = line.split("|")
        key = tuple(p[1:6])
        d = rows.setdefault(key, {})
        for kv in p[6:]:
            k, v = kv.split("=")
            d[k] = int(v)
    out = []
    for (label, n, dist, wl, design), d in sorted(rows.items(), key=lambda x: (int(x[0][1]), x[0][2], x[0][3], x[0][4])):
        dem = d["demandUSDC"]
        r = {"label": label, "lps": int(n), "dist": dist, "workload": wl, "design": design,
             "fillPct": 100 * d["filledUSDC"] / dem, "refusedIdlePct": 100 * d["refusedIdleUSDC"] / dem, **d}
        out.append(r)
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    json.dump({"source": "test/rc2/Rc2Useful.t.sol", "rows": out}, open(os.path.join(root, "data", "rc2",
                                                                                         "RC2_USEFUL.json"), "w"),
              indent=1)
    for r in out:
        print(f"{r['lps']:>5} {r['dist']:10} {r['workload']:7} {r['design']:8} fill {r['fillPct']:5.1f}% "
              f"refIdle {r['refusedIdlePct']:5.2f}% ({r['refusedIdleN']:>2}) reach4 {r['reach4StartUSDC']:>7} "
              f"reach8 {r['reach8StartUSDC']:>7} maxAdm {r['maxAdmittedEndUSDC']:>7} legs {r['meanLegsMilli'] / 1000:.2f}"
              f" gas {r['gasMean']:>9} max {r['gasMax']:>9}")


if __name__ == "__main__":
    main(sys.argv[1])

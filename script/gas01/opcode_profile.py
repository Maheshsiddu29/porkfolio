#!/usr/bin/env python3
"""GAS-01 opcode-level attribution of one shard call frame from a `forge test --debug --dump` file.

Usage: opcode_profile.py DUMP.json [--selector 0x0b1ce7a2] [--contract RuleXShard] [--json OUT.json]

Attributes every opcode executed in the selected frame (all segments of the delegatecall frame whose calldata starts
with the selector) three ways:
  1. by source function (pc -> instruction index -> source map -> innermost enclosing Solidity function),
  2. by storage variable (SLOAD/SSTORE slot -> keccak preimages recovered from the trace's own SHA3 inputs),
  3. by opcode class,
and classifies storage costs: SLOAD cold (2,100) / warm (100); SSTORE 22,100 (cold, zero -> non-zero),
20,000 (warm, zero -> non-zero), 5,000 (cold, non-zero -> non-zero), 2,900 (warm, first write non-zero), 100 (dirty or
no-op), and the refund counter's change. Child calls are reported separately (their gas is in the CALL step's cost).
"""
import argparse
import os
import bisect
import collections
import json
import re
import sys

CALLS = {0xF1, 0xF2, 0xF4, 0xFA, 0xF0, 0xF5}
OPN = {0x54: "SLOAD", 0x55: "SSTORE", 0x20: "SHA3", 0x5C: "TLOAD", 0x5D: "TSTORE", 0x51: "MLOAD", 0x52: "MSTORE",
       0x53: "MSTORE8", 0x56: "JUMP", 0x57: "JUMPI", 0x5B: "JUMPDEST", 0xA0: "LOG0", 0xA1: "LOG1", 0xA2: "LOG2",
       0xA3: "LOG3", 0xA4: "LOG4", 0xF1: "CALL", 0xFA: "STATICCALL", 0xF4: "DELEGATECALL", 0xF3: "RETURN",
       0xFD: "REVERT", 0x5E: "MCOPY", 0x37: "CALLDATACOPY", 0x35: "CALLDATALOAD"}


def opclass(op):
    if op in OPN:
        n = OPN[op]
        if n.startswith("LOG"):
            return "LOG"
        if n in ("MLOAD", "MSTORE", "MSTORE8", "MCOPY"):
            return "memory"
        if n in ("JUMP", "JUMPI", "JUMPDEST"):
            return "control flow"
        if n in ("CALLDATALOAD", "CALLDATACOPY"):
            return "calldata"
        return n
    if 0x60 <= op <= 0x7F or op == 0x5F:
        return "PUSH"
    if 0x80 <= op <= 0x8F:
        return "DUP"
    if 0x90 <= op <= 0x9F:
        return "SWAP"
    if op in (0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B):
        return "arithmetic"
    if 0x10 <= op <= 0x1D:
        return "compare/bitwise"
    if op == 0x50:
        return "POP"
    return "other"


def decode_srcmap(sm):
    if isinstance(sm, list):
        return [(e.get("offset", 0), e.get("length", 0), e.get("index", -1)) for e in sm]
    out = []
    s = l = f = 0
    j = "-"
    for item in sm.split(";"):
        parts = item.split(":")
        if len(parts) > 0 and parts[0] != "":
            s = int(parts[0])
        if len(parts) > 1 and parts[1] != "":
            l = int(parts[1])
        if len(parts) > 2 and parts[2] != "":
            f = int(parts[2])
        if len(parts) > 3 and parts[3] != "":
            j = parts[3]
        out.append((s, l, f))
    return out


def function_ranges(src):
    """(start, end, name) of every function/modifier/constructor body, by brace matching (comments and strings are
    rare enough in these files that a light scanner suffices)."""
    res = []
    for m in re.finditer(r"\b(function\s+(\w+)|constructor|modifier\s+(\w+))", src):
        name = m.group(2) or m.group(3) or "constructor"
        i = src.find("{", m.end())
        semi = src.find(";", m.end())
        if i < 0 or (0 <= semi < i):
            continue
        depth = 0
        k = i
        while k < len(src):
            c = src[k]
            if c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    break
            k += 1
        res.append((m.start(), k + 1, name))
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dump")
    ap.add_argument("--selector", default="0x0b1ce7a2")
    ap.add_argument("--contract", default="RuleXShard")
    ap.add_argument("--json")
    ap.add_argument("--layout", default=os.environ.get("GAS01_LAYOUT") or "acct:0,acct2:1,lock1Of:2,trRing:3,lotRing:4,com:5,pool:6,parts:7,reqA:8,"
                    "reqB:9,hiIdx:10,lpCap:11,liveCount:12,vacant:13,ridCounter:14,backing:15,backing[1]:16,"
                    "poolSum:17,poolSum[1]:18,openCommitments:19,capSum:20,curator:21,sleeve|flags:22,acceptMask:23,"
                    "seqCounter:24,idxOfLp:25,lpOf:26,owedOf:27,owedTotal:28,owedTotal[1]:29")
    a = ap.parse_args()
    d = json.load(open(a.dump))
    ic = d["contracts"]["identified_contracts"]
    srcs = d["contracts"]["sources"]
    arts = srcs["artifacts_by_name"].get(a.contract, [])
    art = next((x for x in arts if x.get("source_map_runtime")), None)
    smap = decode_srcmap(art["source_map_runtime"]) if art else []
    pcic = {int(k): v for k, v in (art.get("pc_ic_map_runtime") or {}).items()} if art else {}
    files = srcs["sources_by_id"][art["build_id"]] if art else {}
    file_src = {}
    file_fn = {}
    for fid, meta in files.items():
        src = meta.get("source") if isinstance(meta, dict) else None
        if src is None:
            continue
        file_src[int(fid)] = (meta.get("path", fid), src)
        fr = function_ranges(src)
        file_fn[int(fid)] = fr

    def where(pc):
        i = pcic.get(pc)
        if i is None or i >= len(smap):
            return "?"
        s, l, f = smap[i]
        if f not in file_src:
            return "(compiler)"
        path, src = file_src[f]
        best = None
        for (b, e, name) in file_fn[f]:
            if b <= s and s + l <= e and (best is None or e - b < best[1] - best[0]):
                best = (b, e, name)
        base = path.split("/")[-1]
        return f"{base}:{best[2]}" if best else f"{base}:(top)"

    layout = {}
    for kv in a.layout.split(","):
        k, v = kv.split(":")
        layout[int(v)] = k

    # Preimages from every SHA3 in the whole dump (slot naming).
    pre = {}
    for node in d["debug_arena"]:
        st = node["steps"]
        for i, s in enumerate(st):
            if s["op"] == 0x20 and i + 1 < len(st):
                off = int(s["stack"][-1], 16)
                ln = int(s["stack"][-2], 16)
                mem = s["memory"][2:]
                data = mem[2 * off: 2 * (off + ln)]
                h = st[i + 1]["stack"][-1]
                pre[int(h, 16)] = data

    def name(slot, depth=0):
        if slot in layout:
            return layout[slot]
        if slot in pre and depth < 4:
            data = pre[slot]
            if len(data) == 128:
                key = int(data[:64], 16)
                base = int(data[64:], 16)
                bn = name(base, depth + 1)
                if bn.startswith("trRing[") or bn.startswith("lotRing[") or bn.startswith("parts["):
                    return bn.split("]")[0] + "][k]"
                if bn in ("trRing", "lotRing", "parts"):
                    return f"{bn}[i]"
                if bn in ("acct", "acct2", "lock1Of", "idxOfLp", "lpOf", "com", "pool", "owedOf", "reqA", "reqB",
                          "sparts"):
                    return f"{bn}[i]"
                return f"map({bn})"
            if len(data) == 64:
                return f"hash1({name(int(data, 16), depth + 1)})"
        # small offsets from a mapping slot (structs spanning slots / arrays)
        for dlt in range(1, 4):
            if slot - dlt in pre:
                return name(slot - dlt, depth + 1) + f"+{dlt}"
        return "?slot"

    segs = []
    for n in d["debug_arena"]:
        if n["kind"] == "DELEGATECALL" and n["calldata"].startswith(a.selector) and ic.get(n["address"]) == a.contract:
            segs.append(n)
    if not segs:
        sys.exit("frame not found")

    byfn = collections.defaultdict(lambda: collections.Counter())
    byvar = collections.defaultdict(lambda: collections.Counter())
    bycls = collections.Counter()
    bycls_n = collections.Counter()
    sstore_kinds = collections.Counter()
    sload_kinds = collections.Counter()
    total = 0
    child = 0
    refund0 = None
    refund1 = None
    for n in segs:
        st = n["steps"]
        for s in st:
            op = s["op"]
            g = s["gas_cost"]
            if refund0 is None:
                refund0 = s["gas_refund_counter"]
            refund1 = s["gas_refund_counter"]
            if op in CALLS:
                child += 1
                byfn[where(s["pc"])]["calls"] += 1
                continue
            total += g
            fn = where(s["pc"])
            c = byfn[fn]
            c["gas"] += g
            c["ops"] += 1
            cls = opclass(op)
            bycls[cls] += g
            bycls_n[cls] += 1
            if op == 0x54:
                slot = int(s["stack"][-1], 16)
                v = name(slot)
                k = "cold" if g >= 2100 else "warm"
                sload_kinds[k] += 1
                c[f"SLOAD {k}"] += 1
                byvar[v][f"SLOAD {k}"] += 1
                byvar[v]["gas"] += g
            elif op == 0x55:
                slot = int(s["stack"][-1], 16)
                v = name(slot)
                k = {22100: "22100 cold 0->x", 20000: "20000 warm 0->x", 5000: "5000 cold x->y",
                     2900: "2900 warm x->y", 100: "100 dirty/no-op", 2200: "2200 cold dirty"}.get(g, str(g))
                sstore_kinds[k] += 1
                c[f"SSTORE {k}"] += 1
                byvar[v][f"SSTORE {k}"] += 1
                byvar[v]["gas"] += g
            elif op == 0x20:
                c["SHA3"] += 1
    out = {
        "frame_gas_excl_child_calls": total,
        "segments": len(segs),
        "child_calls": child,
        "refund_delta": (refund1 or 0) - (refund0 or 0),
        "by_class": {k: {"gas": bycls[k], "ops": bycls_n[k]} for k in sorted(bycls, key=lambda x: -bycls[x])},
        "sload": dict(sload_kinds),
        "sstore": dict(sstore_kinds),
        "by_function": {k: dict(v) for k, v in sorted(byfn.items(), key=lambda kv: -kv[1]["gas"])},
        "by_variable": {k: dict(v) for k, v in sorted(byvar.items(), key=lambda kv: -kv[1]["gas"])},
    }
    if a.json:
        json.dump(out, open(a.json, "w"), indent=1)
    print(f"frame {a.contract} {a.selector}: {total} gas in {len(segs)} segments (child calls {child})")
    print("refund counter delta", out["refund_delta"])
    print("\n-- by opcode class --")
    for k, v in out["by_class"].items():
        print(f"{k:18s} {v['gas']:>9,d} gas {v['ops']:>7,d} ops")
    print("\nSLOAD", dict(sload_kinds), "\nSSTORE", dict(sstore_kinds))
    print("\n-- by function --")
    for k, v in out["by_function"].items():
        extra = {x: y for x, y in v.items() if x not in ("gas", "ops")}
        print(f"{k:40s} {v.get('gas', 0):>9,d} {v.get('ops', 0):>7,d} {extra}")
    print("\n-- by storage variable --")
    for k, v in out["by_variable"].items():
        extra = {x: y for x, y in v.items() if x != "gas"}
        print(f"{k:24s} {v['gas']:>9,d} {extra}")


if __name__ == "__main__":
    main()

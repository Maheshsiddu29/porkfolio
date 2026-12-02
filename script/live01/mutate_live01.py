"""Mutation run for the LIVE-01 contracts (src/rc2/ImpactShardHook.sol, src/periphery/ClaimGateway.sol,
src/demo/PorkfolioDemoToken.sol).

Each mutant is one textual replacement that must occur exactly once in its file. For each: apply, run the local LIVE-01
tests (test/live01/Live01*.t.sol; no fork tests), restore the file from its original bytes (also on interruption).
A mutant is killed if the run fails (a test fails or compilation fails); it survives if every test passes.

Usage: python3 -I script/live01/mutate_live01.py [out.json] [name prefix]   (default data/live01/mutants_live01.json;
       a prefix runs only the mutants whose name starts with it)
Never run while anything else compiles in this checkout.
"""

import json
import os
import subprocess
import sys
import time

HOOK = "src/rc2/ImpactShardHook.sol"
GW = "src/periphery/ClaimGateway.sol"
TOK = "src/demo/PorkfolioDemoToken.sol"

MUTANTS = [
    ("B01 sell: no maxIn check", HOOK, "if (aIn > maxIn) revert Slippage(aIn, maxIn);", ""),
    ("B02 deadline never expires", HOOK, "if (block.timestamp > deadline) revert Expired(deadline);", ""),
    ("B03 edge rounds down", HOOK, "baseEdgePips + FullMath.mulDivRoundingUp(impactPips, q, impactSize)", "baseEdgePips + FullMath.mulDiv(impactPips, q, impactSize)"),
    ("B04 no size cap", HOOK, "ok = e <= maxEdgePips;", "ok = true;"),
    ("B05 edge dropped from price", HOOK, "return (PIPS + u) * (PIPS + e);", "return (PIPS + u) * PIPS;"),
    ("B06 uncertainty dropped from price", HOOK, "return (PIPS + u) * (PIPS + e);", "return PIPS * (PIPS + e);"),
    ("B07 sell price rounds down", HOOK, "aIn = FullMath.mulDivRoundingUp(atMid, _factor(u, q), PIPS * PIPS);", "aIn = FullMath.mulDiv(atMid, _factor(u, q), PIPS * PIPS);"),
    ("B08 sell data may carry extra words", HOOK, "if (hookData.length != 96 || !inputIsW) revert BadData();", "if (!inputIsW) revert BadData();"),
    ("B09 sell accepts W output", HOOK, "if (hookData.length != 96 || !inputIsW) revert BadData();", "if (hookData.length != 96) revert BadData();"),
    ("B10 recycle: no maxIn check", HOOK, "if (bIn > maxIn) revert Slippage(bIn, maxIn);", ""),
    ("B11 recycle edge ignores size", HOOK, "            qRef += q;\n", "\n"),
    ("B12 recycle: duplicate shards allowed", HOOK, "                if (shards[j] == s) revert BadLegs();\n", "\n"),
    ("B13 recycle: non-factory shards allowed", HOOK, "if (!IShardRegistryB(registry).isShard(s)) revert BadLegs();", ""),
    ("B14 any reserve failure skipped", HOOK, "if (sel == IRcShard.Paused.selector || sel == IRcShard.HookNotAccepted.selector) return 0;", "return 0;"),
    ("B15 split loses a unit", HOOK, "            ++a[best];\n", "\n"),
    ("B16 caller check removed", HOOK, "if (msg.sender != address(manager)) revert NotManager();", ""),
    ("B17 pool check removed", HOOK, "        ) revert WrongPool();", "        ) {}"),
    ("B18 recycle output not matched", HOOK, "if (aOut != out) revert BadAmount();", "if (aOut > out + (1 << 200)) revert BadAmount();"),
    ("B19 no poke after recycle", HOOK, "            router.poke(shards[i]);\n", "\n"),
    ("B20 partial quote accepted", HOOK, "if (rem != 0) revert Fragmented(q - rem, q);", ""),
    ("G01 callback from anyone", GW, "if (msg.sender != address(manager)) revert NotManager();", ""),
    ("G02 claims minted to the payer", GW, "manager.mint(to, currency.toId(), amount);", "manager.mint(owner, currency.toId(), amount);"),
    ("G03 tokens sent to the owner", GW, "manager.take(currency, to, amount);", "manager.take(currency, owner, amount);"),
    ("G04 zero recipient allowed", GW, "if (to == address(0)) revert ZeroRecipient();", ""),
    ("G05 native allowed", GW, "if (Currency.unwrap(currency) == address(0)) revert NativeNotSupported();", ""),
    ("G06 zero amount allowed", GW, "if (amount == 0) revert ZeroAmount();", ""),
    ("T01 zero recipient allowed", TOK, "if (recipient == address(0)) revert ZeroRecipient();", ""),
    ("T02 zero supply allowed", TOK, "if (supply == 0) revert ZeroSupply();", ""),
    ("T03 supply minted to the deployer", TOK, "_mint(recipient, supply);", "_mint(msg.sender, supply);"),
    ("T04 half the supply minted", TOK, "_mint(recipient, supply);", "_mint(recipient, supply / 2);"),
    ("T05 initialSupply not recorded", TOK, "initialSupply = supply;", "initialSupply = 0;"),
]

CMD = ["forge", "test", "--match-path", "test/live01/**/*.t.sol", "--no-match-path", "test/live01/fork/*"]


def main(out: str) -> None:
    originals = {f: open(f, "rb").read() for f in {HOOK, GW, TOK}}
    results = []
    try:
        only = sys.argv[2] if len(sys.argv) > 2 else ""
        for name, f, a, b in MUTANTS:
            if not name.startswith(only):
                continue
            src = originals[f].decode()
            if src.count(a) != 1:
                results.append({"mutant": name, "file": f, "status": "INVALID (pattern count %d)" % src.count(a)})
                print(name, "INVALID", flush=True)
                continue
            open(f, "w").write(src.replace(a, b))
            t = time.time()
            r = subprocess.run(CMD, capture_output=True, text=True)
            open(f, "wb").write(originals[f])
            killed = r.returncode != 0
            failing = [ln.strip() for ln in r.stdout.splitlines() if ln.strip().startswith("[FAIL")][:5]
            compile_error = "Compiler run failed" in r.stdout + r.stderr
            status = "KILLED" if killed else "SURVIVED"
            results.append({"mutant": name, "file": f, "status": status, "compileError": compile_error,
                            "failing": failing, "seconds": round(time.time() - t, 1)})
            print(name, status, failing[:1], flush=True)
    finally:
        for f, data in originals.items():
            open(f, "wb").write(data)
    killed = sum(r["status"] == "KILLED" for r in results)
    valid = sum(not r["status"].startswith("INVALID") for r in results)
    json.dump({"command": " ".join(CMD), "killed": killed, "valid": valid, "results": results}, open(out, "w"), indent=1)
    print(f"{killed}/{valid} killed")


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else "data/live01/mutants_live01.json"
    os.makedirs(os.path.dirname(out), exist_ok=True)
    main(out)

"""Records one Porkfolio RC1 demo stage: its local transactions (from Foundry's broadcast file, with receipts read back
from anvil) and a snapshot of contract state read with `cast call` at the latest block. Appends to
$DEMO_OUT/demo_run.json (default cache/demo/run; set by script/rc/demo.sh). Every value written here is read from the
local chain; nothing is computed or estimated except the labelled reconciliation sums.

Usage: python3 -I script/rc/demo_collect.py <stage> <label> [--no-tx]
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / os.environ.get("DEMO_OUT", "cache/demo/run")
RPC = os.environ.get("DEMO_RPC", "http://127.0.0.1:8547")
MODE = os.environ.get("DEMO_MODE", "local")
NUM = re.compile(r"-?\d+")


def cast(*args):
    r = subprocess.run(["cast", *args, "--rpc-url", RPC], capture_output=True, text=True, cwd=ROOT)
    if r.returncode != 0:
        raise RuntimeError(f"cast {' '.join(args)}: {r.stderr.strip()}")
    return r.stdout.strip()


def call(addr, sig, *args):
    """Returns the decoded output lines of a view call (cast prints one value per line)."""
    return cast("call", addr, sig, *[str(a) for a in args]).splitlines()


def ints(line):
    """Exact integers of one cast output line; drops cast's scientific renderings such as " [5e10]"."""
    return [int(x) for x in NUM.findall(re.sub(r"\s\[[-0-9.e+]+\]", "", line))]


def one(addr, sig, *args):
    return ints(call(addr, sig, *args)[0])[0]


def snapshot(a):
    shard, sleeve, pm = a["shard"], a["sleeve"], a["poolManager"]
    idU, idW = int(a["usdc"], 16), int(a["weth"], 16)
    lps = {"A": a["lpA"], "B": a["lpB"], "C": a["lpC"]}
    t = call(shard, "totals()(uint256[2],uint256[2],uint256[2],uint256,uint256)")
    backing, pools, owed = ints(t[0]), ints(t[1]), ints(t[2])
    st = call(sleeve, "totals()(uint256,uint256,uint256,uint256,uint256,uint256,uint256)")
    st = [ints(x)[0] for x in st]
    snap = {
        "shard": {
            "backing": {"usdc": backing[0], "weth": backing[1]},
            "pools": {"usdc": pools[0], "weth": pools[1]},
            "owed": {"usdc": owed[0], "weth": owed[1]},
            "openCommitments": ints(t[3])[0],
            "lpAccounts": ints(t[4])[0],
            "physicalClaims": {"usdc": one(pm, "balanceOf(address,uint256)(uint256)", shard, idU),
                               "weth": one(pm, "balanceOf(address,uint256)(uint256)", shard, idW)},
            "fundableNow": one(shard, "fundable()(uint256)"),
            "capacityHint": one(shard, "capacityHint()(uint256)"),
            "lendable": one(shard, "lendable()(uint256)"),
            "routerWeight": one(shard, "routerWeight()(uint256)"),
        },
        "sleeve": {
            "accountedShares": st[0], "physicalShares": st[1], "principal": st[2], "conservativeValue": st[3],
            "unattributedShares": st[4], "unattributedAssets": st[5], "holders": st[6],
            "maxLendPpm": one(sleeve, "maxLendPpm()(uint256)"),
            "disabled": call(sleeve, "disabled()(bool)")[0] == "true",
        },
        "vault": {
            "totalAssets": one(a["vault"], "totalAssets()(uint256)"),
            "totalSupply": one(a["vault"], "totalSupply()(uint256)"),
        },
        "router": {"total": one(a["router"], "total()(uint256)"), "members": one(a["router"], "members()(uint256)")},
        "hookPrices": {h: {"usdcRawPerWethWei_num": one(a[h], "priceNum()(uint256)"),
                           "den": one(a[h], "priceDen()(uint256)")} for h in ("hookA", "hookB")},
        "factoryExposure": one(a["factory"], "exposure(address)(uint256)", a["vault"]),
        "lps": {},
        "commitments": [],
    }
    for name, lp in lps.items():
        s = call(shard, "lpState(address)(uint256,uint256,uint256,uint256,uint256,bool)", lp)
        p = call(sleeve, "positionOf(address)(uint256,uint256,uint256,int256)", lp)
        snap["lps"][name] = {
            "address": lp,
            "free": {"usdc": ints(s[0])[0], "weth": ints(s[1])[0]},
            "locked": {"usdc": ints(s[2])[0], "weth": ints(s[3])[0]},
            "committedUsdc": ints(s[4])[0],
            "leaving": s[5] == "true",
            "lotFloorValue": one(shard, "lotFloor(address)(uint256)", lp),  # value units: 1e-24 USD at reference prices
            "lending": {"shares": ints(p[0])[0], "principal": ints(p[1])[0], "conservativeValue": ints(p[2])[0],
                        "realized": ints(p[3])[0]},
            "wallet": {"usdc": one(a["usdc"], "balanceOf(address)(uint256)", lp),
                       "weth": one(a["weth"], "balanceOf(address)(uint256)", lp)},
            "claims": {"usdc": one(pm, "balanceOf(address,uint256)(uint256)", lp, idU),
                       "weth": one(pm, "balanceOf(address,uint256)(uint256)", lp, idW)},
            "owed": ints(call(shard, "owedTo(address)(uint256[2])", lp)[0]),
        }
    for hook_name in ("hookA", "hookB"):
        hook = a[hook_name]
        n = one(hook, "nonce()(uint256)")
        for k in range(1, n + 1):
            c = call(shard, "commitmentOf(address,uint256)(uint8,uint256,uint256,uint256,uint256,uint256)", hook, k)
            c = [ints(x)[0] for x in c]
            parts = {name: one(shard, "partOf(address,uint256,address)(uint256)", hook, k, lp) for name, lp in lps.items()}
            snap["commitments"].append({"hook": hook_name, "k": k, "state": c[0], "q": c[1], "poolUsdc": c[2],
                                        "poolWeth": c[3], "funders": c[4], "deadline": c[5], "partsUsdc": parts})
    # Reconciliation (exact integer identities the contracts maintain; see RC1_LENDING_ACCOUNTING_SPEC.md section 8)
    free_sum = sum(v["free"]["usdc"] for v in snap["lps"].values())
    snap["reconciliation"] = {
        "freeUsdcPlusPoolsEqualsBacking": free_sum + pools[0] == backing[0],
        "physicalCoversBackingPlusOwedUsdc": snap["shard"]["physicalClaims"]["usdc"] >= backing[0] + owed[0],
        "physicalCoversBackingPlusOwedWeth": snap["shard"]["physicalClaims"]["weth"] >= backing[1] + owed[1],
        "sleeveSharesEqualHolderSum": st[0] == sum(v["lending"]["shares"] for v in snap["lps"].values()),
        "sleevePrincipalEqualsHolderSum": st[2] == sum(v["lending"]["principal"] for v in snap["lps"].values()),
        "physicalSharesCoverAccounted": st[1] >= st[0],
        "exposureEqualsPrincipal": snap["factoryExposure"] == st[2],
    }
    return snap


def build_info(a):
    """Git commit of the recording and keccak256 of each deployed runtime bytecode (read from the chain)."""
    commit = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, cwd=ROOT).stdout.strip()
    dirty = bool(subprocess.run(["git", "status", "--porcelain", "src", "script"], capture_output=True, text=True,
                                cwd=ROOT).stdout.strip())
    hashes = {}
    for k in ("factory", "router", "vault", "hookA", "hookB", "shard", "sleeve"):
        code = cast("code", a[k])
        hashes[k] = subprocess.run(["cast", "keccak", code], capture_output=True, text=True, check=True).stdout.strip()
    return {"gitCommit": commit, "srcOrScriptModified": dirty, "runtimeCodeKeccak": hashes,
            "note": "shard and sleeve are EIP-1167 clones; their runtime is the 45-byte proxy"}


def txs(stage, chain_id):
    f = ROOT / f"broadcast/DemoRC1.s.sol/{chain_id}/{stage}-latest.json"
    if not f.exists():
        return []
    out = []
    for tx in json.loads(f.read_text())["transactions"]:
        h = tx["hash"]
        r = json.loads(cast("receipt", h, "--json"))
        out.append({
            "hash": h,
            "from": tx["transaction"]["from"],
            "to": tx.get("contractAddress") or tx["transaction"].get("to"),
            "function": tx.get("function") or ("CREATE " + (tx.get("contractName") or "")),
            "contractName": tx.get("contractName") or "",
            "arguments": tx.get("arguments"),
            "status": int(r["status"], 16),
            "gasUsed": int(r["gasUsed"], 16),
            "block": int(r["blockNumber"], 16),
        })
    return out


KNOWN_ERRORS = {
    "a80f3c62": "RoutedShardHook.Fragmented(uint256,uint256): the quote cannot be fully funded",
    "48fcda1b": "LendingSleeve.Illiquid(): the vault allows no redemption now",
    "90bfb865": "PoolManager WrappedError(address,bytes4,bytes,bytes): a hook reverted inside the swap",
}


def decode(revert_hex):
    """Names every known error selector found in revert data (outer wrapper first)."""
    h = revert_hex[2:] if revert_hex.startswith("0x") else revert_hex
    return [name for sel, name in KNOWN_ERRORS.items() if sel in h]


def main():
    stage, label = sys.argv[1], sys.argv[2]
    no_tx = "--no-tx" in sys.argv
    a = json.loads((OUT / "addresses.json").read_text())
    chain_id = int(cast("chain-id"))
    blk = json.loads(cast("block", "latest", "--json"))
    path = OUT / "demo_run.json"
    run = json.loads(path.read_text()) if path.exists() else {
        "environment": {
            "mode": MODE,
            "chainId": chain_id,
            "description": ("Private local anvil chain (chain id 31337); PoolManager deployed by the demo"
                            if MODE == "local" else
                            "Private local anvil fork of Unichain mainnet (chain 130) using the canonical PoolManager; "
                            "transactions exist only in the local fork"),
            "tokens": "TEST USDC (6 decimals) and TEST WETH (18 decimals): mintable test tokens with no value",
            "lendingVault": "MockLendingVault: OpenZeppelin ERC-4626 test vault; its income is a simulated mint",
            "pricing": "Hook price is admin-set (no oracle); the 3,000 -> 3,100 move is a scripted input",
            "signers": "anvil public development keys (mnemonic 'test ... junk'); no real wallet",
            "notAudited": True,
        },
        "addresses": a,
        "build": build_info(a),
        "parameters": {
            "source": "constants of src/rc/RuleXLedger.sol and the demo deployment arguments",
            "exposureLimitPpm_u": 900_000, "activationDelaySeconds": 12, "lotTenureSeconds": 86_400,
            "queuedExitMaturitySeconds": 3600, "pendingTrancheCap": 2, "minDepositValueUsd": 1000,
            "maxLendPpm": 500_000, "routerDepth": 12, "routerMinWeightUsdcRaw": 1_000_000_000,
            "commitmentStateCodes": {"0": "none or settled", "1": "reserved", "2": "filled"},
        },
        "stages": [],
    }
    entry = {
        "id": f"{len(run['stages']):02d}-{stage}",
        "stage": stage,
        "label": label,
        "block": int(blk["number"], 16),
        "blockHash": blk["hash"],
        "timestamp": int(blk["timestamp"], 16),
        "transactions": [] if no_tx else txs(stage, chain_id),
        "state": snapshot(a),
    }
    # Refusal checks are stored top-level, tagged with the stage whose resulting state they were run against.
    tested = {"after_trades": "trades", "after_accrue": "accrue"}
    for tag, after in tested.items():
        v = OUT / f"verify_{tag}.json"
        if v.exists() and tag not in run.setdefault("verification", {}):
            ver = json.loads(v.read_text())
            for k in [k for k in ver if k.endswith("RevertData")]:
                ver[k.replace("RevertData", "Errors")] = decode(ver[k])
            ver["afterStage"] = after
            ver["method"] = ("eth_call simulation against the anvil state at this block (forge script without "
                             "--broadcast); no transaction was sent")
            run["verification"][tag] = ver
    run["stages"].append(entry)
    path.write_text(json.dumps(run, indent=1))
    rec = entry["state"]["reconciliation"]
    bad = [k for k, ok in rec.items() if not ok]
    print(f"[{stage}] block {entry['block']} txs {len(entry['transactions'])} reconciliation "
          f"{'OK' if not bad else 'FAILED ' + ','.join(bad)}")
    if bad:
        sys.exit(2)


if __name__ == "__main__":
    main()

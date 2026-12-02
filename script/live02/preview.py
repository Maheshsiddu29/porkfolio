"""Prints, for one simulated Live02Deploy stage, what the owner must see before signing each transaction: signer,
chain, target (or contract creation and the address it will create), decoded function and arguments, native value, gas
limit and the most the transaction can cost at a given max fee per gas. Read-only; nothing is sent. Calldata is decoded
locally from the compiled ABIs in out/ (no external signature service).

With LIVE02_GAS=rpc (the public run) it also asks the RPC for eth_estimateGas on each exact transaction (sender,
target or creation code, calldata, value) at the latest confirmed state, and, if LIVE02_XRPC is set, an independent
RPC for the same. The first transaction must estimate: it is what forge will send next. Later transactions of the same
stage may depend on earlier ones and are re-previewed after those confirm; their figures here are provisional.
Proposed gas limit = node estimate x LIVE02_GAS_MARGIN / 100 (what forge sets with --skip-simulation), affordability is
checked as gas limit x max fee against the sender's balance.

Usage: python3 -I script/live02/preview.py <forge dry-run json> <forge log> <chain id> <max fee per gas, wei>
       (normally through script/live02/preview.sh)
"""

import glob
import json
import os
import re
import subprocess
import sys
import urllib.request


def rpc_call(url, method, params):
    req = urllib.request.Request(url, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method,
                                 "params": params}).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        out = json.loads(r.read())
    if "error" in out:
        return None, str(out["error"].get("message", out["error"]))[:160]
    return out["result"], None


def estimate(url, t, data):
    call = {"from": t["from"], "data": data, "value": t.get("value") or "0x0"}
    if t.get("to"):
        call["to"] = t["to"]
    res, err = rpc_call(url, "eth_estimateGas", [call, "latest"])
    return (int(res, 16), None) if res else (None, err)

ARTIFACTS = [
    "out/PorkfolioDemoToken.sol/PorkfolioDemoToken.json",
    "out/RuleXShard.sol/RuleXShard.json",
    "out/LendingSleeve.sol/LendingSleeve.json",
    "out/ShardFactory.sol/ShardFactory.json",
    "out/FairRouter.sol/FairRouter.json",
    "out/PriceRiskAdapter.sol/PriceRiskAdapter.json",
    "out/ClaimGateway.sol/ClaimGateway.json",
    "out/FairShardHook.sol/FairShardHook.json",
    "out/ImpactShardHook.sol/ImpactShardHook.json",
]
# Interfaces of external contracts the stages call (PoolManager, ERC-6909 claims, Permit2, UniversalRouter).
EXTRA = [
    "initialize((address,address,uint24,int24,address),uint160)",
    "approve(address,uint256,uint256)",
    "approve(address,address,uint160,uint48)",
    "execute(bytes,bytes[],uint256)",
    "transfer(address,uint256)",
    "approve(address,uint256)",
]


def sig_of(item):
    def t(p):
        if p["type"].startswith("tuple"):
            return "(" + ",".join(t(c) for c in p["components"]) + ")" + p["type"][5:]
        return p["type"]

    return f"{item['name']}({','.join(t(p) for p in item['inputs'])})"


def selectors():
    sigs = set(EXTRA)
    for path in ARTIFACTS + glob.glob("out/PoolManager.sol/PoolManager*.json"):
        try:
            for item in json.load(open(path))["abi"]:
                if item.get("type") == "function":
                    sigs.add(sig_of(item))
        except FileNotFoundError:
            pass
    out = {}
    for s in sigs:
        sel = subprocess.run(["cast", "sig", s], capture_output=True, text=True).stdout.strip()
        out.setdefault(sel, []).append(s)
    return out


def creation(init):
    """(artifact name, decoded constructor arguments) of init code made from one of the deployment artifacts."""
    for path in ARTIFACTS:
        a = json.load(open(path))
        code = a["bytecode"]["object"].lower()
        if init.lower().startswith(code):
            ctor = next((i for i in a["abi"] if i.get("type") == "constructor"), None)
            args = "0x" + init[len(code):]
            if not ctor or not ctor["inputs"]:
                return path.split("/")[-1][:-5], []
            types = sig_of(dict(ctor, name="f"))[1:]
            dec = subprocess.run(["cast", "decode-abi", f"f(){types}", args], capture_output=True, text=True)
            names = [p["name"] for p in ctor["inputs"]]
            return path.split("/")[-1][:-5], [f"{n} = {v}" for n, v in zip(names, dec.stdout.strip().splitlines())]
    return "UNKNOWN init code (not a deployment artifact): STOP", []


def main():
    dry, log, chain, maxfee = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    txs = json.load(open(dry))["transactions"]
    plan = re.findall(r"LIVE02 TX (\S+) (create2|create|call) (0x[0-9a-fA-F]{40}) (0x[0-9a-fA-F]{40})", open(log).read())
    sels = selectors()
    total_gas = total_cost = 0
    rpc_mode = os.environ.get("LIVE02_GAS") == "rpc"
    url, xurl = os.environ.get("LIVE02_RPC"), os.environ.get("LIVE02_XRPC")
    margin = int(os.environ.get("LIVE02_GAS_MARGIN", "125"))
    prio = int(os.environ.get("LIVE02_PRIORITY_FEE_WEI", "0"))
    first_failed = False
    if rpc_mode:
        signer = txs[0]["transaction"]["from"]
        bal = int(rpc_call(url, "eth_getBalance", [signer, "latest"])[0], 16)
        nonce0 = int(rpc_call(url, "eth_getTransactionCount", [signer, "latest"])[0], 16)
        base = int(rpc_call(url, "eth_getBlockByNumber", ["latest", False])[0]["baseFeePerGas"], 16)
        print(f"signer balance {bal / 1e18:.9f} ETH, confirmed nonce {nonce0}; base fee {base} wei; max fee "
              f"{maxfee} wei ({maxfee / 1e9:g} gwei), priority fee {prio} wei; margin {margin}%")
    for i, x in enumerate(txs):
        t = x["transaction"]
        gas = int(t["gas"], 16)
        value = int(t.get("value") or "0x0", 16)
        data = t.get("input") or t.get("data") or "0x"
        label = plan[i][0] if i < len(plan) else "-"
        print(f"--- tx {i + 1} of {len(txs)}  [{label}]")
        print(f"  signer        {t['from']}")
        print(f"  network       chain id {chain}")
        if x.get("transactionType") == "CREATE":
            name, args = creation(data)
            print(f"  destination   CONTRACT CREATION of {name} at {x.get('contractAddress')}")
            for line in args:
                print(f"     ctor arg   {line}")
        else:
            print(f"  destination   {t['to']}" + (f" (CREATE2 of {x.get('contractName') or 'hook'} at {plan[i][3]})" if i < len(plan) and plan[i][1] == "create2" else ""))
            sel = data[:10]
            cands = sels.get(sel, [])
            if plan and i < len(plan) and plan[i][1] == "create2":
                name, args = creation("0x" + data[66:])
                print(f"  function      CREATE2 deployer: salt 0x{data[2:66]}, init code of {name}")
                for line in args:
                    print(f"     ctor arg   {line}")
            elif cands:
                dec = subprocess.run(["cast", "decode-calldata", cands[0], data], capture_output=True, text=True).stdout.strip()
                print(f"  function      {cands[0]}")
                for line in dec.splitlines():
                    print(f"     arg        {line}")
            else:
                print(f"  function      selector {sel} (not in the local ABIs; data {(len(data) - 2) // 2} bytes)")
        print(f"  value         {value} wei")
        if not rpc_mode:
            print(f"  forge estimate {gas:,}  (local EVM; a broadcast without LIVE02_GAS=rpc sets x 1.3)")
            print(f"  max cost      {gas * maxfee / 1e18:.6f} ETH at max fee {maxfee / 1e9:g} gwei")
            total_gas += gas
            total_cost += gas * maxfee
            continue
        print(f"  nonce         {nonce0 + i}" + ("" if i == 0 else "  (after the transactions above confirm)"))
        print(f"  forge estimate {gas:,}  (local EVM, Cancun rules: informational only)")
        est, err = estimate(url, t, data)
        xest, xerr = estimate(xurl, t, data) if xurl else (None, "not configured")
        if est is None:
            print(f"  RPC estimate  FAILED: {err}")
            if i == 0:
                first_failed = True
            else:
                print("                (expected if it depends on an earlier transaction of this stage; re-preview then)")
            continue
        limit = est * margin // 100
        print(f"  RPC estimate  {est:,}" + ("  PROVISIONAL" if i else ""))
        print(f"  cross-check   {f'{xest:,}' if xest else 'n/a (' + str(xerr) + ')'}" +
              ("" if not xest else ("  (equal)" if xest == est else f"  (differs by {xest - est:+,})")))
        print(f"  gas limit     {limit:,}  (RPC estimate x {margin}%)")
        print(f"  expected cost {est * min(maxfee, base + prio) / 1e18:.9f} ETH  (estimate x (base fee + priority))")
        print(f"  max cost      {limit * maxfee / 1e18:.9f} ETH  (gas limit x max fee {maxfee / 1e9:g} gwei)")
        total_gas += limit
        total_cost += limit * maxfee
        print(f"  balance after {(bal - total_cost) / 1e18:.9f} ETH  (worst case, cumulative)")
        if total_cost > bal:
            print("  UNAFFORDABLE at this max fee: stop")
            first_failed = True
    print(f"=== {len(txs)} transaction(s); gas limits {total_gas:,}; at most {total_cost / 1e18:.9f} ETH at {maxfee / 1e9:g} gwei")
    if first_failed:
        print("=== STOP: the next transaction cannot be estimated or afforded; nothing may be sent")
        sys.exit(2)


if __name__ == "__main__":
    main()

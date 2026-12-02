"""Receipt-backed deployment ledger and manifest for the LIVE-02 demo deployment.

The ledger is the only record later stages trust. It is written here, and only from data read back from the chain:
every entry is a transaction fetched by hash (eth_getTransactionByHash) with its receipt
(eth_getTransactionReceipt). forge's broadcast files supply only the hashes to look up; their own receipt copies
are not used. Nothing is recorded for a transaction without a receipt.

Commands (the RPC URL comes from the environment variable LIVE02_RPC and is never written to any file):

  init      --ledger L --network N --chain-id C --config-hash H --deployer A --lp1 A --lp2 A --lp3 A --trader A
            [--environment local-fork|public-testnet]
            Starts a ledger: the accounts, their current nonces and the current block (event start block).
  check     --ledger L --role R
            Exit 1 unless R has no pending transaction and its on-chain nonce equals the ledger's.
  sync      --ledger L --stage S --role R --broadcast B [--log F]
            Records the stage's mined transactions. With --log (the forge output of a Live02Deploy deployer stage),
            pairs them in order with the stage's `LIVE02 TX` announcements and checks each: sender, target, created
            address (receipt contractAddress for CREATE; code at the address for CREATE2 and the shard), status.
  add       --ledger L --stage S --role R --hash H [--label X] [--calldata-log F --index I] [--complete]
            Records one transaction sent outside forge (MetaMask hex data). With --calldata-log, checks that the
            transaction's target and data equal the I-th transaction printed by the calldata mode. --complete (on the
            stage's last transaction) marks the stage complete if every transaction recorded for it succeeded.
  guard     --ledger L --stage S --sig SIG
            Exit 1 if stage S is complete and SIG is not idempotent (LIVE02_RERUN_COMPLETE=true overrides); otherwise
            prints true if S already holds a successful shard `redeem`, else false (stage.sh and calldata.sh pass it
            to `lpRedeemR` as LIVE02_REDEEM_RECORDED). Needs no RPC.
  manifest  --ledger L --core C --out O [--finalize-log F]
            Re-fetches every receipt and every contract's code, then writes the schema-3 manifest: the core written by
            `Live02Deploy.finalize` (schema 2 fields) plus the deployment and demonstration transactions. With
            --finalize-log, also `universalRouter` and `permit2` (addresses announced by finalize from the configured
            network, code re-read, code hashes checked against EXTERNAL_PINS, router's poolManager() checked).
  validate  --manifest M --schema S
  summary   --ledger L
            Receipt gas and fees per stage and per role (from the recorded receipts; no RPC needed).

A role's ledger nonce only advances over a contiguous run of recorded transactions, so a transaction sent but not
recorded keeps the deployer stages (which compare the nonce) refusing until it is added.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import urllib.request

ROLES = ("deployer", "lp1", "lp2", "lp3", "trader")
CREATE2_DEPLOYER = "0x4e59b44847b379578588920ca78fbf26c0b4956c"
ZERO = "0x0000000000000000000000000000000000000000"
CONTRACT_LABELS = {
    "pUSD",
    "pETH",
    "shardImplementation",
    "sleeveImplementation",
    "shardFactory",
    "fairRouter",
    "priceRiskAdapter",
    "claimGateway",
    "hookA_FairShardHook",
    "hookB_ImpactShardHook",
    "shard",
}


# ---------------------------------------------------------------- RPC
def rpc(method, params):
    url = os.environ.get("LIVE02_RPC")
    if not url:
        sys.exit("LIVE02_RPC is not set")
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        out = json.loads(r.read())
    if "error" in out:
        raise RuntimeError(f"{method}: {out['error']}")
    return out["result"]


def h2i(x):
    return int(x, 16) if isinstance(x, str) else int(x)


def low(a):
    return (a or ZERO).lower()


def keccak(hexdata):
    return subprocess.run(["cast", "keccak", hexdata], capture_output=True, text=True, check=True).stdout.strip()


def code_of(addr):
    return rpc("eth_getCode", [addr, "latest"])


def fetch(h):
    """The transaction and its receipt, from the RPC. None if not mined."""
    tx = rpc("eth_getTransactionByHash", [h])
    rc = rpc("eth_getTransactionReceipt", [h])
    if tx is None or rc is None:
        return None
    return {
        "hash": h.lower(),
        "from": low(tx["from"]),
        "to": low(tx.get("to")) if tx.get("to") else None,
        "nonce": h2i(tx["nonce"]),
        "selector": (tx.get("input") or "0x")[:10] if tx.get("to") else "create",
        "inputHash": keccak(tx.get("input") or "0x"),
        "blockNumber": h2i(rc["blockNumber"]),
        "blockHash": rc["blockHash"].lower(),
        "status": h2i(rc["status"]),
        "gasUsed": h2i(rc["gasUsed"]),
        "effectiveGasPrice": h2i(rc["effectiveGasPrice"]),
        "contractAddress": low(rc.get("contractAddress")) if rc.get("contractAddress") else None,
        "logs": len(rc.get("logs") or []),
        "type": h2i(tx.get("type") or "0x0"),
        # EIP-7702: an authorization signed by the sender itself consumes one more of the sender's nonces (the
        # transaction takes n, the authorization n + 1). The authority is recovered from the signature, never assumed.
        "selfAuthNonces": [
            h2i(au["nonce"]) for au in (tx.get("authorizationList") or []) if authority(au) == low(tx["from"])
        ],
    }


def authority(au):
    """Signer of an EIP-7702 authorization tuple (cast recover-authority), lowercased."""
    out = subprocess.run(["cast", "recover-authority", json.dumps({k: au[k] for k in ("chainId", "address", "nonce",
                          "yParity", "r", "s")})], capture_output=True, text=True, check=True).stdout.strip()
    return low(out)


# ---------------------------------------------------------------- ledger file
def load(path):
    return json.load(open(path))


def save(path, led):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(led, f, indent=1, sort_keys=True)
        f.write("\n")
    os.replace(tmp, path)


def recorded(led, h):
    return any(t["hash"] == h.lower() for t in led["transactions"])


def advance_nonce(led, role):
    """Moves the role's nonce over every contiguous recorded nonce; returns the on-chain nonce."""
    addr = led["accounts"][role]
    mine = {t["nonce"] for t in led["transactions"] if t["from"] == addr}
    # Nonces consumed by the sender's own EIP-7702 authorizations. If one was in fact invalid on chain, the on-chain
    # nonce stays behind the ledger's and `check` refuses, so counting it here cannot hide a transaction.
    mine |= {n for t in led["transactions"] if t["from"] == addr for n in t.get("selfAuthNonces", [])}
    n = led["nonces"][role]
    while n in mine:
        n += 1
    led["nonces"][role] = n
    return h2i(rpc("eth_getTransactionCount", [addr, "latest"]))


# ---------------------------------------------------------------- stage log parsing
TX_RE = re.compile(r"LIVE02 TX (\S+) (create2|create|call) (0x[0-9a-fA-F]{40}) (0x[0-9a-fA-F]{40})")
NOTE_RE = re.compile(r"LIVE02 NOTE (found|superseded) (\S+) (0x[0-9a-fA-F]{40})")
SALT_RE = re.compile(r"LIVE02 SALT (\S+) (0x[0-9a-fA-F]{64})")


def parse_log(path):
    text = open(path).read()
    return (
        [dict(label=m[0], kind=m[1], to=m[2].lower(), creates=m[3].lower()) for m in TX_RE.findall(text)],
        [dict(what=m[0], label=m[1], address=m[2].lower()) for m in NOTE_RE.findall(text)],
        {m[0]: m[1].lower() for m in SALT_RE.findall(text)},
        "ONCHAIN EXECUTION COMPLETE & SUCCESSFUL" in text,
    )


# ---------------------------------------------------------------- commands
def cmd_init(a):
    if os.path.exists(a.ledger):
        sys.exit(f"{a.ledger} exists; a ledger is never overwritten")
    if h2i(rpc("eth_chainId", [])) != a.chain_id:
        sys.exit("RPC chain id differs")
    accounts = {r: getattr(a, r).lower() for r in ROLES}
    led = {
        "schema": "live02-ledger/1",
        "environment": a.environment,
        "network": a.network,
        "chainId": a.chain_id,
        "configHash": a.config_hash.lower(),
        "startBlock": h2i(rpc("eth_blockNumber", [])),
        "accounts": accounts,
        "nonces": {r: h2i(rpc("eth_getTransactionCount", [accounts[r], "latest"])) for r in ROLES},
        "contracts": {},
        "superseded": [],
        "stages": {},
        "transactions": [],
    }
    save(a.ledger, led)
    print(json.dumps({k: led[k] for k in ("startBlock", "nonces")}))


def cmd_check(a):
    led = load(a.ledger)
    addr = led["accounts"][a.role]
    latest = h2i(rpc("eth_getTransactionCount", [addr, "latest"]))
    pending = h2i(rpc("eth_getTransactionCount", [addr, "pending"]))
    want = led["nonces"][a.role]
    if pending != latest:
        sys.exit(f"{a.role}: {pending - latest} pending transaction(s); wait for them, then sync")
    if latest != want:
        sys.exit(f"{a.role}: on-chain nonce {latest}, ledger {want}: unrecorded transactions; sync or add them first")
    print(f"{a.role}: nonce {latest} matches the ledger; nothing pending")


def record(led, stage, role, label, t, source):
    t = dict(t, stage=stage, role=role, label=label, source=source)
    led["transactions"].append(t)
    return t


def cmd_sync(a):
    led = load(a.ledger)
    addr = led["accounts"][a.role]
    b = load(a.broadcast)
    sent = [x for x in b.get("transactions", []) if x.get("hash")]
    plan, notes, salts, forge_ok = parse_log(a.log) if a.log else (None, [], {}, None)
    problems = []
    mined = []
    for i, x in enumerate(sent):
        if recorded(led, x["hash"]):
            continue
        t = fetch(x["hash"])
        if t is None:
            problems.append(f"tx {i} {x['hash']} has no receipt (not mined)")
            continue
        if t["from"] != addr:
            problems.append(f"tx {i} sent by {t['from']}, not {a.role}")
            continue
        label = (plan[i]["label"] if plan and i < len(plan) else None) or x.get("function") or "create"
        if plan is not None:
            if i >= len(plan):
                problems.append(f"tx {i} was not announced by the stage")
            else:
                p = plan[i]
                if p["kind"] == "create" and t["contractAddress"] != p["creates"]:
                    problems.append(f"{label}: created {t['contractAddress']}, announced {p['creates']}")
                if p["kind"] in ("call", "create2") and t["to"] != p["to"]:
                    problems.append(f"{label}: sent to {t['to']}, announced {p['to']}")
                if p["kind"] in ("create2",) or (p["kind"] == "call" and p["creates"] != ZERO):
                    if t["status"] == 1 and code_of(p["creates"]) in ("0x", "0x0"):
                        problems.append(f"{label}: no code at {p['creates']}")
        t = record(led, a.stage, a.role, label, t, "forge-broadcast")
        mined.append(t)
        if t["status"] != 1:
            problems.append(f"{label}: reverted on chain (status 0) in block {t['blockNumber']}")
        elif plan is not None and label in CONTRACT_LABELS:
            where = t["contractAddress"] if plan[i]["kind"] == "create" else plan[i]["creates"]
            entry = {"address": where, "deployTx": t["hash"], "block": t["blockNumber"]}
            if label in salts:
                entry["salt"] = salts[label]
            led["contracts"][label] = entry
    for n in notes:
        if n["what"] == "superseded" and n["label"] in led["contracts"]:
            led["superseded"].append(dict(led["contracts"].pop(n["label"]), label=n["label"], stage=a.stage))
        if n["what"] == "found" and n["label"] not in led["contracts"]:
            if code_of(n["address"]) in ("0x", "0x0"):
                problems.append(f"found {n['label']} at {n['address']} but it has no code")
            else:
                entry = {"address": n["address"], "deployTx": None, "found": True}
                if n["label"] in salts:
                    entry["salt"] = salts[n["label"]]
                led["contracts"][n["label"]] = entry
    chain_nonce = advance_nonce(led, a.role)
    if chain_nonce != led["nonces"][a.role]:
        problems.append(f"{a.role}: on-chain nonce {chain_nonce}, recorded through {led['nonces'][a.role]}")
    expected = len(plan) if plan is not None else len(b.get("transactions", []))
    ok = not problems and forge_ok is not False
    complete = ok and all(recorded(led, x["hash"]) for x in sent) and len(sent) == expected and all(
        next(t for t in led["transactions"] if t["hash"] == x["hash"].lower())["status"] == 1 for x in sent
    )
    st = led["stages"].setdefault(a.stage, {"attempts": 0})
    st["attempts"] += 1
    st["status"] = "complete" if complete else "partial"
    st["transactions"] = sorted({t["hash"] for t in led["transactions"] if t["stage"] == a.stage})
    save(a.ledger, led)
    for t in mined:
        print(f"  {t['label']:<28} nonce {t['nonce']:<6} block {t['blockNumber']:<10} gas {t['gasUsed']:>9,} status {t['status']} {t['hash']}")
    print(f"stage {a.stage}: {st['status']} ({len(mined)} new, {expected} announced/planned, attempt {st['attempts']})")
    if problems:
        print("PROBLEMS:\n  " + "\n  ".join(problems))
        sys.exit(1)


# Signatures whose re-run after completion sends nothing that changes the outcome: the deployer stages skip what
# exists, `joinIfNeeded` acts only on a non-member or dormant shard, `recoverDue` does nothing for a settled quote,
# `traderApprove` sets absolute values and `lpDepositR` refuses an LP that has deposited. Every other signature moves
# tokens again when repeated: trades, exits, and `fund`, which tops the recipient up to a target and therefore sends
# again once the recipient has spent (an LP that deposited). A partial stage of any kind may still be resumed.
IDEMPOTENT = ("stage", "joinIfNeeded(", "recoverDue(", "traderApprove(", "lpDepositR(")
REDEEM_SELECTOR = "0xdb006a75"  # RuleXShard.redeem(uint256)


def cmd_guard(a):
    """Refuses to re-run a completed stage unless its signature is idempotent, then prints whether the stage already
    holds a successful `redeem` (the shard's exit is not idempotent: each call exits a further fraction)."""
    led = load(a.ledger)
    st = led["stages"].get(a.stage, {})
    if st.get("status") == "complete" and not a.sig.startswith(IDEMPOTENT):
        if os.environ.get("LIVE02_RERUN_COMPLETE") != "true":
            sys.exit(f"stage {a.stage} is complete in the ledger and {a.sig} is not idempotent: refusing to send it "
                     "again (use a new stage label for a new operation)")
    shard = low((led["contracts"].get("shard") or {}).get("address"))
    done = any(
        t["stage"] == a.stage and t["status"] == 1 and t["selector"] == REDEEM_SELECTOR and t["to"] == shard
        for t in led["transactions"]
    )
    print("true" if done else "false")


def cmd_add(a):
    led = load(a.ledger)
    if recorded(led, a.hash):
        sys.exit("already recorded")
    t = fetch(a.hash)
    if t is None:
        sys.exit("no receipt: not mined yet")
    if t["from"] != led["accounts"][a.role]:
        sys.exit(f"sent by {t['from']}, not {a.role}")
    if a.calldata_log:
        txt = open(a.calldata_log).read()
        blocks = re.findall(r"TX from (0x[0-9a-fA-F]{40})\s+to (0x[0-9a-fA-F]{40})\s+value 0, hex data:\s+(0x[0-9a-fA-F]*)", txt)
        if a.index >= len(blocks):
            sys.exit("no such printed transaction")
        frm, to, data = blocks[a.index]
        if low(frm) != t["from"] or low(to) != t["to"] or keccak(data) != t["inputHash"]:
            sys.exit("the mined transaction differs from the printed one (sender, target or data)")
    t = record(led, a.stage, a.role, a.label or t["selector"], t, "wallet-hex-data" if a.calldata_log else "manual")
    advance_nonce(led, a.role)
    st = led["stages"].setdefault(a.stage, {"attempts": 0, "status": "partial"})
    mine = [x for x in led["transactions"] if x["stage"] == a.stage]
    st["transactions"] = sorted({x["hash"] for x in mine})
    if a.complete:
        st["status"] = "complete" if all(x["status"] == 1 for x in mine) else "partial"
    save(a.ledger, led)
    print(f"recorded {t['label']} {t['hash']} block {t['blockNumber']} status {t['status']} gas {t['gasUsed']:,}")
    if t["status"] != 1:
        sys.exit(1)


DEPLOY_STAGES = ("tokens", "core", "periphery", "hooks", "register", "pools", "shard")
# Runtime code hashes of the external contracts a trading client needs, pinned per chain from the read-only recheck
# (docs/live02/RECHECK.md §2). `manifest` refuses to write if the chain's code differs.
EXTERNAL_PINS = {
    11155111: {
        "universalRouter": ("0x7e4f6c5e954da5c61b3423d81e2277431ac043f3",
                            "0x6959fe4bd59d006ce09ec87807835c28bb7dcc3f89854390c398e4e381638c7c"),
        "permit2": ("0x000000000022d473030f116ddee9f6b43ac78ba3",
                    "0x96d9f5c3f0fb0423426b7f970186235b7347027f4e5c19c40c412b7d97fc3751"),
    },
}
EXTERNAL_RE = re.compile(r"LIVE02 EXTERNAL (universalRouter|permit2) (0x[0-9a-fA-F]{40})")


def external_refs(finalize_log, chain_id, pool_manager):
    """UniversalRouter and Permit2 as announced by `finalize` (from the hash-covered network configuration), with
    code re-read now. Returns (refs, problems)."""
    found = {k: low(v) for k, v in EXTERNAL_RE.findall(open(finalize_log).read())}
    pins = EXTERNAL_PINS.get(chain_id, {})
    refs, problems = {}, []
    for key in ("universalRouter", "permit2"):
        addr = found.get(key)
        if not addr:
            problems.append(f"{key}: not announced by finalize")
            continue
        code = code_of(addr)
        if code in ("0x", "0x0"):
            problems.append(f"{key}: no code at {addr}")
            continue
        h = keccak(code)
        if key in pins and (addr != pins[key][0] or h != pins[key][1]):
            problems.append(f"{key}: {addr} code hash {h} differs from the pinned {pins[key][0]} {pins[key][1]}")
        refs[key] = {"address": addr, "codeSize": (len(code) - 2) // 2, "codeHash": h}
    if "universalRouter" in refs:
        out = rpc("eth_call", [{"to": refs["universalRouter"]["address"], "data": "0xdc4c90d3"}, "latest"])
        if low("0x" + out[-40:]) != low(pool_manager):
            problems.append("universalRouter.poolManager() is not the manifest's PoolManager")
        refs["universalRouter"]["version"] = "2.1.2"
        refs["universalRouter"]["poolManager"] = low(pool_manager)
    return refs, problems


def cmd_manifest(a):
    led = load(a.ledger)
    core = load(a.core)
    if core.get("schemaVersion") != 2 or core.get("verified") is not True:
        sys.exit("core manifest missing or unverified")
    if core["chainId"] != led["chainId"] or core["network"] != led["network"]:
        sys.exit("core and ledger describe different networks")
    head = h2i(rpc("eth_blockNumber", []))
    problems = []
    rows = []
    for t in led["transactions"]:
        again = fetch(t["hash"])
        if again is None or again["blockHash"] != t["blockHash"] or again["status"] != t["status"]:
            problems.append(f"receipt of {t['hash']} changed or vanished (reorg?)")
            continue
        rows.append({k: t[k] for k in ("stage", "label", "role", "from", "to", "nonce", "hash", "blockNumber", "blockHash",
                                       "status", "gasUsed", "effectiveGasPrice", "contractAddress", "selector", "source")})
    # Every contract in the core: code hash on chain now equals the core's, and its deployment receipt is recorded.
    names = {
        "shardImplementation": "shardImplementation",
        "sleeveImplementation": "sleeveImplementation",
        "shardFactory": "shardFactory",
        "fairRouter": "fairRouter",
        "priceRiskAdapter": "priceRiskAdapter",
        "hookA_FairShardHook": "hookA_FairShardHook",
        "hookB_ImpactShardHook": "hookB_ImpactShardHook",
        "claimGateway": "claimGateway",
        "shard": "shard",
    }
    deploy_tx = {}
    for key, label in names.items():
        c = core["contracts"][key]
        led_c = led["contracts"].get(label)
        if not led_c or low(led_c["address"]) != low(c["address"]):
            problems.append(f"{key}: ledger and core disagree")
            continue
        if keccak(code_of(c["address"])) != c["codeHash"].lower():
            problems.append(f"{key}: on-chain code hash differs from the verified core")
        deploy_tx[key] = {"deployTx": led_c.get("deployTx"), "block": led_c.get("block"), "found": bool(led_c.get("found"))}
    for key, label in (("fundedAsset", "pUSD"), ("counterAsset", "pETH")):
        c = core["tokens"][key]
        led_c = led["contracts"].get(label)
        if not led_c or low(led_c["address"]) != low(c["address"]):
            problems.append(f"{label}: ledger and core disagree")
            continue
        deploy_tx[label] = {"deployTx": led_c.get("deployTx"), "block": led_c.get("block"), "found": False}
    ext = {}
    if a.finalize_log:
        ext, more = external_refs(a.finalize_log, led["chainId"], core["poolManager"]["address"])
        problems += more
    if problems:
        sys.exit("refusing to write the manifest:\n  " + "\n  ".join(problems))
    m = dict(core)
    m["schemaVersion"] = 3
    m.update(ext)
    m["receiptBacked"] = {
        "ledgerSchema": led["schema"],
        "configHash": led["configHash"],
        "accounts": led["accounts"],
        "receiptsCheckedAtBlock": head,
        "contractDeployments": deploy_tx,
        "superseded": led["superseded"],
        "stages": {k: v["status"] for k, v in led["stages"].items()},
        "deploymentTransactions": [r for r in rows if r["stage"] in DEPLOY_STAGES],
        "demonstrationTransactions": [r for r in rows if r["stage"] not in DEPLOY_STAGES],
        "totals": {
            "transactions": len(rows),
            "succeeded": sum(r["status"] == 1 for r in rows),
            "gasUsed": sum(r["gasUsed"] for r in rows),
            "feesWei": sum(r["gasUsed"] * r["effectiveGasPrice"] for r in rows),
        },
    }
    with open(a.out, "w") as f:
        json.dump(m, f, indent=1)
        f.write("\n")
    print(f"manifest {a.out}: {len(rows)} receipts re-checked at block {head}; {len(deploy_tx)} contracts")


def cmd_validate(a):
    import jsonschema

    jsonschema.validate(load(a.manifest), load(a.schema))
    print("valid against", a.schema)


def cmd_summary(a):
    led = load(a.ledger)
    by_stage, by_role = {}, {}
    for t in led["transactions"]:
        for d, k in ((by_stage, t["stage"]), (by_role, t["role"])):
            x = d.setdefault(k, [0, 0, 0, 0])
            x[0] += 1
            x[1] += t["status"] == 1
            x[2] += t["gasUsed"]
            x[3] += t["gasUsed"] * t["effectiveGasPrice"]
    for title, d in (("stage", by_stage), ("role", by_role)):
        print(f"| {title} | transactions | succeeded | receipt gas | fees paid (ETH) |")
        print("| --- | ---: | ---: | ---: | ---: |")
        for k, (n, ok, g, f) in d.items():
            print(f"| {k} | {n} | {ok} | {g:,} | {f / 1e18:.9f} |")
        n, ok, g, f = (sum(v[i] for v in d.values()) for i in range(4))
        print(f"| **total** | {n} | {ok} | {g:,} | {f / 1e18:.9f} |\n")


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("init")
    s.add_argument("--ledger", required=True)
    s.add_argument("--network", required=True)
    s.add_argument("--chain-id", type=int, required=True)
    s.add_argument("--config-hash", required=True)
    s.add_argument("--environment", default="public-testnet", choices=("local-fork", "public-testnet"))
    for r in ROLES:
        s.add_argument(f"--{r}", required=True)
    s = sub.add_parser("check")
    s.add_argument("--ledger", required=True)
    s.add_argument("--role", required=True, choices=ROLES)
    s = sub.add_parser("sync")
    s.add_argument("--ledger", required=True)
    s.add_argument("--stage", required=True)
    s.add_argument("--role", required=True, choices=ROLES)
    s.add_argument("--broadcast", required=True)
    s.add_argument("--log")
    s = sub.add_parser("guard")
    s.add_argument("--ledger", required=True)
    s.add_argument("--stage", required=True)
    s.add_argument("--sig", required=True)
    s = sub.add_parser("add")
    s.add_argument("--ledger", required=True)
    s.add_argument("--stage", required=True)
    s.add_argument("--role", required=True, choices=ROLES)
    s.add_argument("--hash", required=True)
    s.add_argument("--label")
    s.add_argument("--calldata-log")
    s.add_argument("--index", type=int, default=0)
    s.add_argument("--complete", action="store_true")
    s = sub.add_parser("manifest")
    s.add_argument("--ledger", required=True)
    s.add_argument("--core", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--finalize-log", help="forge output of Live02Deploy.finalize (LIVE02 EXTERNAL lines)")
    s = sub.add_parser("summary")
    s.add_argument("--ledger", required=True)
    s = sub.add_parser("validate")
    s.add_argument("--manifest", required=True)
    s.add_argument("--schema", required=True)
    a = p.parse_args()
    globals()["cmd_" + a.cmd](a)


if __name__ == "__main__":
    main()

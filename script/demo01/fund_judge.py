"""Owner-controlled distribution of Porkfolio test tokens (pUSD, pETH) to Hookathon judges on Ethereum Sepolia.

One ordinary ERC-20 `transfer` from the deployer per run, never more. Each transfer goes through five commands, and the
owner approves each one individually by quoting the SHA-256 of its reviewed scope:

  preview   --judge ADDR --asset pUSD|pETH [--label TEXT]   read-only; validates and writes the scope to review
  sign      --approve SHA256      owner only: signs that exact scope with the encrypted Foundry keystore
  broadcast --approve SHA256      re-checks chain, nonce, balances and simulation, then submits the signed bytes
  verify                          waits for the receipt on two RPCs and checks it; appends it to the ledger
  status                          ledger totals and the pending transfer, if any
  abandon   --approve SHA256 --reason TEXT    discards a previewed or signed transfer that was never broadcast

Safety properties:
- Chain ID 11155111 on two independent RPCs, which must agree on the pinned block hash.
- The token contracts' runtime code hash and decimals must match the ROUTER-02 release manifest.
- The recipient must be a well-formed address (EIP-55 checksum when mixed-case), not zero, not a precompile, not a
  Porkfolio contract or operator account, and must have no code (contracts and EIP-7702 delegated accounts are refused:
  the dashboard signs only from direct accounts).
- The amount is the shortfall to the fixed per-judge allocation, never more; a second funding of the same judge and
  asset is refused unless --allow-repeat with a --reason; at most MAX_JUDGES distinct judges.
- The signed transaction is decoded and compared field by field with the approved scope before it is stored.
- Before submission the deployer's nonce, balances, the recipient's balance and code, the simulation and the gas
  estimate are re-read; any change refuses the broadcast (preview again).
- The receipt must be successful on both RPCs with the same block hash, carry exactly one Transfer(deployer, judge,
  amount) log from the token, and have at least two confirmations.

There is no server, no API and no unattended path: every transfer needs the owner's approval hash and keystore
password. Private keys never pass through this script; Foundry's `cast mktx` reads the keystore and prompts for the
password itself. State lives in cache/demo01/judge-funding/ (git-ignored): judge addresses are not committed.

Fork rehearsal only: DEMO01_FORK_TEST=1 is accepted only when every RPC is a loopback anvil node. It replaces the
deployer with anvil's public development account (mnemonic index DEMO01_FORK_INDEX, default 0) and signs with that
public test mnemonic instead of the keystore.

Usage, from the repository root: python3 -I script/demo01/fund_judge.py <command> ...
Environment: DEMO01_RPC (default PublicNode), DEMO01_XRPC (default Tenderly gateway), DEMO01_MAX_FEE_WEI (default
2 gwei, at most 50 gwei), DEMO01_PRIORITY_FEE_WEI (default 0.01 gwei). Use credential-free RPC URLs.
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "data/router01/release/router02-sepolia.manifest.v2.json"
LIVE02 = ROOT / "data/live02/public/execution/manifest.json"
STATE = Path(os.environ.get("DEMO01_STATE_DIR", ROOT / "cache/demo01/judge-funding"))
CHAIN_ID = 11155111
KEYSTORE_ACCOUNT = "porkfolio-deployer"
DEAD_RPC = "http://127.0.0.1:1"  # cast mktx needs an RPC argument; nothing is fetched because every field is given.
ANVIL_MNEMONIC = "test test test test test test test test test test test junk"  # anvil's public development mnemonic

# Owner-approved per-judge allocation (3,000 pUSD and 1 pETH), raw units. Sizing: docs/demo01/TOKEN_ALLOCATION.md.
ALLOCATION = {"pUSD": 3_000 * 10**6, "pETH": 1 * 10**18}
MAX_JUDGES = 40
GAS_MARGIN_PCT = 125
MAX_FEE_CAP_WEI = 50 * 10**9
CONFIRMATIONS = 2
TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
SCHEMA = "demo01-judge-funding/1"


def die(message):
    raise SystemExit(f"REFUSED: {message}")


# ---------------------------------------------------------------- RPC
def rpc(url, method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json",
                                                          "User-Agent": "porkfolio-demo01"})
    last = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                out = json.loads(r.read())
            if "error" in out:
                raise RuntimeError(f"{method}: {str(out['error'].get('message'))[:200]}")
            return out["result"]
        except (OSError, ValueError) as err:
            last = err
            time.sleep(1 + attempt)
    raise RuntimeError(f"{method}: RPC unavailable ({type(last).__name__})")


def hx(value):
    return int(value, 16)


def endpoints():
    primary = os.environ.get("DEMO01_RPC", "https://ethereum-sepolia-rpc.publicnode.com")
    independent = os.environ.get("DEMO01_XRPC", "https://sepolia.gateway.tenderly.co")
    for url in (primary, independent):
        u = urllib.parse.urlparse(url)
        if u.scheme not in ("http", "https") or u.username or u.password or u.query:
            die(f"RPC URL must be a credential-free HTTP(S) URL without a query: {u.scheme}://{u.hostname}")
    return {"primary": primary, "independent": independent}


def fork_mode(urls):
    """Fork rehearsal is allowed only against loopback anvil nodes."""
    if os.environ.get("DEMO01_FORK_TEST") != "1":
        return False
    for url in urls.values():
        host = urllib.parse.urlparse(url).hostname
        if host not in ("127.0.0.1", "localhost"):
            die("DEMO01_FORK_TEST requires loopback RPCs")
        if not str(rpc(url, "web3_clientVersion", [])).lower().startswith("anvil"):
            die("DEMO01_FORK_TEST requires an anvil node")
    return True


def cast(*args, stdin=None, env=None):
    res = subprocess.run(["cast", *args], input=stdin, capture_output=True, text=True, env=env)
    if res.returncode != 0:
        die(f"cast {args[0]} failed: {res.stderr.strip()[:300]}")
    return res.stdout.strip()


# ---------------------------------------------------------------- configuration
def config(fork):
    m = json.loads(MANIFEST.read_text())
    accounts = json.loads(LIVE02.read_text())["receiptBacked"]["accounts"]
    deployer = m["cutoverLedger"]["signer"].lower()
    if fork:
        idx = os.environ.get("DEMO01_FORK_INDEX", "0")
        if not idx.isdigit() or int(idx) > 9:
            die("DEMO01_FORK_INDEX must be 0-9")
        deployer = cast("wallet", "address", "--mnemonic", ANVIL_MNEMONIC, "--mnemonic-index", idx).lower()
    tokens = {sym: {"address": t["address"].lower(), "codeHash": t["codeHash"].lower(), "decimals": t["decimals"]}
              for sym, t in m["shared"]["tokens"].items()}
    blocked = {a.lower() for a in accounts.values()} | {deployer, m["cutoverLedger"]["signer"].lower()}
    for section in (m["shared"], m.get("legacy", {}), m.get("replacement", {})):
        for entry in section.values():
            if isinstance(entry, dict) and isinstance(entry.get("address"), str):
                blocked.add(entry["address"].lower())
    for t in tokens.values():
        blocked.add(t["address"])
    for feed in m["shared"]["feeds"].values():
        if isinstance(feed, dict):
            blocked.add(feed["address"].lower())
    blocked.discard("0x" + "0" * 40)
    return {"deployer": deployer, "tokens": tokens, "blocked": blocked,
            "manifestSha256": hashlib.sha256(MANIFEST.read_bytes()).hexdigest()}


def checked_recipient(raw, cfg):
    if not re.fullmatch(r"0x[0-9a-fA-F]{40}", raw or ""):
        die("recipient is not a 20-byte hex address")
    checksum = cast("to-check-sum-address", raw)
    body = raw[2:]
    if body != body.lower() and body != body.upper() and raw != checksum:
        die(f"recipient fails its EIP-55 checksum (expected {checksum})")
    a = raw.lower()
    if int(a, 16) == 0:
        die("recipient is the zero address")
    if int(a, 16) <= 0xFFFF:
        die("recipient is in the precompile range")
    if a in cfg["blocked"]:
        die("recipient is a Porkfolio contract, feed or operator account")
    return a, checksum


# ---------------------------------------------------------------- chain reads
def pinned(urls):
    """Chain ID on both RPCs, then a block both RPCs know with the same hash."""
    for name, url in urls.items():
        cid = hx(rpc(url, "eth_chainId", []))
        if cid != CHAIN_ID:
            die(f"{name} RPC reports chain {cid}, not Ethereum Sepolia {CHAIN_ID}")
    number = min(hx(rpc(u, "eth_blockNumber", [])) for u in urls.values())
    blocks = {n: rpc(u, "eth_getBlockByNumber", [hex(number), False]) for n, u in urls.items()}
    if blocks["primary"] is None or blocks["independent"] is None or \
            blocks["primary"]["hash"] != blocks["independent"]["hash"]:
        die(f"RPCs disagree on block {number}")
    b = blocks["primary"]
    return {"number": number, "tag": hex(number), "hash": b["hash"], "timestamp": hx(b["timestamp"]),
            "baseFeePerGas": hx(b.get("baseFeePerGas", "0x0"))}


def both(urls, method, params):
    out = {n: rpc(u, method, params) for n, u in urls.items()}
    if out["primary"] != out["independent"]:
        die(f"RPCs disagree on {method}")
    return out["primary"]


def balance_of(urls, token, who, tag):
    data = cast("calldata", "balanceOf(address)", who)
    return hx(both(urls, "eth_call", [{"to": token, "data": data}, tag]))


def check_token(urls, token, tag):
    code = both(urls, "eth_getCode", [token["address"], tag])
    if cast("keccak", code).lower() != token["codeHash"]:
        die(f"token {token['address']} runtime differs from the release manifest")
    dec = hx(both(urls, "eth_call", [{"to": token["address"], "data": cast("sig", "decimals()")}, tag]))
    if dec != token["decimals"]:
        die("token decimals differ from the release manifest")


def fees():
    max_fee = int(os.environ.get("DEMO01_MAX_FEE_WEI", 2 * 10**9))
    prio = int(os.environ.get("DEMO01_PRIORITY_FEE_WEI", 10**7))
    if not 0 < prio <= max_fee <= MAX_FEE_CAP_WEI:
        die("fees must satisfy 0 < priority <= max fee <= 50 gwei")
    return max_fee, prio


# ---------------------------------------------------------------- local state
def path(name):
    return STATE / name


def load_ledger():
    p = path("ledger.json")
    return json.loads(p.read_text()) if p.exists() else {"schema": SCHEMA, "transfers": []}


def write_new(p, text, mode=0o600):
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), mode)
    with os.fdopen(fd, "w") as f:
        f.write(text)


def save_ledger(ledger):
    tmp = path("ledger.json.tmp")
    tmp.write_text(json.dumps(ledger, indent=2) + "\n")
    os.replace(tmp, path("ledger.json"))


def canonical(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def pending(approve=None):
    p = path("pending.json")
    if not p.exists():
        die("no pending transfer; run preview first")
    doc = json.loads(p.read_text())
    if canonical(doc["scope"]) != doc["approvalSha256"]:
        die("pending scope does not match its recorded hash (file modified)")
    if approve is not None and approve != doc["approvalSha256"]:
        die("approval hash does not match the pending scope")
    return doc


def fmt(raw, decimals):
    whole, frac = divmod(raw, 10**decimals)
    s = f"{whole:,}"
    return s + ("." + str(frac).rjust(decimals, "0").rstrip("0") if frac else "")


# ---------------------------------------------------------------- commands
def cmd_preview(args):
    STATE.mkdir(parents=True, exist_ok=True)
    if path("pending.json").exists():
        die("a transfer is already pending; verify or abandon it first (one transfer at a time)")
    urls = endpoints()
    fork = fork_mode(urls)
    cfg = config(fork)
    if args.asset not in ALLOCATION:
        die("asset must be pUSD or pETH")
    judge, checksum = checked_recipient(args.judge, cfg)
    token = cfg["tokens"][args.asset]
    ledger = load_ledger()
    done = [t for t in ledger["transfers"] if t["judge"] == judge and t["asset"] == args.asset]
    if done and not args.allow_repeat:
        die(f"{checksum} already received {args.asset} ({done[-1]['transactionHash']}); --allow-repeat --reason required")
    if args.allow_repeat and not (args.reason and args.reason.strip()):
        die("--allow-repeat needs a --reason")
    judges = {t["judge"] for t in ledger["transfers"]}
    if judge not in judges and len(judges) >= MAX_JUDGES:
        die(f"the ledger already funds {MAX_JUDGES} judges")

    pin = pinned(urls)
    tag = pin["tag"]
    check_token(urls, token, tag)
    if both(urls, "eth_getCode", [judge, tag]) not in ("0x", "0x0", ""):
        die("recipient has code (contract or EIP-7702 delegation); the dashboard needs a direct account")
    have = balance_of(urls, token["address"], judge, tag)
    target = ALLOCATION[args.asset]
    amount = target - have
    if amount <= 0:
        die(f"recipient already holds {fmt(have, token['decimals'])} {args.asset}, at or above the allocation")
    sender = cfg["deployer"]
    stock = balance_of(urls, token["address"], sender, tag)
    if stock < amount:
        die(f"deployer holds {fmt(stock, token['decimals'])} {args.asset}, less than {fmt(amount, token['decimals'])}")
    nonce = hx(both(urls, "eth_getTransactionCount", [sender, tag]))
    for name, url in urls.items():
        if hx(rpc(url, "eth_getTransactionCount", [sender, "pending"])) != nonce:
            die(f"{name} RPC shows a pending deployer transaction; settle it first")
    data = cast("calldata", "transfer(address,uint256)", judge, str(amount))
    call = {"from": sender, "to": token["address"], "data": data, "value": "0x0"}
    if hx(both(urls, "eth_call", [call, tag]) or "0x0") != 1:
        die("simulated transfer did not return true")
    estimates = {n: hx(rpc(u, "eth_estimateGas", [call, tag])) for n, u in urls.items()}
    gas = (max(estimates.values()) * GAS_MARGIN_PCT + 99) // 100
    max_fee, prio = fees()
    if max_fee < 2 * pin["baseFeePerGas"] + prio:
        die(f"max fee {max_fee} wei is below 2 x base fee + priority at block {pin['number']}")
    eth = hx(both(urls, "eth_getBalance", [sender, tag]))
    if eth < gas * max_fee:
        die("deployer ETH does not cover gas limit x max fee")

    scope = {
        "schema": SCHEMA, "forkTest": fork, "purpose": "DEMO-01 judge test-token funding (ordinary ERC-20 transfer)",
        "judge": judge, "judgeChecksum": checksum, "label": args.label or "", "asset": args.asset,
        "token": token["address"], "decimals": token["decimals"], "amountRaw": str(amount),
        "allocationRaw": str(target), "judgeBalanceBeforeRaw": str(have), "deployerTokenBalanceBeforeRaw": str(stock),
        "repeatReason": args.reason if args.allow_repeat else None,
        "envelope": {"type": 2, "chainId": CHAIN_ID, "from": sender, "to": token["address"], "nonce": nonce,
                     "gas": gas, "maxFeePerGas": max_fee, "maxPriorityFeePerGas": prio, "value": 0, "data": data,
                     "accessList": []},
        "pinnedBlock": pin, "estimates": estimates, "manifestSha256": cfg["manifestSha256"],
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    approval = canonical(scope)
    write_new(path("pending.json"), json.dumps({"scope": scope, "approvalSha256": approval}, indent=2) + "\n")
    print(f"""DEMO-01 judge funding preview (nothing signed or sent){'  [FORK REHEARSAL]' if fork else ''}
  Network          Ethereum Sepolia {CHAIN_ID}; both RPCs agree at block {pin['number']} {pin['hash']}
  Signer           {sender} (nonce {nonce}; {'anvil public test mnemonic' if fork else 'Foundry keystore account ' + KEYSTORE_ACCOUNT})
  Call             {args.asset} {token['address']}.transfer({checksum}, {amount})
  Amount           {fmt(amount, token['decimals'])} {args.asset} (allocation {fmt(target, token['decimals'])}; recipient holds {fmt(have, token['decimals'])})
  Recipient        direct account, no code; label "{args.label or ''}"
  Deployer after   {fmt(stock - amount, token['decimals'])} {args.asset}
  Gas limit        {gas:,} (estimates {estimates['primary']:,} / {estimates['independent']:,}, +{GAS_MARGIN_PCT - 100}%)
  Fees             max {max_fee} wei/gas, priority {prio} wei/gas; at most {fmt(gas * max_fee, 18)} ETH
  Value            0 ETH
Approval SHA-256   {approval}
Next (owner): python3 -I script/demo01/fund_judge.py sign --approve {approval}""")


def cmd_sign(args):
    doc = pending(args.approve)
    scope = doc["scope"]
    tx = scope["envelope"]
    signed = path(f"signed-{doc['approvalSha256'][:16]}.hex")
    if signed.exists():
        die(f"already signed: {signed.name}")
    signer = ["--mnemonic", ANVIL_MNEMONIC, "--mnemonic-index", os.environ.get("DEMO01_FORK_INDEX", "0")] \
        if scope["forkTest"] else ["--account", KEYSTORE_ACCOUNT]
    if scope["forkTest"] and os.environ.get("DEMO01_FORK_TEST") != "1":
        die("fork-rehearsal scope signed outside DEMO01_FORK_TEST")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("ETH_", "CAST_")) and k != "FOUNDRY_ETH_RPC_URL"}
    res = subprocess.run(["cast", "mktx", "--rpc-url", DEAD_RPC, *signer, "--chain", str(tx["chainId"]),
                          "--nonce", str(tx["nonce"]), "--gas-limit", str(tx["gas"]), "--gas-price",
                          str(tx["maxFeePerGas"]), "--priority-gas-price", str(tx["maxPriorityFeePerGas"]),
                          "--value", "0", tx["to"], tx["data"]], stdout=subprocess.PIPE, text=True, env=env)
    if res.returncode != 0:
        die("signing failed or was cancelled; nothing stored")
    raw = res.stdout.strip()
    tx_hash = check_signed(raw, tx)
    write_new(signed, raw + "\n")
    print(f"Signed the exact approved transfer {tx_hash}; stored {signed.name} in the state directory (mode 0600).")
    print(f"Next: python3 -I script/demo01/fund_judge.py broadcast --approve {doc['approvalSha256']}")


def check_signed(raw, tx):
    out = cast("decode-transaction", "--json", stdin=raw + "\n")
    d = json.loads(out)
    if isinstance(d, str):
        d = json.loads(d)
    for key in ("type", "chainId", "nonce", "gas", "maxFeePerGas", "maxPriorityFeePerGas", "value"):
        if int(str(d[key]), 16) != tx[key]:
            die(f"signed {key} differs from the approved scope")
    if (d["signer"].lower() != tx["from"] or (d.get("to") or "").lower() != tx["to"]
            or d["input"].lower() != tx["data"].lower() or d.get("accessList") or d.get("authorizationList")):
        die("signed sender, destination, calldata or lists differ from the approved scope")
    return d["hash"]


def cmd_broadcast(args):
    doc = pending(args.approve)
    scope = doc["scope"]
    tx = scope["envelope"]
    signed = path(f"signed-{doc['approvalSha256'][:16]}.hex")
    if not signed.exists():
        die("not signed yet")
    attempt = path(f"broadcast-{doc['approvalSha256'][:16]}.json")
    if attempt.exists():
        die("a broadcast was already attempted; run verify to reconcile it by hash")
    raw = signed.read_text().strip()
    tx_hash = check_signed(raw, tx)
    urls = endpoints()
    if fork_mode(urls) != scope["forkTest"]:
        die("fork-rehearsal mode differs from the preview")
    pin = pinned(urls)
    tag = pin["tag"]
    token = {"address": scope["token"], "decimals": scope["decimals"],
             "codeHash": config(scope["forkTest"])["tokens"][scope["asset"]]["codeHash"]}
    check_token(urls, token, tag)
    amount = int(scope["amountRaw"])
    if hx(both(urls, "eth_getTransactionCount", [tx["from"], tag])) != tx["nonce"]:
        die("deployer nonce changed since the preview")
    for name, url in urls.items():
        if hx(rpc(url, "eth_getTransactionCount", [tx["from"], "pending"])) != tx["nonce"]:
            die(f"{name} RPC shows another pending deployer transaction")
    if both(urls, "eth_getCode", [scope["judge"], tag]) not in ("0x", "0x0", ""):
        die("recipient now has code")
    if balance_of(urls, token["address"], scope["judge"], tag) != int(scope["judgeBalanceBeforeRaw"]):
        die("recipient balance changed since the preview; abandon and preview again")
    if balance_of(urls, token["address"], tx["from"], tag) < amount:
        die("deployer token balance no longer covers the transfer")
    call = {"from": tx["from"], "to": tx["to"], "data": tx["data"], "value": "0x0"}
    if hx(both(urls, "eth_call", [call, tag]) or "0x0") != 1:
        die("simulated transfer no longer returns true")
    if max(hx(rpc(u, "eth_estimateGas", [call, tag])) for u in urls.values()) > tx["gas"]:
        die("gas estimate now exceeds the approved gas limit")
    if pin["baseFeePerGas"] + tx["maxPriorityFeePerGas"] > tx["maxFeePerGas"]:
        die("base fee rose above the approved max fee; wait or preview again")
    if hx(both(urls, "eth_getBalance", [tx["from"], tag])) < tx["gas"] * tx["maxFeePerGas"]:
        die("deployer ETH no longer covers gas limit x max fee")
    if rpc(urls["primary"], "eth_getTransactionByHash", [tx_hash]) is not None:
        die("transaction already known; run verify")
    write_new(attempt, json.dumps({"approvalSha256": doc["approvalSha256"], "transactionHash": tx_hash,
                                   "checkedAtBlock": pin, "at": datetime.now(timezone.utc).isoformat(timespec="seconds")},
                                  indent=2) + "\n")
    try:
        ack = rpc(urls["primary"], "eth_sendRawTransaction", [raw])
    except RuntimeError as err:
        die(f"submission uncertain ({err}); run verify to reconcile {tx_hash}")
    if str(ack).lower() != tx_hash.lower():
        die(f"RPC acknowledged {ack}, not {tx_hash}; run verify")
    print(f"Broadcast acknowledged: {tx_hash}\nNext: python3 -I script/demo01/fund_judge.py verify")


def cmd_verify(args):
    doc = pending()
    scope = doc["scope"]
    tx = scope["envelope"]
    attempt = path(f"broadcast-{doc['approvalSha256'][:16]}.json")
    if not attempt.exists():
        die("nothing was broadcast for the pending transfer")
    tx_hash = json.loads(attempt.read_text())["transactionHash"]
    urls = endpoints()
    receipts = {}
    deadline = time.time() + args.timeout
    while time.time() < deadline:
        receipts = {n: rpc(u, "eth_getTransactionReceipt", [tx_hash]) for n, u in urls.items()}
        if all(receipts.values()):
            head = min(hx(rpc(u, "eth_blockNumber", [])) for u in urls.values())
            if head - hx(receipts["primary"]["blockNumber"]) + 1 >= CONFIRMATIONS:
                break
        time.sleep(4)
    else:
        die(f"no receipt with {CONFIRMATIONS} confirmations on both RPCs yet for {tx_hash}; run verify again")
    a, b = receipts["primary"], receipts["independent"]
    if a["blockHash"] != b["blockHash"] or a["status"] != b["status"]:
        die("RPCs disagree on the receipt")
    if hx(a["status"]) != 1:
        die(f"transaction {tx_hash} reverted; the ledger records nothing; investigate before any retry")
    sent = rpc(urls["primary"], "eth_getTransactionByHash", [tx_hash])
    if (sent["from"].lower() != tx["from"] or sent["to"].lower() != tx["to"] or hx(sent["nonce"]) != tx["nonce"]
            or sent["input"].lower() != tx["data"].lower()):
        die("mined transaction differs from the approved scope")
    judge, amount = scope["judge"], int(scope["amountRaw"])
    logs = a["logs"]
    pad = lambda addr: "0x" + addr[2:].rjust(64, "0")
    if (len(logs) != 1 or logs[0]["address"].lower() != tx["to"] or logs[0]["topics"] !=
            [TRANSFER_TOPIC, pad(tx["from"]), pad(judge)] or hx(logs[0]["data"]) != amount):
        die("receipt does not carry exactly one Transfer(deployer, judge, amount) from the token")
    blk = hx(a["blockNumber"])
    deltas = {}
    try:
        for who in (judge, tx["from"]):
            after = balance_of({"primary": urls["primary"], "independent": urls["primary"]}, tx["to"], who, hex(blk))
            before = balance_of({"primary": urls["primary"], "independent": urls["primary"]}, tx["to"], who, hex(blk - 1))
            deltas[who] = after - before
        if deltas[judge] != amount or deltas[tx["from"]] != -amount:
            die(f"balance changes at block {blk} differ from the transfer: {deltas}")
        balance_check = "exact at receipt block vs previous block"
    except RuntimeError:
        balance_check = "historical state unavailable on the RPC; Transfer log verified"
    for n, r in receipts.items():
        write_new(path(f"receipt-{tx_hash}-{n}.json"), json.dumps(r, indent=2) + "\n", 0o644)
    ledger = load_ledger()
    ledger["transfers"].append({
        "approvalSha256": doc["approvalSha256"], "transactionHash": tx_hash, "forkTest": scope["forkTest"],
        "judge": judge, "label": scope["label"], "asset": scope["asset"], "token": tx["to"],
        "amountRaw": scope["amountRaw"], "block": blk, "blockHash": a["blockHash"], "nonce": tx["nonce"],
        "gasUsed": hx(a["gasUsed"]), "effectiveGasPrice": hx(a["effectiveGasPrice"]),
        "feeWei": str(hx(a["gasUsed"]) * hx(a["effectiveGasPrice"])), "balanceCheck": balance_check,
        "verifiedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    })
    save_ledger(ledger)
    archive = STATE / "archive"
    archive.mkdir(exist_ok=True)
    os.replace(path("pending.json"), archive / f"scope-{doc['approvalSha256'][:16]}.json")
    print(f"Verified {tx_hash}: block {blk}, gas {hx(a['gasUsed']):,}, {fmt(amount, scope['decimals'])} "
          f"{scope['asset']} to {scope['judgeChecksum']}; {balance_check}. Ledger entries: {len(ledger['transfers'])}.")


def cmd_abandon(args):
    doc = pending(args.approve)
    if path(f"broadcast-{doc['approvalSha256'][:16]}.json").exists():
        die("a broadcast was attempted; reconcile with verify instead")
    if not (args.reason and args.reason.strip()):
        die("--reason required")
    archive = STATE / "archive"
    archive.mkdir(exist_ok=True)
    signed = path(f"signed-{doc['approvalSha256'][:16]}.hex")
    if signed.exists():
        os.replace(signed, archive / f"abandoned-{signed.name}")
    doc["abandoned"] = {"reason": args.reason, "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    write_new(archive / f"abandoned-{doc['approvalSha256'][:16]}.json", json.dumps(doc, indent=2) + "\n", 0o644)
    path("pending.json").unlink()
    print("Abandoned the pending transfer; nothing was broadcast.")


def cmd_status(args):
    ledger = load_ledger()
    judges = {t["judge"] for t in ledger["transfers"]}
    totals = {}
    for t in ledger["transfers"]:
        totals[t["asset"]] = totals.get(t["asset"], 0) + int(t["amountRaw"])
    print(f"Judges funded: {len(judges)} of {MAX_JUDGES}; transfers: {len(ledger['transfers'])}")
    for asset, raw in totals.items():
        print(f"  {asset}: {fmt(raw, 6 if asset == 'pUSD' else 18)}")
    p = path("pending.json")
    if p.exists():
        doc = json.loads(p.read_text())
        s = doc["scope"]
        stage = "broadcast" if path(f"broadcast-{doc['approvalSha256'][:16]}.json").exists() else \
            "signed" if path(f"signed-{doc['approvalSha256'][:16]}.hex").exists() else "previewed"
        print(f"Pending ({stage}): {s['asset']} {fmt(int(s['amountRaw']), s['decimals'])} to {s['judgeChecksum']}"
              f" approval {doc['approvalSha256']}")


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    pv = sub.add_parser("preview")
    pv.add_argument("--judge", required=True)
    pv.add_argument("--asset", required=True, choices=sorted(ALLOCATION))
    pv.add_argument("--label", default="")
    pv.add_argument("--allow-repeat", action="store_true")
    pv.add_argument("--reason")
    for name in ("sign", "broadcast"):
        sub.add_parser(name).add_argument("--approve", required=True)
    vf = sub.add_parser("verify")
    vf.add_argument("--timeout", type=int, default=300)
    ab = sub.add_parser("abandon")
    ab.add_argument("--approve", required=True)
    ab.add_argument("--reason", required=True)
    sub.add_parser("status")
    args = p.parse_args()
    if args.cmd == "preview" and len(args.label) > 64:
        die("label longer than 64 characters")
    {"preview": cmd_preview, "sign": cmd_sign, "broadcast": cmd_broadcast, "verify": cmd_verify,
     "abandon": cmd_abandon, "status": cmd_status}[args.cmd](args)


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as err:
        sys.exit(f"REFUSED: {err}")

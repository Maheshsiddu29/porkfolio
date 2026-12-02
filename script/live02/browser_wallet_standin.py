"""Stand-in for the browser page of `forge script --browser`, for local rehearsals only.

forge's browser wallet serves a page on http://127.0.0.1:9545 that (1) posts the wallet's account and chain id to
/api/connection, (2) polls /api/transaction/request, (3) asks the wallet (MetaMask) to send the transaction with
eth_sendTransaction and (4) posts the hash back to /api/transaction/response. This program does the same four steps,
but the "wallet" is an anvil node with an unlocked account. It exercises forge's side of the browser-wallet route
(request format, nonces, gas fields, hash hand-back, `--slow` receipt waits) without MetaMask. MetaMask's own
confirmation screen is not exercised.

Usage: python3 -I script/live02/browser_wallet_standin.py <anvil rpc> <account> <expected tx count> [log file]
Refuses any RPC that is not on 127.0.0.1. Reads no key; sends only through the node's unlocked account.
"""

import json
import re
import sys
import time
import urllib.request

API = "http://127.0.0.1:9545"  # fixed in forge's page bundle (forge 1.7.1); --browser-port must stay 9545


TOKEN = {}


def session_token():
    """forge prepends `window.__SESSION_TOKEN__ = "<uuid>";` to the page script it serves; the API answers 403
    without it. Read it the way the page does."""
    with urllib.request.urlopen(API + "/main.js", timeout=10) as r:
        head = r.read(400).decode(errors="replace")
    m = re.search(r'__SESSION_TOKEN__ = "([0-9a-f-]+)"', head)
    if not m:
        raise RuntimeError("no session token in the page script")
    return m.group(1)


def call(url, method="GET", body=None, headers=None):
    if url.startswith(API) and "X-Session-Token" in TOKEN:
        headers = {**(headers or {}), **TOKEN}
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=10) as r:
        raw = r.read()
    return json.loads(raw) if raw else None


def rpc(node, method, params):
    out = call(node, "POST", {"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    if "error" in out:
        raise RuntimeError(out["error"])
    return out["result"]


def main(node, account, want, log):
    if not node.startswith("http://127.0.0.1:"):
        sys.exit("refusing a non-loopback RPC")
    chain = int(rpc(node, "eth_chainId", []), 16)
    for _ in range(120):
        try:
            TOKEN["X-Session-Token"] = session_token()
            call(API + "/api/connection", "POST", [account, chain])
            break
        except Exception:
            time.sleep(1)
    else:
        sys.exit("forge browser wallet server did not come up")
    sent = []
    deadline = time.time() + 1800
    while len(sent) < want and time.time() < deadline:
        try:
            req = call(API + "/api/transaction/request")
        except Exception:
            time.sleep(1)
            continue
        if not req or not req.get("data"):
            time.sleep(1)
            continue
        item = req["data"]
        if not isinstance(item, dict) or "request" not in item or "id" not in item:
            time.sleep(1)  # nothing for the wallet yet (forge answers other shapes while it prepares)
            continue
        tx = dict(item["request"])
        asked = {k: tx.get(k) for k in ("gas", "maxFeePerGas", "maxPriorityFeePerGas", "nonce", "value")}
        # forge's request (forge 1.7.1): from, to (absent for a creation), input, value, gas, nonce, chainId and the
        # EIP-1559 fee fields forge estimated. The page hands them to the wallet; MetaMask may replace the fees with
        # its own suggestion, which the node here does not.
        tx = {
            k: v
            for k, v in tx.items()
            if k in ("from", "to", "data", "input", "value", "gas", "nonce", "maxFeePerGas", "maxPriorityFeePerGas")
            and v is not None
        }
        if "input" in tx and "data" not in tx:
            tx["data"] = tx.pop("input")
        tx.pop("input", None)
        if tx.get("from", account).lower() != account.lower():
            call(API + "/api/transaction/response", "POST", {"id": item["id"], "hash": None, "error": "wrong sender"})
            sys.exit(f"forge asked {tx.get('from')} to sign; the connected account is {account}")
        tx["from"] = account
        try:
            h = rpc(node, "eth_sendTransaction", [tx])
            call(API + "/api/transaction/response", "POST", {"id": item["id"], "hash": h, "error": None})
            sent.append({"id": item["id"], "hash": h, "to": tx.get("to"), "nonce": tx.get("nonce"),
                         "selector": (tx.get("data") or "0x")[:10], "forgeRequest": asked})
        except Exception as e:  # report the failure to forge, as the page does
            call(API + "/api/transaction/response", "POST", {"id": item["id"], "hash": None, "error": str(e)})
            sent.append({"id": item["id"], "error": str(e)})
    out = json.dumps({"account": account, "chainId": chain, "transactions": sent}, indent=1)
    if log:
        open(log, "w").write(out + "\n")
    print(out)
    if len(sent) < want or any("error" in s for s in sent):
        sys.exit(1)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4] if len(sys.argv) > 4 else None)

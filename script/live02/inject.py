"""Fault injection for local rehearsals: makes one transaction of a stage never land.

Pauses the anvil node's block production (interval mining, as on the rehearsal fork, or automine), mines each
transaction `sender` submits, except the `drop`-th one (0-based, counted from the start of this program), which is
removed from the pool with `anvil_dropTransaction`: the effect of a transaction that is never mined (underpriced,
evicted, wallet closed). Block production is then restored (interval `ANVIL_BLOCK_TIME` seconds, default 12; 0 means
automine).
forge (1.7.1, `--slow`) keeps waiting for the dropped transaction's receipt indefinitely (observed for more than six
minutes with `--timeout 20`), so, as an operator would, this program then interrupts it (SIGINT to the processes whose
command line matches the regular expression `abort pattern`). By then forge has saved every sent hash and receipt in its broadcast file.
No clock or state is changed.

Usage: python3 -I script/live02/inject.py <anvil rpc> <sender> <drop index> <abort pattern> [idle seconds, default 60]
Refuses any RPC that is not on 127.0.0.1.
"""

import json
import os
import signal
import subprocess
import sys
import time
import urllib.request


def rpc(node, method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(node, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        out = json.loads(r.read())
    if "error" in out:
        raise RuntimeError(out["error"])
    return out["result"]


def main(node, sender, drop, pattern, idle):
    if not node.startswith("http://127.0.0.1:"):
        sys.exit("refusing a non-loopback RPC")
    sender = sender.lower()
    interval = int(os.environ.get("ANVIL_BLOCK_TIME", "12"))
    rpc(node, "evm_setIntervalMining", [0])
    rpc(node, "evm_setAutomine", [False])
    seen, events, last = 0, [], time.time()
    try:
        while time.time() - last < idle:
            pool = rpc(node, "txpool_content", [])["pending"]
            mine = {k.lower(): v for k, v in pool.items()}.get(sender, {})
            if not mine:
                time.sleep(0.5)
                continue
            for nonce in sorted(mine, key=int):
                h = mine[nonce]["hash"]
                if seen == drop:
                    rpc(node, "anvil_dropTransaction", [h])
                    events.append({"index": seen, "nonce": int(nonce), "hash": h, "action": "dropped"})
                else:
                    rpc(node, "evm_mine", [])
                    events.append({"index": seen, "nonce": int(nonce), "hash": h, "action": "mined"})
                seen += 1
                last = time.time()
            if seen > drop:
                # The dropped transaction's sender is now waiting for a receipt that will never come.
                time.sleep(2)
                break
    finally:
        if interval:
            rpc(node, "evm_setIntervalMining", [interval])
        else:
            rpc(node, "evm_setAutomine", [True])
    if any(e["action"] == "dropped" for e in events):
        time.sleep(8)  # forge is now waiting for the dropped transaction; the operator gives up and presses Ctrl-C
        signal.signal(signal.SIGINT, signal.SIG_IGN)  # this process's own command line contains the pattern too
        subprocess.run(["pkill", "-INT", "-f", pattern], check=False)
        events.append({"action": "interrupted forge (SIGINT)", "pattern": pattern})
    print(json.dumps({"sender": sender, "events": events}, indent=1))
    if not any(e["action"] == "dropped" for e in events):
        sys.exit("nothing was dropped")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4], float(sys.argv[5]) if len(sys.argv) > 5 else 60)

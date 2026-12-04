"""Receipt and gas previews on a private Amsterdam-rule Sepolia fork.

Run from the repository root with the checksum-verified Foundry 1.10.1 Anvil
binary as the sole argument. This fixture uses Python's PyCryptodome for Keccak
and the pinned cast CLI for ABI encoding. All writing RPC methods are sent to
the newly spawned localhost process and the process is torn down on exit.
"""

from hashlib import sha256
from pathlib import Path
from Crypto.Hash import keccak
from http.client import HTTPConnection
import json
import socket
import subprocess
import sys
import time

PIN = 12265828
PIN_HASH = "0x305a97f85fc545abf4af6c60927f8a1c67007d4597b14bb65ec7b98dc01f113e"
UPSTREAM = "https://sepolia.gateway.tenderly.co"
CREATE2 = "0x4e59b44847b379578588920cA78FbF26c0B4956C"
CHAIN = 11155111
MAX_FEE = 2_000_000_000
PRIORITY_FEE = 10_000_000
INITIAL_PRICE = 1 << 96

def hash_bytes(data):
    return keccak.new(digest_bits=256, data=data).digest()

def hash_hex(data):
    return "0x" + hash_bytes(bytes.fromhex(data.removeprefix("0x"))).hex()

def cast(*args):
    return subprocess.check_output(["cast", *map(str, args)], text=True).strip()

def artifact(name):
    return json.loads(Path(f"out/{name}.sol/{name}.json").read_text())["bytecode"]["object"]

def initcode(name, signature, *args):
    return artifact(name) + cast("abi-encode", signature, *args)[2:]

def hook_address(init):
    prefix = b"\xff" + bytes.fromhex(CREATE2[2:])
    tail = bytes.fromhex(hash_hex(init)[2:])
    for i in range(160_444):
        salt = i.to_bytes(32, "big")
        address = hash_bytes(prefix + salt + tail)[-20:]
        if int.from_bytes(address, "big") & 0x3fff == 2184:
            return "0x" + address.hex(), "0x" + salt.hex()
    raise RuntimeError("No salt in stable LIVE-02 search range")

def rpc(port, method, *params):
    # No HTTP proxies, redirects or method calls to a remote node from this client.
    conn = HTTPConnection("127.0.0.1", port, timeout=30)
    try:
        conn.request("POST", "/", json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}),
                     {"Content-Type": "application/json"})
        res = json.loads(conn.getresponse().read())
        if "error" in res:
            raise RuntimeError(f"{method}: {res['error']['message']}")
        return res["result"]
    finally:
        conn.close()

def verify_code(call, item):
    data = call("eth_getCode", item["address"], "latest")
    if hash_hex(data).lower() != item["codeHash"].lower():
        raise RuntimeError(f"Code fingerprint mismatch at {item['address']}")

def main(anvil):
    expected_sha256 = "b4174d45a2726ed04e90043277581f02849758c502f447bffe60190e8b70a056"
    if sha256(Path(anvil).read_bytes()).hexdigest() != expected_sha256:
        raise RuntimeError("Use the checksum-verified v1.10.1 darwin arm64 Anvil binary")
    manifest = json.loads(Path("data/live02/public/execution/manifest.json").read_text())
    contracts = manifest["contracts"]
    manager = manifest["poolManager"]["address"]
    factory = contracts["shardFactory"]["address"]
    shard = contracts["shard"]["address"]
    adapter = contracts["priceRiskAdapter"]["address"]
    admin = manifest["receiptBacked"]["accounts"]["deployer"]
    u = manifest["tokens"]["fundedAsset"]["address"]
    w = manifest["tokens"]["counterAsset"]["address"]
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    with open("/private/tmp/router01-amsterdam-anvil.log", "w") as node_log:
        node = subprocess.Popen([anvil, "--host", "127.0.0.1", "--port", str(port), "--silent", "--accounts", "0",
                                 "--hardfork", "amsterdam", "--chain-id", str(CHAIN),
                                 "--fork-url", UPSTREAM, "--fork-block-number", str(PIN), "--no-storage-caching"],
                                stdout=node_log, stderr=node_log)
        try:
            run(lambda method, *params: rpc(port, method, *params), node, manifest, contracts, admin,
                manager, factory, shard, adapter, u, w)
        finally:
            if node.poll() is None:
                node.terminate()
                try:
                    node.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    node.kill()
                    node.wait()

def run(call, node, manifest, contracts, admin, manager, factory, shard, adapter, u, w):
    for _ in range(100):
        if node.poll() is not None:
            raise RuntimeError("Anvil quit during startup")
        try:
            client = call("web3_clientVersion")
            break
        except OSError:
            time.sleep(0.2)
    else:
        raise RuntimeError("Anvil did not start")
    assert "anvil" in client.lower()
    assert int(call("eth_chainId"), 16) == CHAIN
    initial = call("eth_getBlockByNumber", "latest", False)
    assert int(initial["number"], 16) == PIN and initial["hash"] == PIN_HASH
    for item in [manifest["poolManager"], *(contracts[k] for k in
                 ("fairRouter","shard","shardFactory","priceRiskAdapter","hookA_FairShardHook","hookB_ImpactShardHook"))]:
        verify_code(call, item)
    assert call("eth_getCode", admin, "latest") == "0x"
    def view(to, sig, *args):
        return call("eth_call", {"to": to, "data": cast("calldata", sig, *args)}, "latest")
    assert view(factory, "admin()")[-40:].lower() == admin[2:].lower()
    first_id = int(view(factory, "hookCount()"), 16)
    assert 2 <= first_id <= 253
    balance_at_pin = int(call("eth_getBalance", admin, "latest"), 16)
    nonce = int(call("eth_getTransactionCount", admin, "latest"), 16)
    # The funded, impersonated address and zero-value calls exist only in this fresh loopback fork.
    call("anvil_impersonateAccount", admin)
    call("anvil_setBalance", admin, hex(100 * 10**18))
    router_init = initcode("LegacyScanRouter", "f(address,uint256,uint256)", factory, 7, 1000*10**6)
    router = cast("compute-address", admin, "--nonce", nonce).split()[-1]
    hook_args = (manager, factory, router, adapter)
    a_init = initcode("FairShardHook","f(address,address,address,address,uint256,uint256,uint256,uint256,address,address)",
                      *hook_args, 8, 12, 20000, 0, u, w)
    b_init = initcode("ImpactShardHook","f(address,address,address,address,uint256[3],uint256[4],address,address)",
                      *hook_args, "[8,12,20000]", "[10,40,10000000000,200]", u, w)
    a, salt_a = hook_address(a_init)
    b, salt_b = hook_address(b_init)
    def pool(hook):
        key = f"({w},{u},0,60,{hook})"
        pool_id = hash_hex(cast("abi-encode", "f((address,address,uint24,int24,address))", key))
        data = cast("calldata","initialize((address,address,uint24,int24,address),uint160)",key,INITIAL_PRICE)
        return pool_id, data
    pool_a, init_pool_a = pool(a)
    pool_b, init_pool_b = pool(b)
    stages = [
        ("router", None, router_init, router),
        ("hookA", CREATE2, salt_a + a_init[2:], a),
        ("hookB", CREATE2, salt_b + b_init[2:], b),
        ("registerA", factory, cast("calldata","registerHook(address)",a), None),
        ("registerB", factory, cast("calldata","registerHook(address)",b), None),
        ("poolA", manager, init_pool_a, None),
        ("poolB", manager, init_pool_b, None),
        ("join", router, cast("calldata","join(address)",shard), None),
    ]
    control_init = initcode("FairRouter","f(address,uint256,uint256)",factory,12,1000*10**6)
    old_receipt = next(t for t in manifest["receiptBacked"]["deploymentTransactions"] if t["label"] == "fairRouter")
    control = int(call("eth_estimateGas", {"from":admin,"data":control_init,"value":"0x0"}, "latest"),16)
    result = {"rehearsalOnly": True, "chainId": CHAIN, "forkBlock": PIN, "forkHash": PIN_HASH, "client": client,
              "hardfork": "amsterdam", "sender": admin, "senderOriginalBalanceWei": str(balance_at_pin),
              "baseFeeAtForkWei": str(int(initial["baseFeePerGas"],16)),
              "feeExample": {"maxFeePerGasWei": MAX_FEE,"priorityFeePerGasWei": PRIORITY_FEE,"estimateMarginPct":125},
              "control": {"legacyRouterReferenceReceipt": old_receipt["hash"], "referenceReceiptGasUsed": old_receipt["gasUsed"],
                          "forkEstimateGas":control},
              "hookSalts": [salt_a,salt_b], "poolIds": [pool_a,pool_b], "transactions": []}
    prior_book = view(shard, "totals()")
    for i,(label,to,data,creates) in enumerate(stages):
        expected_nonce = nonce+i
        assert int(call("eth_getTransactionCount", admin, "latest"),16) == expected_nonce
        estimated = {"from":admin,"data":data,"value":"0x0"}
        if to:
            estimated["to"] = to
        gas = int(call("eth_estimateGas",estimated,"latest"),16)
        buffered = (gas * 125 + 99)//100
        tx = dict(estimated,nonce=hex(expected_nonce),gas=hex(buffered),
                  maxFeePerGas=hex(MAX_FEE),maxPriorityFeePerGas=hex(PRIORITY_FEE))
        tx_hash = call("eth_sendTransaction",tx)
        for _ in range(80):
            receipt = call("eth_getTransactionReceipt",tx_hash)
            if receipt:
                break
            time.sleep(0.25)
        else:
            raise RuntimeError(f"Local receipt unavailable for {label}")
        mined = call("eth_getTransactionByHash",tx_hash)
        assert receipt["status"] == "0x1"
        assert mined["from"].lower() == admin.lower() and int(mined["nonce"],16) == expected_nonce
        assert (mined["to"] or "").lower() == (to or "").lower()
        assert mined["input"].lower() == data.lower() and int(mined["value"],16)==0
        if not to:
            assert receipt["contractAddress"].lower() == creates.lower()
        runtime = call("eth_getCode",creates,"latest") if creates else None
        assert not creates or runtime != "0x"
        result["transactions"].append({"step":label,"nonce":expected_nonce,"to":to,"creates":creates,"valueWei":0,
             "inputBytes":len(data[2:])//2,"inputHash":hash_hex(data),"runtimeHash":hash_hex(runtime) if runtime else None,
             "calldata":data if len(data)<500 else None,"gasEstimate":gas,"exampleGasLimit":buffered,
             "exampleMaxWei":str(buffered*MAX_FEE),"localReceipt":{"transactionHash":tx_hash,
              "blockNumber":int(receipt["blockNumber"],16),"blockHash":receipt["blockHash"],
              "status":1,"gasUsed":int(receipt["gasUsed"],16),"effectiveGasPriceWei":int(receipt["effectiveGasPrice"],16)}})
    assert int(view(factory,"hookCount()"),16)==first_id+2
    assert int(view(factory,"hookIdOf(address)",a),16)==first_id+1
    assert int(view(factory,"hookIdOf(address)",b),16)==first_id+2
    assert int(view(router,"posOf(address)",shard),16)==1
    assert view(shard,"totals()")==prior_book
    result["hookIds"]=[first_id+1,first_id+2]
    result["exampleTotalMaxWei"]=str(sum(int(t["exampleMaxWei"]) for t in result["transactions"]))
    print(json.dumps(result,indent=2))

if __name__ == "__main__":
    main(sys.argv[1])

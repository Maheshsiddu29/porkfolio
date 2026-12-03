"""Collect pinned, read-only Unichain and Sepolia evidence. Requires Foundry cast."""
import csv
import io
import json
import subprocess
from pathlib import Path

UNICHAIN = "https://mainnet.unichain.org"
SEPOLIA = "https://ethereum-sepolia-rpc.publicnode.com"
VAULT = "0x6eAe95ee783e4D862867C4e0E4c3f4B95AA682Ba"
USDC = "0x078D782b760474a361dDA0AF3839290b0EF57AD6"
FACTORY = "0xbAd8b5BDFB2bcbcd78Cc9f1573D3Aad6E865e752"
IMPLEMENTATION = "0x71d7250732591C41D1BdeB1EA0Ee730E138E0c8b"
CREATION = "0xeb188081642ff72e3523f93002047f217e0d5ce8dea45734c1207d64ab7a6d4b"
HIST = "10c32de03bb169f734dfcffea1aa9bc38b108761:data/rc1/historical/"
LIVE = Path("cache/live01/live02-public")


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def rpc(endpoint, method, *params):
    raw = command("cast", "rpc", "--rpc-url", endpoint, "--raw", method, json.dumps(params))
    result = json.loads(raw)
    if result is None:
        raise RuntimeError((endpoint, method, params))
    return result


def call(endpoint, block, address, signature, returns, *args):
    calldata = command("cast", "calldata", signature, *args)
    raw = rpc(endpoint, "eth_call", {"to": address, "data": calldata}, block)
    return command("cast", "decode-abi", f"{signature}({returns})", raw)


def uint(endpoint, block, address, signature, *args):
    return int(call(endpoint, block, address, signature, "uint256", *args).split()[0])


def header(endpoint, block):
    raw = rpc(endpoint, "eth_getBlockByNumber", block, False)
    return {key: raw[key] for key in ("number", "hash", "parentHash", "timestamp")}


assert int(rpc(UNICHAIN, "eth_chainId"), 16) == 130
series = list(csv.DictReader(io.StringIO(command("git", "show", HIST + "vault_share_price.csv"))))
original = json.loads(command("git", "show", HIST + "erc4626_vault_verification.json"))
samples = []
for index in (0, len(series) // 2, len(series) - 1):
    row = series[index]
    block = hex(int(row["block"]))
    h = header(UNICHAIN, block)
    assert h["hash"] == row["block_hash"] and int(h["timestamp"], 16) == int(row["timestamp"])
    values = {
        "assets_per_share_raw": uint(UNICHAIN, block, VAULT, "convertToAssets(uint256)", "1000000"),
        "total_assets_raw": uint(UNICHAIN, block, VAULT, "totalAssets()"),
        "total_supply_raw": uint(UNICHAIN, block, VAULT, "totalSupply()"),
    }
    assert all(v == int(row[k]) for k, v in values.items())
    samples.append({**h, **values})

pin = samples[-1]["number"]
assert samples[-1]["parentHash"] == "0x3a36e471d61565114bd6ac0e4d3f5b2b171190675d85222af4f2cdffa4dfbdc9"
candidate = original["candidates"][0]
assert call(UNICHAIN, pin, VAULT, "asset()", "address").lower() == USDC.lower()
assert call(UNICHAIN, pin, VAULT, "symbol()", "string").strip('"') == "eUSDC-1"
assert uint(UNICHAIN, pin, VAULT, "decimals()") == uint(UNICHAIN, pin, USDC, "decimals()") == 6
assert call(UNICHAIN, pin, FACTORY, "isProxy(address)", "bool", VAULT) == "true"
config = call(UNICHAIN, pin, FACTORY, "getProxyConfig(address)", "(bool,address,bytes)", VAULT)
assert config.startswith(f"(true, {IMPLEMENTATION}, ")
proxy_hash = command("cast", "keccak", rpc(UNICHAIN, "eth_getCode", VAULT, pin))
impl_hash = command("cast", "keccak", rpc(UNICHAIN, "eth_getCode", IMPLEMENTATION, pin))
assert proxy_hash == candidate["code_keccak256"]
assert impl_hash == candidate["euler"]["implementation_code"]["code_keccak256"]
cash = uint(UNICHAIN, pin, VAULT, "cash()")
borrows = uint(UNICHAIN, pin, VAULT, "totalBorrows()")
preview = uint(UNICHAIN, pin, VAULT, "previewRedeem(uint256)", "1000000")
assert cash == int(candidate["euler"]["cash()"])
assert borrows == int(candidate["euler"]["totalBorrows()"])
assert preview == samples[-1]["assets_per_share_raw"]

receipt = rpc(UNICHAIN, "eth_getTransactionReceipt", CREATION)
event = command("cast", "keccak", "ProxyCreated(address,bool,address,bytes)")
proxy_topic = "0x" + VAULT[2:].lower().zfill(64)
creation_log, = (log for log in receipt["logs"] if log["topics"] == [event, proxy_topic])
assert creation_log["address"].lower() == FACTORY.lower()
assert int(receipt["status"], 16) == 1
creation_header = header(UNICHAIN, receipt["blockNumber"])
assert creation_header["hash"] == receipt["blockHash"]
creation_config = command("cast", "decode-abi", "f()(bool,address,bytes)", creation_log["data"]).splitlines()
assert creation_config[0] == "true"

assert int(rpc(SEPOLIA, "eth_chainId"), 16) == 11155111
manifest = json.loads((LIVE / "manifest.json").read_text())
acceptance = json.loads((LIVE / "normal-recycling-50bps-acceptance.json").read_text())
block = hex(manifest["receiptBacked"]["receiptsCheckedAtBlock"])
shard = manifest["contracts"]["shard"]["address"]
factory = manifest["contracts"]["shardFactory"]["address"]
manager = manifest["poolManager"]["address"]
pusd = manifest["tokens"]["fundedAsset"]["address"]
peth_id = manifest["tokens"]["counterAsset"]["claimId"]
zero = "0x" + "0" * 40
assert call(SEPOLIA, block, shard, "sleeve()", "address") == zero
assert call(SEPOLIA, block, factory, "sleeveOf(address)", "address", shard) == zero
assert uint(SEPOLIA, block, factory, "exposureCap(address)", VAULT) == 0
assert uint(SEPOLIA, block, factory, "exposure(address)", VAULT) == 0
assert int(call(SEPOLIA, block, shard, "id0()", "uint256").split()[0]) == int(pusd, 16)
assert call(SEPOLIA, block, factory, "asset()", "address").lower() == pusd.lower()
physical_peth = uint(SEPOLIA, block, manager, "balanceOf(address,uint256)", shard, str(peth_id))
assert physical_peth == acceptance["physicalPETHRaw"]

print(json.dumps({
    "unichain": {
        "rpc": UNICHAIN, "chain_id": 130, "vault": VAULT, "asset": USDC, "asset_and_share_decimals": 6,
        "factory": FACTORY, "pin_implementation": IMPLEMENTATION, "pin_factory_getProxyConfig": config,
        "pin_factory_isProxy": True, "pin_proxy_keccak": proxy_hash, "pin_implementation_keccak": impl_hash,
        "pin_cash_raw": cash, "pin_borrows_raw": borrows, "pin_preview_redeem_one_share_raw": preview,
        "creation_block": creation_header, "creation_receipt": receipt,
        "creation_event_decoded": creation_config, "historical_samples": samples,
    },
    "sepolia": {
        "rpc": SEPOLIA, "chain_id": 11155111, "block": header(SEPOLIA, block), "shard": shard,
        "factory": factory, "funded_asset": pusd, "shard_sleeve": zero, "factory_sleeveOf": zero,
        "factory_euler_address_exposure_cap_raw": 0, "factory_euler_address_exposure_raw": 0,
        "physical_peth_claims_raw": str(physical_peth),
    },
}, indent=2))

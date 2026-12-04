"""Read-only check that every contract in a Porkfolio deployment manifest has the recorded runtime code on Ethereum
Sepolia: the keccak-256 of eth_getCode (and the code size, when recorded) must match on two independent public RPCs
at the same block. Nothing is signed or sent.

Usage: python3 -I script/release02/verify_onchain.py data/router01/release/router02-sepolia.manifest.v2.json
"""
import json, subprocess, urllib.request, sys
RPCS = {'PublicNode': 'https://ethereum-sepolia-rpc.publicnode.com', 'Tenderly': 'https://sepolia.gateway.tenderly.co'}
def rpc(url, m, p):
    r = urllib.request.Request(url, data=json.dumps({'jsonrpc':'2.0','id':1,'method':m,'params':p}).encode(), headers={'Content-Type':'application/json','User-Agent':'porkfolio-release'})
    return json.loads(urllib.request.urlopen(r, timeout=30).read())['result']
m = json.load(open(sys.argv[1]))
entries = []
def walk(o, path):
    if isinstance(o, dict):
        if isinstance(o.get('address'), str) and isinstance(o.get('codeHash'), str):
            entries.append((path, o['address'], o['codeHash'].lower(), o.get('codeSize')))
        for k, v in o.items(): walk(v, path + '.' + k)
walk(m, '')
assert int(rpc(RPCS['PublicNode'], 'eth_chainId', []), 16) == 11155111
n = min(int(rpc(u, 'eth_blockNumber', []), 16) for u in RPCS.values()) - 2
tag = hex(n); bad = 0
for path, addr, h, size in entries:
    codes = {k: rpc(u, 'eth_getCode', [addr, tag]) for k, u in RPCS.items()}
    k = subprocess.run(['cast', 'keccak', codes['PublicNode']], capture_output=True, text=True).stdout.strip().lower()
    ok = k == h and codes['PublicNode'] == codes['Tenderly'] and (size is None or (len(codes['PublicNode']) - 2) // 2 == size)
    bad += not ok
    print(f"{'OK ' if ok else 'BAD'} {path:<45} {addr}")
print(f'block {n}: {len(entries) - bad}/{len(entries)} runtime code hashes match on both RPCs')
sys.exit(1 if bad else 0)

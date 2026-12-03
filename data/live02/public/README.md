# LIVE-02 public evidence (Ethereum Sepolia, chain 11155111)

These files record the public deployment and demonstration of `161f8b405c8dcca6371c63f9ba8c96af8db7b338` on 2026-12-02
and 2026-12-03 (Pacific time).

- **Scope:** 57 transactions between blocks 12,259,328 and 12,262,569; 54 succeeded and 3 reverted. Receipts were
  checked at block 12,262,569.
- **Test tokens:** pUSD and pETH are fixed-supply test tokens with no value.

## Layout

| Path | Contents |
| --- | --- |
| [`execution/manifest.json`](execution/manifest.json) | Receipt-backed deployment manifest (schema v3, `environment: public-testnet`). Every transaction with hash, block, sender, nonce, status and gas, plus contract addresses and code hashes, feeds and parameters. The SDK's [public projection](../../../sdk/src/deployments/live02-sepolia.json) is generated from it. |
| [`execution/ledger.json`](execution/ledger.json) | The operator ledger at the end of the run: stages, attempts, account nonces (public addresses only) |
| `execution/manifest.core.json` | Manifest after the core stage (intermediate) |
| `execution/receipt-<hash>-{primary,independent}.json` | The same receipt read from two independent RPC providers, for 13 demonstration transactions (recoveries and the round-trip sales, recycles and approvals) |
| `execution/settlement-<hash>.json`, `roundtrip-<hash>.json`, `recovery-receipt-reconciliation.json` | Per-transaction reconciliation of reserves, commitments and per-LP credits |
| `execution/dual-commitment-block-12261820.json` | Hook A and Hook B sales open on the shared shard at the same block |
| `execution/normal-recycling-50bps-acceptance.json` | Final recycles of both hooks settled to the three original funders, and end-of-run balances |
| `execution/failed-hook-a-recycle-diagnosis.json`, `original-hook-a-revert-receipts.json` | The two reverted trades. Both were trader slippage limits (`V4TooMuchRequested`, and `V4TooLittleReceived` as reproduced by AUDIT-01). |
| `execution/*-review.json`, `*-preflight.json`, `roundtrip-prebroadcast-failure-*.json` | Operator pre-signing reviews and refusals. Envelopes are unsigned field sets; refusals carry only hashes. |
| `execution/SHA256SUMS` | SHA-256 of every file in `execution/` |
| `00_…` to `02_…` | Token creation: the out-of-gas first attempt (network gas repricing), the retry, and pETH. Stage output and previews. |
| `03_…` to `11_…` `_ledger.json` / `_verification.json` | Per-stage deployment records: receipt, runtime keccak, immutables, initial configuration. `11_register_a_*` records that Hook A's registration went through an unexpected EIP-7702 wallet delegation, which was later revoked. |
| `ledger.json` | Ledger snapshot after the token stage (superseded by `execution/ledger.json`) |

## Provenance of `execution/`

The files in `execution/` are byte-identical copies of the top-level JSON files the operator tooling wrote to
`cache/live01/live02-public/`, which is not version-controlled. Earlier reports (LIQ-01, LEND-01, SDK-03, AUDIT-01) and
the hash inventory `data/liq01/live02-preserved.sha256` cite that cache path. The same file names are here. The
following were deliberately not copied, because they contain local paths or duplicate the above:

- raw forge output (`logs/`);
- previews and prechecks (`preview/`, `precheck/`);
- broadcast copies (`broadcast/`);
- `stage_tokens*.out`.

Check the copies:

```sh
(cd data/live02/public/execution && shasum -a 256 -c SHA256SUMS)
python3 -I script/live02/ledger.py validate --manifest data/live02/public/execution/manifest.json \
  --schema docs/live02/manifest.schema.v3.json      # needs the jsonschema package
npm --prefix sdk run abi:check -- --manifest         # regenerates and compares the SDK projection (also needs jsonschema)
```

The schema's `gasUsed.minimum` is 1, not 21,000, because the trader's EIP-7702 revocation used 19,816 gas under the
network's current schedule.

## What is not here

- **Public LP withdrawals.** Lots mature on 2026-12-04 between 05:12 and 06:41 UTC.
- **Lending.** No lending sleeve is attached to the public shard.
- **Explorer source verification.**

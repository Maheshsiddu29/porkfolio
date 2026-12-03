# Porkfolio

Porkfolio is a shared liquidity reserve for Uniswap v4 custom-curve hooks. LPs deposit into a Rule-X shard; independent
hooks fund quotes from that one reserve; the shard records exactly which LPs funded each quote and settles the proceeds,
or the inventory, back to those original funders. A fair router decides which shard funds each quote, and neither the
trader nor the hook can choose.

> **Testnet demonstration, unaudited.** pUSD and pETH are fixed-supply test tokens with no value. Trades are priced from
> live Chainlink and RedStone USD feeds, but the shard's minimum-deposit, displacement and lock-up checks value pETH at a
> fixed 3,000 USD, not at the market price. At today's prices this admits smaller pETH deposits and lets a pETH-holding
> LP withdraw part of its principal before its 24-hour lock ends. Payouts and accounting are unaffected. This must be
> resolved before any deployment that holds value. See [known limitations](docs/KNOWN_LIMITATIONS.md).

## What is deployed

**LIVE-02, Ethereum Sepolia (chain 11155111).** Two hooks share one shard through the canonical Uniswap v4 PoolManager,
UniversalRouter v2.1.2 and Permit2.

| Contract | Address |
| --- | --- |
| Hook A, `FairShardHook` (exact-input sell, band-edge price) | `0xcac2f07af4687660513483ef4dF6AD38611f4888` |
| Hook B, `ImpactShardHook` (exact-output sell, size-dependent edge, trader limits in hook data) | `0x586768A703150915cf8065f0fCb21f9978750888` |
| Shared shard (`RuleXShard` clone) | `0xEfE420a72F39A365f1583Fff8539674F8f08be06` |
| `ShardFactory` / `FairRouter` / `PriceRiskAdapter` / `ClaimGateway` | `0xf581662414Da28C6f6857412264bA61A42103CA8` / `0x27E50cFb75CF66eA57623814efeA0a824123fD1c` / `0x2BCCf8a0D2e2f22a939AfE2C8Ef8aeB88cc59629` / `0x4B293c106efaDFF1eA599b625ee872093a53F1b4` |
| pUSD (6 decimals) / pETH (18 decimals) test tokens | `0x49d5E60035e13b3736e5D26ef7ecEAbA52f9cC39` / `0x38293A5D8A879Af5e2Eb2D3eb80121CA82f6acC1` |

The complete list with runtime code hashes is the [public manifest](sdk/src/deployments/live02-sepolia.json).

**What ran publicly (2026-12-02 to 2026-12-03, blocks 12,259,328 to 12,262,569).** 57 transactions, 54 succeeded:

- deployment and hook registration;
- three LP deposits (10,000, 20,000 and 100,000 pUSD);
- a router join;
- Hook A and Hook B sales open on the same shard at the same time;
- recycles settled to the three original funders;
- two in-kind recoveries after the 600-second quote lifetime.

The three reverts were an out-of-gas token creation (the network's new gas schedule) and two trader slippage limits
doing their job. **Not yet run publicly:** LP withdrawals, which the 86,400-second lot allows from 2026-12-04
05:12–06:41 UTC. Lending is implemented, but no lending sleeve is attached to the public shard. [Public
evidence](data/live02/public/README.md)

## Source provenance

| | Revision |
| --- | --- |
| Deployed bytecode built from | `161f8b405c8dcca6371c63f9ba8c96af8db7b338` (the manifest's `sourceCommit`) |
| Lineage of that source | RC2 router and hook (`6f29761`) + GAS-01 packed Rule-X ledger + `ImpactShardHook`, `ClaimGateway`, demo token (LIVE-01/LIVE-02) |
| Submission revision | The commit that contains this README. It adds the SDK, the live app, reports and evidence only. `src/`, `lib/`, `foundry.toml`, `foundry.lock`, `remappings.txt` and `.gitmodules` are identical to `161f8b4`. |

To check: `git diff --stat 161f8b4 -- src lib foundry.toml foundry.lock remappings.txt .gitmodules` prints nothing.
Then `forge build && npm --prefix sdk ci && npm --prefix sdk run abi:check` compares the local artifacts with the
pinned runtime fingerprints.

## Run it

- [Development](docs/DEVELOPMENT.md): build, tests, fork suites, SDK and both frontends.
- [SDK](sdk/README.md): verifies the deployment against the manifest, then reads, quotes and prepares unsigned
  UniversalRouter requests.
- [Live app](frontend/rc1-dashboard/README.md): live Sepolia dashboard, wallet approvals and the two hooks' trades.
  The RC1 replay pages show recorded local data and are labelled as such.

## Evidence and limitations

- [Status](docs/STATUS.md): which validation covers what, and its result.
- [Known limitations](docs/KNOWN_LIMITATIONS.md): including the independent review's open findings. The most
  important is a router liveness flaw (A01-H1): someone with nine shards can halt new routed sales until they are
  evicted.
- [Independent review (AUDIT-01)](docs/audit/AUDIT01_INDEPENDENT_REVIEW.md): an engineering review, not a formal audit.
- [Architecture](docs/ARCHITECTURE.md).

Earlier generations, research and the original reports are kept in the local `Porkfolio-Archive` and in Git history.

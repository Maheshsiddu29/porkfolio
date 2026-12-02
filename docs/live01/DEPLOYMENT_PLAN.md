# LIVE-01 — Deployment plan

**Nothing has been deployed or broadcast to any public network.** Every address below that is not a pre-existing
network contract comes from a local anvil fork and will be different on a public deployment.

## 1. What gets deployed

All by one deployer account in one `deploy()` stage of `script/live01/Live01Deploy.s.sol`, from the production artifacts
in `out/` (never `new`), in this order (`Live01System._deploy`):

| # | Contract | How | Constructor arguments (RC2 parameters) |
| --- | --- | --- | --- |
| 1 | `RuleXShard` implementation | CREATE | PoolManager, predicted factory (deployer nonce + 2), id(USDC), id(WETH), pendCap 2, minValue 1e27 |
| 2 | `LendingSleeve` implementation | CREATE | PoolManager, predicted factory, USDC (required by the factory; no sleeve is ever created) |
| 3 | `ShardFactory` | CREATE (address checked against the prediction) | PoolManager, USDC, #1, #2 |
| 4 | `FairRouter` | CREATE | factory, depth 12, minWeight 1,000 USDC |
| 5 | `PriceRiskAdapter` | CREATE (constructor reads feed decimals; reverts on a bad configuration) | source 0 = Chainlink (USDC, ETH), source 1 = RedStone (USDC, ETH), deviations/ages per `NETWORK_ORACLE_VERIFICATION.md` §4, USDC/WETH 6/18, sequencer feed (see D-1), minSources 2 |
| 6 | `ClaimGateway` | CREATE | PoolManager |
| 7 | `FairShardHook` (hook A) | CREATE2 via `0x4e59…956C`, salt mined so the address ends in permission bits `0x888` | PoolManager, factory, router, adapter, maxLegs 8, maxVisits 12, maxUncertainty 20,000 pips, edge 0, USDC, WETH |
| 8 | `ImpactShardHook` (hook B) | CREATE2, mined salt | PoolManager, factory, router, adapter, [8, 12, 20,000], [10, 40, 10,000e6, 200], USDC, WETH |
| 9 | `registerHook(A)`, `registerHook(B)` | calls on the factory | ids 1 and 2 |
| 10 | `initialize(keyA)`, `initialize(keyB)` | calls on the PoolManager | (USDC, WETH, fee 0, tickSpacing 60, hook), sqrtPrice 2^96 |
| 11 | `createShard(32, true, 0)` | call on the factory | demo shard accepting every registered hook; curator = deployer |

Deterministic: given the deployer address and its nonce, every CREATE address is fixed; hook salts are mined
deterministically from the hook bytecode and arguments (`HookMiner.find`), so a re-run with the same inputs reproduces the
same hook addresses as long as they hold no code.

## 2. Safety gates in the scripts

| Gate | Where |
| --- | --- |
| Read-only by default: `preflight()` and `verify()` simulate only | `Live01Deploy` |
| Chain id must equal the selected network's | `_config`, `_preflight`, `_verify` |
| PoolManager runtime must equal the pinned build (immutable masked) | `_preflight` |
| USDC 6 / WETH 18 decimals, USDC < WETH, CREATE2 deployer, Permit2 and UniversalRouter (with matching `poolManager()`) present | `_preflight` |
| Every feed present, positive, not in the future, within its max age | `_preflight` |
| The configuration hash the owner approved must be supplied (`LIVE01_APPROVED_CONFIG`) | `_authorize` |
| `local-fork` only on an anvil node; `public-testnet` refused on anvil and requires a second, separate approval of the same hash (`LIVE01_PUBLIC_BROADCAST_APPROVED`) | `_authorize`, `_isAnvil` |
| The broadcast signer is exactly `LIVE01_SIGNER` (forge fails if that account is not available) | `vm.startBroadcast(signer)` |
| Post-deploy verification: runtime equal to twins built from the same artifacts and arguments (factory: masked artifact), immutables, hook bits `0x888`, hook ids 1/2, pools initialized, shard `acceptAll`, runtimes of A and B differ | `_verify` (runs after `stopBroadcast`; twins are simulation-only) |
| Manifest written only after verification; no keys in it | `_writeManifest` |
| No private key is read or printed by the repository's scripts; keys stay in forge's keystore (`--account`) | — |
| The rehearsal driver refuses non-loopback RPCs | `rehearse-local.sh` |

## 3. Owner decisions required before any public transaction

| Id | Decision | Options and recommendation |
| --- | --- | --- |
| **D-1** | Network and the sequencer-feed policy | **(a) Ethereum Sepolia** — meets the RC2 oracle policy as written (L1; Chainlink + RedStone, both provider-listed, minSources 2). **Recommended.** (b) Unichain Sepolia with `sequencerFeed = address(0)`: every other check verified, but no public L2 testnet has a provider-listed uptime feed, so this drops the RC2 sequencer rule. Choosing (b) is a policy weakening that only the owner can approve. |
| **D-2** | UniversalRouter version | Confirm the canonical v2.1.2 routers from Uniswap's `deployments.json` (Unichain Sepolia `0xDf38…7E95`, Ethereum Sepolia `0x7E4f…43f3`), now wired into the scripts; the fork lifecycle and the rehearsal passed through them |
| **D-3** | Admission thresholds | Keep RC2 (minValue 1,000 USD per deposit; router minWeight 1,000 USDC of capacity, i.e. ≥ 1,111.12 USDC deposited in a shard before it can be routed) — needs the test USDC in §5 — or approve smaller testnet thresholds (a deployment parameter, not a code change; it weakens slot-squatting resistance). Not changed here. |
| **D-4** | Deployer / curator / admin account | A fresh testnet-only EOA held by the owner in a forge keystore; it becomes factory admin and the demo shard's curator. Recommend separate LP and trader accounts (three LPs, one trader) to show attribution. |
| **D-5** | Hook registration | Register exactly hooks A and B (permanent). |
| **D-6** | Hook B schedule | 10 pips + 40 pips per 10,000 USDC, cap 200 pips (demonstration values). |
| **D-7** | Demonstration timing | Real time only: deposits activate after 12 s; quotes recoverable after 600 s; principal exits after 86,400 s. Plan two sessions ≥ 24 h apart, or exit with a deposit made ≥ 24 h earlier. |
| **D-8** | Publication | Whether the manifest, addresses and explorer links may be published after deployment (publication is a separate approval). |
| **D-9** | Chronicle | Not used. Using it would add `selfKiss` transactions to a third-party contract. |

## 4. Gas (receipt gas, anvil fork of Unichain Sepolia at 69,343,252)

From `data/live01/rehearsal-unichain-sepolia/receipts.md` (commit `4dacd67`, canonical UniversalRouter v2.1.2). Receipt gas includes the 21,000 intrinsic gas and calldata; on Unichain an L1 data fee is
charged on top and is **not** captured by anvil. The deployed builds are the `foundry.toml` production profile (shard at
200 runs; hooks, router, factory, sleeve, adapter, gateway at 44,444,444), taken from `out/` artifacts: hook A
10,165 B, hook B 10,820 B, router 8,192 B, factory 5,470 B, sleeve 15,553 B, adapter 5,581 B, gateway 2,942 B, shard
21,366 B. These trade figures are receipt gas through the UniversalRouter and are **not comparable** with GAS-01's W1
(727,766, call-frame gas of a 16-LP, 31-lot cell measured with the builds created inside the test, the router at 200
runs).

| Stage | Transactions | Receipt gas |
| --- | --- | ---: |
| deploy (8 creations + 2 registrations + 2 pool initializations + shard) | 13 | 18,373,609 |
| LP deposit (approve, mintClaims, 6909 approve, deposit) | 4 each | 410,714 – 513,313 |
| join router | 1 | 275,277 |
| trader Permit2 approvals | 4 | 196,494 |
| hook A sell via UniversalRouter | 1 | 558,237 |
| hook B sell via UniversalRouter | 1 | 468,415 – 483,114 |
| recycle A / recycle B | 1 each | 343,792 / 333,740 |
| recover after TTL | 1 | 89,749 |
| LP exit (redeem, approvals, redeemClaims ×2) | 5 each | 354,901 – 378,901 |
| **all 51 transactions** | 51 | **23,552,759** |

## 5. Funding and test assets

Native gas, at prices read on 2026-12-02 (Unichain Sepolia 0.0015 gwei; Ethereum Sepolia base fee 8 wei, which is
unusually low and volatile):

| Account | Gas (receipt) | Unichain Sepolia at 0.0015 gwei | Ethereum Sepolia at 20 gwei (planning value) | Recommended funding |
| --- | ---: | ---: | ---: | --- |
| Deployer | ≈ 18.7 M (deploy + join) | 0.000028 ETH + L1 data fee | 0.37 ETH | Unichain 0.02 ETH; Sepolia 0.5 ETH |
| Each LP (deposit + exit) | ≈ 0.9 M | negligible | 0.018 ETH | 0.01 / 0.05 ETH each |
| Trader (approvals, 3 sells, 2 recycles, 1 recover) | ≈ 2.5 M | negligible | 0.05 ETH | 0.01 / 0.1 ETH |

Test tokens with the RC2 thresholds (D-3):

| Account | USDC | WETH |
| --- | ---: | ---: |
| LP 1 / 2 / 3 (at least 1,000 USD each; at least 1,111.12 USDC in total for the shard to join the router) | 1,000 / 1,000 / 1,000 (minimum demo) | 0 |
| Trader (sells ≈ 0.2 WETH via A, 2 × ≈ 150 USDC via B; recycles need ≈ the sold USDC plus the spread) | 500 | 0.5 |
| **Total** | **3,500 test USDC** | **0.5 WETH** (wrap ETH) |

Faucet availability and limits for these amounts were not verified (Circle's faucet is rate-limited per address). If
the owner cannot obtain ~3,500 test USDC, D-3 decides between waiting, a single-LP demonstration (≥ 1,112 USDC), or
smaller testnet thresholds.

## 6. Commands (for the owner; not run publicly)

```sh
# 0. Read-only preflight; prints the config hash to approve.
LIVE01_NETWORK=ethereum-sepolia forge script script/live01/Live01Deploy.s.sol:Live01Deploy \
  --sig "preflight()" --rpc-url $RPC
# 1. Deploy (requires both approvals of the printed hash and the keystore account).
LIVE01_NETWORK=ethereum-sepolia LIVE01_ENV=public-testnet LIVE01_SIGNER=$DEPLOYER \
LIVE01_APPROVED_CONFIG=$HASH LIVE01_PUBLIC_BROADCAST_APPROVED=$HASH \
LIVE01_MANIFEST=cache/live01/public/manifest.json LIVE01_SOURCE_COMMIT=$(git rev-parse HEAD) \
forge script script/live01/Live01Deploy.s.sol:Live01Deploy --sig "deploy()" \
  --rpc-url $RPC --account <keystore name> --sender $DEPLOYER --broadcast --slow
# 2. Verify (simulation).
... --sig "verify()" --rpc-url $RPC
```

Every later stage (`lpDeposit`, `joinRouter`, `traderApprove`, `swapA`, `swapB`, `recycle`, `recover`, `lpRedeem`) uses
the same environment with `LIVE01_SIGNER` set to that stage's account; `TRANSACTION_RUNBOOK.md` lists them in order.

## 7. Approval checkpoint

**Stopped here. No public transaction has been sent.** To proceed, the owner approves, in writing:

1. **D-1 network**: Ethereum Sepolia (recommended; policy met) or Unichain Sepolia (requires approving the missing
   sequencer feed as a policy deviation).
2. **The exact configuration hash** printed by `preflight()` at deployment time. At `4dacd67` they are
   Unichain Sepolia `0x08f2ad4710a52013d970255edf66cf21fc45bf63a3d13e7ea5e819517502a8ec` and Ethereum Sepolia
   `0xe27cd651317855097244e779c5342bcc1ae9c3b1d2c358905cb8408590e8bc04`. Any change to addresses or parameters changes
   the hash, and the scripts then refuse.
3. **D-3 thresholds** and the test-asset plan in §5.
4. **D-4 accounts**: deployer, three LPs, trader (testnet-only keys in forge keystores; never in this repository).
5. The transaction list in `TRANSACTION_RUNBOOK.md`: phase 1 (13 deployment transactions by the deployer), phase 2
   (4 per LP), phase 3 (1), phase 4 (4 approvals + 5 router trades + 1 recovery), phase 5 (up to 5 per LP, not before
   86,400 s after each deposit), 51 transactions in total for the full demonstration.
6. **D-8**: whether the resulting manifest and explorer links may be published.

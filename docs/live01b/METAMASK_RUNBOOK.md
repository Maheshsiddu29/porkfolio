# LIVE-01B — MetaMask-compatible transaction runbook (Ethereum Sepolia, demo assets)

**Proposed, not executed on any public network.** Every transaction below ran on a local anvil fork of Ethereum Sepolia
(block 12,255,388) in `script/live01/rehearse-demo.sh`; gas is that rehearsal's receipt gas
(`data/live01b/rehearsal-ethereum-sepolia-demo/receipts.md`). Public addresses, gas and timing will differ. Expected
outcomes are checks to make, not recorded receipts.

## 0. Wallet setup

1. MetaMask → network **Sepolia** (chain id 11155111, built in; explorer `https://sepolia.etherscan.io`).
2. Five accounts: **D** deployer/treasury, **L1**, **L2**, **L3** LPs, **T** trader. Testnet-only; never reuse keys that
   hold value; never paste a seed phrase or private key into any tool, file or chat.
3. Fund with Sepolia ETH (§4). No test USDC or WETH is needed: D receives the whole pUSD and pETH supplies at deployment.
4. Settings → Advanced → **Show hex data: on** (needed only for route B below).
5. After deployment, import the two tokens in every account (Import tokens → address from the manifest; symbols
   `pUSD` (6) and `pETH` (18)). They show as test tokens with no value.

## 1. Two ways to sign each stage

Every stage is a function of `script/live01/Live01Deploy.s.sol`; the environment is the same for all of them:

```sh
export LIVE01_NETWORK=ethereum-sepolia-demo LIVE01_MANIFEST=cache/live01/public/manifest.json
export LIVE01_APPROVED_CONFIG=<hash approved by the owner> LIVE01_SOURCE_COMMIT=$(git rev-parse HEAD)
RPC=<Sepolia RPC>
```

**Route A — forge signs through MetaMask (`--browser`).** Forge opens a local page; MetaMask asks to confirm each
transaction.

```sh
LIVE01_ENV=public-testnet LIVE01_PUBLIC_BROADCAST_APPROVED=<same hash> LIVE01_SIGNER=<account> \
forge script script/live01/Live01Deploy.s.sol:Live01Deploy --sig "<stage>" <args> \
  --rpc-url $RPC --broadcast --slow --browser --sender <account>
```

**Route B — MetaMask alone, hex data.** Print the exact transactions without sending anything, then send each from
MetaMask: Send → paste **to** → amount **0** → Hex data → paste **data** → review → Confirm. Run the printer
immediately before sending (swap limits and deadlines are computed from the current block).

```sh
LIVE01_EMIT_CALLDATA=true LIVE01_SIGNER=<account> \
forge script script/live01/Live01Deploy.s.sol:Live01Deploy --sig "<stage>" <args> --rpc-url $RPC
# prints, per transaction: "TX from <account>", "to <address>", "value 0, hex data:" and the data
```

Route B was exercised in the rehearsal: a hook B sale printed in calldata mode and sent raw with
`cast send <to> <data>` (what MetaMask's hex-data send does) succeeded (`16_metamask_raw_send.json`).
Route A (`--browser`) was **not** exercised here (no wallet in this environment); it is forge's standard browser
wallet. Contract creation (stage `deploy()`) needs route A or a forge keystore (`--account`); MetaMask's send form cannot
create contracts.

## 2. Transactions

| # | Account | Stage | Target | Function | Receipt gas | Status |
| --- | --- | --- | --- | --- | ---: | --- |
| 1 | D | `deploy` | (create) pUSD | `—` | 1,006,236 | ok |
| 2 | D | `deploy` | (create) pETH | `—` | 1,006,260 | ok |
| 3 | D | `deploy` | (create) shardImplementation | `—` | 4,695,199 | ok |
| 4 | D | `deploy` | (create) sleeveImplementation | `—` | 3,413,172 | ok |
| 5 | D | `deploy` | (create) shardFactory | `—` | 1,282,604 | ok |
| 6 | D | `deploy` | (create) fairRouter | `—` | 1,814,305 | ok |
| 7 | D | `deploy` | (create) priceRiskAdapter | `—` | 1,317,419 | ok |
| 8 | D | `deploy` | (create) claimGateway | `—` | 685,607 | ok |
| 9 | D | `deploy` | (create) hookA_FairShardHook | `—` | 2,260,964 | ok |
| 10 | D | `deploy` | (create) hookB_ImpactShardHook | `—` | 2,406,873 | ok |
| 11 | D | `deploy` | shardFactory | `registerHook` | 92,505 | ok |
| 12 | D | `deploy` | shardFactory | `registerHook` | 75,405 | ok |
| 13 | D | `deploy` | PoolManager | `initialize` | 51,739 | ok |
| 14 | D | `deploy` | PoolManager | `initialize` | 51,739 | ok |
| 15 | D | `deploy` | shardFactory | `createShard` | 227,574 | ok |
| 16 | D | `fund_lp1` | pUSD | `transfer` | 51,138 | ok |
| 17 | D | `fund_lp2` | pUSD | `transfer` | 51,126 | ok |
| 18 | D | `fund_lp3` | pUSD | `transfer` | 51,138 | ok |
| 19 | D | `fund_trader` | pUSD | `transfer` | 51,138 | ok |
| 20 | D | `fund_trader` | pETH | `transfer` | 51,162 | ok |
| 21 | L1 | `lp1_deposit` | pUSD | `approve` | 45,867 | ok |
| 22 | L1 | `lp1_deposit` | claimGateway | `mintClaims` | 91,256 | ok |
| 23 | L1 | `lp1_deposit` | PoolManager | `approve` | 46,926 | ok |
| 24 | L1 | `lp1_deposit` | shard | `deposit` | 321,727 | ok |
| 25 | L2 | `lp2_deposit` | pUSD | `approve` | 45,867 | ok |
| 26 | L2 | `lp2_deposit` | claimGateway | `mintClaims` | 74,144 | ok |
| 27 | L2 | `lp2_deposit` | PoolManager | `approve` | 46,926 | ok |
| 28 | L2 | `lp2_deposit` | shard | `deposit` | 219,140 | ok |
| 29 | L3 | `lp3_deposit` | pUSD | `approve` | 45,867 | ok |
| 30 | L3 | `lp3_deposit` | claimGateway | `mintClaims` | 74,156 | ok |
| 31 | L3 | `lp3_deposit` | PoolManager | `approve` | 46,926 | ok |
| 32 | L3 | `lp3_deposit` | shard | `deposit` | 219,140 | ok |
| 33 | D | `join_router` | fairRouter | `join` | 275,289 | ok |
| 34 | T | `trader_approve` | pUSD | `approve` | 45,807 | ok |
| 35 | T | `trader_approve` | pETH | `approve` | 45,831 | ok |
| 36 | T | `trader_approve` | Permit2 | `approve` | 47,602 | ok |
| 37 | T | `trader_approve` | Permit2 | `approve` | 47,626 | ok |
| 38 | T | `swap_hookA` | UniversalRouter v2.1.2 | `execute` | 566,426 | ok |
| 39 | T | `swap_hookB` | UniversalRouter v2.1.2 | `execute` | 457,594 | ok |
| 40 | T | `recycle_hookA` | UniversalRouter v2.1.2 | `execute` | 329,544 | ok |
| 41 | T | `recycle_hookB` | UniversalRouter v2.1.2 | `execute` | 312,982 | ok |
| 42 | T | `swap_hookB_2` | UniversalRouter v2.1.2 | `execute` | 489,393 | ok |
| — | T | `metamask_raw_send` (route B) | UniversalRouter v2.1.2 | `execute` (hook B sale, quote 3) | 423,356 | ok |
| 43 | T | `recover_hookB_2` | shard | `recover` | 92,639 | ok |
| 44 | T | `recover_hookB_3` | shard | `recover` | 91,661 | ok |
| 45 | L1 | `lp1_exit` | shard | `redeem` | 127,136 | ok |
| 46 | L1 | `lp1_exit` | PoolManager | `approve` | 46,938 | ok |
| 47 | L1 | `lp1_exit` | claimGateway | `redeemClaims` | 73,370 | ok |
| 48 | L1 | `lp1_exit` | PoolManager | `approve` | 46,974 | ok |
| 49 | L1 | `lp1_exit` | claimGateway | `redeemClaims` | 73,406 | ok |
| 50 | L2 | `lp2_exit` | shard | `redeem` | 127,136 | ok |
| 51 | L2 | `lp2_exit` | PoolManager | `approve` | 46,938 | ok |
| 52 | L2 | `lp2_exit` | claimGateway | `redeemClaims` | 73,358 | ok |
| 53 | L2 | `lp2_exit` | PoolManager | `approve` | 46,974 | ok |
| 54 | L2 | `lp2_exit` | claimGateway | `redeemClaims` | 73,394 | ok |
| 55 | L3 | `lp3_exit` | shard | `redeem` | 103,136 | ok |
| 56 | L3 | `lp3_exit` | PoolManager | `approve` | 46,938 | ok |
| 57 | L3 | `lp3_exit` | claimGateway | `redeemClaims` | 68,570 | ok |
| 58 | L3 | `lp3_exit` | PoolManager | `approve` | 46,974 | ok |
| 59 | L3 | `lp3_exit` | claimGateway | `redeemClaims` | 68,606 | ok |

60 transactions, all succeeded: 59 signed by forge plus 1 raw hex-data send; total receipt gas **26,216,843**. The
hex-data sale (row —, hook B quote 3) and row 44 (`recover_hookB_3`, which settles that quote) are an optional pair: the
plan without the hex-data demonstration is 58 transactions and 25,701,826 receipt gas. (Erratum: an earlier version of
the approval package said 59, or 60 with the optional send; row 44 depends on the optional send.)

Preconditions and checks by stage:

| Stage | Before | After (check) | Refusals to expect |
| --- | --- | --- | --- |
| `preflight()` (read-only) | — | prints chain, sequencer status (none, L1) and the config hash to approve | stale feed → wait for the next push |
| `deploy()` | owner approved the hash; D funded | manifest written with `verified: true`; pUSD/pETH supplies at D; two pools initialized; hooks ids 1 and 2 | `NotApproved(...)`, `WrongChain`, `WrongCode(...)` |
| `verify()` (read-only) | manifest | `verified ethereum-sepolia-demo` | any mismatch reverts — stop |
| `distribute(to, usd, eth)` | D holds the supplies | recipient balances; total supply unchanged | — |
| `lpDeposit(a0)` | LP holds ≥ a0 pUSD; a0 ≥ 1,000 pUSD | shard claims += a0; `lpState` free0 = a0; lot expires +86,400 s | `BelowMinimum`, `ShardFull` |
| `joinRouter()` | ≥ 12 s after the last deposit; shard capacity ≥ 1,000 pUSD | router `Joined`; `isActive(shard)` | `BelowMinWeight` |
| `traderApprove(maxU, maxW, ttl)` | T holds pUSD and pETH | Permit2 allowances to the UniversalRouter | — |
| `swapA(aIn, minOut, ttl)` | both feeds fresh | T +q pUSD; shard has (A,1) filled; parts exact | `V4TooLittleReceived`, `TransactionDeadlinePassed`, adapter refusals |
| `swapB(q, maxIn, ttl)` | both feeds fresh | T −aIn pETH, +q pUSD; (B,1) filled **in the same shard** | `Slippage`, `Expired`, `V4TooMuchRequested`, `SizeLimit` |
| `recycle(which, k, maxIn, ttl)` | quote filled | funders credited pUSD pro rata; quote closed | `Slippage`, deadline |
| `recover(which, k)` | > 600 s after the sale | funders credited pETH in kind | `Deadline` before the TTL |
| `lpRedeem(1e6)` | **≥ 86,400 s after the LP's last deposit** | LP holds pUSD (+ pETH from recoveries) as tokens again | before the lot: pays only the value above the floor |

## 3. Timing (real time on the public network)

| Wait | Why |
| --- | --- |
| ≥ 12 s after deposits, before `joinRouter` | pending tranches activate after 12 s |
| sales, recycles: within one feed-freshness window | Chainlink ETH/USD on Sepolia: 1 h heartbeat (max age 5,400 s); RedStone 6 h (23,400 s) |
| recycle within 600 s of the sale, or `recover` after it | quote TTL |
| exits ≥ 86,400 s after each LP's deposit | lot tenure; use a deposit that has matured — never shift time |

So the demonstration spans two sessions at least 24 h apart: session 1 = deploy … recover; session 2 = exits and
reconciliation.

## 4. Sepolia ETH required

| Account | Receipt gas in the rehearsal | at 1 gwei | at 10 gwei | at 30 gwei | Recommended funding |
| --- | ---: | ---: | ---: | ---: | --- |
| D | 20,918,592 | 0.0209 ETH | 0.2092 ETH | 0.6276 ETH | 0.75 ETH |
| L1 | 873,600 | 0.0009 ETH | 0.0087 ETH | 0.0262 ETH | 0.05 ETH |
| L2 | 753,877 | 0.0008 ETH | 0.0075 ETH | 0.0226 ETH | 0.05 ETH |
| L3 | 720,313 | 0.0007 ETH | 0.0072 ETH | 0.0216 ETH | 0.05 ETH |
| T | 2,950,461 | 0.0030 ETH | 0.0295 ETH | 0.0885 ETH | 0.15 ETH |
| **total** | **26,216,843** | **0.0262 ETH** | **0.2622 ETH** | **0.787 ETH** | **1.05 ETH** |

Ethereum Sepolia's base fee read on 2026-12-02 was 9 wei (gas price 11 wei), which would make the whole demonstration cost far below 0.001 ETH; Sepolia fees are volatile, so the recommendation covers 30 gwei with margin. Gas per account comes from the rehearsal's receipts (deployment includes both demo tokens, the 13 system transactions, four `distribute` transfers and `joinRouter` for D). T's figure and the total include the optional hex-data pair (423,356 + 91,661 = 515,017 gas).
Faucet limits were not verified.

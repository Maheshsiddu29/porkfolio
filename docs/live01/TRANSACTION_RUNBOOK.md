# LIVE-01 — Transaction-by-transaction runbook (proposed, not executed)

**Status: proposed for owner approval. Nothing here has been sent to a public network.** Every step was executed on a
local anvil fork of Unichain Sepolia (pin 69,343,252) by `script/live01/rehearse-local.sh`; the receipt gas below is
from that rehearsal (`data/live01/rehearsal-unichain-sepolia/receipts.md`). A public run will produce different
addresses, gas within a few percent, and an L1 data fee on Unichain that anvil does not charge. Expected outcomes are
conditions to check, not recorded receipts.

Network-specific values (`$NET`, addresses) come from `Live01System.unichainSepolia()` / `ethereumSepolia()`; the
choice between them is decision D-1 of `DEPLOYMENT_PLAN.md`. Every stage runs:

```sh
LIVE01_NETWORK=$NET LIVE01_ENV=public-testnet LIVE01_SIGNER=<role address> \
LIVE01_APPROVED_CONFIG=$HASH LIVE01_PUBLIC_BROADCAST_APPROVED=$HASH LIVE01_MANIFEST=$MANIFEST \
forge script script/live01/Live01Deploy.s.sol:Live01Deploy --sig "<stage>" <args> \
  --rpc-url $RPC --account <keystore of that role> --sender <role address> --broadcast --slow
```

Roles: **D** deployer (factory admin, shard curator), **L1–L3** liquidity providers, **T** trader, **X** anyone.

## Phase 0 — verification (read-only, no transactions)

| # | Action | Check |
| --- | --- | --- |
| 0.1 | `preflight()` | chain id; PoolManager runtime = pinned build (masked); USDC 6 / WETH 18; Permit2, UniversalRouter v2.1.2 with matching `poolManager()`, CREATE2 deployer present; all four feeds positive and within max age. **If the RedStone USDC leg is older than ~20,000 s, wait for its next 6 h push.** Record the printed config hash; the owner approves exactly that hash |
| 0.2 | Fund accounts (outside the repository) | D, L1–L3, T hold native ETH (§5 of the plan); L1–L3 hold ≥ 1,000 test USDC each; T holds ≥ 500 test USDC and ≥ 0.5 ETH to wrap |

## Phase 1 — deployment (role D, stage `deploy()`, 13 transactions)

| # | Target.method | Inputs | Preconditions | Postconditions / events | Fails if | Receipt gas |
| --- | --- | --- | --- | --- | --- | ---: |
| 1.1 | CREATE `RuleXShard` (implementation) | PoolManager, predicted factory, ids, pendCap 2, minValue 1e27 | D's nonce known | code at predicted address; `initialized = true` | out of gas | 4,694,971 |
| 1.2 | CREATE `LendingSleeve` (implementation) | PoolManager, predicted factory, USDC | — | code | — | 3,413,160 |
| 1.3 | CREATE `ShardFactory` | PoolManager, USDC, 1.1, 1.2 | 1.1/1.2 name this address | address = prediction; `admin = D` | `BadImplementation` (nonce moved) | 1,282,592 |
| 1.4 | CREATE `FairRouter` | factory, 12, 1,000e6 | — | code | — | 1,814,305 |
| 1.5 | CREATE `PriceRiskAdapter` | two sources, pair, decimals, sequencer (D-1), minSources 2 | feeds answer `decimals()` | `configVersion` set | `InvalidConfig` | 1,317,123 |
| 1.6 | CREATE `ClaimGateway` | PoolManager | — | code | — | 685,595 |
| 1.7 | CREATE2 deployer → `FairShardHook` | mined salt + init code | hook address free | address low bits `0x888` | wrong salt (address mismatch revert in script) | 2,260,712 |
| 1.8 | CREATE2 deployer → `ImpactShardHook` | mined salt + init code | — | bits `0x888` | — | 2,406,621 |
| 1.9 | `ShardFactory.registerHook(A)` | hook A | caller = admin | `HookRegistered(A, 1)` | `NotAdmin`, `HookExists` | 92,505 |
| 1.10 | `ShardFactory.registerHook(B)` | hook B | — | `HookRegistered(B, 2)` | — | 75,405 |
| 1.11 | `PoolManager.initialize(keyA, 2^96)` | (USDC, WETH, 0, 60, A) | pool absent | `Initialize` event, pool id A | already initialized; hook address bits invalid | 51,523 |
| 1.12 | `PoolManager.initialize(keyB, 2^96)` | (USDC, WETH, 0, 60, B) | — | pool id B | — | 51,523 |
| 1.13 | `ShardFactory.createShard(32, true, 0)` | — | — | `ShardCreated(shard, D, 32, 0)`; `acceptAll` | — | 227,574 |
| 1.14 | `verify()` (simulation) and manifest | — | — | `verified = true` in the manifest | any mismatch reverts; do not continue | — |

## Phase 2 — liquidity (roles L1–L3, stage `lpDeposit(uint256)`, 4 transactions each)

Amounts in the rehearsal: 10,000 / 20,000 / 30,000 USDC. Minimum per deposit: 1,000 USD of value (RC2 minValue).

| # | Target.method | Inputs | Preconditions | Postconditions / events | Fails if | Receipt gas |
| --- | --- | --- | --- | --- | --- | ---: |
| 2.1 | `USDC.approve(gateway, a0)` | exact amount | LP holds a0 USDC | allowance | — | 55,449 |
| 2.2 | `ClaimGateway.mintClaims(USDC, a0, LP)` | — | 2.1 | LP holds a0 ERC-6909 claims (id = USDC address); `ClaimsMinted` | allowance or balance short (unlock reverts) | 89,211 (first LP 89,223) |
| 2.3 | `PoolManager.approve(shard, idUSDC, a0)` | exact amount | — | `Approval` (ERC-6909) | — | 46,914 |
| 2.4 | `RuleXShard.deposit(a0, 0)` | — | value ≥ minValue; < 32 accounts | shard claims += a0; `Deposited`; lot expires in 86,400 s; capacity active after 12 s | `BelowMinimum`, `ShardFull`, `PendingCap`, `LotCap` | 219,140 (first LP 321,727) |
| 2.5 | Check | `shard.totals()`, `PoolManager.balanceOf(shard, idUSDC)` | — | claims = backing; each LP's `lpState` | — | — |

## Phase 3 — routing (role X)

| # | Target.method | Preconditions | Postconditions | Fails if | Receipt gas |
| --- | --- | --- | --- | --- | ---: |
| 3.1 | Wait ≥ 12 s after the last deposit (real time) | — | capacity active | — | — |
| 3.2 | `FairRouter.join(shard)` | `routerWeight() ≥ 1,000e6` (≥ 1,111.12 USDC deposited) | `Joined(shard, pos, pass)` | `BelowMinWeight`, `AlreadyMember` | 275,277 |

## Phase 4 — trades (role T)

`traderApprove(maxU, maxW, ttl)`: `USDC.approve(Permit2)`, `WETH.approve(Permit2)`, `Permit2.approve(USDC, UR, …)`,
`Permit2.approve(WETH, UR, …)` — 196,494 gas in total. T wraps ETH with `WETH.deposit()` beforehand.

Each trade is one `UniversalRouter.execute(0x10 V4_SWAP, [abi.encode(actions, params)], deadline)`; actions =
`SWAP_EXACT_IN_SINGLE` or `SWAP_EXACT_OUT_SINGLE`, then `SETTLE_ALL`, `TAKE_ALL`. Read the hook's quote immediately
before and set the limit around it (the rehearsal used 0.1 %).

| # | Stage | Hook / mode | Inputs | Trader protection | Postconditions / events | Fails if | Receipt gas |
| --- | --- | --- | --- | --- | --- | --- | ---: |
| 4.1 | `swapA(aIn, minOut, ttl)` | A, mode 3 | exact `aIn` WETH (rehearsal 0.5) | router `amountOutMinimum`, `TAKE_ALL` min, `deadline` | trader +q USDC; `Routed(1, q, aIn, legs, visits)` on A; shard `Reserved`/`Funded(A, 1, …)`; router `Leg(A, 1, shard, …)` | `V4TooLittleReceived`, `TransactionDeadlinePassed`, adapter refusals, `Fragmented` | 558,237 |
| 4.2 | Check | — | `shard.commitmentOf(A, 1)` state 2; `partOf(A, 1, Li)` = exact Rule X from the accounts before 4.1; claims ≥ backing | | | | — |
| 4.3 | `swapB(q, maxIn, ttl)` | B, mode 10 | exact `q` USDC out (rehearsal 2,000) | hook `maxIn` + `deadline`; router `amountInMaximum` + `deadline` | `Sold(1, q, aIn, legs, visits, edge)` on B; `Funded(B, 1, …)` **in the same shard** | `Slippage`, `Expired`, `V4TooMuchRequested`, `SizeLimit`, adapter refusals | 468,415 |
| 4.4 | Check | — | both quotes open in one shard; each LP's `E` = its parts in (A,1) + (B,1); `E ≤ 0.9(un+E)`; claims ≥ backing + owed | | | | — |
| 4.5 | `recycle(0, 1, maxIn, ttl)` | A, mode 1 | buy exactly the leg's WETH with ≤ maxIn USDC | router `amountInMaximum`, `deadline` | each funder credited pro rata; (A,1) state 0; router `poke` | `BadState` (already settled), deadline | 343,792 |
| 4.6 | `recycle(1, 1, maxIn, ttl)` | B, mode 11 | — | hook `maxIn` + `deadline`; router | `Recycled(1, aOut, bIn, edge)` | `Slippage`, `Expired` | 333,740 |
| 4.7 | `swapB(q2, maxIn, ttl)` | B | second quote (rehearsal 1,500 USDC) | as 4.3 | (B,2) filled | as 4.3 | 483,114 |
| 4.8 | wait > 600 s (real time) after 4.7, then `recover(1, 2)` | role X | — | — | funders credited the WETH in kind | `Deadline` before the TTL | 89,749 |

Feed freshness: trades and recycles need both sources live; schedule 4.1–4.7 within one RedStone push interval.
Quotes must be recycled before their 600 s TTL (`recycle` after it still works while the leg is filled, but anyone may
`recover` it first).

## Phase 5 — exits (roles L1–L3, stage `lpRedeem(1e6)`, up to 5 transactions each)

**Not before 86,400 s after each LP's last deposit** (real time). Before that, an exit pays only the value above the
lot floor. Use a deposit that has matured; never manipulate time.

| # | Target.method | Postconditions | Receipt gas |
| --- | --- | --- | ---: |
| 5.1 | `RuleXShard.redeem(1e6)` | pays all unlocked USDC and WETH claims; `Exited` | 127,136 |
| 5.2 | `PoolManager.approve(gateway, idUSDC, p0)` then `ClaimGateway.redeemClaims(USDC, p0, LP)` | LP +p0 USDC tokens; `ClaimsRedeemed` | 131,341 |
| 5.3 | same for WETH if p1 > 0 | LP +p1 WETH tokens | 120,424 |

## Phase 6 — reconciliation

| Check | Expected |
| --- | --- |
| `shard.totals()` | backing (0, 0), owed (0, 0), open 0 once every LP has exited fully |
| `PoolManager.balanceOf(shard, idUSDC / idWETH)` | 0 / 0 |
| Each LP's token delta | USDC deposited − USDC parts sold + recycle proceeds; WETH from recovered quotes. In the rehearsal: 9,757.83 USDC + 0.15169 WETH, 19,515.65 USDC + 0.30338 WETH, 29,273.48 USDC + 0.45508 WETH for 10k / 20k / 30k deposits (ratios 1 : 2 : 3) |
| `verify()` | passes on the final state |
| Manifest | add transaction hashes and blocks (schema `transactions`), explorer base URL |

## Totals

| Stage | Receipt gas |
| --- | ---: |
| 01_deploy | 18,373,609 |
| 02_lp1_deposit | 513,313 |
| 03_lp2_deposit | 410,714 |
| 04_lp3_deposit | 410,726 |
| 05_join_router | 275,277 |
| 06_trader_approve | 196,494 |
| 07_swap_hookA | 558,237 |
| 08_swap_hookB | 468,415 |
| 09_recycle_hookA | 343,792 |
| 10_recycle_hookB | 333,740 |
| 11_swap_hookB_2 | 483,114 |
| 12_recover_hookB_2 | 89,749 |
| 13_lp1_exit | 378,901 |
| 14_lp2_exit | 361,777 |
| 15_lp3_exit | 354,901 |
| **51 transactions, all succeeded** | **23,552,759** |

Source: `data/live01/rehearsal-unichain-sepolia/receipts.md` (commit `4dacd67`, canonical UniversalRouter v2.1.2).

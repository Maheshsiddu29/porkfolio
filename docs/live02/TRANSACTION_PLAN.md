# LIVE-02 — Final transaction plan, Ethereum Sepolia (for owner approval)

> **Superseded gas figures (2026-12-02, LIVE-02R).** Every gas figure below comes from forge/anvil 1.7.1 under the
> older (Cancun-rule) schedule. Ethereum Sepolia now runs the Glamsterdam repricing (EIP-8037/8038): contract creation
> costs about 6.6–7.2× more and the first public creation ran out of gas. Budgets, per-transaction gas limits and the
> public procedure are in `GLAMSTERDAM_RECOVERY.md`; the transaction set, accounts and amounts below are unchanged.

**Status: proposed. Nothing has been sent to Ethereum Sepolia or any other public network. Every step below waits for
the owner's explicit approval (`APPROVAL_PACKAGE.md`).**

Owner decisions applied: network Ethereum Sepolia (11155111); assets pUSD/pETH from the existing fixed-supply token;
five dedicated testnet accounts; fixed-reference valuation retained and disclosed (V-a; open requirement PR-1); no
sequencer waiver anywhere (Ethereum Sepolia is an L1 and needs none). No core contract changes: `src/` is identical to
`497a76d`.

Gas below is receipt gas from the LIVE-02 rehearsal (`data/live02/rehearsal/`, anvil fork of Sepolia, real time),
except session 2 (from the LIVE-01B rehearsal; see `FUNDING_PLAN.md`). Public addresses, gas and timing will differ
slightly; checks are things to verify, not recorded results.

## 1. Accounts

| Role | Holds | Signs |
| --- | --- | --- |
| **D** | deployer; receives the whole pUSD (10,000,000) and pETH (4,000) supplies; factory admin; shard curator | session 1 deployment, funding, router join; judge top-ups |
| **L1** | LP, deposits 10,000 pUSD; exits fully in session 2 (the withdrawal demonstration) | deposit, exit |
| **L2** | LP, deposits 20,000 pUSD; exits half in session 2 (partial withdrawal) | deposit (route B, hex data), exit |
| **L3** | LP, deposits 100,000 pUSD; **does not exit**: the liquidity judges trade against | deposit |
| **T** | trader: 50,000 pUSD and 5 pETH for the demonstration trades; housekeeping recoveries during judging | approvals, trades, recoveries |

Testnet-only accounts that never held value. Keys stay in MetaMask (or a forge keystore). Funding: `FUNDING_PLAN.md`
(1.51 ETH to the five accounts, 0.99 ETH reserve).

## 2. Environment (every command)

```sh
export LIVE01_NETWORK=ethereum-sepolia-demo LIVE01_ENV=public-testnet
export LIVE01_APPROVED_CONFIG=0x8f9d548f5daffbbb3c97ac61dca778226016d756a7528a77fad27375c9a5bd61
export LIVE01_PUBLIC_BROADCAST_APPROVED=0x8f9d548f5daffbbb3c97ac61dca778226016d756a7528a77fad27375c9a5bd61
export LIVE01_SOURCE_COMMIT=$(git rev-parse HEAD)
export LIVE02_RPC=<owner's Sepolia RPC URL>          # never written to any file by the tools
export LIVE02_DIR=cache/live01/live02-public          # ledger, logs, broadcast copies, manifest
export LIVE02_SIGNING=browser                         # or keystore:<name>; open http://127.0.0.1:9545 when asked
```

After `finalize.sh`: `export LIVE01_MANIFEST=$LIVE02_DIR/manifest.json` (every operator stage reads it).

## 3. Session 0 — read-only checks (no transactions)

| # | Command | Must show |
| --- | --- | --- |
| 0.1 | `forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "preflight()" --rpc-url $LIVE02_RPC` | `CONFIG HASH 0x8f9d548f…bd61`; any other hash: stop |
| 0.2 | `forge script script/live02/Live02Deploy.s.sol:Live02Deploy --sig "liveReading()" --rpc-url $LIVE02_RPC` | 2 live sources; uncertainty < 20,000 pips; "valid for" ≥ 2,700 s (else wait for the next Chainlink ETH/USD update, hourly) |
| 0.3 | Fund D, L1, L2, L3, T from the owner's wallet (`FUNDING_PLAN.md` §3) | balances in MetaMask on Sepolia |
| 0.4 | `python3 -I script/live02/ledger.py init --ledger $LIVE02_DIR/ledger.json --network ethereum-sepolia-demo --chain-id 11155111 --config-hash <hash> --environment public-testnet --deployer <D> --lp1 <L1> --lp2 <L2> --lp3 <L3> --trader <T>` | the five nonces and the start block |

## 4. Session 1 — deployment and demonstration (about 45 minutes, one sitting)

Each row is one command; `stage.sh` checks the signer's nonce against the ledger first and records the receipts after.
If a row fails, follow `RESUMABLE_DEPLOYMENT.md` §6 and re-run the same row; nothing that succeeded is sent again.

| # | Signer | Command (`script/live02/…`) | Tx | Receipt gas | Check after |
| --- | --- | --- | ---: | ---: | --- |
| 1 | D | `stage.sh tokens deployer "stageTokens()"` | 2 | 2,012,496 | ledger records pUSD, pETH |
| 2 | D | `stage.sh core deployer "stageCore()"` | 3 | 9,390,975 | shard and sleeve implementations, factory at the predicted address |
| 3 | D | `stage.sh periphery deployer "stagePeriphery()"` | 3 | 3,817,331 | router, adapter, gateway |
| 4 | D | `stage.sh hooks deployer "stageHooks()"` | 2 | 4,667,837 | both hook addresses end in permission bits `0x888` |
| 5 | D | `stage.sh register deployer "stageRegister()"` | 2 | 167,910 | hook A id 1, hook B id 2 |
| 6 | D | `stage.sh pools deployer "stagePools()"` | 2 | 103,478 | both pools initialized |
| 7 | D | `stage.sh shard deployer "stageShard()"` | 1 | 227,574 | shard at the predicted clone address |
| 8 | — | `finalize.sh` (read-only) | 0 | — | `LIVE02 VERIFIED`; manifest written and valid (schema 3) |
| 9 | D | `stage.sh fund_lp1 deployer "fund(address,uint256,uint256)" <L1> 10000000000 0` | 1 | 51,138 | L1 holds 10,000 pUSD |
| 10 | D | `stage.sh fund_lp2 deployer "fund(address,uint256,uint256)" <L2> 20000000000 0` | 1 | 51,126 | L2 holds 20,000 pUSD |
| 11 | D | `stage.sh fund_lp3 deployer "fund(address,uint256,uint256)" <L3> 100000000000 0` | 1 | 51,138 | L3 holds 100,000 pUSD |
| 12 | D | `stage.sh fund_trader deployer "fund(address,uint256,uint256)" <T> 50000000000 5000000000000000000` | 2 | 102,300 | T holds 50,000 pUSD, 5 pETH |
| 13 | L1 | `stage.sh lp1_deposit lp1 "lpDepositR(uint256)" 10000000000` | 4 | 505,776 | approve, mint claims, claim approval, deposit; lot expires +86,400 s |
| 14 | L2 | `calldata.sh lp2_deposit lp2 "lpDepositR(uint256)" 20000000000`, then 4 MetaMask hex-data sends, each recorded with `ledger.py add … --index i` (`--complete` on the last) | 4 | 386,077 | route B; the ledger checks every target and data against the printout |
| 15 | L3 | `stage.sh lp3_deposit lp3 "lpDepositR(uint256)" 100000000000` | 4 | 386,089 | |
| — | — | wait ≥ 12 s (pending capacity activates) | | | |
| 16 | D | `stage.sh join_router deployer "joinIfNeeded()"` | 1 | 275,289 | `LIVE02 ROUTER active true` |
| 17 | T | `stage.sh trader_approve trader "traderApprove(uint160,uint160,uint48)" 50000000000 5000000000000000000 3600` | 4 | 186,866 | Permit2 allowances to the UniversalRouter, expiring in 1 h |
| 18 | T | `stage.sh swap_hookA trader "swapA(uint256,uint256,uint256)" 500000000000000000 <0.999 × sellQuote> 120` | 1 | 567,230 | hook A routed sell of 0.5 pETH; T receives ≈ 830 pUSD |
| 19 | T | `stage.sh swap_hookB trader "swapB(uint256,uint256,uint256)" 2000000000 <1.001 × sellQuote> 120` | 1 | 459,053 | hook B sale of exactly 2,000 pUSD **funded by the same shard** |
| 20 | T | `stage.sh recycle_hookA trader "recycle(uint256,uint256,uint256,uint256)" 0 1 <1.001 × recycleQuote> 120` | 1 | 331,254 | quote (A,1) closed; funders credited pUSD |
| 21 | T | `stage.sh recycle_hookB trader "recycle(uint256,uint256,uint256,uint256)" 1 1 <1.001 × recycleQuote> 120` | 1 | 314,195 | quote (B,1) closed |
| 22 | T | `calldata.sh swap_hookB_2 trader "swapB(uint256,uint256,uint256)" 1500000000 <1.001 × sellQuote> 300`, MetaMask hex-data send, `ledger.py add … --complete` | 1 | 493,712 | quote (B,2) open; left for recovery |
| — | — | wait ≥ 640 s after row 22 (TTL 600 s; forge simulates on the latest block, which trails the clock by up to 12 s, and `recover` needs a timestamp strictly after the deadline) | | | `recoverDue` refuses at or before the deadline |
| 23 | T | `stage.sh recover_hookB_2 trader "recoverDue(uint256,uint256)" 1 2` | 1 | 90,962 | funders credited pETH in kind; quote state 0 |
| 24 | — | `finalize.sh` (read-only) | 0 | — | manifest now includes session-1 receipts |
| | | **session 1** | **43** | **24,639,806** | |

Hook A's two transactions cost slightly different gas from run to run (567,230 / 568,136 and 331,254 / 331,456 in
two rehearsals), depending on the live prices; the figures are from the final rehearsal at `c06c6df`.

Quotes for rows 18–22 are read immediately before each command (`cast call <hook> "sellQuote(uint256)(uint256)" …`,
`recycleQuote`), exactly as `rehearse.sh` does; the limits shown (0.1%) bound the trader.

Timing: rows 17–22 must run while both providers are live (`liveReading` "valid for" > the time they take; about
5 minutes). Rows 18–21 within 120 s each of their quote reads.

## 5. Session 2 — withdrawal demonstration (≥ 86,400 s after the last deposit, row 15)

Exits wait for each LP's lot to mature in real time; never shift time.

| # | Signer | Command | Tx | Receipt gas (LIVE-01B) | Check after |
| --- | --- | --- | ---: | ---: | --- |
| 25 | L1 | `stage.sh lp1_exit lp1 "lpRedeemR(uint256)" 1000000` | 5 | 367,824 | redeem 100%; pUSD claims and pETH claims (from the recovered quote) back to tokens; L1's shard account empty |
| 26 | L2 | `stage.sh lp2_exit lp2 "lpRedeemR(uint256)" 500000` | 5 | ≈ 367,800 | redeem 50%; L2 keeps half its position |
| 27 | — | `finalize.sh` | 0 | — | final manifest for the dashboard |
| | | **session 2** | **10** | **≈ 735,624** | an LP that holds no pETH needs 3 transactions instead of 5 |

**Total: 53 operator transactions, ≈ 25,375,430 receipt gas** (about 0.05 ETH at 2 gwei, 0.25 ETH at 10 gwei).

## 6. Judging window — liquidity kept and how judges interact

### Liquidity after the withdrawal demonstration

Measured at the end of the rehearsed session 1 (after one extra judge sale on each pool): shard pUSD backing
128,246 pUSD, router capacity (`capacityHint` = `routerWeight`) **115,395 pUSD**, router member active
(`data/live02/rehearsal/state_end_session1.txt`). The capacity is about 90% of the pUSD backing (the exposure limit).
Projected after session 2 (not rehearsed): L1 removes about 9,865 pUSD and L2 half of its 19,730, leaving about 108,516
pUSD of backing and **≈ 97,600 pUSD** of capacity, far above the router's minimum weight (1,000 pUSD). L3's 100,000
pUSD stays for the whole judging window. A single hook-B quote is limited to 47,500 pUSD by its edge schedule
(`SizeLimit` above e(q) = 200 pips); hook A has no size schedule.

**Capacity arithmetic (corrected 2026-12-02; the earlier text claimed 40 sales of 2,000 pUSD left "more than half the
capacity", which is wrong).** Per account, capacity is ⌊(0.9·un − 0.1·E)⌋ (`RuleXLedger._ecap`: un unlocked pUSD, E
open commitments). A sale of q pUSD moves q from un to E, so capacity falls by exactly 0.9q + 0.1q = q while the quote is
open. A recycle restores it in full; a recovery after the 600 s TTL removes E but leaves un lower by q (the funders take
pETH), so capacity stays 0.9q lower permanently. From the projected ≈ 97,664 pUSD (0.9 × 108,516; a projection, not a
measurement):

| Judge activity (40 judges) | Open at once | Capacity left while open | If every quote is recovered, not recycled |
| --- | ---: | ---: | ---: |
| one 2,000 pUSD sale each (the earlier example) | 80,000 | ≈ 17,664 (18%) | ≈ 25,664 |
| one 1,000 pUSD sale each | 40,000 | ≈ 57,664 (59%) | ≈ 61,664 |
| **recommended**: one hook-A sale of 0.5 pETH (≈ 835 pUSD) + one hook-B buy of 500 pUSD each | ≈ 53,400 | ≈ 44,250 (45%) | ≈ 49,600 |

Capacity stays far above the router's 1,000 pUSD minimum weight in every row.

Capacity falls by the pUSD of each sale until the quote is recycled (pUSD back) or recovered after its 600 s TTL (the
funders take pETH instead, permanently reducing pUSD capacity). T runs `recoverDue` for expired judge quotes as
housekeeping (anyone may); if capacity ever falls below 1,000 pUSD the shard becomes dormant until a deposit or a
recycle, then anyone `poke`s it (`joinIfNeeded`).

### Judge tokens

Judges use their own wallets. On request, D tops a judge up with `stage.sh fund_judge_<n> deployer "fund(address,uint256,uint256)" <judge> 2000000000 1000000000000000000`
(2,000 pUSD and 1 pETH; 2 transactions, 102,288 gas). Budgeted for 40 judges. Judges then need 4 approval
transactions (two ERC-20 approvals to Permit2, two Permit2 approvals to the UniversalRouter) before trading.

**Affordable judge trade sizes (corrected 2026-12-02).** A judge holds 1 pETH, so a hook-B buy of 2,000 pUSD is not
affordable: at the reading of Ethereum Sepolia block 12,258,889 (mid 1,674.49 USD/ETH, uncertainty u = 2,205 pips, hook B
edge e(2,000) = 18 pips) it costs 1.1970 pETH, and 1.2183 pETH at the hooks' uncertainty cap (20,000 pips). Sizes per
judge (`sellQuote` arithmetic at that reading; re-read before each trade):

| Trade | Size | At u = 2,205 pips | At u = 20,000 pips |
| --- | --- | ---: | ---: |
| hook A sell (exact pETH in) | 0.5 pETH | receives 835.4 pUSD | receives 820.8 pUSD |
| hook B buy (exact pUSD out) | 500 pUSD | pays ≈ 0.299 pETH | pays ≈ 0.305 pETH |
| both | | 0.80 pETH of the judge's 1 pETH | 0.81 pETH |
| largest single hook-B buy with 1 pETH | | ≈ 1,667 pUSD | ≈ 1,640 pUSD |

Recycling a judge's own quote costs the quote's pUSD times (1 + u)(1 + e), well inside the 2,000 pUSD top-up. The
budget is unchanged (A-3): 40 × (2,000 pUSD + 1 pETH) = 80,000 pUSD and 40 pETH from D's balance, sent only on the
owner's request.

### What a judge can do (contract level, for the dashboard)

Pools: `PoolKey(currency0, currency1, fee 0, tickSpacing 60, hook)`, currencies in address order of pUSD and pETH (from
the manifest), one pool per hook. All trades go through UniversalRouter v2.1.2 `execute(0x10 V4_SWAP, [abi.encode(actions, params)], deadline)`
with actions `[SWAP_EXACT_IN_SINGLE or SWAP_EXACT_OUT_SINGLE, SETTLE_ALL, TAKE_ALL]`; the single-swap struct is the
v2.1.x layout with `minHopPriceX36` (0 = off), as in `script/live01/Live01Deploy.s.sol`.

| Action | Pool | Swap | `hookData` |
| --- | --- | --- | --- |
| Sell pETH for pUSD (exact pETH in) | hook A | exact input, pETH → pUSD | `abi.encode(uint256(3))` |
| Buy exactly q pUSD paying pETH | hook B | exact output, pETH → pUSD | `abi.encode(uint256(10), maxIn, deadline)` |
| Recycle quote k (buy its pETH back with pUSD) | A | exact output, pUSD → pETH | `abi.encode(uint256(1), k, [shard])` |
| | B | exact output, pUSD → pETH | `abi.encode(uint256(11), k, [shard], maxIn, deadline)` |
| Recover quote k after its TTL | — | `shard.recover(hook, k)` | — |

Quotes: `FairShardHook.sellQuote(aIn)`, `ImpactShardHook.sellQuote(q)`, `recycleQuote(…)`; open quotes:
`shard.commitmentOf(hook, k)`. Trades revert while either price provider is stale or the providers disagree
(fail closed); deposits, exits and recoveries do not need the oracle.

Judges who become LPs: a pUSD deposit of at least 1,000 pUSD is valued exactly. A pETH deposit is admitted at the
ledger's fixed 3,000 USD/ETH (PR-1): 0.3334 pETH passes the minimum although it is worth about 555 USD at market.

### Disclosure to show judges

The PR-1 text in `PRODUCTION_READINESS.md` ("Disclosure text"), plus: pUSD and pETH are fixed-supply test tokens with
no value; the deployment is a testnet demonstration, unaudited.

## 7. What is not in this plan

Explorer source verification, publishing the manifest or links, dashboard deployment, any Unichain deployment, and any
change to `src/`. Each needs its own approval (D-8 in the LIVE-01B package).

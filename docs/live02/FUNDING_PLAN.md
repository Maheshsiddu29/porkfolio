# LIVE-02 — Five-wallet Sepolia ETH funding plan

> **Superseded gas figures (2026-12-02, LIVE-02R).** Every gas figure below comes from forge/anvil 1.7.1 under the
> older (Cancun-rule) schedule. Ethereum Sepolia now runs the Glamsterdam repricing (EIP-8037/8038): contract creation
> costs about 6.6–7.2× more and the first public creation ran out of gas. Budgets, per-transaction gas limits and the
> public procedure are in `GLAMSTERDAM_RECOVERY.md`; the transaction set, accounts and amounts below are unchanged.

**Proposed; no account has been funded by this work.** Gas figures are receipt gas from the LIVE-02 rehearsal on an
anvil fork of Ethereum Sepolia (`data/live02/rehearsal/gas_summary.md`), except the session-2 exits, which LIVE-02 did
not rehearse (they need 24 h of real time) and are taken from the LIVE-01B rehearsal's exit receipts
(`data/live01b/rehearsal-ethereum-sepolia-demo/receipts.md`). Receipt gas does not depend on the gas price; what each
account pays is receipt gas × the effective gas price at the time.

## 1. Gas prices used

| Case | Effective gas price | Basis (`RECHECK.md` §5) |
| --- | ---: | --- |
| Expected | 2 gwei | base fee ≈ 0 (8 wei now; at most 0.039 gwei in the sampled 30 days) + a MetaMask-style priority fee of 1–2.5 gwei |
| Planning | 10 gwei | covers every sampled window but one |
| Stress | 30 gwei | twice the largest sampled 90th-percentile priority fee (15 gwei) |

forge's own fee proposal on public Sepolia is far lower (`eth_maxPriorityFeePerGas` answered 2 wei); MetaMask usually
replaces it with its own estimate.

## 2. Gas per account

| Account | Planned transactions | Planned receipt gas | Contingency (receipt gas) | Budget gas |
| --- | --- | ---: | --- | ---: |
| **D** deployer, treasury, factory admin, shard curator | 15 deployment + 5 funding + 1 router join = 21 | 20,918,592 | one full re-send of `stageCore` after a failure (9,390,975); judge token top-ups, 40 × 102,288 (4,091,520) | 34,401,087 |
| **L1** LP, 10,000 pUSD, full exit | 4 deposit + 5 exit = 9 | 873,600 | repeat of every transaction once | 1,747,200 |
| **L2** LP, 20,000 pUSD, half exit | 4 deposit + 5 exit = 9 | 753,877 | same | 1,507,754 |
| **L3** LP, 100,000 pUSD, stays for judging | 4 deposit | 386,089 | same, plus one later full exit (334,224) | 1,106,402 |
| **T** trader, demonstration trades and housekeeping | 4 approvals + 5 trades + 1 recovery = 10 | 2,443,272 | 50 recoveries of expired judge quotes (50 × 90,962) and 5 extra demonstration trades (5 × 500,000) | 9,491,372 |
| **total** | **53** | **25,375,430** | | **48,253,815** |

Breakdown of D's planned gas: deployment 20,387,601 (tokens 2,012,496; core 9,390,975; periphery 3,817,331; hooks
4,667,837; registration 167,910; pools 103,478; shard 227,574), funding transfers 255,702, router join 275,289.
L1's deposit costs more than L2's or L3's (505,776 against about 386,000) because it is the shard's first deposit.

## 3. Cost and recommended funding

| Account | Planned at 2 gwei | Planned at 10 gwei | Budget at 10 gwei | Budget at 30 gwei | **Fund with** |
| --- | ---: | ---: | ---: | ---: | ---: |
| D | 0.0418 | 0.2092 | 0.3440 | 1.0320 | **1.05 ETH** |
| L1 | 0.0017 | 0.0087 | 0.0175 | 0.0524 | **0.06 ETH** |
| L2 | 0.0015 | 0.0075 | 0.0151 | 0.0452 | **0.05 ETH** |
| L3 | 0.0008 | 0.0039 | 0.0111 | 0.0332 | **0.05 ETH** |
| T | 0.0049 | 0.0244 | 0.0949 | 0.2847 | **0.30 ETH** |
| total | **0.0508** | **0.2538** | 0.4825 | 1.4476 | **1.51 ETH** |

Of the 2.5 Sepolia ETH available, fund the five accounts with **1.51 ETH** (five plain transfers from the owner's
source wallet, 21,000 gas each) and keep **0.99 ETH** in the source wallet as reserve for top-ups. Each account then
covers its whole budget, contingencies included, at 30 gwei; at the expected price the full plan costs about 0.05 ETH.

Two further constraints:
- A wallet must hold `gas limit × max fee` for the transaction it is signing, not just what it will pay. The largest
  is the shard implementation (receipt gas 4,695,199; forge's gas limit is its estimate × 1.3, about 6.1 M):
  0.18 ETH at a 30 gwei max fee, which D's 1.05 ETH covers.
- No test USDC or WETH is needed: D receives the whole pUSD and pETH supplies at deployment and funds L1–L3 and T
  with ordinary transfers (`fund`), and judges the same way.

## 4. Timing of the funding

Fund the five accounts before session 1 (`TRANSACTION_PLAN.md` §3). Check each balance in MetaMask on network
Sepolia (11155111). Faucet availability was not verified; the owner has stated that 2.5 Sepolia ETH is available.

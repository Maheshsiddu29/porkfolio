# RC1 demo: instructions and recorded results

## What it is

`script/rc/demo.sh` runs the Porkfolio RC1 walkthrough as real transactions on a **private local anvil chain**,
signed by anvil's public development keys. Between stages it advances the anvil clock. After every stage it records
receipts and contract state to `data/rc1/demo/demo_run.json`. The dashboard (`../Piggybank-rc1-dash`,
`frontend/rc1-dashboard/`) replays that file.

| Environment fact | Value |
| --- | --- |
| Chain | `MODE=local`: anvil chain 31337, PoolManager deployed by the demo. `MODE=fork`: anvil fork of Unichain mainnet (chain 130) at block 64,201,758, using the canonical PoolManager `0x1F98…0004`. Both are private local chains; nothing is broadcast to a public network |
| Tokens | TEST USDC (6 decimals) and TEST WETH (18 decimals), mintable test tokens with no value. Second asset: TEST WETH at a reference price of 3,000 TEST USDC |
| Lending vault | `MockLendingVault`, an OpenZeppelin ERC-4626 test vault. Its income (395 TEST USDC) is a **simulated mint**, not a market rate. No APY is stated or implied |
| Price | The hooks' price is admin-set (no oracle). The 3,000 → 3,100 move is a **scripted input** that gives the buy-back a trading result |
| Clock | `evm_increaseTime` on anvil: 13 s after deposits; 1 day after lending (the deposit lots expire, so LP C can exit) |
| Code | `src/rc/` at the recorded `build.gitCommit`; runtime code hashes are in the file. Not audited |

## Run

```sh
cd ../Piggybank-rc1
MODE=local sh script/rc/demo.sh                     # about 40 s
MODE=fork UNICHAIN_RPC_URL=https://mainnet.unichain.org sh script/rc/demo.sh
```

In fork mode the driver checks chain id 130 and the pinned parent hash, and refuses to run if either differs.

## Stages (recorded local run, `data/rc1/demo/demo_run.json`)

| # | Stage | Result (read from the chain) |
| --- | --- | --- |
| 1 | Deploy | Factory, router, two hooks and their pools, one lending shard (16 LP slots, lends at most 50% of uncommitted USDC) |
| 2 | Deposits | LP A 50,000, LP B 30,000, LP C 20,000 TEST USDC. Exact per-account records in the shard |
| 3 | Trades | Hook A sells 12,000 (4 TEST WETH in) and hook B 9,000 (3 TEST WETH in), both from the same shard. Exact funder parts 5:3:2 (A 6,000 / 3,600 / 2,400; B 4,500 / 2,700 / 1,800) |
| 3a | Refusal check (eth_call, no transaction) | A competing quote of 69,003 against 69,000 of remaining capacity is refused: `Fragmented`, wrapped by the PoolManager |
| 4 | Lend | 39,500 TEST USDC lent: the maximum the 50% limit allows with 21,000 committed. A 19,750 / B 11,850 / C 7,900 principal, shares in the same proportion. The brief's illustrative 40,000 exceeds the contract limit |
| 5 | Simulated income | 395 TEST USDC minted into the vault. Conservative values: A 19,947.5 / B 11,968.5 / C 7,979 |
| 5a | Refusal check (eth_call on a state copy) | Recall with the vault set illiquid is refused: `Illiquid` |
| 6 | Scripted price move | 3,000 → 3,100 |
| 7 | Settle | Buy-backs through both hooks settle both quotes to their funders. Trading result A +350 / B +210 / C +140 |
| 8 | Recall | All shares redeemed. Lending result A +197.499999 / B +118.5 / C +79; 0.000001 stays in the vault as rounding |
| 9 | LP C exit | LP C redeems in full: 20,219 TEST USDC as PoolManager claims. Router weight re-synced |
| — | Final | A 50,547.499999 and B 30,328.5 in the shard. Every reconciliation identity holds at every stage |

**Reproducibility.** Block timestamps are deterministic: anvil runs with a 1-second block interval, and clock advances
set the next block's timestamp explicitly. Two independent local runs produced identical timestamps and state at every
stage, and identical hashes for all 51 transactions. The release gate `demo_repro` compares a fresh run with the
committed recording. An earlier check that ignored timestamps passed by luck of similar run speed; this was corrected
in `8fdbc18`. The fork-mode run (`data/rc1/demo/demo_run_fork.json`) gives the same per-LP outcomes.

**What the demo does not show.**
- Any real-asset or public-chain execution.
- A market price or a market lending rate.
- Conversion of LP C's PoolManager claims back to ERC-20.
- A multi-shard quote. Multi-shard funding is covered by `RcIntegration` and `RcUnichainFork`.

## Engineering scenarios kept out of the primary recording

The primary recording follows the successful path. Failure behaviour is covered in the suites, including:
- recall with an illiquid or suspended vault;
- malicious vaults;
- duplicate quote keys;
- pending-cap delays;
- coarse vault shares;
- role violations.

See `RC1_SECURITY_VALIDATION.md`. The dashboard's Security & Verification page shows the two recorded refusal checks
and the reconciliation table.

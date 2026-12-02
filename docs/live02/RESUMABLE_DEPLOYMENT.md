# LIVE-02 — Resumable deployment stages and the receipt-backed ledger

**Proposed, not executed on any public network.** Rehearsed on a private anvil fork of Ethereum Sepolia
(`script/live02/rehearse.sh`, evidence in `data/live02/rehearsal/`).

## 1. Why

LIVE-01B's `deploy()` sends 15 transactions in one forge run. If one fails or never lands, re-running `deploy()`
redeploys everything, and the implementations' predicted factory address (deployer nonce + 2) no longer holds. LIVE-02
splits deployment into seven stages that each skip what already exists, and records progress only from receipts read
back from the chain.

Nothing under `src/` changes. The new code is `script/live02/` (a script contract that extends `Live01Deploy` and reuses
`Live01System`'s deployment, verification and manifest code, plus shell and Python tools) and `test/live02/`.

## 2. Pieces

| File | Role |
| --- | --- |
| `script/live02/Live02Deploy.s.sol` | the stages; `liveReading()` (read-only oracle check); `finalize()` (read-only verification, manifest core) |
| `script/live02/ledger.py` | the only writer of the ledger: `init`, `check`, `sync`, `add`, `manifest`, `validate` |
| `script/live02/stage.sh` | runs one stage: `ledger.py check` → forge (`--broadcast --slow`, signer by keystore or browser) → `ledger.py sync` |
| `script/live02/calldata.sh` | MetaMask route B: prints a stage's transactions as target + hex data without sending |
| `script/live02/finalize.sh` | `finalize()` then `ledger.py manifest` then schema validation |
| `docs/live02/manifest.schema.v3.json` | schema 2 plus `receiptBacked` |
| `script/live02/rehearse.sh`, `inject.py`, `browser_wallet_standin.py` | rehearsal only (refuse non-loopback RPCs) |

## 3. Deployer stages

Each stage is one forge run by the deployer (D) and starts with the same gate: the owner's two hash approvals
(`_authorize`), the network checks (`_preflight`), a ledger for this network, configuration hash and deployer, and the
**resume guard**: D's on-chain nonce must equal the ledger's. The ledger's nonce only advances over a contiguous run of
recorded transactions, so any D transaction the ledger does not hold (sent from another tool, or mined after an
interrupted run and not yet synced) blocks every deployer stage until it is recorded with `ledger.py add`/`sync`.

| Stage | Transactions | Skips when | Resume rule |
| --- | ---: | --- | --- |
| `stageTokens` | 2 CREATE | the ledger records pUSD / pETH | each token independently |
| `stageCore` | 3 CREATE | — | `corePlan`: factory recorded → nothing; both implementations recorded and naming exactly D's next CREATE address → factory only; only the shard implementation, naming the address after next → sleeve + factory; otherwise all three again (the old implementations are recorded as `superseded`; nothing refers to them) |
| `stagePeriphery` | 3 CREATE | the ledger records router / adapter / gateway | each independently |
| `stageHooks` | 2 CREATE2 | code at the hook's mined address | `mineHook` derives the salt from the init code alone (see §5) |
| `stageRegister` | 2 calls | `hookIdOf(hook) != 0` | refuses if B is registered but A is not; checks ids 1 and 2 |
| `stagePools` | 2 calls | the pool's `slot0` is set | each pool independently |
| `stageShard` | 1 call | the factory's per-creator shard count of D is not zero | the shard is a clone at a CREATE2 address salted with (D, 0): its address is known before creation |
| `finalize` (read-only) | 0 | — | full `_verify` (runtime twins, bindings, hook bits, ids, pools, shard) and demo-token checks; writes the manifest core |

Every transaction is announced before it is sent (`LIVE02 TX <label> <kind> <to> <creates>`). `ledger.py sync` pairs
the announcements with the broadcast's hashes in order, fetches each transaction and receipt from the RPC, and checks:
sender = the role's address; for CREATE, the receipt's `contractAddress` equals the announced address; for CREATE2 and
the shard, code exists at the announced address; status 1. Only then does it record the contract. forge's own copies
of receipts are not used.

## 4. Operator stages

| Stage | Idempotency |
| --- | --- |
| `fund(to, usd, eth)` | tops `to` up to the targets; sends nothing for an asset already at or above its target. Resumable while partial; a completed fund stage is refused (after the recipient spends, a re-run would send again) |
| `lpDepositR(a0)` | uses claims already minted and allowances already set; refuses a second deposit by an LP that already has an account unless `LIVE02_ALLOW_REPEAT=true` |
| `joinIfNeeded()` | joins if not a member; pokes if dormant; otherwise nothing |
| `lpRedeemR(frac)` | if claims are already waiting (an earlier attempt redeemed from the shard), only converts them; otherwise redeems then converts, **unless the ledger already holds a successful `redeem` for this stage label** (`LIVE02_REDEEM_RECORDED`, set by `stage.sh` / `calldata.sh` from `ledger.py guard`): `RuleXShard.redeem` exits a further fraction on every call, and zero claims cannot tell "not redeemed" from "redeemed and converted". A further exit needs a new stage label |
| `recoverDue(which, k)` | nothing if the quote is already settled; refuses at or before its deadline as read from the latest block (wait ≥ 640 s after the sale: a 610 s wait was observed to land exactly on the deadline) |
| `traderApprove`, `swapA`, `swapB`, `recycle` (inherited) | each trade is one atomic transaction; approvals set absolute values |

**Re-run guard (added after the LIVE-02 recheck).** Before forge runs, `stage.sh` and `calldata.sh` call `ledger.py
guard`: a stage the ledger marks `complete` is refused unless its signature is idempotent (the deployer stages, `joinIfNeeded`,
`recoverDue`, `traderApprove`, `lpDepositR`); trades, exits, `fund` (it tops up to a target, so it sends again once the
recipient has deposited) and any unlisted signature are refused
(`LIVE02_RERUN_COMPLETE=true` overrides the stage check only; `lpRedeemR` still refuses a second redeem). Found while
checking restart safety: before the guard, re-running a completed `lp2_exit` (the recovery step in §6) would have sent a
second 50% exit, and re-running a completed swap stage a second trade. Evidence: `test/live02/ledger_guard_test.py`
(16 cases) and `script/live02/regress_guards.sh` (anvil fork, real contracts, no clock changes), results in
`data/live02/guards/`.

## 5. Rehearsal: injected failures and what the re-run sent

Real time on an anvil fork of Ethereum Sepolia; no clock changes. `inject.py` switches anvil to manual mining, mines
each transaction of the stage except one, which it removes from the pool (a transaction that never lands). forge 1.7.1
with `--slow` then waits for that receipt indefinitely (observed > 6 minutes with `--timeout 20`), so `inject.py`
interrupts forge as an operator would (SIGINT); forge has already saved every sent hash and receipt.

| Injection | First run | Re-run |
| --- | --- | --- |
| `stageCore`: factory never lands | shard and sleeve implementations recorded; stage `partial` | `corePlan` = factory only: 1 transaction, at the address both implementations name |
| Unrecorded D transaction (a 0-value self-transfer) before `stagePeriphery` | `stage.sh` refuses (`ledger.py check`: on-chain nonce ahead of the ledger); calling the forge stage directly is refused by the Solidity guard ("ledger out of sync") | after `ledger.py add`, the stage runs |
| `stageHooks`: hook B never lands | hook A recorded | hook A found at its address and skipped; only hook B sent |
| LP1 `lpDepositR`: the deposit itself never lands | approve, mint, claim approval recorded | only the deposit is sent |
| Re-runs of every completed deployer stage, of `fund`, `joinIfNeeded`, `recoverDue` | — | nothing sent (at `c06c6df`; a completed `fund` stage is now refused instead, §4) |
| Re-run of a completed LP deposit | — | refused (already deposited) |

**Defect found and fixed by the rehearsal.** The first rehearsal used v4-periphery's `HookMiner.find`, which skips
addresses that already hold code. After the hook B injection, the re-run therefore mined a new salt for hook A and
deployed a second copy of it, and a later re-run did the same for both hooks; `stageRegister` then refused in
simulation (`Mismatch("hook ids")`), so nothing wrong was registered. `mineHook` now derives the salt from the init code
alone (identical to `HookMiner.find` on a fresh chain, stable afterwards); the stage also refuses if the ledger names a
different hook address. Unit tests: `test/live02/Live02CorePlan.t.sol` (`test_mineHook_stableAfterDeployment_HookMinerIsNot`,
`testFuzz_mineHook_equalsHookMinerOnFreshChain`, and the `corePlan` cases).

## 5a. Gas limits on the public network

On `public-testnet`, `stage.sh` requires `LIVE02_GAS=rpc`: forge then takes each gas limit from the RPC's
`eth_estimateGas` for the exact transaction, just before sending it (`--skip-simulation`, margin ≥ 125%), with the max
fee and priority fee set explicitly. forge's local EVM uses an older gas schedule and under-estimates Sepolia's current
one (`GLAMSTERDAM_RECOVERY.md`). Preview each transaction with `preview.sh` in the same mode before it is signed.

## 6. Recovering from a failure on the public network

1. If forge is still waiting for a receipt, check the transaction on the explorer. If it is pending, wait. If it is
   gone (dropped) or you decide to give up, press Ctrl-C; forge has saved the broadcast.
2. `python3 -I script/live02/ledger.py check --ledger $LIVE02_DIR/ledger.json --role <role>`:
   - "pending transaction(s)": wait until mined, then sync the same broadcast copy again:
     `ledger.py sync --ledger … --stage <label> --role <role> --broadcast $LIVE02_DIR/broadcast/<label>.<n>.json --log $LIVE02_DIR/logs/<label>.<n>.log`
   - "unrecorded transactions": find the hash on the explorer (the account's nonce in question) and `ledger.py add` it.
3. Re-run the same `stage.sh` command. The stage prints what it will send; only the missing transactions appear. A stage the sync marked `complete` is refused unless idempotent (see §4): that is the intended outcome, not an error.
4. A reverted transaction (status 0) is recorded as such (it consumed a nonce and gas). Read the revert reason from the
   stage log before re-running. Never re-run a deployer stage with a different configuration: the hash gate refuses.
5. If MetaMask shows a different nonce from the ledger's, stop: something else used the account.

## 7. Manifest for the dashboard (Codex)

`finalize.sh` writes `$LIVE02_DIR/manifest.json` (schema 3). It is the schema-2 manifest that `finalize()` writes after
full verification, plus `receiptBacked`: the accounts, the configuration hash, each contract's deployment transaction
and block, superseded contracts, stage status, every operator transaction with its receipt fields (hash, block,
block hash, status, gas used, effective gas price, sender, nonce, selector, source: forge broadcast, wallet hex data or
manual), totals, and the block at which every receipt and code hash was re-read. It validates against
`docs/live02/manifest.schema.v3.json`. Field paths of schema 2 are unchanged, so `Live01Deploy`'s readers and the
dashboard's address lookups keep working. A manifest with `environment: local-fork` is a rehearsal and must not be
added to the dashboard's deployment list; only the public run's manifest, after owner review, belongs there (D-8).

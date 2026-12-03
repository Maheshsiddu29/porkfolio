# LIVE-02R — Glamsterdam gas recovery (Ethereum Sepolia)

> **Superseded status (2026-12-03).** The deployment resumed under the procedure in §7 and was completed. The public
> run recorded 57 transactions, 54 successful ([public evidence](../../data/live02/public/README.md)). The status line
> below is the record as of 2026-12-02.

**Status: tooling recovery complete and validated; the public deployment is paused after one failed transaction and
resumes only transaction by transaction with the owner's confirmation.** No core contract, compiler setting,
dependency, configuration hash (`0x8f9d548f…bd61`) or LP/trading parameter changed. Everything below was observed on
2026-12-02 unless marked otherwise.

## 1. What happened

| Item | Observation (public Ethereum Sepolia, read back by RPC) |
| --- | --- |
| Failed transaction | pUSD creation `0x13f8db929e86f897ba7e3902c74f8686a008aaf3bd22528ffc4d168a4faa6267`, D nonce 0, block 12,259,363, **status 0**, gas used 1,308,106 = its whole gas limit (out of gas), effective price 10 wei |
| Gas limit it carried | forge's local estimate 1,006,236 × 1.3 |
| What the network needs | `eth_estimateGas` for the same init code: **6,627,882** (two independent RPCs agree exactly) |
| After the failure | D nonce 1 (latest = pending), no code at `0x4F94…A26e`; pETH was never broadcast (forge stopped; its broadcast file has no hash for it; no code at the predicted address); the failed receipt stays in the ledger permanently (stage `tokens`, status 0) |
| Addresses from now on | recomputed from the confirmed nonce: pUSD at D nonce 1 `0x49d5E600…cC39`, pETH at nonce 2 `0x38293A5D…acC1`; every later stage reads addresses from the ledger |

## 2. Root cause, checked against the specifications

Sepolia runs a gas schedule newer than anything forge/anvil 1.7.1 simulates. Evidence: block headers carry
`blockAccessListHash` (EIP-7928) and `slotNumber`; a plain transfer estimates at 12,000 gas (EIP-2780), not 21,000;
a successful transaction in block 12,259,365 used 76,921,892 gas (above the EIP-7825 2^24 cap, which EIP-8037 limits
to execution gas). The sources read (below) do not state Sepolia's activation date or block; the activation is
inferred from these observations, not from an announcement.

EIP-8037 (State Creation Gas Cost Increase, Last Call) prices state at CPSB = 1,530 gas per byte: code deposit
200 → 1,530 per byte (+ 6 per 32-byte word of hashing), new account 32,000 → 183,600 state + 12,000 execution
(CREATE_ACCESS, EIP-8038), new storage slot 20,000 → 97,920 state (+ 12,100 cold execution under EIP-8038). EIP-8038
(State-Access Gas Cost Update) raises cold account access 2,600 → 3,000 and an existing-slot write 2,900 → 10,100.

Reconciliation with the observations:

| Creation | Runtime bytes | Cancun-rule gas (forge) | Code-deposit increase (1,330/byte) | Network estimate |
| --- | ---: | ---: | ---: | ---: |
| PorkfolioDemoToken (pUSD) | 3,673 | 1,006,236 | +4,885,090; + account +163,600; + ≈ 7 new slots ≈ +0.6 M | 6,627,882 |
| RuleXShard implementation | 21,366 | 4,695,199 | +28,416,780 | 33,624,513 |
| LendingSleeve implementation | 15,553 | 3,413,172 | +20,685,490 | 24,538,579 |
| FairRouter | 8,192 | 1,814,305 | +10,895,360 | 12,969,078 |
| ClaimGateway | 2,942 | 685,607 | +3,912,860 | 4,792,513 |

The increases are what EIP-8037's code-deposit and state charges predict; nothing else is needed to explain them.

Sources: [EIP-8037](https://eips.ethereum.org/EIPS/eip-8037), [EIP-8038](https://eips.ethereum.org/EIPS/eip-8038),
[EF: Glamsterdam repricing impact for smart contract developers (2026-08-24)](https://blog.ethereum.org/2026/08/24/glamsterdam-repricing-testing),
[EF glamsterdam-gas-invariants](https://github.com/ethereum/glamsterdam-gas-invariants),
[ChainSecurity: When spent gas comes back (2026-10-13)](https://www.chainsecurity.com/blog/glamsterdam-gas/index.html).
The EIP-8037 page was read only in part (its later sections via a summary); the figures used here come from the
parameter tables, which were read in full.

## 3. Gas-invariant review of the deployed contracts and their execution paths

Scope: `src/rc` (RuleXShard, RuleXLedger, ShardFactory, LendingSleeve), `src/rc2` (FairShardHook, ImpactShardHook,
FairRouter), `src/periphery/ClaimGateway`, PriceRiskAdapter, and the paths they use in v4-core (PoolManager, Hooks,
Currency), Permit2Lib and OpenZeppelin Clones as vendored under `lib/v4-periphery/lib`. UniversalRouter v2.1.2 and
Permit2 are canonical deployments; their sources are not vendored here, so only their use by our code is reviewed.
**All findings are "inferred" (static review)**: no local toolchain implements EIP-8037/8038, so none of them was
executed under Glamsterdam rules (the EF repo's rule: "checked" only with such a toolchain).

| Invariant (EF repo) / topic | Where it could apply | Finding |
| --- | --- | --- |
| INV-7 fixed stipends (`transfer`/`send` 2,300) | ETH transfers | none: the demo moves only ERC-20 / ERC-6909 tokens; v4-core `Currency.transfer` forwards `gas()` |
| INV-4 hardcoded gas in calls | `{gas:}`, `call(n, …)` | none in our contracts; v4-core `Hooks.callHook`, `Currency`, Permit2Lib forward `gas()` |
| INV-5 / gasleft branching or deltas | `gasleft()` | none in deployed contracts (v4-periphery `V4Quoter`/`ReservesLens` use it but are not deployed or called) |
| INV-1 / INV-6 code continuing after a starved call | hooks' `try IRcShard(s).reserveUpTo(…) catch` (FairShardHook, ImpactShardHook; also RoutedShardHook, not deployed) | fail closed: only the `Paused` and `HookNotAccepted` selectors are skipped; any other failure, including out-of-gas (empty return data), is re-raised, so starving a call cannot skip a shard or record a result |
| INV-1 view fallback | `LendingSleeve.valueOf` `try … catch { return 0; }` | conservative (undervalues); no lending vault is attached in this deployment |
| INV-2 slot set and cleared in one transaction | hook's ERC-6909 claim balance minted then burned in a sale; FairRouter route state | gas accounting only (an earlier refill); no logic depends on gas; FairRouter uses transient storage, which EIP-8037 does not price as state |
| INV-3 CREATE/CREATE2 results | ShardFactory `Clones.cloneDeterministic`; hooks through the CREATE2 deployer | both fail closed: Clones reverts `ERC1167FailedCreateClone` on a zero address; `stageHooks` refuses unless the deployer returns exactly the mined address |
| INV-8 EIP-7702 | the Trader account | its delegation was revoked by the owner (type-4 transaction `0x93f9387d…e186`, authorization to the zero address, nonce 8, signer recovered = T); recorded in the ledger; T now has no code and nonce 9 |
| Reentrancy, callbacks | PoolManager unlock callbacks, transient locks (LendingSleeve, FairRouter) | logic unchanged by repricing; transient storage is not state gas |
| State creation in normal operation | deposits, sales, recycles create or update slots | costs more gas (up to the per-component ratios in §2); correctness unaffected. Loops are bounded (32 LP slots per shard, `maxLegs` per route); EIP-8037 applies the 2^24 cap to execution gas only, and these paths are state-heavy, not execution-heavy. Not measured under Glamsterdam: residual risk R-G2 |
| Off-chain fixed gas (INV-4) | deployment tooling | **the root cause**: forge's local Cancun-rule estimates. Fixed by §5 |

## 4. Evidence classes (do not mix)

| Class | What it shows | What it does not show |
| --- | --- | --- |
| Historical fork functional evidence: LIVE-02 rehearsal 46/46 (`data/live02/rehearsal/`), owner MetaMask dry run 20/20 (`data/live02/metamask/`), guard regression (`data/live02/guards/`) | contract logic, staging, resume, ledger, signing routes | anything about Glamsterdam gas: anvil 1.7.1 runs the older schedule |
| Historical GAS-01 benchmarks and every gas figure in `FUNDING_PLAN.md` / `TRANSACTION_PLAN.md` | relative cost under Cancun rules | Sepolia's current gas; superseded for budgeting by §6 |
| Current Glamsterdam execution evidence | the failed creation (status 0 at 1,308,106); public-node and independent-node estimates (`eth_estimateGas`, identical); the transactions sent from now on | nothing yet about our contracts' runtime under Glamsterdam beyond those estimates |
| Propagation evidence (fork, older gas rules) | that the node's estimate × 125% and the fee caps reach the wallet and the chain unchanged (`data/live02/gasrpc/`, `data/live02/metamask-gas/`) | the size of Glamsterdam estimates |

## 5. Tooling changes (no change under `src/`)

| Change | Behaviour | Validation |
| --- | --- | --- |
| `stage.sh` `LIVE02_GAS=rpc` (required for `public-testnet`) | forge runs with `--skip-simulation --gas-estimate-multiplier <margin ≥ 125> --with-gas-price <max fee> --priority-gas-price <priority>`; with `--slow` forge asks the RPC for `eth_estimateGas` on each exact transaction just before sending it, after the previous one is mined | `script/live02/regress_gas_rpc.sh`: 8/8 (gas limit = floor(estimate at the parent block × 125%); fees exact; estimate before each send and after the previous receipt; an unestimatable transaction is not sent) |
| `preview.sh` / `preview.py` RPC mode | per transaction: sender and confirmed nonce, creation address or target, decoded purpose, forge's local estimate, public-RPC estimate, independent-RPC estimate (`LIVE02_XRPC`), proposed gas limit, max fee, expected cost, maximum authorized cost (limit × max fee), balance after; exits 2 (stop) if the next transaction cannot be estimated or afforded | public Sepolia preview of the pUSD retry (§7) |
| `ledger.py` records EIP-7702 self-authorizations | a type-4 transaction whose authorization is signed by the sender consumes two nonces; the authority is recovered from the signature (`cast recover-authority`), never assumed | the Trader revocation recorded; ledger nonce = chain nonce = 9 |
| `browser_wallet_standin.py` records forge's wallet request (gas, fees, nonce) | rehearsal only | used by the propagation regression |

Observed forge 1.7.1 behaviour: when the node cannot estimate a transaction, forge does not exit; it waits after
"SKIPPING ON CHAIN SIMULATION" without sending. The preview gate stops before that point; if it happens anyway the
operator interrupts forge (nothing is lost).

MetaMask (owner, isolated profile, disposable DUMMY_1, fork): the two transactions it signed carry exactly the gas
limits forge set (1,257,795 and 1,257,825 = node estimate × 125%) and max fee 2 gwei / priority 0.01 gwei
(`data/live02/metamask-gas/verification.txt`). MetaMask's route-B hex-data sends choose their own gas and fees: the
owner checks the max fee there against the cap.

Foundry: the v1.9.0 and v1.10.x release notes (v1.10.1, 2026-11-26, is the latest stable) mention Amsterdam /
EIP-8037 handling (for example "under Amsterdam top-level creates are charged EIP-8037 account-creation state gas").
Not installed or verified here; adopting it would change the validated toolchain and needs owner approval and a full
re-validation. It could make a Glamsterdam-rule local fork possible (R-G1).

## 6. Budgets at the 2 gwei max-fee cap

Glamsterdam gas per transaction = the live public-node estimate where one exists before deployment (pUSD, pETH, shard
and sleeve implementations, router, gateway); otherwise an upper bound of 9.564 × the Cancun-rule receipt gas (the
largest EIP-8037/8038 component ratio, code deposit 7.651×, times 1.25 for refunds of at most 20%). Gas limits add 25%.
Affordability = gas limit × 2 gwei. Each transaction is still estimated live before it is sent; this table only sizes
the wallets.

| Account | Planned txs | Cancun-rule gas | Glamsterdam gas (est. or bound) | Gas limits | Max @ 2 gwei | Expected (base ≈ 8 wei + 0.01 gwei) | Contingency max | Total max | Balance | Covered |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| D | 23 | 21,020,880 | 169,516,929 | 211,896,161 | 0.4238 | 0.0017 | 0.0978 (40 judge top-ups) | 0.5216 | 2.5500 | yes |
| L1 | 9 | 873,600 | 8,354,889 | 10,443,611 | 0.0209 | 0.0001 | 0.0209 (repeat once) | 0.0418 | 1.0425 | yes |
| L2 | 9 | 753,901 | 7,210,118 | 9,012,647 | 0.0180 | 0.0001 | 0.0180 (repeat once) | 0.0361 | 0.0929 | yes |
| L3 | 4 | 386,089 | 3,692,457 | 4,615,571 | 0.0092 | 0.00004 | 0.0172 | 0.0265 | 0.8750 | yes |
| T | 10 | 2,443,272 | 23,366,838 | 29,208,547 | 0.0584 | 0.0002 | 0.1685 (50 recoveries + 5 trades) | 0.2269 | 0.8691 | yes |

Largest single transaction: the shard implementation, estimate 33,624,513, limit 42,030,641, at most 0.0841 ETH.
D's count includes the rehearsal's one judge top-up. If a transaction's live estimate makes the 2 gwei cap
unaffordable, the preview stops and the owner is asked; the cap is never raised silently.

## 7. Resumption procedure (public)

One transaction at a time: preview (public and independent estimates, limits, costs) → owner approval → stage run with
`LIVE02_GAS=rpc LIVE02_GAS_MARGIN=125 LIVE02_MAX_FEE_WEI=2000000000 LIVE02_PRIORITY_FEE_WEI=10000000` → owner checks
MetaMask shows the previewed gas limit and fees → confirms → receipt, code, bindings and ledger verified → the next
request in MetaMask is left pending (or rejected and forge interrupted) until its own preview is approved.

## 8. Residual risks

| Id | Risk |
| --- | --- |
| R-G1 | No local toolchain runs Glamsterdam rules, so no rehearsal of our contracts' runtime under them exists; the first Glamsterdam execution of each path is the public transaction itself (protected by the live estimate, the 25% margin and the fee cap) |
| R-G2 | Operator and judge transaction gas (deposits, sales, recycles, recoveries, exits) under Glamsterdam is unmeasured until each first runs; the bound in §6 sizes the wallets, not the per-transaction limits |
| R-G3 | EIP-8037/8038 are in Last Call and may still change (the EF repository says so); a later change on Sepolia would change estimates again, which the live estimation absorbs |
| R-G4 | forge waits rather than exits when estimation fails; mitigated by the preview gate and operator interrupt |
| R-G5 | Route-B (MetaMask hex data) gas and fees are chosen by MetaMask from its RPC; the owner checks them against the cap |
| — | The static review in §3 is inferred, not checked; UniversalRouter and Permit2 sources were not reviewed |

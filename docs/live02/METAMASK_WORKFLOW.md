# LIVE-02 — MetaMask signing workflow: what was verified and how to sign

**Nothing here was signed with MetaMask or sent to a public network.** Both signing routes were exercised end to end on
a private anvil fork of Ethereum Sepolia (`script/live02/rehearse.sh`), with a program standing in for MetaMask. The
MetaMask confirmation screen itself was not exercised (no wallet in this environment); §4 gives the owner a zero-value
dry run that covers it.

## 1. Routes

| Route | How | Used for | Contract creation |
| --- | --- | --- | --- |
| **A** forge `--browser` | forge serves a page on `http://127.0.0.1:9545`; the page asks MetaMask to send each transaction (`eth_sendTransaction`) and hands the hash back to forge | the seven deployer stages (`LIVE02_SIGNING=browser script/live02/stage.sh …`); any other stage | yes |
| **B** MetaMask hex data | `script/live02/calldata.sh` prints target and data; MetaMask: Send → to → amount 0 → Hex data → Confirm; then `ledger.py add` records the hash and checks it (`--complete` on the stage's last transaction) | operator stages (LP deposit/exit, funding, approvals, trades, recover) | no (MetaMask's send form cannot create contracts) |
| keystore (alternative) | `LIVE02_SIGNING=keystore:<name>`: forge signs with its encrypted keystore | any stage | yes |

## 2. What was verified (rehearsal, real time, no clock changes)

| Check | Result | Evidence |
| --- | --- | --- |
| Route A, creations | `stageTokens` (2 CREATE) and `stagePeriphery` (3 CREATE) sent through forge's wallet API; forge waited for each receipt (`--slow`) and saved the broadcast; the ledger recorded every receipt | `data/live02/rehearsal/logs/tokens.1.log`, `periphery.1.log`, `inject/standin_*.json` |
| Route A, calls | `stageRegister` (2), `stagePools` (2), `stageShard` (1) | same |
| Route B | LP2's four-transaction deposit and the trader's second hook B sale printed by `calldata.sh`, sent raw (`cast send <to> <data>`, what MetaMask's hex-data send does) and recorded by `ledger.py add`, which checked sender, target and the keccak of the data against the printed transaction | `data/live02/rehearsal/calldata/`, ledger `source: wallet-hex-data` |
| Wrong account | the stand-in refuses if forge asks for a sender other than the connected account; forge's `--sender` must be the MetaMask account | `script/live02/browser_wallet_standin.py` |

The stand-in (`script/live02/browser_wallet_standin.py`) performs exactly the calls of forge's page script
(`/api/connection`, `/api/transaction/request`, `/api/transaction/response`) and sends through the node's unlocked
account. It therefore tests forge's side of route A: request format, nonces, gas, hash hand-back, receipt waiting.

## 3. Findings about forge 1.7.1's browser wallet

1. **The port is fixed at 9545.** The page script calls `http://127.0.0.1:9545` whatever `--browser-port` says; with
   another port the page loads but cannot reach forge. Keep the default; free the port first.
2. **Session token.** The API answers 403 without `X-Session-Token`; forge puts the token in the page script it serves.
   Open the page fresh for each stage (each forge run has its own token and server).
3. **Fees.** forge proposes EIP-1559 fees from the RPC's `eth_maxPriorityFeePerGas` (2 wei on public Sepolia at the
   recheck; 1 gwei on anvil). MetaMask shows them as "site suggested" and may replace them with its own estimate
   (typically about 1–2.5 gwei priority on Sepolia, `data/live02/recheck/fee_history_30d.txt`). Either is fine; the
   funding plan assumes up to 10 gwei.
4. **A transaction that never lands blocks forge indefinitely.** With `--slow`, forge waited for a dropped transaction's
   receipt for more than six minutes despite `--timeout 20`. forge saves each sent hash and receipt as it goes, so
   interrupting it (Ctrl-C) loses nothing: `stage.sh` then records the mined transactions, and re-running the stage
   sends only what is missing (`RESUMABLE_DEPLOYMENT.md`).
5. **Rejecting in MetaMask** returns an error to forge, which stops the stage; transactions confirmed before it are
   recorded; re-run the stage.

## 4. Owner's zero-value dry run of the MetaMask screen (recommended before the public run)

Covers what the rehearsal could not: MetaMask's own confirmation flow with the five real account addresses.

1. Start a local fork: `anvil --fork-url <Sepolia RPC> --port 8545 --chain-id 11155111`.
2. In MetaMask, add a network "Sepolia fork (local)", RPC `http://127.0.0.1:8545`, chain id 11155111, currency ETH.
   (Do not edit the built-in Sepolia network.)
3. Give the five addresses fork-local test ETH: `cast rpc anvil_setBalance <address> 0x8AC7230489E80000 --rpc-url
   http://127.0.0.1:8545` (10 ETH each; exists only on the fork).
4. Run the deployer stages with `LIVE01_ENV=local-fork LIVE02_SIGNING=browser`, `LIVE02_RPC=http://127.0.0.1:8545`
   and a scratch `LIVE02_DIR` under `cache/live01/`; open `http://127.0.0.1:9545`, connect the deployer account, confirm
   each request. Then one route-B transaction (e.g. `fund`) from MetaMask's hex-data send, recorded with `ledger.py add`.
5. Switch MetaMask back to Sepolia and delete the fork network afterwards. Discard the scratch ledger.

## 5. Rules for the public run

- Keys never leave MetaMask (or forge's encrypted keystore). No seed phrase or private key in any file, terminal or
  chat. The repository's scripts read no key.
- Before each stage, MetaMask must show network **Sepolia (11155111)** and the stage's account; `stage.sh` checks the
  ledger nonce first.
- In route B, paste the data exactly; amount 0; after confirming, copy the hash and run `ledger.py add` with
  `--calldata-log` and the index printed: a mismatch in target or data is refused and must be investigated.
- Run `calldata.sh` immediately before sending: swap limits and deadlines come from the current block.

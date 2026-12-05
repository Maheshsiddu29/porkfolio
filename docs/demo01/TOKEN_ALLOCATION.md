# DEMO-01: Per-judge test-token allocation and funding workflow

**Allocation approved by the owner: 3,000 pUSD and 1 pETH per judge. Nothing has been sent.** Every transfer still
needs the owner's individual approval. No funding transaction was broadcast while preparing it.

## 1. What the tokens are

`pUSD` (6 decimals, 10,000,000 supply) and `pETH` (18 decimals, 4,000 supply) are `PorkfolioDemoToken` deployments
(`src/demo/PorkfolioDemoToken.sol`). Each supply was minted once, in the constructor, to the deployer D
`0xa5b7…4cf3`. There is no owner, minter, faucet, burn or pause function, so the only way to fund a judge is an
ordinary ERC-20 `transfer` from D. The tokens have no value and cannot be redeemed for USDC, ETH or anything else.

Read at Ethereum Sepolia block 12,267,358 (`data/demo01/allocation/fresh-quotes.json`):

| Account | pUSD | pETH | Sepolia ETH | Nonce |
| --- | ---: | ---: | ---: | ---: |
| D (deployer, holds the undistributed supply) | 9,820,000 | 3,995 | 2.548 | 36 |
| T (operator trader) | 53,538.889109 | 2.727057 | 0.869 | 36 |
| L1, L2, L3 (operator LPs; their capital is in the shard) | 0 | 0 | 1.042 / 0.093 / 0.875 | 5 / 9 / 4 |

## 2. Sizing from fresh quotes and the full judge flow

`script/demo01/judge-allocation.ts` verifies the ROUTER-02 replacement release with the SDK. It then reads one block's
oracle reference and the replacement hooks' own `sellQuote`/`recycleQuote`, and walks a judge's balances through the
whole demonstration. It is read-only.

```sh
node --disable-warning=ExperimentalWarning --experimental-strip-types script/demo01/judge-allocation.ts data/demo01/allocation/fresh-quotes.json
```

Reading at block 12,267,358: mid 1,585.76 USD/ETH, uncertainty u = 2,205 pips (cap 20,000), Hook A edge 0 pips, Hook B
edge e(500 pUSD) = 12 pips. Fundable 113,814.999801 pUSD; 3 of 32 LP slots used.

| Step (in demo order) | Fresh quote | Bound the dashboard signs (50 bps) |
| --- | --- | --- |
| Deposit | 1,000 pUSD; value 1e27 = `minValue`, so it is admitted (the check is `<`) | exact |
| Hook A exact-input sale | 0.5 pETH in, 791.134964 pUSD out | minimum output −0.5 % |
| Hook A recycle | 794.627718 pUSD for the 0.5 pETH | maximum payment +0.5 % |
| Hook B exact-output buy | 500 pUSD out for 0.316005 pETH | maximum input +0.5 % |
| Hook B recycle | 502.219485 pUSD for that pETH | maximum payment +0.5 % |

The flow's round-trip cost (recycle payments minus sale proceeds) is 5.72 pUSD at this reading. Minimum balances the
judge must hold at the start, payments taken at their signed bound:

| Case | Minimum pUSD | Minimum pETH | How it is computed |
| --- | ---: | ---: | --- |
| Fresh reading | 1,008.22 | 0.5 | exact quotes |
| Uncertainty at the hooks' cap (20,000 pips) | 1,045.10 | 0.5 | quotes scaled by (1e6 + u)/(1e6 + uMax); approximation |
| ETH −25 % at the cap | 1,037.25 | 0.5 | Hook B costs 0.4296 pETH; approximation |
| ETH +25 % between Hook A's sale and its recycle, at the cap | 1,247.28 | 0.5 | recycling the 0.5 pETH costs more pUSD; approximation |

If a judge keeps both commitments open at once, the pETH need is the sum: 0.822 pETH at the cap, 0.93 pETH at ETH −25 %.

**Allocation (approved): 3,000 pUSD and 1 pETH per judge.**

- It covers the deposit and both trade loops in every case above.
- About 1,957–1,994 pUSD (1,755 in the ETH +25 % case) and 1 pETH remain afterwards, before the deposit is withdrawn. That is enough for a second
  1,000 pUSD deposit (a second lot, its own countdown) and another round of both trades.
- 1 pETH lets a judge hold both commitments open at the same time.

The earlier approved figure (LIVE-02 A-3: 2,000 pUSD and 1 pETH) also completes the flow. It leaves about 957–994 pUSD
afterwards: one more trade loop, but no second deposit until the first is withdrawn after 24 hours.

Cost of the budget (40 judges, as in A-3): 120,000 pUSD (1.2 % of D's pUSD) and 40 pETH (1.0 % of D's pETH).

## 3. Constraints that bind before the tokens do

- **LP slots.** The shard admits at most 32 LP accounts (`lpCap`). 3 are used, so **29 judges can hold an LP position at
  the same time**. The 30th deposit reverts `ShardFull` until a slot is vacated. An account worth less than 1,000 pUSD
  with no lots, locks or commitments can be displaced. A judge who deposits exactly 1,000 pUSD cannot be displaced.
- **Fundable capacity.** An open sale removes its pUSD from "Fundable now" until it is recycled or recovered. The
  browser run measured this exactly: committed +793.570604 pUSD and fundable −793.570604 pUSD for a 0.5 pETH Hook A sale.
  One sale of each kind per judge, 40 judges all open at once, uses about 52,000 of the 113,815 pUSD. A recovery (not a
  recycle) after the 600 s TTL leaves capacity permanently lower by 0.9 × the funded pUSD, because funders receive pETH.
- **Oracle freshness.** Trades and recycles need a fresh reading from both providers (Chainlink ETH/USD `maxAge` 5,400 s,
  about an hourly heartbeat). Deposits, withdrawals and recovery do not.

## 4. Sepolia ETH for gas (judges obtain it themselves)

Receipt gas on public Sepolia (Glamsterdam pricing), from `data/live02/public/execution/manifest.json` and
`data/router01/acceptance/`:

| Transactions | Gas | Source |
| --- | ---: | --- |
| 4 first-time approvals (2 × ERC-20 → Permit2, 2 × Permit2 → Universal Router) | 514,734 | operator T |
| 4 deposit steps (approve gateway, mint claims, approve shard, deposit) | 1,207,381 | operator L3 |
| Hook A sale, Hook A recycle, Hook B buy, Hook B recycle (replacement release) | 2,732,715 | ROUTER-02 acceptance |
| Redeem, gateway claim approval, claims to tokens | not measured on Sepolia; ~1.8 M budgeted | estimate |
| **Total** | **an estimated 6.3 M** | 4.45 M measured |

At 2 gwei this costs about 0.013 ETH; at 10 gwei, 0.063 ETH. The observed effective price of recent operator
transactions was about 0.01 gwei. **The guide recommends 0.05 Sepolia ETH**, which a public Sepolia faucet can provide.
Faucet availability was not verified. The dashboard refuses any transaction whose maximum fee the account cannot
cover, before the wallet opens. The browser run checked this with an empty account.

Sending Sepolia ETH to judges from D is not part of the workflow. It is a plain ETH transfer, not an ERC-20 transfer, and
would need its own approval (decision O-3).

## 5. Funding workflow (`script/demo01/fund_judge.py`)

Each run sends at most one ordinary ERC-20 transfer from D. A judge therefore needs two runs, pUSD then pETH. Every run
has five owner-visible steps:

```sh
# 1. Read-only preview. Validates and writes the exact scope; prints its approval SHA-256.
python3 -I script/demo01/fund_judge.py preview --judge 0xJudgeAddress --asset pUSD --label "judge name or handle"
# 2. The owner reads the preview and approves by quoting the hash. Signing prompts for the keystore password.
python3 -I script/demo01/fund_judge.py sign --approve <sha256>
# 3. Re-checks everything, then submits the signed bytes.
python3 -I script/demo01/fund_judge.py broadcast --approve <sha256>
# 4. Two-RPC receipt verification, appended to the ledger.
python3 -I script/demo01/fund_judge.py verify
# Any time: totals and the pending transfer.
python3 -I script/demo01/fund_judge.py status
```

Run step 2 in a terminal the owner controls (for example `! python3 -I …` in this session). The password goes to
Foundry's `cast mktx` prompt; the script never sees a key or a password.

| Safeguard | How |
| --- | --- |
| Network | chain ID 11155111 from two independent RPCs (PublicNode and Tenderly by default), which must agree on the pinned block hash |
| Tokens | runtime code hash and decimals equal to the ROUTER-02 release manifest |
| Recipient | 20-byte hex; EIP-55 checksum enforced when mixed-case; not zero; not a precompile; not a Porkfolio contract, feed or operator account; no code (contracts and EIP-7702 delegations are refused, since the dashboard needs a direct account) |
| Amount | the shortfall to the fixed allocation, never more; a second funding of the same judge and asset needs `--allow-repeat --reason`; at most 40 judges |
| One at a time | a pending transfer blocks any new preview; D's latest and pending nonces must be equal |
| Approval | SHA-256 of the canonical scope. Signing and broadcast refuse a different hash or a modified scope file |
| Signing | Foundry keystore account `porkfolio-deployer` through `cast mktx` with a dead RPC URL. The signed transaction is decoded and compared field by field (type, chain, nonce, gas, fees, value, sender, destination, calldata, empty lists) before it is stored with mode 0600 |
| Broadcast | re-reads nonce, recipient code and balance, D's token and ETH balances, the simulation (`transfer` returns true), the gas estimate (≤ approved limit) and the base fee (≤ max fee). Any change refuses. The attempt is recorded before submission, so an uncertain submission is reconciled by hash, never re-sent |
| Receipt | status 1 and the same block hash on both RPCs; at least 2 confirmations; the mined transaction equals the scope; exactly one `Transfer(D, judge, amount)` log from the token; balance changes exact at the receipt block when the RPC serves that state |
| Records | `cache/demo01/judge-funding/` (git-ignored, because judge addresses are not committed): `ledger.json`, both receipts, the archived scope, the signed bytes |
| Fees | defaults: max fee 2 gwei, priority 0.01 gwei (the LIVE-02 public settings); hard cap 50 gwei |

There is no server, endpoint or unattended mode. Fork rehearsal (`DEMO01_FORK_TEST=1`) is accepted only when every RPC
is a loopback anvil node. It then signs with anvil's public test mnemonic instead of the keystore.

**Public-network gas for one transfer** (read-only preview against public Sepolia, then abandoned unsigned): estimate
141,486 on both RPCs, gas limit 176,858, at most 0.000354 ETH at the 2 gwei cap. That is about 0.028 ETH for 80
transfers at the cap. D holds 2.548 ETH. Fork rehearsals under the older gas schedule estimate 51,126 for the same
transfer, so fork gas is not evidence for Sepolia gas.

**Rehearsal** (`bash script/demo01/test-fund-judge.sh`, isolated fork, log `data/demo01/funding-rehearsal/rehearsal.log`):
26 of 26 checks passed.

- Refusals: wrong chain, a fork test against a public RPC, malformed address, bad checksum, zero, precompile, token,
  operator, Permit2, price feed, unrelated contract, repeat funding, second pending transfer, wrong hash, broadcast
  before signing, tampered scope, recipient balance change and nonce change between signing and broadcast, insufficient
  D stock, repeat without reason.
- Full pipeline twice (3,000 pUSD and 1 pETH), each receipt-verified with exact balance deltas.
- Abandon of a signed, unbroadcast transfer.
- The shortfall-only top-up (2,999.999999 after a 1-unit dust transfer).

## 6. Judge request handling

Requests arrive as public GitHub issues (DEMO-02; this settles the request channel of decision O-2). The **Request demo
tokens** button (dashboard Wallet page and Start here, website quickstart, docs "Using the app") opens
`https://github.com/Maheshsiddu29/porkfolio/issues/new` prefilled with the title "Demo tokens: 3,000 pUSD and 1 pETH for
0x1234…abcd", the network, the address (or a placeholder) and four acknowledgements: the issue is public, distribution
is manual, Sepolia ETH is separate, and the account is a direct account. The link is built by
`frontend/rc1-dashboard/live/token-request.js`. Nothing is sent automatically: there is no backend, bot or key in the
app, and the issue is only a request.

1. Read the issue. Treat the address in it as untrusted input: copy it from the issue, not from a reply or an edit by
   someone else, and check it is a valid checksummed address.
2. The owner checks it is a direct (EOA) account on Sepolia and has not been funded before (the ledger lists every
   transfer).
3. pUSD transfer: preview, owner approval, sign, broadcast, verify.
4. pETH transfer: the same five steps.
5. Reply on the issue with both transaction links and the quickstart link, then close it. Decline or ask again on the
   issue if the address is a contract, a delegated account, already funded, or unclear.

GitHub Issues was checked on 2026-12-05: enabled on the public repository, 0 open issues. Opening an issue requires a
GitHub sign-in.

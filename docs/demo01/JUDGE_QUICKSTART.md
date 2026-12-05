# Porkfolio judge quickstart

Porkfolio lets independent Uniswap v4 hooks draw from one shared reserve. This guide shows how to try it on
Ethereum Sepolia in about fifteen minutes. A 24-hour wait applies before a deposit can be withdrawn.

> **pUSD and pETH are Porkfolio test tokens.** They have a fixed supply and no value, and they cannot be redeemed for
> USDC, ETH or anything else. This is an unaudited testnet demonstration.

The same six steps appear on the website (**Try it on Sepolia**) and as a live checklist on the dashboard (**Start
here**). On the dashboard, each step turns green from your wallet's actual state.

| # | Step | What to do | You are done when |
| --- | --- | --- | --- |
| 1 | Open Porkfolio | Open the live dashboard (`/live/`) or the website's **Try it on Sepolia** section. | The overview shows **Live**. |
| 2 | Connect a wallet | Under **Wallet**, choose MetaMask or another browser wallet. Use a direct account (EOA). Smart accounts and EIP-7702-delegated accounts can view balances but cannot transact here. | Your address appears with an **Ethereum Sepolia** tag. |
| 3 | Switch to Ethereum Sepolia | Press **Switch to Sepolia** if the wallet is on another network (chain ID 11155111). | Step 3 shows **Done**. |
| 4 | Get Sepolia ETH | Use any public Sepolia faucet. The whole journey needs an estimated 6.3 million gas. 0.05 Sepolia ETH leaves ample room. | Step 4 shows **Done** (at least 0.01 ETH). |
| 5 | Request test tokens | Press **Request demo tokens** (Wallet page, Start here, or the website quickstart). It opens a prefilled GitHub issue with your Sepolia address; review it and submit. After review, the team transfers **3,000 pUSD and 1 pETH** with two ordinary ERC-20 transfers. There is no faucet. | You hold at least 1,000 pUSD and 0.5 pETH. |
| 6 | Choose a path | **Liquidity provider**, **Trader** or **No wallet** (below). | |

### Requesting test tokens

- **The request is public.** It is an issue on the public repository
  [Maheshsiddu29/porkfolio](https://github.com/Maheshsiddu29/porkfolio/issues), so your address and GitHub username are
  visible to everyone. You need a GitHub account.
- **Distribution is manual.** The Porkfolio team checks each request and sends the tokens by hand. It is not instant,
  and nothing is sent automatically. The team replies on the issue with both transaction links.
- **Sepolia ETH is separate.** Get it from a public Sepolia faucet before you start (step 4); the request does not
  include ETH.
- **Never post a secret key, recovery phrase or password.** Porkfolio will never ask for one.
- On the Wallet page, **Copy** copies your connected address, and the request link already contains it. Without the
  app, the website button opens the same issue with a placeholder for the address. Details: [DEMO-02](../demo02/README.md).

Token contracts (Ethereum Sepolia): pUSD `0x49d5e60035e13b3736e5d26ef7eceaba52f9cc39` (6 decimals), pETH
`0x38293a5d8a879af5e2eb2d3eb80121ca82f6acc1` (18 decimals).

## Liquidity provider (about 5 minutes, then 24 hours)

1. **Liquidity provider → Deposit**: enter `1000` pUSD and leave pETH at 0. Deposits below 1,000 pUSD are refused
   before any transaction.
2. Press **Review next deposit step** four times: approve the claim gateway, mint claims, approve the shard, deposit.
   Each step shows an exact amount and its simulated result before your wallet opens.
3. Your position appears with a lot that **matures 86,400 s after its block**, a countdown in block time, and what is
   withdrawable now and why.
4. After maturity: **Withdraw → Preview withdrawal** shows the exact simulated payout. Then convert the claims back to
   tokens: approve the gateway for the claims, then **Convert**.

Why the wait: without it, an LP who can predict trades could deposit just before them, take a share of the result and
leave at once. Maturity does not guarantee a full withdrawal in pUSD. Capital that funds open commitments waits for
them to settle, and settlement can return pETH in kind.

## Trader (about 5 minutes)

First set four exact approvals in **Wallet → Prepare an approval**: pETH and pUSD to Permit2 (ERC-20), then Permit2 to
the Universal Router with an expiry (for example 1 pETH and 3,000 pUSD).

1. **Hook A, exact input**: Trade → `Hook A · exact pETH input`, `0.5` → **Get quote**. Check the quoted output and the
   **minimum pUSD output**. The price is the oracle mid widened by the oracle's uncertainty and Hook A's fixed edge
   (0 pips on Sepolia). Review, then confirm in the wallet. The result shows commitment **#k · Open** and the LPs who
   funded it.
2. **Recycle it**: `Hook A · recycle commitment`, quote ID `k` → check the **maximum payment** → confirm. The result
   lists each original funder's credit.
3. **Hook B, exact output**: `Hook B · exact pUSD output`, `500` → check the **size-dependent edge** and the **maximum
   payment** in pETH → confirm. It is funded from the same reserve as Hook A.
4. **Recycle it** with `Hook B · recycle commitment`.

If you deposited first (at least 12 s before the trade), your own address appears among the funders and is credited
when the commitment is recycled.

## No wallet

The dashboard reads Sepolia without a wallet:

- the live reserve (fundable, committed and physical balances);
- quotes for both hooks;
- **Confirmed receipts**: six public transactions with per-LP funding and settlement;
- **What this demo shows**;
- the recorded **RC1 Replay**, which includes the optional lending research.

## If something is unavailable

- **"Oracle: Unavailable"**: new trades and recycles wait for a fresh price. Deposits, withdrawals and recovery still
  work. Use **Confirmed receipts** to see completed trades.
- **"Unavailable · could not return a verified snapshot"**: the public RPC is failing. The page retries automatically;
  the receipts and guidance stay readable.
- **Refused before the wallet opens**: the message says why (insufficient ETH for the maximum fee, insufficient token
  balance, missing approval, below the deposit minimum, or a quote above fundable liquidity).

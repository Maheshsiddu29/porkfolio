# Known limitations

Everything here applies to the LIVE-02 code (`161f8b4`) and to the ROUTER-02 replacement router
(`src/rc2/LegacyScanRouter.sol`) deployed on Ethereum Sepolia, unless marked otherwise. IDs beginning `A01-` come from
the [independent review](audit/AUDIT01_INDEPENDENT_REVIEW.md), which is an engineering review, not a formal audit.

## Open findings from the independent review

- **A01-H1, high: router liveness. Fixed for new trades; still present in the legacy router.** In `FairRouter`, anyone
  can create shards and join them, and a curator can pause its own shards at any time. If nine or more paused shards
  hold the lowest pass, every routed sale reverts `Fragmented`. The revert also undoes the step that would have made
  them dormant, so the block persists.
  - **Fix:** the replacement `LegacyScanRouter` (ROUTER-01/02) checks up to its 128 configured positions without an
    early stop. Below-floor members consume no funding visit or pass charge. It is the client default for new trades
    since the public acceptance.
  - **Bound:** the fix is qualified for the deployed configuration only: depth 7, 128 positions, 8 funded legs, 12
    visits. Targeted swaps stayed under 15 M gas (largest 13,588,358, Cancun rules). At 256 positions both hooks exceed
    15 M, so that size is unsupported. No exhaustive gas bound over all reachable states or future gas schedules exists.
  - **Legacy:** the legacy router and hooks keep the flaw. Clients use them only to recycle or recover legacy
    commitments, which do not route. Anyone can still call `evict` on paused shards there.
  - **Evidence:** reproduced by [`AUDIT01_RouterParkDoS.t.sol`](audit/poc/AUDIT01_RouterParkDoS.t.sol);
    [root cause](router01/ROOT_CAUSE.md); [qualification](router01/RELEASE_QUALIFICATION.md);
    [independent review](router01/INDEPENDENT_REVIEW.md).
- **A01-L1: single-shard SDK and app.** They verify trades against the one manifest shard. If another party's shard
  joins the router and funds part of a quote, a correct trade shows "Requires review", and a recycle can only buy back
  the manifest shard's leg. Trade prices are unaffected.
- **A01-L2: Hook B's size-dependent edge is per swap.** Splitting a sale into smaller swaps, possibly in one
  transaction, avoids most of it, and the 47,500-pUSD limit caps one quote, not total flow. With the deployed
  parameters the most that can be avoided is 190 pips (0.019%). It is a per-swap fee schedule, not an impact model or
  a risk limit.
- **A01-L3: registered hooks are fully trusted.** A shard pays the reserved USDC for whatever counter amount a
  registered hook mints, and routing requires shards to accept every hook the factory admin ever registers.
  Registration is permanent. The admin (one EOA on LIVE-02) cannot move tokens directly, but a hook it registers could
  fill quotes for dust. A production design needs a timelock, a guardian and a registration delay.
- **A01-L4: PR-1 disclosure placement. Partly addressed.** The fixed-valuation disclosure is in the README, the judge
  quickstart and the live app's Liquidity provider panel ("A pETH deposit is valued at the fixed 3,000 pUSD reference,
  not the market price"). The overview card still shows only the no-redemption-value note.
- **A01-L5: a curator can block recycles.** Revoking hook acceptance (`setAcceptance`) makes `recycle` revert, so that
  shard's open quotes can then settle only in kind after the 600-second lifetime. Pausing does not have this effect.
  This contradicts the LIVE-01 handoff's statement that a curator cannot block settlement.
- **Informational (A01-I1 to I6).**
  - **Cast bound (I1):** Hook A has an unbounded `int256` → `int128` cast. It is unreachable, but should be bounded
    the way Hook B bounds its casts.
  - **Duplicate guard and Permit2 expiry (I2):** the app's duplicate-submission guard is per browser tab, and Permit2
    expiry has no default or cap.
  - **Gas figures (I3):** historical GAS-01 gas and current Sepolia gas are different measurements.
  - **Worktrees (I4):** two sibling worktrees from before the single-repository policy remain registered
    (`Piggybank-gas01`, `Piggybank-gas01-base`). They were not touched.
  - **`--sizes` exit code (I5):** `forge build --sizes` exits 1 because of test harnesses only.
  - **Recycle economics (I6):** recycling is not arbitrage-driven (see below).

## Deployment-specific (LIVE-02)

- **PR-1, fixed valuation.** The ledger values pETH at a fixed 3,000 USD for the minimum deposit, the displacement
  threshold and the unexpired-lot floor. Below that price a pETH-holding LP can withdraw part of its principal early.
  LIQ-01 measured 3,314.41 USD of market value leaving early from a 10,000-pUSD deposit at a 1,662 USD market. Above
  that price the checks over-lock. Payouts and accounting are unaffected. Accepted for the testnet only; it blocks any
  deployment that holds value. [Production readiness](live02/PRODUCTION_READINESS.md)
- **Single points of control.** One EOA is the factory admin and the curator of the public shard. It can pause the
  shard, which stops new sales, or revoke acceptance, which also blocks recycles (A01-L5).
- **Oracle dependence.** Both hooks require two live sources (`minSources = 2`). A stale or diverging feed refuses
  sales and recycles. Exits, lapse, recovery and leaver release do not read the oracle. Sepolia feeds may not follow
  mainnet push guarantees, so the configured deviation thresholds are assumptions there.
- **Gas schedule.** Sepolia runs a newer gas schedule than the pinned Foundry release simulates. Every public
  transaction used the network's own estimate. Large configurations (many LPs × many legs) have not run under it.
- **Not yet demonstrated publicly.** LP withdrawals are pending lot maturity (2026-12-04 05:12–06:41 UTC). There is no
  lending sleeve on the public shard. Judge token distribution is prepared and rehearsed on a fork, but no transfer has
  been sent.
- **LP slots.** The shard admits at most 32 LP accounts and 3 are used, so 29 judges can hold LP positions at once. The
  next deposit reverts `ShardFull` until a slot is vacated.
- **Judge tokens.** Each judge receives 3,000 pUSD and 1 pETH by owner-approved ERC-20 transfers (the deployer holds
  9,820,000 pUSD). There is no faucet. Judges obtain Sepolia ETH themselves; faucet availability is not verified.
- **Client scope.** The dashboard does not offer queued exits (`request` / `complete`), because `request` emits no event
  to list them afterwards. Native MetaMask signing over HTTPS has not been tested; it waits for an approved Vercel
  preview. Neither frontend is hosted.
- **npm advisories (accepted, not upgraded).** `vite` 7.3.6 has five development-server advisories (fixed in 7.3.8).
  Production output is static, and the local servers bind to 127.0.0.1. `ws` < 8.23, reached through `viem`'s
  WebSocket transport, has a client memory-exhaustion advisory. The SDK and the app use HTTP transport only, and
  browsers use the native WebSocket. [Triage](release/RELEASE02_REPORT.md#npm-advisories)
- **Deployed source comments.** The NatSpec in seven deployed source files still says "not deployed". Bytecode is
  unaffected. The comments are left unchanged so that the source stays byte-identical to the deployed revision.

## Economic behaviour (implemented, not guaranteed)

- **No arbitrage incentive.** Sales pay the pool's lowest band price and recycles its highest. Under the oracle's own
  assumptions neither is arbitrage-profitable, so flow comes from traders who need it, or from informed traders when
  the band is wrong.
- **In-kind settlement is the default.** Without a willing recycler, a quote settles in kind after 600 seconds and the
  funders hold the counter asset bought at the sale price. The public run ended with LPs holding 2.27 pETH from two
  in-kind recoveries; its recycles were operator-driven.
- **Lending.** Lending works mechanically; LEND-01 found no evidence that it improves returns.

## Earlier research results (RC2)

- **W1 gas.** RC2's live-oracle W1 was 1,017,912 gas, over the 1,000,000 target. The deployed GAS-01 ledger measures
  727,766 on the same Unichain fork (Cancun rules).
- **CE-4.** One requirement was missed: refusal while idle fell from 14.56% to zero, while the largest admitted quote
  fell from 549,000 to 540,000 USDC.
- **T2 steering.** The T1 fairness result concerns normalized routed volume. A trader with private knowledge of quote
  quality can still steer which quotes reach its shard (T2).
- **Dormant shards.** Dormant shards can need a permissionless `poke` after deposit, lapse or recovery. The economic
  study assumed prompt keeper activity.
- **Unichain oracle configuration.** The evaluated Unichain configuration's sequencer uptime feed lacked provider
  support, and the USDC proxy feeds were not independent.
- **Assurance.** No audit, formal proof or RC2 mutation campaign.

[RC2 evidence and open decisions](release/RC2_RELEASE_REPORT.md)

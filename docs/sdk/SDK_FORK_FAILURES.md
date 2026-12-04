# ROUTER-02 SDK fork suite: two state-dependent failures

`npm --prefix sdk run test:fork` forks Ethereum Sepolia on 127.0.0.1 and drives the SDK against the deployed bytecode
with impersonated accounts. Nothing is sent to a public network. Earlier runs passed 5/5. At the latest finalized block
(12,268,563), two tests failed. This report covers each failure on its own. Neither is an SDK or contract defect: each
test asserted a property of public chain state that later changed, not the property it set out to prove.

| Run | Block | Result | Log |
| --- | --- | --- | --- |
| Original suite, latest finalized block | 12,268,563 | 3 passed, 2 failed | [log](../../data/docs02/sdk-fork/original-at-latest-12268563.log) |
| Original suite, pinned before the new public commitments | 12,267,700 | 5 passed | [log](../../data/docs02/sdk-fork/original-at-12267700.log) |
| Corrected suite | 12,267,700 | 5 passed | [log](../../data/docs02/sdk-fork/corrected-at-12267700.log) |
| Corrected suite | 12,268,563 | 5 passed | [log](../../data/docs02/sdk-fork/corrected-at-12268563.log) |

`ROUTER02_FORK_BLOCK` now pins the fork block. Without it, the suite still uses the latest finalized block.

## Public state that changed

At block 12,268,563 the shared shard holds two filled, unsettled replacement-release commitments. A read-only SDK
query at that block (`getLive02Commitment` over every quote ID of both releases) returned:

| Release | Hook | Quote ID | State | Funded pUSD (raw) | Counter asset held (raw pETH) | Funders | Deadline (Unix s) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| replacement | A | 2 | 2 (filled) | 771,232,340 | 500,000,000,000,000,000 | 3 | 1,796,364,468 |
| replacement | B | 2 | 2 (filled) | 200,000,000 | 128,694,347,936,136,237 | 3 | 1,796,365,572 |

Both opened after the ROUTER-02 acceptance round, which ended at block 12,266,786 with zero open commitments. Both are
past their deadlines, so anyone can `recover` them in kind for their original funders. LP1
(`0xac0a…6e36`), the LP the suite uses, is one of the three funders of each.

## F-1: "replacement Hook A sale … recycling credits original funders"

**Failure.** `assert.equal(after.openCommitments, 0n)` failed with `2n !== 0n`.

**Cause.** The test sells through Hook A, recycles the same quote, and then expected the shard to hold no open
commitment at all. That holds only if the shard held none at the fork block. Its own round trip did close: the count
returned to its starting value of 2.

**Correction.** The test now asserts two things:

- `after.openCommitments == before.openCommitments`, so the round trip leaves no commitment of its own open;
- the recycled quote's commitment state is 0 (settled), read with `getLive02Commitment`.

The old check only passed while the shard held no other commitments. The new pair checks this quote's own commitment
directly, whatever else the shard holds. The physical pUSD and pETH checks are unchanged.

## F-2: "deposit creates a lot maturing 86,400 s after its block; withdrawal follows the simulated redeem"

**Failure.** After a 24 h + 1 s warp, the SDK reported `withdrawable`. The test expected `partially-withdrawable`
because LP1 had `exposedFunded > 0`.

**Cause.** The expectation contradicted the contract. `RuleXShard.redeem` calls `RuleXLedger._redeem`, which limits the
payout only through `_limit`:

```
headroom = V(unlocked free tokens) + exposure × PX0 − value of unexpired lots
```

Committed pUSD is not part of the unlocked balance, and it raises headroom. Once every lot has matured the floor is
zero, so `redeem(100%)` pays the whole unlocked balance whether or not the LP funds open commitments.
`withdrawalEligibility` therefore correctly returns `withdrawable` and lists `open-commitments` as a reason. Earlier
runs never hit the exposure branch because LP1 had no exposure at those blocks, so the wrong branch went unnoticed.

**Correction.** The test now asserts `status == 'withdrawable'` after maturity, and that `open-commitments` appears in
the reasons exactly when `exposedFunded > 0`. The existing exact comparison between the simulated and executed redeem
is unchanged. The corrected suite exercises both branches: block 12,267,700 without exposure, block 12,268,563 with it.

## What this does not change

- No SDK source, contract, ABI or deployment changed.
- The live app already labels the state as "Fully withdrawable now · unlocked balance only" and keeps committed
  balances separate.
- Neither expired commitment has been recovered on Sepolia. Recovering them would be a public transaction, which needs
  owner approval.

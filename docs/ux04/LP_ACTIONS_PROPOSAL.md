# UX-04 §6: `claimOwed` and queued exits — implementation proposal

Status: **proposal only; nothing here is implemented.** No contract change is proposed for this release. Checked against
`src/rc/RuleXShard.sol` and `src/rc/RuleXLedger.sol` (the source of the deployed `shardImplementation`), the SDK
(`sdk/src/live02-lp.ts`, `sdk/src/transactions.ts`) and, read-only, the public Sepolia shard
`0xEfE420a72F39A365f1583Fff8539674F8f08be06` at block 12,270,996.

## 1. What the contracts expose

| Function | Caller | Effect | Event | Readable state |
| --- | --- | --- | --- | --- |
| `claimOwed()` | the LP only (`msg.sender`) | pays `owedOf[msg.sender]` and zeroes it | none from the shard; the PoolManager emits ERC-6909 `Transfer(shard → LP)` per non-zero token | `owedTo(lp)` view |
| `request(frac)` | the LP | locks `frac` ppm of the unlocked balance (limited like `redeem`), returns `(rid, p0, p1)`, matures at `t + 3,600 s` | **none** | no view: `reqA`, `reqB`, `ridCounter` are `internal` |
| `complete(rid)` | anyone | after maturity pays exactly the locked amounts to the request's LP | none from the shard; ERC-6909 `Transfer(shard → LP)` | none |

`owedOf` fills when a leaver's part of a commitment is released (`release(hook, k, lp)`) or settled; `request` is a
second exit path next to the instant `redeem`.

Observed on Sepolia (read-only): `ridCounter` (storage slot 14) is 0, so no queued exit has ever been made on this
deployment; the public LP's `owedTo` is `[0, 0]`.

## 2. `claimOwed`: can be supported safely without contract changes

**Transactions.** One: `shard.claimOwed()` from the LP. No approval is needed (the shard pays from its own claims).

**Eligibility (read at the fresh preflight block, never from a cached snapshot).**
- The connected account is a direct account on Sepolia (the existing transaction-manager checks).
- `owedTo(lp)` at that block is non-zero in at least one token.
- `simulateContract(claimOwed)` from the LP at that block returns `(p0, p1)` equal to `owedTo(lp)`.

**Receipt verification.**
- Receipt status `success`, in a canonical block (the manager's existing reorg checks).
- `owedTo(lp)` at the receipt block is `[0, 0]` and was `(p0, p1)` at `block − 1`.
- The receipt contains exactly the ERC-6909 `Transfer(caller = LP, from = shard, to = LP, id, amount)` logs for each
  non-zero `p0`/`p1` with the reviewed claim IDs; the LP's claim balances rose by `(p0, p1)` between `block − 1` and
  `block` (this extends `verifyLive02LpAction`).

**SDK changes.** Add `{ kind: 'lp'; action: 'claim-owed'; owner }` to `Live02LpAction`, its encoder, validator and
verifier, and a label. The Liquidity view already shows unclaimed leaver payments as a capital part; it would add a
"Claim" button there, then link to the existing claim conversion.

**Risk.** Low: the call takes no arguments and pays only the caller. The existing activity feed already labels these
payouts ("Leaver payment claimed") from the transaction selector.

## 3. Queued exits: possible only through storage reads; recommend a protocol event instead

`request` does not emit an event and its request record has no view. A client therefore cannot list an LP's pending
requests, their maturity or their `rid` through the ABI. `rid` is only the call's return value, which a receipt does not
contain. Two options:

**Option A (no contract change, not recommended for a hosted app).** Read the request records from storage with the
pinned build's layout (`forge inspect src/rc/RuleXShard.sol:RuleXShard storageLayout`):
`reqA` slot 8, `reqB` slot 9, `ridCounter` slot 14. `reqA[rid] = idx << 160 | maturity << 96 | p0`, `reqB[rid] = p1`.
The layout was checked on the deployed clone: `eth_getStorageAt(idxOfLp[lp])` (slot 24) equals the `idxOfLp(lp)` view (1
for the public LP). A client would read `ridCounter`, then `reqA`/`reqB` for each `rid`, keep those whose `idx` equals
`idxOfLp(lp)` and whose `reqA` is non-zero (unpaid), and offer `complete(rid)` after maturity.
- Requests: one `request(frac)` (simulate first to show `p0`, `p1`), later one `complete(rid)` (anyone may call).
- Verification: `reqA[rid]` becomes zero and the ERC-6909 transfers to the LP equal the stored `p0`, `p1`.
- Drawbacks: depends on an internal storage layout that no interface promises; every request ever made must be read
  (O(`ridCounter`) storage reads) because nothing indexes them per LP; a future implementation would silently break it.
  It must be gated by the shard's exact runtime code hash (already verified on connect).

**Option B (future protocol release, recommended).** Emit
`ExitQueued(address indexed lp, uint256 indexed rid, uint256 p0, uint256 p1, uint256 maturity)` in `request` and
`ExitCompleted(address indexed lp, uint256 indexed rid, uint256 p0, uint256 p1)` in `complete`, and add a
`requestOf(uint256 rid)` view. The log index would then list pending exits per LP exactly like deposits.

The Liquidity view keeps showing queued-exit locks as a capital part (from `lpState`), as now.

## 4. Limitations that need a future protocol release

- Per-LP settlement results (recycle, recovery, lapse, release) emit no event: per-trade LP earnings remain a net
  per-token figure (UX-03 identity). See `UX04_REPORT.md` §5 for the archive-read alternative and its cost.
- Recovery and lapse emit no event, so they cannot be discovered from logs; only browser-observed receipts show them.
- Queued exits (above).

## 5. Owner decision needed

1. Approve `claimOwed` for a UX-05 implementation (SDK action + Liquidity button + tests), or defer.
2. Queued exits: wait for a protocol release with events (B), or accept storage-layout reads (A) with the drawbacks above.

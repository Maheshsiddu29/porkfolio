# P3B-0 architecture decision: scaling the LP entitlement

Date: 2026-11-30. Inputs:
- `P3B0_INDEXED_ACCOUNTING_PROOF.md` (proofs and verdicts);
- `P3B0_COUNTEREXAMPLES.md` (executed traces);
- `P3B0_GAS_BENCHMARK.md` (measurements).

This document recommends; it decides nothing. Every option that departs from the evaluated rule says so, and none
is selected without the owner's economic review.

## 1. The constraint

The owner asked for three things at once:

1. the evaluated entitlement, exactly (rule X: proportional funding by admissible capacity, per-quote ownership,
   86,400 s lots);
2. funding and settlement whose cost does not grow with the number of LPs;
3. permissionless LP onboarding, with no protocol-wide LP maximum.

P3B-0 shows that 1 and 2 cannot hold together on-chain:

- Rule X's integer split gives remainder units by comparing every eligible LP's remainder. Any exact implementation
  pays a per-LP cost on every quote: measured floor about 27.7k gas per LP per funding and 27.9k per settlement.
- Relaxing only the rounding does not help enough. Exact rational rule X avoids touching passive LPs, but moves the
  work into per-LP realization of size O(history) or O(open quotes squared). The inspected world has a 36,804-map
  backlog and m = 49.

Any scalable design therefore changes something the economics evaluated. The question for the owner is which
change to evaluate.

## 2. Options

| | A. Exact global index with lazy snapshots | A'. Exact rational operators (IO) | B-E. Epoch-batched compounding (index-compatible variant of rule X) | B-V. Bounded independent vaults, exact rule X in each | C. Off-chain exact computation, on-chain validity proofs |
| --- | --- | --- | --- | --- | --- |
| Entitlement vs rule X | Impossible (B1) | Rule X on rationals; differs by < 1 raw unit per stake per step | Differs in compounding and activation timing (section 3); per-quote ownership exact | Exact within each vault; quotes are funded by one vault's LPs, not all LPs | Exact |
| Funding / settlement cost in N | n/a | O(1) + detached funders + window LPs | O(1) (argued, not built) | O(N_vault), bounded by the vault cap | O(1) on-chain, plus proof verification |
| Per-LP realization | n/a | O(maps since checkpoint) or O(m^2 log Q): unbounded | O(epochs since checkpoint x quote lifetime / epoch) (argued) | O(own lots) | O(log N) Merkle proof against a proven root |
| Adversarial gas liveness | n/a | Detached-funder work grows with sybils that fund and exit | Clipped LPs re-enter at their own event (no per-funder settlement work) | Each vault bounded; sybils fill a vault, not the protocol | On-chain cost independent of N; liveness depends on provers |
| Economic approval needed | n/a | Rounding rule only, but impractical (m = 49, backlog 36.8k) | **Yes: new V4SIM evaluation** | **Yes: fragmentation and routing across vaults** | Yes if admission or exits wait for proofs |
| Engineering size | n/a | Large | Medium | Small (P3A AD-2 A, replicated) | Very large (circuit with largest-remainder sorting over N LPs) |
| Status | REFUTED | Impractical | Candidate for review | Fallback | Research track |

### Option A: exact global index

Refuted by B1, the largest remainder (smallest counterexample: 3 LPs, one 1-unit quote). Also refuted by B2, the
integer floor path. Not pursued.

### Option A': exact rational operator construction

Correct (equals rational rule X on all 8 traces), but its per-LP cost is unbounded and its global cost grows with m.
Not pursued.

### Option B-E: epoch-batched compounding (candidate)

Defined in section 3. Its index arithmetic is argued from the same linearity as sections 3.1 to 3.3 of the proof
document; it has not been executed. Its economics have not been evaluated. Both must happen before it can be
selected.

### Option B-V: bounded independent vaults

Exact rule X inside each vault. The per-vault LP cap is set by gas, and onboarding is permissionless because anyone
can open a new vault. So there is no protocol-wide maximum, but each vault is bounded; that is the same per-vault
constraint the owner has rejected as a permanent architecture at 48 LPs.

Derived gas sizing, from the measured per-LP funding-plus-settlement cost:

| Per-LP cost per quote | Source | LPs per vault at 5M gas per funding + settlement |
| ---: | --- | ---: |
| 55.6k | Floor (section 5 of the benchmark) | about 90 |
| about 111k | Reference model | about 45 |

The economic question this option raises:
- Proportional splitting of one quote across all vaults reproduces rule X over all LPs in rationals, since every
  vault then has the same alpha. But that costs O(all LPs) again.
- A scalable form must fund each quote from one vault. That changes which LPs bear which quotes and introduces
  routing and selection across vaults, which was not evaluated.

### Option C: off-chain exact computation with on-chain validity proofs

| Concern | Assessment |
| --- | --- |
| Trust | Soundness of the proof system, a correct circuit for rule X (including floor-plus-largest-remainder over N LPs per quote), and a correct verifier. No trusted operator: an allocation without a valid proof is rejected. Unsigned operator allocations are not accepted as a foundation |
| Data availability, withholding | Every input (deposits, exits, quote sizes, fills, results) is an on-chain event and rule X is deterministic, so anyone can recompute the state. Withholding proofs affects liveness only |
| Censorship | Provers cannot censor inputs; they can delay proofs. Requires permissionless proving and an escape hatch: if no proof arrives within T, anyone may advance the state with the on-chain exact computation, chunked (O(N) per event; slow but exact) |
| Challenge | None with validity proofs. An optimistic (fraud-proof) variant needs a challenge window, which is incompatible with rule X's instant exits: an exit paid against an unfinalized root cannot be recalled |
| Liveness and economics | Quote admission and LP exits need the current state. Until it is proven, admission can only use a conservative lower bound of capacity (extra refusals), and exits wait for a proof or pay a provable lower bound. Both change evaluated behaviour (exit timing matters to the informed-timing results) and need review |
| Engineering | A circuit for rule X with remainder sorting, proof generation per quote batch, verifier integration. Far beyond P3B scope |

## 3. Option B-E: epoch-batched compounding

The aim is to keep everything rule X does except immediate compounding of capital that spans an epoch boundary. That
is exactly what forces per-LP state (B3).

**Rule (hypothesis, not evaluated).** Epoch length E.

1. **At each epoch boundary**, every attached LP's funding capacity is its rule-X capacity a_o, computed from its state
   at the boundary. It becomes the LP's base b_o for the epoch.
2. **Within an epoch:**
   - each quote is split pro rata to b_o I(t), with a common index I;
   - a funding multiplies I by (1 - alpha);
   - a settlement of a quote funded in the same epoch adds gamma sigma to I. That is the same rule-X compounding,
     uniform across attached LPs, because they all funded that quote in proportion to their bases.
3. **A quote funded in an earlier epoch** credits its funders' tokens at settlement, exactly per quote. Its capacity
   effect waits for the next boundary. This is the first change from rule X.
4. **An LP event mid-epoch:**
   - Exits, locks and transfers pay at once but detach the LP from funding until the next boundary. This is the
     second change: the remaining capacity idles for up to E.
   - Deposits count from the first boundary at least 12 s later, instead of after 12 s. This is the third change.
5. **A clipped LP** (capacity <= 0 after its own exit) re-attaches at its next own event, not at the settlement that
   restores its capacity. This is the fourth change. In the inspected val3 log this case occurred 0 times.
6. **Rounding:** floors, with dust to an unowned account. This is the fifth change: under one raw unit per LP per term.

**Per-quote ownership.** Each quote stores sigma_k = alpha_k I(just before k) and its funding epoch. An LP's stake in
k is b_o^(funding epoch) x sigma_k, and its result is credited from the quote's per-unit result.

These records are immutable, and they are enough for anyone to verify who earned each quote's proceeds. This is the
"proof of who earns each quote" the brief asks for under Option B.

**Complexity (argued, not built).**

Hot path:
- Funding: I, A and one record per quote, O(1).
- Settlement: I or a (funding epoch, settlement epoch) cross table, O(1).
- Boundary: A for the next epoch from running sums, O(1).

LP realization: O(K x L / E), for K epochs since the LP's checkpoint and quote lifetime L (24 h after a fill). This is
bounded per epoch and chunkable.

Example sizes (derived, not measured): E = 4 h with a week of inactivity gives K = 42, L / E = 6, about 250 cross-table
reads.

**What must be evaluated before it can be chosen.** A preregistered V4SIM comparison of B-E against the frozen rule
X on development and validation worlds only:
- E in a small grid;
- the five changes above, separately and together;
- the P2-6 acceptance metrics (economic, adversarial, tail).

The frozen P2-6 specification and results stay as they are; this would be a new phase.

## 4. Recommendation

1. **READY FOR P3B-1: NO.** Do not start an indexed ledger: exact equivalence is refuted, and the exact rational
   construction is impractical at the measured sizes.
2. **Owner decision.** Which requirement to relax:
   - **(a) Keep exact rule X.** Accept a per-vault LP bound (B-V), with permissionless new vaults, and commission an
     evaluation of single-vault quote funding (fragmentation and routing). This is the smallest engineering step and
     reuses P3A AD-2 A. It is the bound the owner has already rejected as permanent.
   - **(b) Keep one shared reserve with LP-count-independent funding.** Commission the B-E evaluation of section 3.
     If it passes, run a P3B-0b spike: B-E in the probe, then a test-only Solidity ledger differential-tested against
     a B-E reference model and measured with this benchmark.
   - Recommended order: (b) first, because it is the only option that meets the owner's scalability goal with one
     reserve. Keep (a) as the fallback if the B-E evaluation fails. Treat C as a research track, not a P3B path.
3. **Not recommended:**
   - Liquity's settlement-time index (IN): it recreates rule D's transfer to late joiners, +$820 in T7.
   - Deferring compounding to each LP's own next event (IF): it refuses quotes rule X funds.
   - Any cohort model without economic review.

## 5. Future features: interface boundaries only (not implemented)

Neither feature is implemented, and nothing here adds guaranteed fees, lending, leverage or rehypothecation. The
invariant both must keep: **lent or committed assets are never counted as free capacity or as reserve backing.**

### 5.1 Backed, time-limited hook liquidity guarantees

A guarantee is a quote with a long reservation:
- It is funded at creation exactly like a quote: proportional, per-quote ownership, stake counted in each funder's
  committed E.
- It reserves the funded asset in its own pool until expiry.
- A draw converts part of the reservation into a fill in the same pool.
- Expiry or close settles the pool like a lapse or recycle.

```
interface IGuaranteeBook {
    // Funds and reserves `amount` of the funded asset for `hook` until `expiry` (bounded; the evaluated range is
    // reservation TTLs of 12-600 s and pools closed within 86,400 s of a fill).
    function reserve(address hook, uint256 amount, uint64 expiry) external returns (uint256 id);
    // Converts `amount` of the reservation into a fill (input in, output out), within the reservation.
    function draw(uint256 id, uint256 amount) external;
    // Settles the pool to its funders (lapse of the unused part, recycle or recovery of the filled part).
    function close(uint256 id) external;
}
```

Boundary conditions:
- A guarantee's backing is the funders' committed capital, never free tokens of non-funders.
- Its horizon must stay inside what was evaluated, or be evaluated.
- Fee terms for guarantees are not part of this milestone.

### 5.2 ERC-4626 yield adapters for unencumbered idle capital

Only an LP's own unlocked free tokens may go to a yield adapter, by the LP's explicit choice, into a per-LP sleeve.

```
interface IIdleSleeve {
    // Moves `assets` of the caller's unlocked free tokens into an allow-listed ERC-4626 vault. The amount leaves the
    // caller's capacity (it no longer funds quotes) and is not reserve backing.
    function toSleeve(address erc4626, uint256 assets) external returns (uint256 shares);
    // Redeems sleeve shares back into the caller's free tokens (capacity again from the next activation point).
    function fromSleeve(address erc4626, uint256 shares) external returns (uint256 assets);
}
```

Boundary conditions:
- Committed stakes, reserved pools and locked exit amounts are never eligible.
- The vault never lends pooled capital.
- Sleeve assets are excluded from capacity and from every backing check.
- Under B-E, a sleeve move is an LP event: it detaches the LP until the next boundary.
- Adapter liquidity and loss risk stay with the LP that chose it.

## 6. Next actions requiring owner approval

- Choose (a) or (b) in section 4.
- If (b): approve a V4SIM preregistration for B-E (development and validation worlds only), then a P3B-0b probe and
  test-only spike.
- If (a): approve the per-vault cap and an evaluation of single-vault funding.
- Decide whether a documented rounding rule (floors with dust) is acceptable in any design. It is needed in all
  scalable options.

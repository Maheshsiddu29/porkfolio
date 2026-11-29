# P3A engineering risk register

Date: 2026-11-29. Branch `impl/p3a-solidity-baseline` (worktree `../Piggybank-p3a`), from `main` `0239f5d`.

Sources:
- the frozen economic record: P2-6 `INDEPENDENT_EVALUATION_REPORT.md`, research branch
  `research/v4sim-economic-simulator`, commit `37f8c40`, sections 7-9 and Appendix A;
- the P3A reconciliation and plan (`P3A_BASELINE_RECONCILIATION.md`, `P3A_IMPLEMENTATION_PLAN.md`).

The economic tail entries (TR-*) are **known economic limitations of the evaluated mechanism**. They are not security
vulnerabilities and they are not resolved. No P3A work changes or claims to fix them, and no frozen economic
threshold (5% pooled, 10% p95, 24 h holding period, u_max 0.9, the per-group D3 settings) is changed. The engineering
entries (ER-*) are implementation risks of carrying the mechanism into Solidity. Each still needs a design decision or
a test in P3B.

The P2-6 verdicts stand as recorded:
- ACCOUNTING PASS;
- ECONOMIC REPORTED;
- ADVERSARIAL ACCEPTANCE PASS;
- TAIL-RISK EXCEPTIONS REQUIRES OWNER REVIEW;
- READY FOR SOLIDITY ENGINEERING YES.

The evidence is class M: constructed demand, hypothetical 12 s foresight, and gas, funding costs and fees not
modelled. A PASS does not authorise production deployment.

## 1. Economic tail risks (preserved from P2-6)

### TR-1. Evaluation worlds above 10% (25 instances in 23 worlds)

The additional existing-LP loss is the incumbents' result under the control minus under the informed run, normalised
by the world's CT N_LP. "Ratio" is that world's control / informed capital-time. The last column is the same world
against the other control. The list is copied unchanged from P2-6 section 8.1.

| # | Comparator | World (cell, seed) | Normalised | Additional incumbents' loss | World ratio | Other control: normalised / ratio |
| ---: | --- | --- | ---: | ---: | ---: | --- |
| 1 | A30 Ucirc | CORR rho 0.5 TTL 600, 7 | **19.4%** | $73,641 | 0.785 | Uday: 2.3% / 1.010 |
| 2 | M30 Ucirc | CORR rho 4 TTL 600, 6 | **18.5%** | $124,075 | 1.606 | Uday: 4.7% / 1.016 |
| 3 | A30 Ucirc | CORR rho 0.5 TTL 600, 1 | 16.7% | $63,011 | 0.793 | Uday: -3.8% / 1.034 |
| 4 | A30 Uday | CORR rho 0.5 TTL 120, 6 | 15.0% | $58,678 | **0.996** | Ucirc: -0.8% / 0.946 |
| 5 | A30 Ucirc | CORR rho 0.5 TTL 600, 0 | 14.2% | $50,459 | 0.825 | Uday: -0.9% / 1.020 |
| 6 | M30 Ucirc | CORR rho 4 TTL 120, 11 | 13.7% | $110,558 | 1.297 | Uday: 3.9% / 1.002 |
| 7 | A30 Uday | OVL50 rho 1 TTL 120, 7 | 13.5% | $136,411 | **0.956** | Ucirc: 1.4% / 0.909 |
| 8 | M30 Ucirc | CORR rho 4 TTL 120, 1 | 13.3% | $112,278 | 1.370 | Uday: -0.4% / 1.000 |
| 9 | T10 Uday | CORR rho 0.5 TTL 120, 6 | 12.8% | $50,302 | 0.833 | Ucirc: -1.2% / 1.070 |
| 10 | A30 Ucirc | CORR rho 0.5 TTL 600, 12 | 12.5% | $44,766 | 0.843 | Uday: 2.2% / 0.972 |
| 11 | A30 Uday | CORR rho 1 TTL 600, 1 | 11.7% | $56,057 | 0.876 | Ucirc: 5.6% / 1.024 |
| 12 | A30 Ucirc | CORR rho 0.5 TTL 600, 11 | 11.5% | $40,920 | 0.843 | Uday: 5.4% / 0.969 |
| 13 | M30 Ucirc | CORR rho 0.5 TTL 12, 5 | 11.4% | $28,377 | 0.916 | Uday: 0.1% / 1.001 |
| 14 | M30 Ucirc | CORR rho 0.5 TTL 12, 15 | 11.3% | $32,264 | 0.932 | Uday: 1.1% / 1.001 |
| 15 | A30 Uday | CORR rho 4 TTL 600, 10 | 11.2% | $75,949 | 1.318 | Ucirc: -6.0% / 0.964 |
| 16 | A30 Ucirc | SEQ rho 1 TTL 600, 10 | 11.1% | $88,219 | 0.924 | Uday: 9.7% / 0.946 |
| 17 | A30 Ucirc | CORR rho 0.5 TTL 600, 6 | 11.1% | $38,001 | 0.851 | Uday: -0.8% / 1.011 |
| 18 | A30 Ucirc | SEQ rho 1 TTL 120, 10 | 11.0% | $98,373 | 0.922 | Uday: 4.3% / 0.946 |
| 19 | A30 Ucirc | CORR rho 0.5 TTL 12, 12 | 10.9% | $26,509 | **0.996** | Uday: 4.0% / 1.013 |
| 20 | A30 Ucirc | CORR rho 1 TTL 600, 13 | 10.7% | $51,087 | 0.800 | Uday: -0.7% / 1.071 |
| 21 | T10 Uday | OVL50 rho 1 TTL 120, 7 | 10.5% | $106,587 | 0.907 | Ucirc: 0.2% / 1.105 |
| 22 | A30 Uday | SEQ rho 1 TTL 600, 6 | 10.4% | $79,216 | 0.932 | Ucirc: 9.3% / 0.872 |
| 23 | A30 Uday | CORR rho 4 TTL 600, 14 | 10.3% | $73,986 | 1.159 | Ucirc: -3.1% / 0.955 |
| 24 | A30 Uday | SEQ rho 1 TTL 600, 7 | 10.3% | $78,936 | 0.918 | Ucirc: -1.6% / 0.845 |
| 25 | A30 Ucirc | CORR rho 1 TTL 600, 10 | 10.0% | $44,506 | 0.840 | Uday: 1.8% / 1.012 |

**Distribution of the exceptions:**
- **By comparator:** T10 Ucirc 0, T10 Uday 2, A30 Ucirc 11, A30 Uday 7, M30 Ucirc 5, M30 Uday 0.
- **By pattern:** CORR 19, SEQ 4, OVL50 2, IND 0.
- **Duplicate worlds:** two worlds exceed 10% against two attackers, both against Uday (CORR rho 0.5 TTL 120 seed 6;
  OVL50 rho 1 TTL 120 seed 7).
- **No world exceeds 10% against both controls.**
- **Capital mismatch:** 17 of the 25 have a world ratio below 0.95 and 5 above 1.05; only 3 are within
  [0.95, 1.05].

**Status:** open; requires owner review before any production advancement (P2-5B protocol section 6.5).

**Engineering consequence:** none can be fixed by implementation. P3B must not change admission, funding or tenure
parameters to move these numbers.

### TR-2. The seven val3 worlds above 10% (P2-5B, in-sample)

These were found when val3 chose the configuration (in-sample). Copied from P2-6 Appendix A; the last column is the
same cell on the independent eval partition.

| Comparator | val3 world | Normalised | Additional loss | World ratio | Other control | Same cell on eval: pooled, worlds > 10% |
| --- | --- | ---: | ---: | ---: | --- | --- |
| M30 Ucirc | CORR rho 0.5 TTL 12, seed 0 | 12.9% | $31,974 | 0.908 | Uday: 0.1% / 1.001 | 4.2%, 2 |
| A30 Ucirc | CORR rho 0.5 TTL 600, seed 2 | 12.3% | $44,200 | 0.851 | Uday: 0.3% / 0.996 | 8.4%, 7 |
| A30 Ucirc | CORR rho 1 TTL 600, seed 1 | 11.6% | $56,167 | 0.761 | Uday: 1.9% / 0.973 | 4.6%, 2 |
| A30 Uday | CORR rho 1 TTL 12, seed 1 | 11.3% | $46,956 | 0.952 | Ucirc: 3.3% / 0.993 | 1.8%, 0 (max 8.7%) |
| M30 Ucirc | CORR rho 4 TTL 600, seed 1 | 11.1% | $75,765 | 1.368 | Uday: -0.9% / 1.008 | 3.4%, 1 |
| A30 Ucirc | SEQ rho 2 TTL 600, seed 2 | 11.0% | $110,670 | 0.889 | Uday: 0.3% / 1.041 | -1.7%, 0 |
| M30 Ucirc | CORR rho 0.5 TTL 12, seed 2 | 10.1% | $22,904 | 0.922 | Uday: 0.9% / 1.000 | 4.2%, 2 |

**Status:** open, pending owner review. The val3 world in the first row is the one P3A's differential fixture
replays (`test/fixtures/p3a/`). That replay checks accounting equivalence only and says nothing about the tail.

### TR-3. The three closely matched evaluation exceptions

These are #4, #7 and #19 of TR-1:

| # | Comparator | World | Normalised | World ratio |
| ---: | --- | --- | ---: | ---: |
| 4 | A30 Uday | CORR rho 0.5 TTL 120, 6 | 15.0% | 0.996 |
| 7 | A30 Uday | OVL50 rho 1 TTL 120, 7 | 13.5% | 0.956 |
| 19 | A30 Ucirc | CORR rho 0.5 TTL 12, 12 | 10.9% | 0.996 |

In these worlds the control placed essentially the same capital-time, so the loss cannot be attributed to capital
mismatch. They are the clearest evidence that individual worlds can lose more than 10% of a week's N_LP to
hypothetical 12 s private request foresight even under the 24 h holding period.

In CORR rho 1 TTL 12 (the val3 A30 Uday case), the worst eval world is 8.7% with ratio 0.990.

**Status:** open; owner review. Whether 12 s of private request foresight exists on Unichain is not established.

### TR-4. Dilution by large legitimate LPs

A $30M participant (3x the initial backing) takes about $300,000-$435,000 a week of in-model income from the
incumbents, and so does uninformed capital placed the same way (P2-6 section 7.2):

| Run | Incumbents vs CT |
| --- | ---: |
| M30 informed | -$435,396 |
| M30 controls | -$433,045 / -$434,735 |
| A30 informed | -$302,372 |

The holding period removes almost all timing rent. A30 earns about $16-23k over its controls; T10 and M30 earn
within about ±$4k of theirs. The holding period does not remove dilution.

This is a question of who may join the vault and on what terms. The acceptance criteria do not address it, and no
P3A change addresses it. The model assumes in-model returns of about 1-1.5% a day on capital, which are not market
yields.

**Status:** open economic policy question for the owner (for example deposit caps or admission terms). Not
evaluated, and not to be introduced without approval.

### TR-5. Hard 24-hour withdrawal restriction

A new LP that wants out within 24 h receives almost nothing at its request (P2-6 section 6, frozen D3):

| Wish | Paid at request | Time to full liquidity, mean / max |
| --- | ---: | --- |
| 1 h | 0.06% | 23.75 h / 24.0 h |
| 4 h | 0.26% | 20.75 h / 21.0 h |
| 12 h | 0.75% | 12.75 h / 13.0 h |
| 23 h | 1.43% | 1.76 h / 2.0 h |

- About a quarter of a new LP's capital is committed to open quotes at any moment, with or without the rule.
- C6 prices the lock only at assumed rates: $26.75 per $100k 1 h LP at 10% a year.
- The premium for needing money at a particular time is not modelled.
- Tape LPs (incumbents) were never limited.

**Engineering consequence:** this is the intended rule, not a defect. P3B must reproduce it exactly
(`ClaimsBookModel`, `test_lotCreationAndMaturity`, `test_multipleOverlappingLots`) and disclose it to LPs.
Rounding lot expiries to buckets (plan AD-3) would make it slightly stricter, at most +1 h. That divergence must be
approved before it is built.

### TR-6. Narrow matching and margins

- **T10 vs Ucirc matching** is 1.046 against the 1.05 bound (val3 1.046, P2-4U 1.049). Its controls held slightly
  more capital, which biases the statistic toward a pass.
- **The A30 vs Ucirc p95 margin** is 3.0 pp (6.99% against 10%; descriptive bootstrap 6.49-7.58%). It rose from
  val3's 6.73%.
- **World-level matching** often falls outside [0.95, 1.05]: T10 Ucirc in 435 of 768 worlds, A30 Ucirc in 323.

**Status:** open; disclosed. Not an implementation matter.

### TR-7. Scope limits of the evidence

- **Constant reference prices.** The 24 h holding period was never evaluated under the GBM price path.
- **One foresight model**, 12 s ahead; the 1 s Unichain variants were not rerun for this candidate.
- **Fixed attacker designs:** T10, A30, M30 (3 lots, 8 h stagger).
- **Not modelled:** gas, funding cost and performance fees.
- **Fixed cohort policy.**
- **Public-intensity timing** (P2-4U PUB) is still INCONCLUSIVE.
- **This is a synthetic evaluation.** It is not historical or mainnet evidence.

## 2. Engineering risks of the Solidity translation

| Id | Risk | Why it matters | Current state | Needed in P3B |
| --- | --- | --- | --- | --- |
| ER-1 | **Value floor needs a price.** D2-45 values lots and holdings at a constant reference mid. On-chain there is none. | An oracle-valued floor makes LP exits depend on an oracle (liveness, manipulation). A per-asset token floor is a different rule from the one evaluated. | Unresolved (plan AD-5) | Owner decision. Differential tests of the chosen rule against the model where the two coincide. Disclosure where they do not. |
| ER-2 | **Unbounded loops.** Proportional funding is O(eligible LPs) per quote; the floor is O(lots) per exit. | Model gas: funding 218k (1 LP), 6.2M (100 LPs), 24.5M (400 LPs); exit 12k (1 lot) to 335k (400 lots). A hook's `beforeSwap` cannot carry this. | Measured in the model only | Bounded representation (plan AD-2, AD-3) with exact or disclosed-approximate equivalence. |
| ER-3 | **Rounding and tie-breaks.** Floor plus largest remainder, ties by owner order; release by floor(pool f / q); limited exits scaled down. | Wrong rounding moves value between LPs; conservation must stay exact. | Model reproduces the research exactly on 60,148 records | Keep the research rule, or document a conservative one and prove conservation (fuzz and invariants). |
| ER-4 | **Timestamp maturity.** Lots mature at deposit + 86,400 s. | Sequencer timestamps can drift slightly; a few seconds against 24 h is immaterial, but the boundary (`expiry > t` means still locked) must match. | Model matches the research boundary (expiry exactly at t is mature) | Boundary tests at expiry - 1 and expiry. Document the trust in sequencer time. |
| ER-5 | **Griefing through tiny deposits and partial exits.** Each deposit adds a lot. Each partial exit trims pending tranches. | Unbounded per-owner arrays make the owner's own exits expensive. Third parties can add lots to an owner only by transfer. | Not bounded | Minimum deposit and bucketed lots (AD-3). Transfers to others either refused or charged to the sender. |
| ER-6 | **Vault size.** `SharedCommitmentVault` runtime is 22,103 B: 2,473 B under EIP-170 and only 425 B above the project's 2,048 B policy margin. | Rule X cannot fit in the existing contract. | Measured (C04 baseline; re-measured in P3A) | New contract boundary (plan AD-1). |
| ER-7 | **Reentrancy and PoolManager callbacks.** Settlement and releases move claims; deposits and exits call ERC-20. | Pool and owner accounts must be final before any external call. Hooks call `exchange` inside `beforeSwap`. | The existing vault's transient lock and claim-only `exchange` are the reference | Keep the same discipline. Reentrancy tests for every new entry point. |
| ER-8 | **ERC-6909 entitlement transfers.** The brief asks for ERC-6909 ownership. Research transfers are limited like exits, and the receiver holds a fresh lot. | A standard ERC-6909 `transfer` or `transferFrom` that ignores the floor would bypass the holding period. Operator approvals add a second path. | No LP token exists today (shares are non-transferable) | If LP positions become ERC-6909, every transfer path must apply `_limit` and create a lot (`test_transfersAndOwnershipChanges`). |
| ER-9 | **Unmerged security candidates.** C05-B's escrow payer-consent fix (F-C05-1, High) and the bonded deploy and verify path are on `phase-3-c05-security-validation`, not in `main`. | P3B built on `main` without them inherits a known High finding in `BondEscrow`. | Unmerged; owner decision pending (C05-B, A1/A3/disclosure) | Owner decides whether P3B starts from `main` + C05-B. |
| ER-10 | **Semantic gaps between the research and the Solidity vault.** These are recycle, one-asset funding, exit queue, the loss limit and hook caps (see the reconciliation, section 6). | A production rule that differs from the evaluated rule is an un-evaluated mechanism. | Documented | Each gap gets an owner decision. No silent substitution. |
| ER-11 | **Fee interaction.** The existing escrow realises fees pro rata to shares. Rule X has no share price and no evaluated fee. | Escrow fees under rule X need an attribution rule, which would be a new fee mechanism. | Unresolved (plan AD-10) | Owner decision. Until then, a rule-X vault realises no escrow fees. |
| ER-12 | **Research model ≠ deployed code.** The research's "A02D" semantics refer to `src/v3/V3Vault.sol` (unmerged V3 line), not to `SharedCommitmentVault`. | Exit and coverage rules evaluated in P2-x are V3-style. | Documented (reconciliation, section 2) | P3B must use the research rule (model), not either vault's current exit rule, for anything P2-6 evaluated. |

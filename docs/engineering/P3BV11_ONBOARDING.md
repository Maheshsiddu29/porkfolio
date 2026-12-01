# P3B-V1.1: permissionless LP onboarding

Date: 2026-12-01. Branch `impl/p3bv11-routing`; measured code at `9b14c06`. Evidence:
- `ShardAdmission11.t.sol` and `Router11.t.sol` (default suite);
- the fairness simulation;
- gas rows in `P3BV11_GAS_AND_ADMISSION.md` section 7 (deployable build).

## 1. Routes for a new LP with at least M = 1,000 USD

| Route | Precondition | Who decides | Gas (deployable) |
| --- | --- | --- | --- |
| Free slot in an existing shard | Fewer than lpCap accounts | Nobody: `deposit` | 324,896 (first deposit) |
| Displace a sub-M idle account | Shard full; victim < M, E = 0, no lock, no unexpired lot | Nobody: `displace` | 171,284 (with a 10,000 USDC deposit) |
| Create a shard and join the router | Capacity ≥ W_min (a deposit of about 1,112 USDC or more) | Nobody: `createShard`, `deposit`, `join` | 658,701 in total (depth 12) |

No route needs the factory admin, a curator or the router operator: the router has none.
- The one governed step is hook registration (`registerHook`, admin). It concerns hooks, not LPs.
- A shard created with `acceptAll` serves every registered hook at once.

**The displaced LP's rights** (`test_displacement`):
- It receives its whole free balance: exactly the frozen model's `redeem(100%)` outcome, since its lot floor is zero.
- It loses only the slot. Leaver credits stay claimable, since they are kept by address.
- An account with any commitment, lock or unexpired lot cannot be displaced (`test_displacementRefusals`,
  `test_displacementRespectsCommitmentsAndLots`).

## 2. Minimum useful deposit

| Fact | Value | Source |
| --- | --- | --- |
| A funding LP adds to every funding of its shard | About 25,700 gas per sell (P3B-V1); each extra account in a P = 16 shard is 1 of 16 loop iterations | P3B-V1 gas matrix |
| A 1-raw deposit | 0 capacity (floor), so it never funds, but it still costs a loop iteration and a slot | P3B-V1 CE-2 |
| P3B-V1.1 minimum | M = 1,000 USD per deposit, top-ups included | `test_minimumDeposit` |

**Whether 1,000 USD is economically useful is not established here.** The break-even deposit depends on fees and the
gas price, which this study does not measure:
- an LP's expected income per quote is proportional to its capacity;
- the gas it imposes is fixed per funding.

M is a test default. The preregistration review asks for the gas price source.

**Slot exhaustion against M.**
- **Through deposits:** each slot needs ≥ M of real capital, locked 86,400 s per deposit (the lot). That capital then
  funds quotes like any LP's.
- **Through rolling locks (CE-4):** a sub-M account keeps its slot with an unmatured queued exit renewed hourly, at
  80,682 gas per renewal, about 1.94M gas per slot per day.
- **What a blocked shard costs others:** its LPs cannot add co-LPs. Nobody else is blocked, since anyone can create a
  shard. Its router weight reflects only real capacity.

## 3. Shard creation and router positions

| Item | Value |
| --- | --- |
| `createShard` | 170,917 gas; permissionless |
| Effect of empty or extra shards on unrelated swaps | None measured. Demo step 3: +10 shards, +160 LPs, +10 router members, +8 hooks changed a routed swap by 18 gas (560,220 against 560,202). P3B-V1: 1,000 empty shards, +18 gas |
| Router positions | 4,096 at depth 12. A position needs weight ≥ W_min to join; anyone may evict a member below W_min (`test_evictAndReuse`). Holding all positions needs at least 4,096 × W_min / 0.9 ≈ 4.55M USDC of real, routable capital |
| Depth 16 (65,536 positions) | Routed swap +22,311 gas against depth 12 (W1) |

## 4. Does a new shard get flow?

**Under R-H and R-S, yes, without any discretionary party.**
- The draw selects it with probability equal to its weight share, from the block after it joins and syncs.
- Under R-O (P3B-V1's caller routing) it gets flow only if callers choose it. In the small-quote simulation it got none
  (CE-1).

**Measured share** (`P3BV11_ROUTER.md` section 4; one seed per workload):
- R-H gave the newcomer 1.31× its weight share on small quotes and 0.60× on large quotes.
- Both are outside the predeclared ±25%.
- The small-quote figure rests on about 9 draws. The large-quote shortfall is structural: the caller-chosen remainder
  goes to large shards.

**A newcomer can be avoided.**
- Only through CE-5 (timing or burn grinding) for the drawn leg.
- Freely for the caller-chosen remainder.

## 5. Verdict

**PERMISSIONLESS ONBOARDING: UNPROVEN.**
- Every route is open to anyone, with measured costs, and no route depends on a discretionary party.
- A new shard receives drawn flow by contract.
- The predeclared PASS condition (newcomer share within ±25% of its weight share) was not met in either workload.
- The FAIL condition (exclusion without cost) is not met for the drawn leg, which needs grinding. It is met for the
  remainder legs, which are caller-chosen by design.

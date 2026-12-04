# ROUTER-01B release qualification

**PASS for local release preparation.** The targeted depth-seven historical gas cases pass and the cutover rehearsals preserve LP and commitment state. Public execution is blocked pending separate owner authorization of the actual plan and fees.

The release profile is `LegacyScanRouter` at depth seven, 128 positions, the LIVE-02 1,000 pUSD minimum weight, eight funded legs and 12 visits. The scope is an existing Sepolia shard attached to two replacement hook instances and pools. The independent review, existing receipt evidence and existing financial contracts are the baseline for this preparation. [Independent review](INDEPENDENT_REVIEW.md) · [Cutover plan](CUTOVER_PLAN.md)

## Candidate freeze

The only contract source edit corrects the `vFloor` NatSpec. It now includes zero-funding visits and describes the floor recorded on close and eviction. The 44,444,444-run and 200-run builds have identical before-and-after ABI, selector mappings, creation and runtime bytecode, immutable byte ranges and storage layout. NatSpec shifts source maps and compiler AST identifiers. [Candidate source](../../src/rc2/LegacyScanRouter.sol) · [Comment-only equivalence check](../../data/router01/release/comment-only-equivalence.log)

The freeze records Solidity 0.8.26, Cancun bytecode, via IR, metadata hash `none`, Foundry 1.7.1 and the existing optimizer restrictions. It includes the forge-std, v4-periphery and nested v4-core commits, the release sources and settings hashes, and artifact SHA-256, ABI and bytecode fingerprints. The production template sizes are router 8,851 / 8,447 bytes, Hook A 11,356 / 10,165, and Hook B 12,280 / 10,820, for initcode/runtime respectively. Constructor arguments add to creation size. Bound initcode and runtime hashes for the exact local preview addresses are in the separate receipt artifact. [Freeze record](../../data/router01/release/fingerprints.json) · [Bound preview fingerprints](../../data/router01/release/amsterdam-preview.json)

## Historical gas gate and benchmark reconciliation

The four original gas fixtures now advance the fixture clock with `vm.getBlockTimestamp()`. All original membership, eligibility, fundability and visit assertions remain. Each fixture completes its dense and filtered W1 and eight-leg cases. This restores measurement at 32, 64, 128 and 256 positions. Completion of the 256-position functional benchmark leaves the prior 15M rejection intact. The restored filtered eight-leg fixture at 256 positions measured 16,167,104 gas for A and 16,138,086 for B. [Original failure evidence](../../data/router01/benchmarks/original-fixture-diagnosis.log) · [Restored fixture results](../../data/router01/release/qualification-final.log)

The new full-capacity cases place 116 previously charged, currently below-floor shards before four 32-LP, zero-funding visits and eight 32-LP funded legs. Each funded shard enters the measured quote with 4,095 occupied part slots, an empty free list and two pending tranches per funder. The fixture reaches the occupied-slot state through real, backed one-unit reservations. The successful trade checks all 12 visits, eight filled legs, 32 funders on each leg, quote totals and physical claim backing. It reads the packed commitment afterward to verify the width and by-key fallback. The previous interleaved case adds a different position order, locked LP balances, mixed pause, acceptance and withdrawal causes, and an exact activation boundary. [New qualification fixture](../../test/router01/LegacyScanQualificationGas.t.sol) · [Interleaved fixture](../../test/router01/LegacyScanIndependent.t.sol) · [Independent results](INDEPENDENT_REVIEW.md)

The widest artificial book initially reverted at the ledger's 96-bit filled counter-asset limit at a synthetic $3,000 price. The successful-case fixture uses a synthetic higher price and asserts the total counter amount fits that limit. This isolates packing at a valid settlement amount. LIVE-02 pUSD's fixed supply of 10,000,000,000,000 raw units is below the first wider packing boundary at `2^56`. The wider cases test general code paths beyond the Sepolia demo's physically backed supply. [Initial run](../../data/router01/release/qualification-gas-initial.log) · [Packing and fill code](../../src/rc/RuleXLedger.sol#L733-L791) · [Receipt-backed token supply](../../data/live02/public/execution/manifest.json)

| Qualification case, 128 members | Cold Cancun swap call gas | 15M gate |
| --- | ---: | --- |
| Hook B, exact 47,500 pUSD output, narrow packing and exhausted slots | 12,095,830 | PASS |
| Hook A, three parts per word and exhausted slots | 12,682,380 | PASS |
| Hook A, two parts per word and exhausted slots | 13,588,358 | PASS |

The largest targeted result left 1,411,642 gas of margin. Each synthetic A quote fills seven complete legs and takes one raw unit below the last shard's capacity. All 32 positive capacities on that leg round down by one before the ledger distributes 31 residual units, exercising the longest largest-remainder allocation path at the approved LP cap. The figures are historical Cancun call-frame measurements of these fixtures. An exhaustive gas bound over all reachable states and chain schedules was outside the targeted qualification. [Targeted output](../../data/router01/release/qualification-final.log)

## Sepolia rehearsal and gates

The receipt-pinned fork cases passed at blocks 12,261,540 and 12,261,820. The first captures a live third-LP pending tranche immediately after its original deposit. The second captures funded A and B commitments under their legacy addresses at the same time. Both cases exercised fresh router creation, deterministic hook creation, two registrations, two initializations, joining the existing shard, and a resume after hook A had been registered. The test compares LP identity and balances, tranche counts, lot floors, parts, commitments, old passes and physical claims. Foundry recorded zero writes to the shard or old router during cutover. PublicNode denied the historical state reads. The credential-free Tenderly archive rerun passed both cases. [Archive retry](../../data/router01/release/receipt-pinned-forks.log) · [Existing dual-commitment receipts](../../data/live02/public/execution/dual-commitment-block-12261820.json)

| Release gate | Status | Evidence |
| --- | --- | --- |
| `vFloor` documentation and behavior equivalence | PASS | Before-and-after comment-only artifact checks at both optimizer settings. [Comparison](../../data/router01/release/comment-only-equivalence.log) |
| 128-position historical gas qualification | PASS | All three targeted account-book and packing cases cleared 15M. The independent review exercises alternative priority and tranche conditions. |
| Original gas fixture recovery | PASS | Four corrected fixtures passed with all original assertions. The 256-position performance rejection is outside the supported configuration and remains recorded. |
| Source, settings, dependencies and artifact freeze | PASS | Machine-readable source and artifact fingerprints. [Freeze](../../data/router01/release/fingerprints.json) |
| Receipt-backed Sepolia cutover preparation | PASS | Eight actions, receipt checks, resume rules and binding checks are documented and locally exercised. [Plan](CUTOVER_PLAN.md) |
| LP and commitment preservation on receipt-pinned forks | PASS | Two historical snapshots preserved, including zero shard writes. [Fork results](../../data/router01/release/receipt-pinned-forks.log) |
| Amsterdam-specific deployment estimates and previews | PASS | Eight confirmed local-fork actions. The legacy router control reproduced the public receipt's 12,865,801 gas. The archived-endpoint replay matched every preview envelope, fingerprint, estimate and gas used. A future authorized transaction must be estimated again at the applicable state. [Estimates](../../data/router01/release/amsterdam-preview.json) · [Replay](../../data/router01/release/amsterdam-preview-replay.log) |
| SDK, frontend and supported-route preparation | PASS | Requirements and compatibility boundaries documented. Implementation and switching the public default remain separate work. [Client requirements](CUTOVER_PLAN.md#sdk-frontend-and-market-support) |
| Final regressions | PASS | Format and build exited zero. The default suite passed 1,134 tests with zero failures. Seven CI invariants passed and all 16 ledger guard checks passed. |
| Existing LIVE-02 evidence | PASS | All 62 receipt-backed file checksums passed. [Receipt hashes](../../data/router01/release/live02-sha256.log) |
| Public execution | BLOCKED | Separate owner authorization is required for the exact signed plan and fee envelope. |

The targeted run under the original toolchain completed seven gas fixtures. Its two PublicNode archive requests failed before test execution, as detailed in the log. The isolated Tenderly rerun returned two passed and zero failed. [Targeted gas and PublicNode attempt](../../data/router01/release/qualification-final.log) · [Tenderly retry](../../data/router01/release/receipt-pinned-forks.log)

| Final command | Result |
| --- | --- |
| `forge fmt --check` | Exit 0. [Format log](../../data/router01/release/fmt.log) |
| `forge build --offline` and a production-source build with `--sizes` | Both exit 0. [Build log](../../data/router01/release/build-final.log) · [Production sizes](../../data/router01/release/production-build-sizes.log) |
| `forge test --offline -vvv` in a sanitized default environment | 155 suites, 1,134 passed, 0 failed, 177 skipped. All earlier test identities and results matched. The five added skips are the three opt-in gas cases and two fork tests, all exercised separately above. [Suite log](../../data/router01/release/full-regression.log) · [Inventory comparison](../../data/router01/release/regression-reconciliation.log) |
| `FOUNDRY_PROFILE=ci forge test --offline --match-contract '^(RcInvariantTest\|Rc2InvariantTest\|LegacyScanInvariantTest)$' -vv -j 3` | Seven passed, 16,384 calls each and zero unexpected reverts. [Invariant log and cache path](../../data/router01/release/ci-invariants.log) |
| `python3 -I test/live02/ledger_guard_test.py` | All 16 legacy ledger guard checks passed. [Ledger guard log](../../data/router01/release/ledger-guards.log) |

## Files and owner boundary

Changed the `vFloor` comment and the existing benchmark fixture clock. Added the full-capacity gas and receipt-pinned Sepolia tests, a localhost-only Amsterdam rehearsal helper, evidence under `data/router01/release/` and these two reports. No local commits were created. The freeze covers the reviewed router and existing hook artifacts. Future bindings and unsigned envelopes must be reconciled after any public state or nonce change. [Router](../../src/rc2/LegacyScanRouter.sol) · [Original fixture](../../test/router01/LegacyScanGas.t.sol) · [Gas fixture](../../test/router01/LegacyScanQualificationGas.t.sol) · [Sepolia test](../../test/router01/LegacyScanSepoliaCutover.t.sol) · [Local preview helper](../../test/router01/rehearse_sepolia_preview.py)

Tracked financial contracts, launch scripts, SDK sources and prior LIVE-02 evidence match HEAD. The only changed intake files are the authorized router comment and benchmark fixture. An unrelated frontend README edit appeared during preparation and was left as found. [Protected tracked paths](../../data/router01/release/protected-scope.log) · [Intake source comparison](../../data/router01/release/preserved-intake.log)

The next owner decision is separate authorization of a specific public execution plan and fee envelope. The preparation grants no client switch or deployment authorization.

STOPPED: no push, merge, PR, deployment, or publication performed.

# Known limitations

- The RC2 release reports W1 at **1,017,912 gas** on the pinned fork with the live G04 adapter. The target is 1,000,000
  gas. GAS-01, on branch `integrate/gas01-rulex` and not yet merged, measures 727,766 on the same fork.
- CE-4 missed one requirement. Refusal while idle fell from 14.56% to zero in the designated cell, while the largest admitted quote fell from 549,000 to 540,000 USDC.
- The T1 fairness result concerns normalized routed volume. A trader with private knowledge of order quality can still steer which quotes reach its shard under T2.
- Dormant shards can need a permissionless `poke` after deposit, lapse or recovery. The economic study assumed prompt keeper activity.
- The Unichain sequencer uptime contract in the evaluated oracle configuration lacked provider support at the report date. The report also flagged dependence between the USDC proxy feeds.
- The optional RC1 lending sleeve remains available. The RC2 economic study did not support automatic lending. Outcomes came from constructed demand and in-sample comparisons.
- The shard ledger values asset 1 (WETH, or pETH in the demo) at a fixed 3,000 USD for the minimum deposit, the
  displacement threshold and the unexpired-lot floor. Away from that price these checks are loose (below) or tight
  (above); payouts are unaffected. Accepted for the Ethereum Sepolia testnet demonstration only; it is an open
  production-readiness requirement (PR-1, `live02/PRODUCTION_READINESS.md`).
- RC2 remains a release candidate. The release report records no audit, machine-checked proof or RC2 mutation campaign. The dashboard and website are RC1 test-token replays.

[Evidence and open decisions](release/RC2_RELEASE_REPORT.md)

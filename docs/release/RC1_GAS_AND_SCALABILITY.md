# RC1 gas and scalability

Data: `data/rc1/RC1_GAS.json`. Benchmark: `test/rc/RcGasBench.t.sol`, run with

```sh
RC1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh script/rc/test_rc.sh --match-contract RcGasBench --isolate -vv
python3 -I script/rc/gas_report.py cache/rc/gas.log
```

`script/rc/test_rc.sh` runs `forge test` on `test/rc/` with the default compiler profile and skips the rest of the project.

**Gas and accessible capital are measured separately.** Neither is inferred from the other.

## Build and bytecode

| Contract | Runtime bytes | Optimizer |
| --- | --- | --- |
| `RuleXShard` (implementation; shards are 45-byte EIP-1167 clones) | 22,456 (2,120 under EIP-170) | 200 runs (compilation restriction) |
| `LendingSleeve` (implementation; sleeves are clones) | 15,169 | default (44,444,444) |
| `RoutedShardHook` | 13,001 | default |
| `ShardFactory` | 3,651 | default |
| `CapitalRouter` | 3,261 | default |

The P3B-V1.1 shard was 27,689 bytes at the default setting and could not be deployed (finding F-1). The RC1 shard is
deployable in the default build: it is compiled at 200 runs, and `fundFill` and `reserve` were removed (hooks reserve
exactly through `reserveUpTo`).

**Which build was measured.** The sizes above are the `src/` artifacts: hooks, router, factory and sleeve call the
shard through interfaces, so they are built at the default setting. But solc compiles a file together with its
imports, and every RC1 test and the demo script import the shard. So the contracts deployed in tests, the gas
benchmark and the demo are the **200-run builds of every contract** (Foundry profile "vault", visible in the broadcast
records as `LendingSleeve.vault` and `RoutedShardHook.vault`). All gas figures below are therefore for 200-run
hooks, sleeve, router and factory as well as the shard. Separately deployed default-setting builds would probably use
somewhat less gas; that is not measured.

## Method

- Benchmark rows are the gas of one top-level call under `--isolate`, measured as the `gasleft` difference with cold
  storage. They **exclude** the 21,000 intrinsic gas and calldata cost.
- The demo receipts in the same file are complete-transaction `gasUsed` from anvil, for comparison.

## Results

| Workload | Gas |
| --- | --- |
| W1: R-H routed sell, 1 leg, P = 16 LPs all funding, 31 lots and 2 pending tranches per LP, first quote, router depth 12 with 63 other members | **947,733** (plain shard); 947,756 with a sleeve holding 25% of idle USDC |
| W1 at P = 32 | 1,440,344 (over the 1,000,000 single-quote budget B1, as in P3B-V1.1) |
| Routed sell over 4 legs × 16 LPs (576,000 USDC) | 2,798,146 |
| Independence: routed sell before and after adding 160 LPs in 10 lending shards (sleeves holding shares) and a hook | 695,584 and 695,584 (identical) |
| Lend 25% of idle USDC, 3 / 16 / 32 LPs | 653,985 / 2,114,741 / 3,913,015 |
| Pro-rata recall of half the shares, 3 / 16 / 32 holders | 329,887 / 1,069,162 / 2,045,479 |
| One LP's own exit (pending credit), any shard size | 221,692 to 221,716 |

**Demo receipts (complete transactions, 3 LPs).**

| Transaction | gasUsed |
| --- | --- |
| First routed swap | 597,073 |
| Second hook's swap | 470,206 |
| Lend | 636,004 |
| Buy-back settling hook A's quote | 352,021 |
| Buy-back settling hook B's quote | 310,921 |
| Recall | 301,960 |
| LP C exit (`redeem`) | 97,129 |

These are from the recorded run at the commit in `demoReceipts.gitCommit`.

**Reading the results.**
- W1 at P = 16 is within B1 = 1,000,000 by the call measure. Adding the 21,000 intrinsic gas and the calldata leaves
  about 30,000 of margin.
- It is about 2.8% above P3B-V1.1's 921,760, which was measured on a 2,000-run shard.
- The lending sleeve adds 23 gas to the swap path. That is the cost of reading the shard's state; the sleeve itself is
  not called.
- Lend and recall cost O(holders), because each LP's account is debited or credited exactly. At 32 LPs a first lend
  costs 3.9M gas: within the 15M envelope B2, but not cheap.

## Accessible capital (independent of gas)

| 4 shards × 16 LPs × 10,000 USDC | Reach of one quote |
| --- | --- |
| nothing lent | 576,000 USDC |
| 20% of idle USDC lent | 460,800 USDC |
| 40% lent | 345,600 USDC |

- One quote reaches at most 4 funded legs, so at most the 4 largest shards' active capacity, whatever the number of
  registered LPs. Registering 10,000 LPs does not let one quote use 10,000 LPs' capital. This is P3B-V1.1's USEFUL
  CAPITAL finding, unchanged.
- Lending lowers the reach by u × the lent amount. Recalled USDC counts again only after the recall transaction.

## Findings from the benchmark work

- **Timestamp hoisting in tests (fixed in RC1 tests).** Under via-IR, `vm.warp(block.timestamp + 13)` inside a loop
  read a hoisted timestamp, so repeated warps did not advance time. RC1 tests now use `vm.getBlockTimestamp()`, and W1
  asserts its 31-lot and 2-pending state.
- **P3B-V1.1's W1 helper uses the same loop pattern.** Whether its 31-lot state was reached is unverified. Lot count
  affects exits, not funding, so the swap figure is probably little affected, but the claim should be rechecked before
  it is cited.

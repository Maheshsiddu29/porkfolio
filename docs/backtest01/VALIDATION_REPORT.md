# BACKTEST-01 validation report

**Status: PARTIAL.** The four strategies were compared on the 192 committed val3 worlds, with the reference fee and gas formulas reapplied. The simulator was not executed again. Demand in that comparison is synthetic. The sealed holdout was not opened. Unichain pool swaps and the Euler share-price series are historical observations, and they are not the demand trace of the strategy comparison.

## What was compared

Each world starts from the reference model's fixed inventory: **$5,000,000 USDC** and **$5,000,000 of WETH** (`INIT_USDC` / `INIT_WETH` in `simulations/v4sim/p2/core.py` on `research/rc1-econ-backtest`). The same `(cell, seed)` carries one tape digest. RC1 and RC2 tape digests matched on all 192 worlds. Every world is partition `val3`. Seeds are 0–3 and the 48 cells are the four schedules, four demand intensities and three holding times. No eval, adversarial, valid or sealed-holdout world was generated or read.

Headline designs, all on the RC2 world file so the tape is identical:

| Strategy | Design | Router |
| --- | --- | --- |
| Isolated reserves | `ISO` | none |
| Shared reserve | `SH` | none |
| Fixed lending, 20% cap, 4% hypothetical annual rate | `SH-Lfix200-r4` | none |
| Conditional lending, decision gas 2 gwei | `SH-Lcond2-r4` | none |
| Conditional lending, decision gas 0.01 gwei | `SH-Lcond001-r4` | none |

Fixed 20% at 4% is the scenario whose decision and outcome digests match RC1 `SH-L200-r4` in this run (192 of 192 worlds). The 40% cap, the other rate scenarios, the illiquid windows and the gas grid are sensitivities of that same tape. Sharded routing is a separate sensitivity. Honest discovery (`SHD16U-RH`) and the fair router assume the router executes. The draw-only router (`SHD16U-RS`) does not use the honest candidate list. The recorded park denial of service is not in these tapes, so no sharded row is treated as available under that condition.

## Dataset provenance

| Source | Class | Used as strategy demand |
| --- | --- | --- |
| RC1 `RC1_WORLDS.jsonl.gz` and observed-price sibling, commit `e8480f263d79` | Synthetic val3 outcomes | Yes, the allocation and gas sensitivity |
| RC2 `RC2_WORLDS.jsonl.gz` and observed-price sibling, commit `9cfe58366a44` | Synthetic val3 outcomes | Yes, the headline comparison |
| Unichain swap CSV, 199,178 rows, 35 pools, blocks 64158812–65368411, chain 130 | Historical pool observations | No |
| Euler eUSDC-1 hourly share price, 337 samples | Historical vault observations | Only as the recorded observed-price lending scenario |
| 200-receipt gas sample, median 0.002750 gwei | Historical transaction fees | Gas repricing only |
| V4SIM Ethereum raw logs named in `data_manifest.json` | Historical, stored in worktrees that are not in this checkout | No, and not re-fetched |
| Sealed holdout manifest, 2026-11-15 to 2026-11-22 UTC | Historical Ethereum pool files, parquet absent here | No |
| `simulations/pricing` and `simulations/mm` on the current branch | Synthetic sequences | No |

Recomputed from the Unichain files: daily USDC notional **$25,455,818** across **199,178** events; share price **1,107,596** to **1,108,125** raw USDC per whole share (**0.04776%** over the file's interval); receipt median **0.002750 gwei**, matching the archived observed gas level. These figures describe pool prints, a vault conversion rate and transaction fees. They are not a Porkfolio demand trace.

The size filter in `observed_stats.json` is labelled counterfactual by that file. It was not turned into fills.

## Headline, per world-week, mean of 192 worlds

Fill share is filled USDC divided by requested USDC. Rejected USDC is the difference. Utilisation is the model's `used_raw_s / H_raw_s`. Quote forgone is the simulated contribution on refused quotes. Lending-blocked contribution is recorded separately. Net subtracts the 10% protocol high-water mark, the 20% per-strategy operator high-water mark, fill gas and measured lending gas. ETH is priced at $3,000. The 2 gwei column is an assumption. The observed column uses the receipt median.

| Strategy | Fill share | Rejected USDC | Idle refusal | Utilisation | Gross | Lending income | Quote forgone | Lending-blocked | Net @ observed gas | Net @ 2 gwei | USDC capital for the shared fill |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Isolated | 14.20% | 8,627,282,725 | 15.32% | 0.295 | $1,032,799 | $0.0000 | $1,583,919 | $0.0000 | $722,781 | $675,681 | 6,997,865 |
| Shared | 18.60% | 8,249,192,569 | 0.00% | 0.485 | $1,283,318 | $0.0000 | $1,333,424 | $0.0000 | $897,943 | $836,243 | 5,000,000 |
| Fixed 20%, 4% | 17.69% | 8,326,949,252 | 0.00% | 0.511 | $1,212,509 | $458 | $1,404,229 | $747,825 | $848,846 | $787,463 | 5,311,883 |
| Conditional, 2 gwei | 18.60% | 8,249,192,569 | 0.00% | 0.485 | $1,283,318 | $0.0000 | $1,333,424 | $0.0000 | $897,943 | $836,243 | 5,000,000 |
| Conditional, 0.01 gwei | 18.60% | 8,249,192,935 | 0.00% | 0.485 | $1,283,318 | $0.0022 | $1,333,424 | $0.3425 | $897,943 | $836,242 | 5,000,001 |

Paired against the shared reserve on the same worlds. The interval is this run's percentile bootstrap (10,000 resamples, `random.Random(20261201)`). It is not the archived NumPy generator. Archived intervals are in `strategy_summary.json`.

| Contrast | Fill share | Net @ 2 gwei | This-run 95% interval | Worlds with higher net |
| --- | ---: | ---: | --- | ---: |
| isolated − shared | -4.40 pp | -$160,561 | [-$183,995, -$137,721] | 28 / 192 |
| fixed_20pct_r4 − shared | -0.91 pp | -$48,780 | [-$53,833, -$43,767] | 0 / 192 |
| conditional_2gwei − shared | +0.00 pp | $0.0000 | [$0.0000, $0.0000] | 0 / 192 |
| conditional_0.01gwei − shared | -0.00 pp | -$0.4061 | [-$1.22, $0.0000] | 0 / 192 |

Unfavorable results, stated as computed:

- Isolated reserves fill less (14.20% against 18.60%) and refuse **15.32%** of requested USDC while summed capacity could fund the quote. The shared reserve's idle refusal is **0.00%**.
- The same aggregate filled USDC as the shared reserve, at the isolated reserve's recorded fill, corresponds to **$6,997,865** of scarce USDC if filled notional scaled linearly with capital. That figure is $5,000,000 times mean shared fill divided by mean isolated fill. Requested notional averages **$9.57 billion** against a $5 million scarce balance, so the capacity constraint binds. The capital ladder was not re-run.
- Fixed lending at 20% and 4% earns **$458** and blocks **$747,825** of simulated contribution. Its net at 2 gwei is **-$48,780** against the shared reserve.
- Every recomputed fixed-rate row, including 0% and −2%, both caps, the illiquid window and the observed share-price path, has a negative mean net against not lending. The table is `sensitivity.csv`.
- Conditional lending at 2 gwei lends in **0** worlds. Its mean lending income is **$0.0000** and its paired net difference is **$0.0000**.
- Conditional lending at 0.01 gwei lends in **1** world. Mean lending income is **$0.0022**. Against the shared reserve, mean net is **-$0.2383** at 0.01 gwei and **-$0.4061** at 2 gwei. The 2 gwei interval is [-$1.22, $0.0000]. The upper bound does not clear zero.

LP owner P&L in the world rows is the simulated contribution before fees and gas, including lending income. Shared-reserve mean owner P&L is **$1,283,318**, next to gross **$1,283,318**.

## Sensitivity

Lending allocation and the hypothetical annual rate, RC1 shared reserve, incremental net at 2 gwei versus `SH`:

| Allocation | Scenario | Lending income USD | Incremental net @ 2 gwei |
| --- | --- | --- | --- |
| 20% | r0 | 0.00 | -48962.10 |
| 20% | r2 | 231.39 | -49064.28 |
| 20% | r4 | 458.31 | -48779.94 |
| 20% | r6 | 681.14 | -48001.38 |
| 20% | neg | -13647.06 | -62835.90 |
| 20% | r4-F1 | 459.34 | -48901.51 |
| 20% | r4-F2 | 478.23 | -52202.01 |
| 20% | obs | 106.77 | -48681.83 |
| 40% | r0 | 0.00 | -116950.18 |
| 40% | r2 | 478.64 | -116380.58 |
| 40% | r4 | 947.88 | -115981.41 |
| 40% | r6 | 1408.29 | -115418.83 |
| 40% | neg | -27727.89 | -145552.47 |
| 40% | r4-F1 | 950.05 | -116579.05 |
| 40% | r4-F2 | 987.58 | -123767.19 |
| 40% | obs | 221.27 | -116198.53 |

Gas repricing does not repair fixed lending. At the observed median, 0.01 gwei and 2 gwei, the fixed 20% / 4% incremental net stays negative (-$49,097, -$49,096, -$48,780).

Fill share falls as the constructed intensity `rho` rises. The ordering does not flip:

| Strategy | rho 0.5 | rho 1 | rho 2 | rho 4 |
| --- | --- | --- | --- | --- |
| Isolated | 23.51% | 16.63% | 10.42% | 6.26% |
| Shared | 27.85% | 22.15% | 14.91% | 9.50% |
| Fixed 20% | 26.92% | 21.04% | 13.98% | 8.84% |
| Conditional 2 gwei | 27.85% | 22.15% | 14.91% | 9.50% |
| Conditional 0.01 gwei | 27.85% | 22.15% | 14.91% | 9.50% |

## Withdrawal liquidity under the recorded stress

The illiquid scenario `r4-F2` is the reference model's forced recall-failure window. It is hypothetical. The longest recorded LP redemption delay on the shard in these rows is **0 seconds**. The unlocked balance still paid the recorded withdrawals. The stress shows up on the sleeve.

| Design | Mean recall failures | Mean own-exit failures | Max sleeve wait | Mean value sitting in the longest waits | Worlds with unrecalled value at the horizon |
| --- | ---: | ---: | ---: | ---: | ---: |
| shared | 0.00 | 0.00 | 0.00 h | $0.0000 | 0 |
| fixed 20% r4 | 0.00 | 0.00 | 0.00 h | $0.0000 | 0 |
| fixed 20% r4-F2 | 32.23 | 91.92 | 76.41 h | $121,955 | 0 |
| conditional 2 gwei | 0.00 | 0.00 | 0.00 h | $0.0000 | 0 |
| conditional 2 gwei F2 | 0.00 | 0.00 | 0.00 h | $0.0000 | 0 |

Cohort full liquidity in these rows is the lot clock from the frozen configuration, up to 24 hours for the shortest hold. It is the same schedule on the shared reserve with and without the sleeve. It is not evidence that a stressed vault returned principal on demand.

Fixed 20% under F2 blocks **$801,940** of simulated contribution. That is worse than the liquid 4% case.

## Router availability

The headline does not use a router. For the sharded sensitivity, on the same RC1 tapes:

| Design | What the model assumes | Fill share | Idle refusal | Net @ 2 gwei |
| --- | --- | ---: | ---: | ---: |
| shared | no router | 18.60% | 0.00% | $836,243 |
| isolated | no router | 14.20% | 15.32% | $675,681 |
| sharded_draws_only | four draws, no honest candidate list; draws are assumed to execute | 18.22% | 11.24% | $746,477 |
| sharded_honest_discovery | one draw plus four honest candidates; the router is assumed to execute | 18.75% | 3.62% | $767,993 |

Draw-only routing fills less than honest discovery and refuses more while idle. That is the recorded result when the candidate list is absent and draws still execute. A router that does not execute at all is outside the model. Under that condition the evidenced no-router alternatives are the isolated reserves and the single shared reserve above.

## Reproduction checks

- RC1 shared-reserve mean net at 2 gwei matches the archived summary within $0.01 (0.000000).
- RC1 isolated mean gross matches within $0.01 (-0.000000).
- RC2 shared and isolated gross match the RC1 rows on the paired worlds (max absolute gross gap $0.000000).
- Fixed-lending decision and outcome digests match RC1 on 192 worlds.
- G1 flags `G1_D3` and `G1_D1S` are true on 192 of 192 RC1 worlds.
- Archived lending verdict on the RC2 summary remains `NOT SUPPORTED`.

Charts: `data/backtest01/charts/fill_and_refusal.svg`, `net_after_gas.svg`, `lending_sensitivity.svg`, `withdrawal_stress.svg`.

## Residual risks and tests not run

- `rc1run.py` and `rc2run.py` were not executed. A fresh simulation would be a new sample of the same generator only if the code hashes still match; that run was not done.
- No historical swap was replayed as a quote. Doing so would be a new study, and the existing counterfactual size filter is not that study.
- The sealed holdout parquet files are absent. Their manifest was read. Their rows were not.
- Ethereum raw logs named by the V4SIM manifest are not in this checkout.
- The linear capital multiple is a ratio of recorded fills. The capital ladder was not re-run.
- This bootstrap is not the archived NumPy bootstrap. Means are the checked quantity.
- Router park denial of service, vault governance and future cash are not in the world rows.

## Files

- `data/backtest01/run_backtest.py`
- `data/backtest01/inventory.json`
- `data/backtest01/strategy_summary.csv`
- `data/backtest01/strategy_summary.json`
- `data/backtest01/per_world.csv`
- `data/backtest01/sensitivity.csv`
- `data/backtest01/paired_contrasts.csv`
- `data/backtest01/charts/`
- `docs/backtest01/VALIDATION_REPORT.md`

No Solidity, deployment, broadcast or publication.

STOPPED: no push, merge, PR, deployment, or publication performed.

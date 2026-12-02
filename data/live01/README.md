# LIVE-01 evidence

Nothing here records a public-network transaction. Everything ran locally; fork runs read public RPCs at pinned blocks.

| Path | Contents | Commit |
| --- | --- | --- |
| `gates/` | Release gates (`script/rc2/release_gates.sh` with `GATES_DATA=data/live01/gates`), 14/14 PASS, logs per gate | `c93f59d` |
| `final/` | Final LIVE-01 local and fork suites, whole-project suite, mutation log, rehearsal log, authorization-gate checks, production-profile sizes | `4dacd67` (`final/commit.txt`) |
| `mutants_live01_run1.json` | First mutation run of the new code: 15/26 killed | before `Live01Gaps.t.sol` |
| `mutants_live01.json` | Final mutation run: 25/26 killed (B14 equivalent on reachable states) | `4dacd67` |
| `rehearsal-unichain-sepolia/` | Anvil-fork rehearsal (pin 69,343,252): manifest (environment `local-fork`, schema v1), per-stage broadcast files from anvil, receipt-gas table, reconciliation, preflight and verify logs | `4dacd67` |

The rehearsal manifest's addresses exist only on a discarded local anvil fork. They are not deployments.

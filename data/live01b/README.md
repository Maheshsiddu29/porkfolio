# LIVE-01B evidence (demo assets)

Nothing here records a public-network transaction. Everything ran locally; fork runs read public RPCs at pinned blocks.

| Path | Contents | Commit |
| --- | --- | --- |
| `gates/` | Release gates (`script/rc2/release_gates.sh`, `GATES_DATA=data/live01b/gates`): 14/14 PASS, whole project 1,142/0/101 | `497a76d` |
| `final/` | LIVE-01/01B local and fork suites, mutation log, both rehearsal logs, authorization-gate checks, live preflight hashes, sizes | `497a76d` (`final/commit.txt`) |
| `mutants_live01b.json` | Mutation of hook B, the gateway and the demo token: 30/31 killed (B14 equivalent) | `497a76d` |
| `rehearsal-ethereum-sepolia-demo/` | Anvil fork of Ethereum Sepolia (block 12,255,388): demo deployment and full lifecycle, 60 transactions (59 forge + 1 raw hex-data send; the hex-data sale and forge's `recover(1, 3)` are a dependent optional pair, so 58 without it), ordinary transfers only; manifest (schema v2, environment `local-fork`), broadcast files, receipts, reconciliation with supply check | `497a76d` |

The rehearsal manifest's addresses existed only on a discarded local anvil fork. They are not deployments.

# LIVE-02 evidence (Ethereum Sepolia)

**The public deployment and demonstration are recorded in [`public/`](public/README.md):** 57 transactions on Ethereum
Sepolia, 54 successful. The readiness material below predates them.

The paths below are readiness evidence. They contain no public-network transaction: read-only checks read public
Ethereum Sepolia RPCs, and the rehearsal ran on a private anvil fork whose addresses and receipts existed only on that
discarded fork.

| Path | Contents |
| --- | --- |
| `public/` | The public deployment and demonstration: receipt-backed manifest, ledger, per-stage deployment verifications, settlement and acceptance records ([index](public/README.md)) |
| `recheck/preflight_live.log` | `preflight()` on live Sepolia: configuration hash `0x8f9d548f…bd61` |
| `recheck/live_reading_1.log` | `liveReading()` on live Sepolia: adapter reading, feed answers and ages, provider disagreement |
| `recheck/canonical_contracts.md` | Uniswap `deployments.json` records for the Sepolia PoolManager, UniversalRouter v2.1.2 and Permit2 |
| `recheck/onchain_code.txt` | sizes and code hashes of the four pre-existing contracts; `UniversalRouter.poolManager()` |
| `recheck/bytecode.md` | the deployment artifacts: sizes, init-code and runtime hashes, source-hash check (0 stale) |
| `recheck/fee_history_30d.txt` | `eth_feeHistory` samples, 30 daily windows of 1,024 blocks |
| `rehearsal/` | `script/live02/rehearse.sh` at `c06c6df` on an anvil fork of Sepolia (block 12,258,368, a block every 12 s, real time, no clock changes): `ledger.json`, `manifest.json` (schema 3, `environment: local-fork`), `manifest.core.json`, stage logs (`logs/<stage>.<attempt>.log`), broadcast copies, `inject/` (dropped transactions, stand-in wallet records), `calldata/` (route-B printouts), `state_end_session1.txt`, `gas_summary.md`, `forge_receipts.md`, `run.log`. 46 operator transactions, all succeeded; supplies conserved |
| `final/` | `full_project.log` (no fork RPCs: 1,121/0/131), `full_project_fork.log` (public read-only fork RPCs: 1,151/0/101), `live02_unit.log` (9/0/0), `fmt.log`, `commit.txt` |

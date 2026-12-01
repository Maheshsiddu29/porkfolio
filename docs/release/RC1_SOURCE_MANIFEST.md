# RC1 current-source manifest

Date: 2026-12-01. This manifest stands in for reorganising the repository into MAIN and ARCHIVE, which the brief
excluded. It records what each line of work is and which one RC1 builds on. Nothing listed here was moved, merged or
rewritten.

## Repository audit at sprint start

| Item | Observed |
| --- | --- |
| Main worktree | `Piggybank` on `phase-3-c05-security-validation` at `e704cf7`. Untracked files present (`.codex/`, `AGENTS.md`, `Dune txn datasets/`, `docs/audit/`, `q01-worktree/`); left untouched |
| Remote default branch | `origin/phase-1b-2-4-auth-security-closure` (nothing pushed during the sprint) |
| Worktrees | 32 at the start of the sprint (`git worktree list`). All research worktrees were left unmodified |
| Approved shared-vault baseline | P3B-V1.1, `../Piggybank-p3bv11`, `impl/p3bv11-routing` at `a9665fb` (clean). Test-only code in `test/p3bv11/`. Decision report: exact ownership, backing, admission, gas and router safety PASS; router fairness FAIL (CE-5); useful capital FAIL; onboarding UNPROVEN; READY FOR PRODUCTION NO |
| Newer integration branch (P3Y or other) | None found |
| Frozen economic reference | V4SIM, `../Piggybank-v4sim`, `research/v4sim-economic-simulator` at `37f8c40` (P2-6 independent evaluation). Not modified |
| Outstanding failures at the baseline | None reported. P3B-V1.1 full project suite: 974 passed, 0 failed, 47 skipped (opt-in bench, fork and fixture suites) |
| Toolchain | forge 1.7.1 (`4072e48`); solc 0.8.26; cancun; via-IR; `bytecode_hash = "none"`; v4-periphery submodule `c6e4754`, forge-std `77041d2` (copied locally from the P3B-V1.1 worktree, same pins) |

## Lines of work

| Line | Location | Status |
| --- | --- | --- |
| Share-vault generation (`src/SharedCommitmentVault.sol`, C01 to C05) | main worktree and `phase-*` branches | Earlier product generation, pro-rata shares (research rule D). Not used by RC1 |
| Atomic vault V2 (ARC-01 to ARC-06B), SDK-01 | `../Piggybank-arc*`, `../Piggybank-sdk01` | Earlier generation; not used by RC1 |
| Three-asset V3 (V3-A01 to V3-A02D) | `../Piggybank-v3a0*` | Earlier generation with its own Hookathon demo; not used by RC1 |
| Rule-X research and Solidity baselines (P3A, P3B-0, P3B-0b, P3B-0c, P3B-V1, P3B-V1.1) | `../Piggybank-p3a`, `../Piggybank-p3bv1`, `../Piggybank-p3bv11` | P3B-V1.1 is the RC1 baseline; the rest is history |
| Economic research (E01, V3-R01*, Q01, B01, V4SIM) | various `research/*` worktrees | Frozen evidence; V4SIM `37f8c40` is the frozen reference |
| UX specification | `../Piggybank-ux-phase2` at `653e3a5` | Design authority for the dashboard |
| **RC1 release candidate** | `../Piggybank-rc1`, `release/rc1-integrated` | **This sprint.** `src/rc/`, `test/rc/`, `script/rc/`, `data/rc1/`, `docs/release/` |
| RC1 historical evidence | `../Piggybank-rc1-hist`, `research/rc1-historical` | Sprint workstream |
| RC1 economic backtest | `../Piggybank-rc1-econ`, `research/rc1-econ-backtest` (from `37f8c40`) | Sprint workstream |
| RC1 dashboard | `../Piggybank-rc1-dash`, `product/rc1-dashboard` | Sprint workstream (`e782d09`, `4e285e1`, `bb8f722`) |

## RC1 source files

| File | Origin | Role |
| --- | --- | --- |
| `src/rc/RuleXLedger.sol` | `test/p3bv11/RuleXLedger11.sol` plus lending debit and credit | Exact Rule-X accounting |
| `src/rc/RuleXShard.sol` | `test/p3bv11/RuleXShard11.sol`; `fundFill` and `reserve` removed; lending entry points added | One shard; PoolManager ERC-6909 custody |
| `src/rc/LendingSleeve.sol` | new | Per-shard ERC-4626 lending sleeve |
| `src/rc/ShardFactory.sol` | rewritten from `ShardFactory11` | Clones, registries, vault allowlist, exposure caps, freeze |
| `src/rc/CapitalRouter.sol` | `test/p3bv11/CapitalRouter.sol` (unchanged logic) | Capacity-weighted draw |
| `src/rc/RoutedShardHook.sol` | `test/p3bv11/RoutedShardHook.sol`; interface calls; F-2 re-sync; explicit admin | Uniswap v4 custom-curve hook (test-grade, admin price) |
| `src/rc/interfaces/IRcShard.sol` | new | Shard interface for hooks |

`test/p3bv11/` and `test/p3bv1/` are unchanged on this branch, so the P3B-V1.1 measurements remain reproducible.

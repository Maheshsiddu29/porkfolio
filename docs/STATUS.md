# Status

**Current deployment: LIVE-02 on Ethereum Sepolia**, built from `161f8b405c8dcca6371c63f9ba8c96af8db7b338`. The
protocol remains a release candidate: no audit, no machine-checked proof. The independent engineering review
(AUDIT-01) found no loss-of-funds path. It found one high-severity availability flaw in routing (A01-H1) that is
**not fixed**; see [known limitations](KNOWN_LIMITATIONS.md).

## Release lineage

| Step | Source | Result |
| --- | --- | --- |
| RC2 (fair router, band-edge hook) | `6f29761` (report `5cadd8a`) | 14 gates passed. Verdict **PARTIAL**: live-oracle W1 gas 1,017,912 over the 1,000,000 target, one CE-4 requirement missed, T2 steering residual. [Report](release/RC2_RELEASE_REPORT.md) |
| GAS-01 (packed Rule-X ledger) | `integrate/gas01-rulex`, gates at `e39718d` | Every Rule-X output unchanged; W1 727,766 gas on the pinned Unichain fork (Cancun rules). [Report](gas01/GAS01_RULEX_GAS_REPORT.md) |
| LIVE-01 / LIVE-01B (Hook B, claim gateway, demo tokens, deployment tooling) | `feat/live01-readiness` and successors | Two-hook compatibility, fork rehearsals. [Security handoff](live01/SECURITY_HANDOFF.md) |
| LIVE-02 (Ethereum Sepolia) | `161f8b4` | Deployed and exercised publicly: 57 transactions, 54 succeeded. [Evidence](../data/live02/public/README.md) · [Gas recovery](live02/GLAMSTERDAM_RECOVERY.md) |

`main` and `origin/main` do not contain GAS-01 or anything later. The deployed source lives on
`feat/live02-deployment-readiness`.

## Validation after deployment

| Work | Scope | Result | Report |
| --- | --- | --- | --- |
| LIQ-01 | Liquidity guarantees, public deposit maturity | PARTIAL: the reference-value lot floor has a market-value counterexample (PR-1); public withdrawals not yet run | [Report](liq01/VALIDATION_REPORT.md) · [Guarantees](liq01/LIQUIDITY_GUARANTEES.md) |
| LEND-01 | Lending sleeve with Euler's real Unichain vault (fork) | PASS for integration; no evidence of a positive incremental lending result; no sleeve on the public shard | [Report](lend01/VALIDATION_REPORT.md) |
| SDK-03 | TypeScript SDK against the actual deployment | PASS for LIVE-02 integration; the legacy SDK-02 Anvil suite is blocked by a missing fixture | [Report](sdk/SDK03_VALIDATION_REPORT.md) |
| APP-01 / 02 / 03 | Live dashboard; wallet and approvals; two-hook trading | PASS. Trades and recycles were executed on a **local fork** of Sepolia; public Sepolia was used for read-only quotes | [01](app/APP01_VALIDATION_REPORT.md) · [02](app/APP02_VALIDATION_REPORT.md) · [03](app/APP03_VALIDATION_REPORT.md) |
| AUDIT-01 | Independent review of the deployed code, SDK and app | 1 High (router liveness, open), 2 Medium (reproducibility and documentation; prepared by RELEASE-01 / DOCS-01, resolved once the owner commits and publishes them), 5 Low, 6 Info | [Review](audit/AUDIT01_INDEPENDENT_REVIEW.md) |
| RELEASE-01 / DOCS-01 | Version-controlled release and documentation accuracy | See report | [Report](release/RELEASE01_DOCS01_REPORT.md) |

Latest suite results (AUDIT-01, `161f8b4`):

- `forge test`: 1,121 passed, 0 failed, 131 skipped (environment-gated fork, gas and research tests).
- RC/RC2 invariants: 6 passed at 64 × 64 and 128 × 128 with zero handler reverts.
- Ethereum Sepolia fork: 8 passed. Unichain fork: 9 passed, 5 opt-in skips.
- SDK: 12 tests passed. Live app: 19 tests passed.

## Gas figures: which applies where

GAS-01's 727,766 is a Cancun-rule benchmark on a Unichain fork. Ethereum Sepolia now charges more for state creation
and access (EIP-8037/8038), so its public receipts are the current-chain figures:

- first Hook A sale: 1,485,200 gas;
- later sales: about 791,000;
- recycles: about 445,000;
- first LP deposit: 1,373,135.

Do not compare the two directly; see [the gas recovery assessment](live02/GLAMSTERDAM_RECOVERY.md).

## Frontends

The [live app](../frontend/rc1-dashboard/live/) (`/live/`) reads the deployment through SDK-03 and prepares wallet
approvals and trades for both hooks. The RC1 dashboard pages and the website replay recorded RC1 test-token runs,
not live data.

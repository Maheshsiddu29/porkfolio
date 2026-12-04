# Status

**Current deployment: LIVE-02 on Ethereum Sepolia with the ROUTER-02 replacement router and hooks.** The LIVE-02
contracts are built from `161f8b405c8dcca6371c63f9ba8c96af8db7b338`. The replacement router is
`src/rc2/LegacyScanRouter.sol`, pinned by the ROUTER-02 manifest. New trades use the replacement; the legacy router and
hooks remain for settling their own commitments. The protocol remains a release candidate: no audit and no
machine-checked proof. The independent engineering review (AUDIT-01) found no loss-of-funds path. Its high-severity
routing liveness flaw (A01-H1) is fixed for new trades by the replacement router; see
[known limitations](KNOWN_LIMITATIONS.md).

## Release lineage

| Step | Source | Result |
| --- | --- | --- |
| RC2 (fair router, band-edge hook) | `6f29761` (report `5cadd8a`) | 14 gates passed. Verdict **PARTIAL**: live-oracle W1 gas 1,017,912 over the 1,000,000 target, one CE-4 requirement missed, T2 steering residual. [Report](release/RC2_RELEASE_REPORT.md) |
| GAS-01 (packed Rule-X ledger) | `integrate/gas01-rulex`, gates at `e39718d` | Every Rule-X output unchanged; W1 727,766 gas on the pinned Unichain fork (Cancun rules). [Report](gas01/GAS01_RULEX_GAS_REPORT.md) |
| LIVE-01 / LIVE-01B (Hook B, claim gateway, demo tokens, deployment tooling) | `feat/live01-readiness` and successors | Two-hook compatibility, fork rehearsals. [Security handoff](live01/SECURITY_HANDOFF.md) |
| LIVE-02 (Ethereum Sepolia) | `161f8b4` | Deployed and exercised publicly: 57 transactions, 54 succeeded. [Evidence](../data/live02/public/README.md) · [Gas recovery](live02/GLAMSTERDAM_RECOVERY.md) |
| ROUTER-01 / ROUTER-02 (A01-H1 remediation) | `src/rc2/LegacyScanRouter.sol` (SHA-256 `49887d61…`) + LIVE-02 hook source | Qualified at 128 positions (≤ 13,588,358 gas per targeted swap, Cancun rules). Cut over on Sepolia (8 transactions) and accepted publicly (7 transactions), all succeeded; client default switched to the replacement. [Qualification](router01/RELEASE_QUALIFICATION.md) · [Cutover](router01/CUTOVER_PLAN.md) · [Manifest v2](../data/router01/release/router02-sepolia.manifest.v2.json) |

`main` and `origin/main` do not contain GAS-01 or anything later. The deployed source and the submission live on
`feat/live02-deployment-readiness` (see the [RELEASE-02 report](release/RELEASE02_REPORT.md) for the submission commit).

## Validation after deployment

| Work | Scope | Result | Report |
| --- | --- | --- | --- |
| LIQ-01 | Liquidity guarantees, public deposit maturity | PARTIAL: the reference-value lot floor has a market-value counterexample (PR-1); public withdrawals not yet run | [Report](liq01/VALIDATION_REPORT.md) · [Guarantees](liq01/LIQUIDITY_GUARANTEES.md) |
| LEND-01 | Lending sleeve with Euler's real Unichain vault (fork) | PASS for integration; no evidence of a positive incremental lending result; no sleeve on the public shard | [Report](lend01/VALIDATION_REPORT.md) |
| SDK-03 | TypeScript SDK against the actual deployment | PASS for LIVE-02 integration; the legacy SDK-02 Anvil suite is blocked by a missing fixture | [Report](sdk/SDK03_VALIDATION_REPORT.md) |
| APP-01 / 02 / 03 | Live dashboard; wallet and approvals; two-hook trading | PASS. Trades and recycles were executed on a **local fork** of Sepolia; public Sepolia was used for read-only quotes | [01](app/APP01_VALIDATION_REPORT.md) · [02](app/APP02_VALIDATION_REPORT.md) · [03](app/APP03_VALIDATION_REPORT.md) |
| AUDIT-01 | Independent review of the deployed code, SDK and app | 1 High (router liveness, open), 2 Medium (reproducibility and documentation; prepared by RELEASE-01 / DOCS-01, resolved once the owner commits and publishes them), 5 Low, 6 Info | [Review](audit/AUDIT01_INDEPENDENT_REVIEW.md) |
| RELEASE-01 / DOCS-01 | Version-controlled release and documentation accuracy | See report | [Report](release/RELEASE01_DOCS01_REPORT.md) |
| ROUTER-01A/B | Root cause, remediation options, replacement router, independent review | PASS for local release preparation; 256 positions over the 15 M gate (unsupported) | [Root cause](router01/ROOT_CAUSE.md) · [Implementation](router01/IMPLEMENTATION_REPORT.md) · [Review](router01/INDEPENDENT_REVIEW.md) |
| SDK-04 / APP-04 | SDK and app on the replacement release; legacy settlement kept | PASS; fork 5/5 | [Report](router01/SDK04_INTEGRATION.md) |
| APP-05 | LP lifecycle in the dashboard (deposit, maturity, withdrawal, claims) | PASS on an isolated Sepolia fork (15 browser steps) | [Report](router01/APP05_LP_LIFECYCLE.md) |
| WEB-01 | Vercel configuration for both frontends | Prepared; no deployment | [Vercel readiness](web01/VERCEL.md) |
| BACKTEST-01 / 02 / 03 | Strategy comparison on synthetic worlds; historical Unichain swap replay | PARTIAL: demand traces and historical adapter readings missing; sharing advantage only under a zero-band assumption | [01](backtest01/VALIDATION_REPORT.md) · [02](backtest02/VALIDATION_REPORT.md) · [03](backtest03/VALIDATION_REPORT.md) |
| DEMO-01 | Judge onboarding and owner-controlled test-token distribution | PARTIAL: every case passes on a fork (16 browser steps; funding rehearsal 26/26); MetaMask over HTTPS awaits a Vercel preview | [Report](demo01/README.md) |
| RELEASE-02 | Reconciliation, checksums, advisories, secret scan, reproducibility, final suites | See report | [Report](release/RELEASE02_REPORT.md) |

Latest suite results (RELEASE-02, submission commit): see the
[RELEASE-02 report](release/RELEASE02_REPORT.md#final-validation). Earlier, at AUDIT-01 (`161f8b4`): `forge test`
1,121 passed, 0 failed, 131 skipped.

## Gas figures: which applies where

GAS-01's 727,766 is a Cancun-rule benchmark on a Unichain fork. Ethereum Sepolia now charges more for state creation
and access (EIP-8037/8038), so its public receipts are the current-chain figures:

- first Hook A sale: 1,485,200 gas;
- later sales: about 791,000;
- recycles: about 445,000;
- first LP deposit: 1,373,135.

Do not compare the two directly; see [the gas recovery assessment](live02/GLAMSTERDAM_RECOVERY.md).

## Frontends

The [live app](../frontend/rc1-dashboard/live/) (`/live/`) reads the deployment through the SDK. It verifies both
releases, trades on the replacement hooks, recycles or recovers legacy commitments, and covers the LP lifecycle. It
also has a judge **Start here** checklist and confirmed public receipts. The RC1 dashboard pages and the website's
recorded demo replay RC1 test-token runs, not live data. The website also carries the judge quickstart. Neither
frontend is hosted yet ([Vercel readiness](web01/VERCEL.md)).

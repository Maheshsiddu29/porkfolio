# Status

The RC2 release report is at `5cadd8afd79929bd14f7bb5fa272d8b5255bf4f2`. Its recorded 14 release gates passed at `6f2976103d383ab01fdec51a1bf815a6eb7cd2ba`. The pinned whole-project suite recorded 1,065 passed, 0 failed and 70 skipped. The two revisions carry identical protocol, dependency, test and script trees.

The [RC2 release report](release/RC2_RELEASE_REPORT.md) evaluates protocol readiness separately from passing gates. The overall verdict is **PARTIAL**. See [known limitations](KNOWN_LIMITATIONS.md) for the failed gas and CE-4 criteria, residual risks, and lending status.

GAS-01 (Rule-X gas) is integrated on branch `integrate/gas01-rulex`, not yet merged into `main`. It cuts the exact
Rule-X funding frame by 52% (593,160 to 284,592 gas at 16 LPs) with every Rule-X output unchanged, and brings W1 with
the live oracle to 727,766 gas, under the 1,000,000 target. Its 14 release gates passed at `e39718d`, including demo
reproducibility against the versioned GAS-01 recording. See the [GAS-01 report](gas01/GAS01_RULEX_GAS_REPORT.md).

The frontend uses the latest committed dashboard and website snapshots from `71b6548acc54605d2d681e52cbf2eb876ba57bd5`. Both present recorded RC1 data. SDK-02 supports RC1 and lives in the local archive until its integration path is validated against RC2. The archive index maps the historical worktree paths used in the release report to their current locations.

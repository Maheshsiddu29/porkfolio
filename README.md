# Porkfolio

Porkfolio is a Uniswap v4 liquidity backplane. Independent compatible hooks can trade against shared reserves. Shards track who funded each commitment and settle proceeds to those original LPs.

**Current release candidate: RC2.** The final source was validated at `6f2976103d383ab01fdec51a1bf815a6eb7cd2ba`. The release verdict is **PARTIAL**. Live-oracle W1 gas exceeds the target, one CE-4 capacity requirement remains unmet, and profitable-quote steering under T2 remains possible.

- [Architecture](docs/ARCHITECTURE.md) describes the current routing and accounting path.
- [Development](docs/DEVELOPMENT.md) covers local builds, tests and both frontends.
- [Status](docs/STATUS.md), [release report](docs/release/RC2_RELEASE_REPORT.md) and [known limitations](docs/KNOWN_LIMITATIONS.md) document the evidence and open decisions.
- [Dashboard and website](frontend/README.md) replay recorded RC1 examples using local test tokens.

The local `Porkfolio-Archive` contains earlier implementations, research, original reports and the workspace backup. Historical branches also remain in Git.

# LIVE-02 deployment bytecode (out/ artifacts read by Live01System/Live02Deploy), 2026-12-02T17:11:28Z
# git diff 497a76d..HEAD -- src lib foundry.toml remappings.txt: 0 lines (empty = unchanged)
| artifact | init bytes | runtime bytes | keccak(init code, no constructor args) | keccak(runtime, immutables zero) | optimizer runs |
| --- | ---: | ---: | --- | --- | ---: |
| PorkfolioDemoToken | 5,116 | 3,673 | `0x957bba8a1be8d161467b6178f38e3ce549db4870c5cf54c304cb0a01f90c4bd7` | `0x4f504b1ac9c16b0a912407d55d4116989203399ef65aef4da8bd678a622a6513` | 44444444 |
| RuleXShard | 21,811 | 21,366 | `0x2d5f62c29aa5241aabafaefa8e99246c2555530145c603df576586e5cbc95f1a` | `0x43c66591485bab9e5dc47a07108bb70bb822bec92e44a7e9d2b74dca1ed0b5be` | 200 |
| LendingSleeve | 15,922 | 15,553 | `0xe05bc7bc3691a1b3d59a737eebdfa3921bf667a24329403929c285f16a43ac58` | `0x2b58482f5d5efae98ff845f8d8418fb1df23217bef248cc12a99f78419da9e37` | 44444444 |
| ShardFactory | 6,591 | 5,470 | `0xef641bd188ee4a4f0351860347ebd174e17bbe1bd31680c057e7156b1abde8b8` | `0x77a6d228fcdcab6a3a43b78a06c6012c183a6b494d724e39edabcdfbccfb849f` | 44444444 |
| FairRouter | 8,523 | 8,192 | `0xacbfca415bb067fa9e76f42406f5d92fe024490836777aaa63c63ac860382199` | `0xf040b6d9c4a3cbc7edaf4780731133b6f3a129054f383db1824bc36209e06511` | 44444444 |
| PriceRiskAdapter | 7,735 | 5,581 | `0x1a418d4f035e5914ebab017033a8530bcee149039b5930c0a059e15828a3ba33` | `0xe7ecee0fc05f241a00f5688fab1d9316a22cb42fbd42e9b02cf6a435107f9b48` | 44444444 |
| ClaimGateway | 3,090 | 2,942 | `0xfe5f50979d67a3aea20764c007264e258dab26cb4c1b04afbce30fb6f43b7a91` | `0x5f044ce44d551c1b13e71eb9ff98ccad147c8b22012042d78db61ab85a2c097d` | 44444444 |
| FairShardHook | 11,356 | 10,165 | `0xf63caafe6e4295084a2e03653daff911168f3ec1ca58931a128cba54b1f278cb` | `0x7f18331e16df932d6c7a938f53902444903e77c6d731d95bf49adda737509052` | 44444444 |
| ImpactShardHook | 12,280 | 10,820 | `0xdc42ea3fd1fbd8116496c9aef77aa16e2007ccc5ffc4d59c743267a24d90d1d4` | `0x615fbed67dd95136d41a70284e5577cd92e51353779d99676bd6615265bbb7dd` | 44444444 |

Every artifact's metadata source hashes equal keccak of the committed files (0 stale); solc 0.8.26+commit.8a97fa7a, cancun, via-IR, bytecode_hash none.

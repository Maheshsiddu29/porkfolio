| stage | type | function | target | receipt gas | status |
| --- | --- | --- | --- | ---: | --- |
| 01_deploy | CREATE | create RuleXShard | `0xd0141e899a65c95a556fe2b27e5982a6de7fdd7a` | 4,694,971 | ok |
| 01_deploy | CREATE | create ? | `0x07882ae1ecb7429a84f1d53048d35c4bb2056877` | 3,413,160 | ok |
| 01_deploy | CREATE | create ? | `0x22753e4264fddc6181dc7cce468904a80a363e44` | 1,282,592 | ok |
| 01_deploy | CREATE | create ? | `0xa7c59f010700930003b33ab25a7a0679c860f29c` | 1,814,305 | ok |
| 01_deploy | CREATE | create PriceRiskAdapter | `0xfaaddc93baf78e89dcf37ba67943e1be8f37bb8c` | 1,317,123 | ok |
| 01_deploy | CREATE | create ClaimGateway | `0x276c216d241856199a83bf27b2286659e5b877d3` | 685,595 | ok |
| 01_deploy | CREATE2 | create ? | `0xce664d17714c9e5f30497ea9b17336d57adfc888` | 2,260,712 | ok |
| 01_deploy | CREATE2 | create ImpactShardHook | `0x2a0f1c59341a2b87e86d5cf1b9ce42f5897d8888` | 2,406,621 | ok |
| 01_deploy | CALL | registerHook(address) | `0x22753e4264fddc6181dc7cce468904a80a363e44` | 92,505 | ok |
| 01_deploy | CALL | registerHook(address) | `0x22753e4264fddc6181dc7cce468904a80a363e44` | 75,405 | ok |
| 01_deploy | CALL | initialize((address,address,uint24,int24,address),uint160) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 51,523 | ok |
| 01_deploy | CALL | initialize((address,address,uint24,int24,address),uint160) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 51,523 | ok |
| 01_deploy | CALL | createShard(uint256,bool,uint256) | `0x22753e4264fddc6181dc7cce468904a80a363e44` | 227,574 | ok |
| 02_lp1_deposit | CALL | approve(address,uint256) | `0x31d0220469e10c4e71834a79b1f276d740d3768f` | 55,449 | ok |
| 02_lp1_deposit | CALL | mintClaims(address,uint256,address) | `0x276c216d241856199a83bf27b2286659e5b877d3` | 89,223 | ok |
| 02_lp1_deposit | CALL | approve(address,uint256,uint256) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 46,914 | ok |
| 02_lp1_deposit | CALL | deposit(uint256,uint256) | `0xa6265bc58092b32d11068d00674c553bc5595ae1` | 321,727 | ok |
| 03_lp2_deposit | CALL | approve(address,uint256) | `0x31d0220469e10c4e71834a79b1f276d740d3768f` | 55,449 | ok |
| 03_lp2_deposit | CALL | mintClaims(address,uint256,address) | `0x276c216d241856199a83bf27b2286659e5b877d3` | 89,211 | ok |
| 03_lp2_deposit | CALL | approve(address,uint256,uint256) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 46,914 | ok |
| 03_lp2_deposit | CALL | deposit(uint256,uint256) | `0xa6265bc58092b32d11068d00674c553bc5595ae1` | 219,140 | ok |
| 04_lp3_deposit | CALL | approve(address,uint256) | `0x31d0220469e10c4e71834a79b1f276d740d3768f` | 55,449 | ok |
| 04_lp3_deposit | CALL | mintClaims(address,uint256,address) | `0x276c216d241856199a83bf27b2286659e5b877d3` | 89,223 | ok |
| 04_lp3_deposit | CALL | approve(address,uint256,uint256) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 46,914 | ok |
| 04_lp3_deposit | CALL | deposit(uint256,uint256) | `0xa6265bc58092b32d11068d00674c553bc5595ae1` | 219,140 | ok |
| 05_join_router | CALL | join(address) | `0xa7c59f010700930003b33ab25a7a0679c860f29c` | 275,277 | ok |
| 06_trader_approve | CALL | approve(address,uint256) | `0x31d0220469e10c4e71834a79b1f276d740d3768f` | 55,389 | ok |
| 06_trader_approve | CALL | approve(address,uint256) | `0x4200000000000000000000000000000000000006` | 46,093 | ok |
| 06_trader_approve | CALL | approve(address,address,uint160,uint48) | `0x000000000022d473030f116ddee9f6b43ac78ba3` | 47,602 | ok |
| 06_trader_approve | CALL | approve(address,address,uint160,uint48) | `0x000000000022d473030f116ddee9f6b43ac78ba3` | 47,410 | ok |
| 07_swap_hookA | CALL | execute(bytes,bytes[],uint256) | `0xdf38f24fe153761634be942f9d859f3dba857e95` | 558,237 | ok |
| 08_swap_hookB | CALL | execute(bytes,bytes[],uint256) | `0xdf38f24fe153761634be942f9d859f3dba857e95` | 468,415 | ok |
| 09_recycle_hookA | CALL | execute(bytes,bytes[],uint256) | `0xdf38f24fe153761634be942f9d859f3dba857e95` | 343,792 | ok |
| 10_recycle_hookB | CALL | execute(bytes,bytes[],uint256) | `0xdf38f24fe153761634be942f9d859f3dba857e95` | 333,740 | ok |
| 11_swap_hookB_2 | CALL | execute(bytes,bytes[],uint256) | `0xdf38f24fe153761634be942f9d859f3dba857e95` | 483,114 | ok |
| 12_recover_hookB_2 | CALL | recover(address,uint256) | `0xa6265bc58092b32d11068d00674c553bc5595ae1` | 89,749 | ok |
| 13_lp1_exit | CALL | redeem(uint256) | `0xa6265bc58092b32d11068d00674c553bc5595ae1` | 127,136 | ok |
| 13_lp1_exit | CALL | approve(address,uint256,uint256) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 46,938 | ok |
| 13_lp1_exit | CALL | redeemClaims(address,uint256,address) | `0x276c216d241856199a83bf27b2286659e5b877d3` | 84,403 | ok |
| 13_lp1_exit | CALL | approve(address,uint256,uint256) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 46,758 | ok |
| 13_lp1_exit | CALL | redeemClaims(address,uint256,address) | `0x276c216d241856199a83bf27b2286659e5b877d3` | 73,666 | ok |
| 14_lp2_exit | CALL | redeem(uint256) | `0xa6265bc58092b32d11068d00674c553bc5595ae1` | 127,136 | ok |
| 14_lp2_exit | CALL | approve(address,uint256,uint256) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 46,938 | ok |
| 14_lp2_exit | CALL | redeemClaims(address,uint256,address) | `0x276c216d241856199a83bf27b2286659e5b877d3` | 84,391 | ok |
| 14_lp2_exit | CALL | approve(address,uint256,uint256) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 46,758 | ok |
| 14_lp2_exit | CALL | redeemClaims(address,uint256,address) | `0x276c216d241856199a83bf27b2286659e5b877d3` | 56,554 | ok |
| 15_lp3_exit | CALL | redeem(uint256) | `0xa6265bc58092b32d11068d00674c553bc5595ae1` | 103,136 | ok |
| 15_lp3_exit | CALL | approve(address,uint256,uint256) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 46,938 | ok |
| 15_lp3_exit | CALL | redeemClaims(address,uint256,address) | `0x276c216d241856199a83bf27b2286659e5b877d3` | 84,403 | ok |
| 15_lp3_exit | CALL | approve(address,uint256,uint256) | `0x00b036b58a818b1bc34d502d3fe730db729e62ac` | 46,758 | ok |
| 15_lp3_exit | CALL | redeemClaims(address,uint256,address) | `0x276c216d241856199a83bf27b2286659e5b877d3` | 73,666 | ok |

transactions: 51; all succeeded: True; total receipt gas: 23,552,759

| stage | receipt gas |
| --- | ---: |
| 01_deploy | 18,373,609 |
| 02_lp1_deposit | 513,313 |
| 03_lp2_deposit | 410,714 |
| 04_lp3_deposit | 410,726 |
| 05_join_router | 275,277 |
| 06_trader_approve | 196,494 |
| 07_swap_hookA | 558,237 |
| 08_swap_hookB | 468,415 |
| 09_recycle_hookA | 343,792 |
| 10_recycle_hookB | 333,740 |
| 11_swap_hookB_2 | 483,114 |
| 12_recover_hookB_2 | 89,749 |
| 13_lp1_exit | 378,901 |
| 14_lp2_exit | 361,777 |
| 15_lp3_exit | 354,901 |

| stage | type | function | target | receipt gas | status |
| --- | --- | --- | --- | ---: | --- |
| 01_deploy | CREATE | create PorkfolioDemoToken | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 1,006,236 | ok |
| 01_deploy | CREATE | create PorkfolioDemoToken | `0xf1a38678e30ffb4990ee31b522ab145711390e0c` | 1,006,260 | ok |
| 01_deploy | CREATE | create RuleXShard | `0xb49f947712d7d0c376a0681afc85fcfd09b9883f` | 4,695,199 | ok |
| 01_deploy | CREATE | create ? | `0xf9d2e4351d917f6db9068777a5f84098b27e8ecf` | 3,413,172 | ok |
| 01_deploy | CREATE | create ? | `0x92010f6212cf92ad9331da7c921b89525f1ad628` | 1,282,604 | ok |
| 01_deploy | CREATE | create ? | `0x83f66af7be469f5b227ccc02fb428e2ce938e11e` | 1,814,305 | ok |
| 01_deploy | CREATE | create PriceRiskAdapter | `0x0a9f15dd01430aecc30ac51e0517962766d5ee16` | 1,317,419 | ok |
| 01_deploy | CREATE | create ClaimGateway | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 685,607 | ok |
| 01_deploy | CREATE2 | create ? | `0xd9ff7f0a667f4568d4f6169943c324d9f62b4888` | 2,260,964 | ok |
| 01_deploy | CREATE2 | create ImpactShardHook | `0xf2e325f90f103ff3ec6ef32b7cb52aa9149bc888` | 2,406,873 | ok |
| 01_deploy | CALL | registerHook(address) | `0x92010f6212cf92ad9331da7c921b89525f1ad628` | 92,505 | ok |
| 01_deploy | CALL | registerHook(address) | `0x92010f6212cf92ad9331da7c921b89525f1ad628` | 75,405 | ok |
| 01_deploy | CALL | initialize((address,address,uint24,int24,address),uint160) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 51,739 | ok |
| 01_deploy | CALL | initialize((address,address,uint24,int24,address),uint160) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 51,739 | ok |
| 01_deploy | CALL | createShard(uint256,bool,uint256) | `0x92010f6212cf92ad9331da7c921b89525f1ad628` | 227,574 | ok |
| 02_fund_lp1 | CALL | transfer(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 51,138 | ok |
| 03_fund_lp2 | CALL | transfer(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 51,126 | ok |
| 04_fund_lp3 | CALL | transfer(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 51,138 | ok |
| 05_fund_trader | CALL | transfer(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 51,138 | ok |
| 05_fund_trader | CALL | transfer(address,uint256) | `0xf1a38678e30ffb4990ee31b522ab145711390e0c` | 51,162 | ok |
| 06_lp1_deposit | CALL | approve(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 45,867 | ok |
| 06_lp1_deposit | CALL | mintClaims(address,uint256,address) | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 91,256 | ok |
| 06_lp1_deposit | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,926 | ok |
| 06_lp1_deposit | CALL | deposit(uint256,uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 321,727 | ok |
| 07_lp2_deposit | CALL | approve(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 45,867 | ok |
| 07_lp2_deposit | CALL | mintClaims(address,uint256,address) | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 74,144 | ok |
| 07_lp2_deposit | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,926 | ok |
| 07_lp2_deposit | CALL | deposit(uint256,uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 219,140 | ok |
| 08_lp3_deposit | CALL | approve(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 45,867 | ok |
| 08_lp3_deposit | CALL | mintClaims(address,uint256,address) | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 74,156 | ok |
| 08_lp3_deposit | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,926 | ok |
| 08_lp3_deposit | CALL | deposit(uint256,uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 219,140 | ok |
| 09_join_router | CALL | join(address) | `0x83f66af7be469f5b227ccc02fb428e2ce938e11e` | 275,289 | ok |
| 10_trader_approve | CALL | approve(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 45,807 | ok |
| 10_trader_approve | CALL | approve(address,uint256) | `0xf1a38678e30ffb4990ee31b522ab145711390e0c` | 45,831 | ok |
| 10_trader_approve | CALL | approve(address,address,uint160,uint48) | `0x000000000022d473030f116ddee9f6b43ac78ba3` | 47,602 | ok |
| 10_trader_approve | CALL | approve(address,address,uint160,uint48) | `0x000000000022d473030f116ddee9f6b43ac78ba3` | 47,626 | ok |
| 11_swap_hookA | CALL | execute(bytes,bytes[],uint256) | `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3` | 566,426 | ok |
| 12_swap_hookB | CALL | execute(bytes,bytes[],uint256) | `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3` | 457,594 | ok |
| 13_recycle_hookA | CALL | execute(bytes,bytes[],uint256) | `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3` | 329,544 | ok |
| 14_recycle_hookB | CALL | execute(bytes,bytes[],uint256) | `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3` | 312,982 | ok |
| 15_swap_hookB_2 | CALL | execute(bytes,bytes[],uint256) | `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3` | 489,393 | ok |
| 16_recover_hookB_2 | CALL | recover(address,uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 92,639 | ok |
| 17_recover_hookB_3 | CALL | recover(address,uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 91,661 | ok |
| 18_lp1_exit | CALL | redeem(uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 127,136 | ok |
| 18_lp1_exit | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,938 | ok |
| 18_lp1_exit | CALL | redeemClaims(address,uint256,address) | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 73,370 | ok |
| 18_lp1_exit | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,974 | ok |
| 18_lp1_exit | CALL | redeemClaims(address,uint256,address) | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 73,406 | ok |
| 19_lp2_exit | CALL | redeem(uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 127,136 | ok |
| 19_lp2_exit | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,938 | ok |
| 19_lp2_exit | CALL | redeemClaims(address,uint256,address) | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 73,358 | ok |
| 19_lp2_exit | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,974 | ok |
| 19_lp2_exit | CALL | redeemClaims(address,uint256,address) | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 73,394 | ok |
| 20_lp3_exit | CALL | redeem(uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 103,136 | ok |
| 20_lp3_exit | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,938 | ok |
| 20_lp3_exit | CALL | redeemClaims(address,uint256,address) | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 68,570 | ok |
| 20_lp3_exit | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,974 | ok |
| 20_lp3_exit | CALL | redeemClaims(address,uint256,address) | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 68,606 | ok |

transactions: 59; all succeeded: True; total receipt gas: 25,793,487

| stage | receipt gas |
| --- | ---: |
| 01_deploy | 20,387,601 |
| 02_fund_lp1 | 51,138 |
| 03_fund_lp2 | 51,126 |
| 04_fund_lp3 | 51,138 |
| 05_fund_trader | 102,300 |
| 06_lp1_deposit | 505,776 |
| 07_lp2_deposit | 386,077 |
| 08_lp3_deposit | 386,089 |
| 09_join_router | 275,289 |
| 10_trader_approve | 186,866 |
| 11_swap_hookA | 566,426 |
| 12_swap_hookB | 457,594 |
| 13_recycle_hookA | 329,544 |
| 14_recycle_hookB | 312,982 |
| 15_swap_hookB_2 | 489,393 |
| 16_recover_hookB_2 | 92,639 |
| 17_recover_hookB_3 | 91,661 |
| 18_lp1_exit | 367,824 |
| 19_lp2_exit | 367,800 |
| 20_lp3_exit | 334,224 |

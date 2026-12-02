| stage | type | function | target | receipt gas | status |
| --- | --- | --- | --- | ---: | --- |
| core.1 | CREATE | create RuleXShard | `0xb49f947712d7d0c376a0681afc85fcfd09b9883f` | 4,695,199 | ok |
| core.1 | CREATE | create ? | `0xf9d2e4351d917f6db9068777a5f84098b27e8ecf` | 3,413,172 | ok |
| core.1 | CREATE | create ? | `0x92010f6212cf92ad9331da7c921b89525f1ad628` | 0 | FAILED |
| core.2 | CREATE | create ? | `0x92010f6212cf92ad9331da7c921b89525f1ad628` | 1,282,604 | ok |
| fund_judge.1 | CALL | transfer(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 51,126 | ok |
| fund_judge.1 | CALL | transfer(address,uint256) | `0xf1a38678e30ffb4990ee31b522ab145711390e0c` | 51,162 | ok |
| fund_lp1.1 | CALL | transfer(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 51,138 | ok |
| fund_lp2.1 | CALL | transfer(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 51,126 | ok |
| fund_lp3.1 | CALL | transfer(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 51,138 | ok |
| fund_trader.1 | CALL | transfer(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 51,138 | ok |
| fund_trader.1 | CALL | transfer(address,uint256) | `0xf1a38678e30ffb4990ee31b522ab145711390e0c` | 51,162 | ok |
| hooks.1 | CREATE2 | create ? | `0xe81e084ffc7a57e1a20ae1246d4617638d098888` | 2,260,964 | ok |
| hooks.1 | CREATE2 | create ImpactShardHook | `0x46286a44b21642a631a9fdc5500ef85abd768888` | 0 | FAILED |
| hooks.2 | CREATE2 | create ImpactShardHook | `0x46286a44b21642a631a9fdc5500ef85abd768888` | 2,406,873 | ok |
| join_router.1 | CALL | join(address) | `0x0a9f15dd01430aecc30ac51e0517962766d5ee16` | 275,289 | ok |
| lp1_deposit.1 | CALL | approve(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 45,867 | ok |
| lp1_deposit.1 | CALL | mintClaims(address,uint256,address) | `0xc3e9c69db2cb31416bd6981d127f30359c0194eb` | 91,256 | ok |
| lp1_deposit.1 | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,926 | ok |
| lp1_deposit.1 | CALL | deposit(uint256,uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 0 | FAILED |
| lp1_deposit.2 | CALL | deposit(uint256,uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 321,727 | ok |
| lp3_deposit.1 | CALL | approve(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 45,867 | ok |
| lp3_deposit.1 | CALL | mintClaims(address,uint256,address) | `0xc3e9c69db2cb31416bd6981d127f30359c0194eb` | 74,156 | ok |
| lp3_deposit.1 | CALL | approve(address,uint256,uint256) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 46,926 | ok |
| lp3_deposit.1 | CALL | deposit(uint256,uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 219,140 | ok |
| periphery.1 | CREATE | create ? | `0x0a9f15dd01430aecc30ac51e0517962766d5ee16` | 1,814,305 | ok |
| periphery.1 | CREATE | create PriceRiskAdapter | `0xad8a5d07320662894486dfeb32b2ce218077f3a4` | 1,317,419 | ok |
| periphery.1 | CREATE | create ClaimGateway | `0xc3e9c69db2cb31416bd6981d127f30359c0194eb` | 685,607 | ok |
| pools.1 | CALL | initialize((address,address,uint24,int24,address),uint160) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 51,739 | ok |
| pools.1 | CALL | initialize((address,address,uint24,int24,address),uint160) | `0xe03a1074c86cfedd5c142c4f04f1a1536e203543` | 51,739 | ok |
| recover_hookB_2.1 | CALL | recover(address,uint256) | `0xbe99c6bb35925c4eba90f43d2f711ce4052f143c` | 90,962 | ok |
| recycle_hookA.1 | CALL | execute(bytes,bytes[],uint256) | `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3` | 331,254 | ok |
| recycle_hookB.1 | CALL | execute(bytes,bytes[],uint256) | `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3` | 314,195 | ok |
| register.1 | CALL | registerHook(address) | `0x92010f6212cf92ad9331da7c921b89525f1ad628` | 92,505 | ok |
| register.1 | CALL | registerHook(address) | `0x92010f6212cf92ad9331da7c921b89525f1ad628` | 75,405 | ok |
| shard.1 | CALL | createShard(uint256,bool,uint256) | `0x92010f6212cf92ad9331da7c921b89525f1ad628` | 227,574 | ok |
| swap_hookA.1 | CALL | execute(bytes,bytes[],uint256) | `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3` | 567,230 | ok |
| swap_hookB.1 | CALL | execute(bytes,bytes[],uint256) | `0x7e4f6c5e954da5c61b3423d81e2277431ac043f3` | 459,053 | ok |
| tokens.1 | CREATE | create ? | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 1,006,236 | ok |
| tokens.1 | CREATE | create ? | `0xf1a38678e30ffb4990ee31b522ab145711390e0c` | 1,006,260 | ok |
| trader_approve.1 | CALL | approve(address,uint256) | `0xcc66aa66328d11ed170c5ea687ef2ba0aed3fcb3` | 45,807 | ok |
| trader_approve.1 | CALL | approve(address,uint256) | `0xf1a38678e30ffb4990ee31b522ab145711390e0c` | 45,831 | ok |
| trader_approve.1 | CALL | approve(address,address,uint160,uint48) | `0x000000000022d473030f116ddee9f6b43ac78ba3` | 47,602 | ok |
| trader_approve.1 | CALL | approve(address,address,uint160,uint48) | `0x000000000022d473030f116ddee9f6b43ac78ba3` | 47,626 | ok |

transactions: 43; all succeeded: False; total receipt gas: 23,862,305

| stage | receipt gas |
| --- | ---: |
| core.1 | 8,108,371 |
| core.2 | 1,282,604 |
| fund_judge.1 | 102,288 |
| fund_lp1.1 | 51,138 |
| fund_lp2.1 | 51,126 |
| fund_lp3.1 | 51,138 |
| fund_trader.1 | 102,300 |
| hooks.1 | 2,260,964 |
| hooks.2 | 2,406,873 |
| join_router.1 | 275,289 |
| lp1_deposit.1 | 184,049 |
| lp1_deposit.2 | 321,727 |
| lp3_deposit.1 | 386,089 |
| periphery.1 | 3,817,331 |
| pools.1 | 103,478 |
| recover_hookB_2.1 | 90,962 |
| recycle_hookA.1 | 331,254 |
| recycle_hookB.1 | 314,195 |
| register.1 | 167,910 |
| shard.1 | 227,574 |
| swap_hookA.1 | 567,230 |
| swap_hookB.1 | 459,053 |
| tokens.1 | 2,012,496 |
| trader_approve.1 | 186,866 |

| Item | P=1 | P=4 | P=8 | P=16 | P=32 | per LP (16->32) | fixed at P=16 | counts at P=16 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| pool: SSTORE | 20,100 | 20,100 | 20,100 | 20,100 | 20,100 | 0 | 20,100 | 1x100, 1x20000 |
| backing[1]: SSTORE | 20,000 | 20,000 | 20,000 | 20,000 | 20,000 | 0 | 20,000 | 1x20000 |
| poolSum[1]: SSTORE | 20,000 | 20,000 | 20,000 | 20,000 | 20,000 | 0 | 20,000 | 1x20000 |
| backing: SSTORE | 2,900 | 2,900 | 2,900 | 2,900 | 2,900 | 0 | 2,900 | 1x2900 |
| backing[1]: SLOAD | 2,200 | 2,200 | 2,200 | 2,200 | 2,200 | 0 | 2,200 | 1 cold / 1 warm |
| backing: SLOAD | 2,200 | 2,200 | 2,200 | 2,200 | 2,200 | 0 | 2,200 | 1 cold / 1 warm |
| poolSum[1]: SLOAD | 2,100 | 2,100 | 2,100 | 2,100 | 2,100 | 0 | 2,100 | 1 cold / 0 warm |
| owedTotal: SLOAD | 2,100 | 2,100 | 2,100 | 2,100 | 2,100 | 0 | 2,100 | 1 cold / 0 warm |
| owedTotal[1]: SLOAD | 2,100 | 2,100 | 2,100 | 2,100 | 2,100 | 0 | 2,100 | 1 cold / 0 warm |
| compute: LOG | 2,012 | 2,012 | 2,012 | 2,012 | 2,012 | 0 | 2,012 | 1 ops |
| compute: control flow | 998 | 998 | 998 | 998 | 998 | 0 | 998 | 159 ops |
| compute: PUSH | 907 | 907 | 907 | 907 | 907 | 0 | 907 | 309 ops |
| compute: DUP | 444 | 444 | 444 | 444 | 444 | 0 | 444 | 148 ops |
| compute: compare/bitwise | 408 | 408 | 408 | 408 | 408 | 0 | 408 | 136 ops |
| pool: SLOAD | 400 | 400 | 400 | 400 | 400 | 0 | 400 | 0 cold / 4 warm |
| com: SLOAD | 300 | 300 | 300 | 300 | 300 | 0 | 300 | 0 cold / 3 warm |
| compute: SWAP | 300 | 300 | 300 | 300 | 300 | 0 | 300 | 100 ops |
| compute: SHA3 | 252 | 252 | 252 | 252 | 252 | 0 | 252 | 6 ops |
| compute: memory | 222 | 222 | 222 | 222 | 222 | 0 | 222 | 57 ops |
| compute: arithmetic | 174 | 174 | 174 | 174 | 174 | 0 | 174 | 58 ops |
| com: SSTORE | 100 | 100 | 100 | 100 | 100 | 0 | 100 | 1x100 |
| poolSum: SLOAD | 100 | 100 | 100 | 100 | 100 | 0 | 100 | 0 cold / 1 warm |
| poolSum: SSTORE | 100 | 100 | 100 | 100 | 100 | 0 | 100 | 1x100 |
| sleeve|flags: SLOAD | 100 | 100 | 100 | 100 | 100 | 0 | 100 | 0 cold / 1 warm |
| compute: other | 36 | 36 | 36 | 36 | 36 | 0 | 36 | 18 ops |
| compute: POP | 24 | 24 | 24 | 24 | 24 | 0 | 24 | 12 ops |
| compute: calldata | 9 | 9 | 9 | 9 | 9 | 0 | 9 | 3 ops |
| TOTAL frame (excl. child calls) | 80,586 | 80,586 | 80,586 | 80,586 | 80,586 | 0 | 80,586 |  |

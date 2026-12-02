| Item | P=1 | P=4 | P=8 | P=16 | P=32 | per LP (16->32) | fixed at P=16 | counts at P=16 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| backing[1]: SSTORE | 20,000 | 20,000 | 20,000 | 20,000 | 20,000 | 0 | 20,000 | 1x20000 |
| poolSum1: SSTORE | 20,000 | 20,000 | 20,000 | 20,000 | 20,000 | 0 | 20,000 | 1x20000 |
| backing: SSTORE | 2,900 | 2,900 | 2,900 | 2,900 | 2,900 | 0 | 2,900 | 1x2900 |
| backing[1]: SLOAD | 2,200 | 2,200 | 2,200 | 2,200 | 2,200 | 0 | 2,200 | 1 cold / 1 warm |
| backing: SLOAD | 2,200 | 2,200 | 2,200 | 2,200 | 2,200 | 0 | 2,200 | 1 cold / 1 warm |
| poolSum1: SLOAD | 2,100 | 2,100 | 2,100 | 2,100 | 2,100 | 0 | 2,100 | 1 cold / 0 warm |
| owedTotal: SLOAD | 2,100 | 2,100 | 2,100 | 2,100 | 2,100 | 0 | 2,100 | 1 cold / 0 warm |
| owedTotal[1]: SLOAD | 2,100 | 2,100 | 2,100 | 2,100 | 2,100 | 0 | 2,100 | 1 cold / 0 warm |
| compute: LOG | 2,012 | 2,012 | 2,012 | 2,012 | 2,012 | 0 | 2,012 | 1 ops |
| compute: control flow | 973 | 973 | 973 | 973 | 973 | 0 | 973 | 155 ops |
| compute: PUSH | 786 | 786 | 786 | 786 | 786 | 0 | 786 | 266 ops |
| compute: DUP | 414 | 414 | 414 | 414 | 414 | 0 | 414 | 138 ops |
| compute: compare/bitwise | 345 | 345 | 345 | 345 | 345 | 0 | 345 | 115 ops |
| compute: SWAP | 321 | 321 | 321 | 321 | 321 | 0 | 321 | 107 ops |
| com: SLOAD | 200 | 200 | 200 | 200 | 200 | 0 | 200 | 0 cold / 2 warm |
| compute: memory | 177 | 177 | 177 | 177 | 177 | 0 | 177 | 42 ops |
| compute: SHA3 | 168 | 168 | 168 | 168 | 168 | 0 | 168 | 4 ops |
| compute: arithmetic | 138 | 138 | 138 | 138 | 138 | 0 | 138 | 46 ops |
| com: SSTORE | 100 | 100 | 100 | 100 | 100 | 0 | 100 | 1x100 |
| cq(open|freelist|poolSum0): SLOAD | 100 | 100 | 100 | 100 | 100 | 0 | 100 | 0 cold / 1 warm |
| cq(open|freelist|poolSum0): SSTORE | 100 | 100 | 100 | 100 | 100 | 0 | 100 | 1x100 |
| sleeve|flags: SLOAD | 100 | 100 | 100 | 100 | 100 | 0 | 100 | 0 cold / 1 warm |
| compute: POP | 38 | 38 | 38 | 38 | 38 | 0 | 38 | 19 ops |
| compute: other | 36 | 36 | 36 | 36 | 36 | 0 | 36 | 18 ops |
| compute: calldata | 9 | 9 | 9 | 9 | 9 | 0 | 9 | 3 ops |
| TOTAL frame (excl. child calls) | 59,617 | 59,617 | 59,617 | 59,617 | 59,617 | 0 | 59,617 |  |

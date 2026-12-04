// Confirmed public Ethereum Sepolia receipts shown to visitors without a wallet. Every figure is copied from the
// receipt-backed evidence in data/router01/acceptance/ (ROUTER-02 acceptance) and data/live02/public/execution/
// (LIVE-02 execution); test/guide.test.js re-reads those files and fails if any value here differs.
// Raw units: pUSD 6 decimals, pETH 18 decimals.

/** The three LIVE-02 LPs funded every acceptance commitment in proportion to their free pUSD (Rule X): 1 : 2 : 10. */
export const LPS = {
  lp1: '0xac0a549a286bb3b1037e66a026847c35fc1d6e36',
  lp2: '0x17c86fc823d1dfc04905214c40ab048cfdd263dd',
  lp3: '0x7a2dc5e677e6e15364fde967a878ac3ed2586192',
};

export const RECEIPTS = [
  {
    key: 'deposit', release: 'shared', label: 'LP deposit of 100,000 pUSD into the shared shard',
    hash: '0xee6b40b4d48283af3842d5fdbd7ce88c5d75a9862eddf1be999f135eb0a5fea4', block: 12261540, gasUsed: 785628,
    detail: 'Fourth of four exact steps (approve gateway, mint claims, approve shard, deposit). The lot matured 86,400 s after this block.',
  },
  {
    key: 'sellA', release: 'replacement', hook: 'A', label: 'Hook A exact-input sale: 0.5 pETH in, 797.505225 pUSD out',
    hash: '0xd5a7ac12e7e08b9b2613dfc3e134d4edf236510ecd1ee3a3c35ef8c7bbc01c07', block: 12266732, gasUsed: 967805,
    fundedRaw: 797505225, funding: { lp1: 61346556, lp2: 122693111, lp3: 613465558 },
    detail: 'Opened commitment #1. The shared reserve paid the pUSD; each LP funded its share, 1 : 2 : 10.',
  },
  {
    key: 'recycleA', release: 'replacement', hook: 'A', label: 'Hook A recycle of commitment #1',
    hash: '0x07822a707abcaf2c06476f57d06edf467a2438d6e0e2ff6b649869a26fe3bd07', block: 12266756, gasUsed: 444547,
    credited: { lp1: 61444594, lp2: 122889186, lp3: 614445933 },
    detail: 'The 0.5 pETH was bought back with pUSD; each original funder was credited its part of the payment.',
  },
  {
    key: 'sellB', release: 'replacement', hook: 'B', label: 'Hook B exact-output buy: 2,000 pUSD out for 1.252757552158713585 pETH',
    hash: '0xe9755ba402f7618a9f1bd89d5d4e6bbcee6f27f49438978b6519f28e91a0c355', block: 12266778, gasUsed: 872768,
    fundedRaw: 2000000000, funding: { lp1: 153846154, lp2: 307692308, lp3: 1538461538 },
    detail: 'Opened commitment #1 on Hook B, funded from the same reserve and the same three LPs.',
  },
  {
    key: 'recycleB', release: 'replacement', hook: 'B', label: 'Hook B recycle of commitment #1',
    hash: '0xce5f4289f5fb49ebf260d9ebf80797ca939db6393f03c6aaa59df3c34896fa3d', block: 12266786, gasUsed: 447595,
    credited: { lp1: 154595923, lp2: 309191845, lp3: 1545959224 },
    detail: 'Each original funder was credited its part of the recycle payment.',
  },
  {
    key: 'recover', release: 'legacy', hook: 'A', label: 'Legacy Hook A: expired commitment recovered in kind',
    hash: '0x591e3612c118aa6b457baffb8d7446270449a42e3db8bfe4509b8ef1a9f438cc', block: 12261857, gasUsed: 162546,
    detail: 'After the 600 s deadline anyone may settle a commitment; its funders received the pool’s pETH in kind.',
  },
];

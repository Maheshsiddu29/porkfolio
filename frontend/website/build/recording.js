import { readFileSync } from 'node:fs';
import { buildModel, DEC } from '../../rc1-dashboard/lib/model.js';
import { parseLossless, units, pct } from '../../rc1-dashboard/lib/num.js';

const source = new URL('../../rc1-dashboard/data/demo_run.json', import.meta.url);
const chapters = [
  ['deposits', 'Deposit', 'LPs add test USDC to the reserve.'],
  ['trades', 'Swap', 'Two hooks draw on the reserve to fill separate quotes.'],
  ['lend', 'Lend', 'Part of the free USDC moves to the demo lending vault.'],
  ['recall', 'Recall', 'The vault returns the lent USDC, including simulated income.'],
];

export function readRecording() {
  const model = buildModel(parseLossless(readFileSync(source, 'utf8')));
  if (model.env.mode !== 'local') throw new Error('Expected the private local recording');
  const phases = chapters.map(([key, title, description]) => {
    const stage = model.find(key);
    if (!stage) throw new Error('Missing recorded stage: ' + key);
    const reserve = model.shard(stage.index);
    const amounts = [
      ['Free in reserve', reserve.freeSum],
      ['In quotes at cost', reserve.committedSum],
      ['Lent principal', reserve.lentPrincipal],
    ];
    if (reserve.owed.usdc > 0n) amounts.push(['Owed on exit', reserve.owed.usdc]);
    if (amounts.reduce((sum, [, amount]) => sum + amount, 0n) !== reserve.basisTotal)
      throw new Error('Allocation does not reconcile at ' + key);
    return {
      key, title, description, index: stage.index, block: String(stage.block),
      total: units(reserve.basisTotal, DEC.usdc),
      parts: amounts.map(([name, amount]) => ({
        name, amount: units(amount, DEC.usdc), share: pct(amount, reserve.basisTotal) ?? '0%',
      })),
    };
  });
  const deposit = model.find('deposits');
  const deposited = model.lpNames.reduce((sum, lp) => sum + model.lp(deposit.index, lp).deposited, 0n);
  const hooks = new Set(model.stages.flatMap(s => s.transactions || []).map(tx => model.swapHook(tx)).filter(Boolean));
  return { phases, deposited: units(deposited, DEC.usdc), providers: model.lpNames.length, hooks: hooks.size };
}

import { readFileSync } from 'node:fs';

// Build-time inputs for /docs/. Addresses and parameters come from the SDK's pinned, receipt-backed manifests and the
// code samples are the SDK's executable examples, read verbatim, so the documentation cannot drift from either.
const root = new URL('../../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const json = (path) => JSON.parse(read(path));

/** Submitted revision on the public repository; every source link is pinned to it. */
export const REPOSITORY = 'https://github.com/Maheshsiddu29/porkfolio';
export const REVISION = '08acfb915cd818024673c36736c5be7ba9ae5298';
export const source = (path, line) => `${REPOSITORY}/blob/${REVISION}/${path}${line ? `#L${line}` : ''}`;
export const EXPLORER = 'https://sepolia.etherscan.io';

export const EXAMPLES = ['read-reserve', 'prepare-trade', 'lp-position', 'execute-on-fork'];

export function readDocsData() {
  const live02 = json('sdk/src/deployments/live02-sepolia.json');
  const router02 = json('sdk/src/deployments/router02-sepolia.json');
  if (live02.chainId !== 11155111 || router02.chainId !== 11155111) throw new Error('Docs expect the Sepolia manifests');
  if (router02.clientDefault !== 'replacement' || router02.acceptance.status !== 'passed') {
    throw new Error('Docs expect an accepted replacement release as the client default');
  }
  const examples = Object.fromEntries(EXAMPLES.map(name => [name, read(`sdk/examples/live02/${name}.ts`)]));
  const shardInterface = read('src/rc/interfaces/IRcShard.sol');
  const exportsIndex = read('sdk/src/index.ts');
  return { live02, router02, examples, outputs: readExampleRun(), shardInterface, exportsIndex };
}

/** Splits the recorded `npm run examples:fork` log into the fork block and each example's standard output. */
export function readExampleRun() {
  const log = read('data/docs02/sdk-examples-fork.log');
  const block = log.match(/^Sepolia fork block: (\d+)$/m)?.[1];
  if (!block) throw new Error('The recorded example run has no fork block');
  const outputs = {};
  for (const part of log.split(/^== examples\/live02\//m).slice(1)) {
    const [header, ...lines] = part.split('\n');
    outputs[header.replace(/\.ts$/, '')] = lines.join('\n').trim();
  }
  for (const name of EXAMPLES) if (!outputs[name]) throw new Error(`No recorded output for ${name}`);
  return { block: Number(block), ...outputs };
}

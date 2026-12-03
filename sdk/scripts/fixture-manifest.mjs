import { readFileSync, writeFileSync } from 'node:fs'
import { keccak256 } from 'viem'
import { RC1_SOURCE_REVISION } from '../src/generated/abis.ts'

const dir = new URL('../../cache/sdk02-local/', import.meta.url)
const read = name => JSON.parse(readFileSync(new URL(name, dir), 'utf8'))
const write = (name, data) => writeFileSync(new URL(name, dir), JSON.stringify(data, null, 2) + '\n')
const alloc = read('state.json')
const fixture = read('fixture.json')
const poolManager = fixture.manager
const code = alloc[poolManager.toLowerCase()]?.code
if (!code || code === '0x') throw Error('PoolManager is missing from the Foundry fixture')
const chainId = 31337
write('genesis.json', {
  config: { chainId }, gasLimit: '0x1c9c380', difficulty: '0x0', timestamp: '0xe', alloc,
})
write('deployment.json', {
  schema: 'porkfolio-deployment/1', protocol: 'rc1', sourceRevision: RC1_SOURCE_REVISION,
  environment: 'anvil', chainId, factory: fixture.factory, implementation: fixture.implementation,
  poolManager, poolManagerCodeHash: keccak256(code), funded: fixture.funded, counter: fixture.counter,
})

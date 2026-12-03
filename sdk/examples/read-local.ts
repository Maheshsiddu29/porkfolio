import { readFileSync } from 'node:fs'
import { createPublicClient, getAddress, http } from 'viem'
import { connect, getHookAdmission, getLpPosition, getReserve, getShard } from '../src/index.ts'
import { simulateIndependentOrder } from './swap.ts'

const dir = new URL('../../cache/sdk02-local/', import.meta.url)
const read = (name: string) => JSON.parse(readFileSync(new URL(name, dir), 'utf8'))
const f = read('fixture.json')
const client = createPublicClient({ transport: http(`http://127.0.0.1:${process.env.SDK02_PORT ?? '18632'}`) })
const pf = await connect(client, read('deployment.json'))
const shard = getAddress(f.shard)
const hook = getAddress(f.independentHook)

console.log(await getReserve(pf))
console.log(await getShard(pf, shard))
console.log(await getLpPosition(pf, shard, getAddress(f.lpA)))
console.log(await getHookAdmission(pf, shard, hook))

const { timestamp } = await client.getBlock()
const simulated = await simulateIndependentOrder(pf, getAddress(f.swapRouter), getAddress(f.trader), hook, {
  quoteId: 0n, counterAmount: 10n ** 18n, fundedLimit: 3000n * 10n ** 6n, deadline: timestamp + 600n,
})
console.log('Simulated v4 BalanceDelta', simulated.result)

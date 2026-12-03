import { type Address, type ContractFunctionArgs } from 'viem'
import { type ShardContext, requireShard } from './connect.ts'
import { poolManagerAbi, ruleXShardAbi } from './generated/abis.ts'

const shardActions = ['deposit', 'redeem', 'request', 'complete', 'claimOwed', 'lapse', 'recover', 'release'] as const
type ShardAction = typeof shardActions[number]
type ShardArgs<Name extends ShardAction> = ContractFunctionArgs<typeof ruleXShardAbi, 'nonpayable' | 'payable', Name>

/** Simulates an LP or permissionless settlement action at a verified shard, returning Viem's request and result. */
export async function simulateShardAction<Name extends ShardAction>(
  pf: ShardContext,
  shard: Address,
  account: Address,
  functionName: Name,
  args: NoInfer<ShardArgs<Name>>,
) {
  if (!shardActions.includes(functionName)) throw Error('Unsupported RC1 transaction')
  const blockNumber = await checkedBlock(pf)
  await requireShard(pf, shard, blockNumber)
  return pf.client.simulateContract<typeof ruleXShardAbi, Name, ShardArgs<Name>, undefined, Address>({
    address: shard, abi: ruleXShardAbi, account, functionName, args, blockNumber,
  })
}

/** Simulates setting a currency-specific ERC-6909 claim allowance on the verified PoolManager. */
export async function simulateClaimApproval(
  pf: ShardContext,
  shard: Address,
  account: Address,
  currency: 'funded' | 'counter',
  amount: bigint,
) {
  if (amount < 0n || amount >= (1n << 96n)) throw Error('Claim approval exceeds the RC1 deposit amount range')
  const blockNumber = await checkedBlock(pf)
  await requireShard(pf, shard, blockNumber)
  return pf.client.simulateContract({
    address: pf.deployment.poolManager, abi: poolManagerAbi, functionName: 'approve', account,
    args: [shard, BigInt(pf.deployment[currency]), amount], blockNumber,
  })
}

async function checkedBlock(pf: ShardContext): Promise<bigint> {
  if (await pf.client.getChainId() !== pf.deployment.chainId) throw Error('RPC chain changed')
  return pf.client.getBlockNumber({ cacheTime: 0 })
}

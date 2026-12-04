// Generates the ROUTER-02 replacement projection and the replacement router ABI/build from receipt-backed evidence.
// Inputs: data/router01/release/router02-sepolia.manifest.v2.json (and the v1 manifest and acceptance report it
// binds), data/router01/release/fingerprints.json and the fingerprinted LegacyScanRouter artifact.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { getAddress, keccak256 } from 'viem'

const root = new URL('../../', import.meta.url)
const bytes = path => readFileSync(new URL(path, root))
const read = path => JSON.parse(bytes(path).toString('utf8'))
const sha256 = path => createHash('sha256').update(bytes(path)).digest('hex')
const check = process.argv.includes('--check')
const manifestPath = 'data/router01/release/router02-sepolia.manifest.v2.json'
const releasePath = 'data/router01/release/fingerprints.json'

const m = read(manifestPath)
if (m.schema !== 'router02-deployment-manifest/1' || m.manifestVersion !== 2 || m.chainId !== 11155111 ||
    m.clientDefault !== 'replacement' || m.replacementClientDefaultApproved !== true) {
  throw Error('Unexpected ROUTER-02 manifest provenance')
}
if (sha256(m.previousManifest.path) !== m.previousManifest.sha256) throw Error('ROUTER-02 v1 manifest changed')
if (m.acceptance.status !== 'passed' || m.acceptance.finalizedAtManifestBlock !== true ||
    sha256(m.acceptance.report) !== m.acceptance.reportSha256) throw Error('ROUTER-02 acceptance evidence differs')
if (sha256(m.parentManifest.path) !== m.parentManifest.sha256) throw Error('LIVE-02 parent manifest changed')
if (sha256(m.releaseFingerprints.path) !== m.releaseFingerprints.sha256) throw Error('Release fingerprints changed')

const release = read(releasePath)
const routerArtifact = release.productionArtifacts.find(a => a.path.endsWith('/LegacyScanRouter.json'))
if (sha256(release.candidateSource.path) !== release.candidateSource.sha256) throw Error('Replacement router source changed')

/** JSON with object keys sorted at every level and no whitespace: the serialization behind `abiSha256`. */
const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v !== null && typeof v === 'object'
    ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v)
const ranges = groups => groups.flat().map(({ start, length }) => `${start}:${length}`).sort().join(',')

/**
 * Checks a local artifact against its release fingerprint: ABI, creation and runtime bytecode templates, immutable byte
 * ranges and every source file's keccak. The whole-file `artifactSha256` is recorded but not compared: the artifact
 * JSON also holds compiler debug data (source-map file indices, AST ids as immutable-reference keys) that change
 * whenever any other file joins the compilation, while the bytecode and ABI do not.
 */
function checkArtifact(entry, label) {
  const artifact = read(entry.path)
  const init = artifact.bytecode.object
  const runtime = artifact.deployedBytecode.object
  if (createHash('sha256').update(canonical(artifact.abi)).digest('hex') !== entry.abiSha256) {
    throw Error(`${label} ABI differs from the release fingerprint`)
  }
  if (keccak256(init) !== entry.initcodeTemplate.keccak256 || (init.length - 2) / 2 !== entry.initcodeTemplate.sizeBytes ||
      keccak256(runtime) !== entry.runtimeTemplate.keccak256 || (runtime.length - 2) / 2 !== entry.runtimeTemplate.sizeBytes) {
    throw Error(`${label} bytecode differs from the release fingerprint`)
  }
  if (ranges(Object.values(artifact.deployedBytecode.immutableReferences ?? {})) !== ranges(entry.immutableByteRanges)) {
    throw Error(`${label} immutable byte ranges differ from the release fingerprint`)
  }
  const sources = JSON.parse(artifact.rawMetadata).sources
  const expected = Object.entries(entry.sourceKeccak256)
  if (Object.keys(sources).length !== expected.length ||
      expected.some(([path, hash]) => sources[path]?.keccak256 !== hash || keccak256(bytes(path)) !== hash)) {
    throw Error(`${label} sources differ from the release fingerprint`)
  }
  return artifact
}
for (const hook of ['FairShardHook', 'ImpactShardHook']) {
  // The LIVE-02 generator derives hook ABIs and builds from these same artifact paths.
  checkArtifact(release.productionArtifacts.find(a => a.path.endsWith(`/${hook}.json`)), `Replacement hook ${hook}`)
}
const artifact = checkArtifact(routerArtifact, 'Replacement router')
const meta = JSON.parse(artifact.rawMetadata)
if (meta.compiler.version !== routerArtifact.compiler || meta.settings.evmVersion !== 'cancun' ||
    meta.settings.viaIR !== true || meta.settings.metadata.bytecodeHash !== 'none' ||
    meta.settings.optimizer.runs !== routerArtifact.settings.optimizer.runs) {
  throw Error('Unexpected replacement router compiler configuration')
}
for (const [path, info] of Object.entries(meta.sources)) {
  if (keccak256(bytes(path)) !== info.keccak256) throw Error(`Stale replacement router source: ${path}`)
}
const code = Buffer.from(artifact.deployedBytecode.object.slice(2), 'hex')
const immutables = Object.values(artifact.deployedBytecode.immutableReferences ?? {}).flat()
  .map(({ start, length }) => [start, length]).sort(([a], [b]) => a - b)
for (const [start, length] of immutables) code.fill(0, start, start + length)
const build = { length: code.length, hash: keccak256(code), immutables }
if (code.length !== m.replacement.router.codeSize) throw Error('Replacement router size differs from the manifest')

const ref = ({ address, codeHash, codeSize }) => ({ address: getAddress(address), codeHash, codeSize })
const pools = p => ({ poolIdA: p.poolIdA, poolIdB: p.poolIdB })
const projection = {
  projection: 'porkfolio-router02-public/1', manifestVersion: 2, chainId: 11155111, network: m.network,
  manifestSha256: sha256(manifestPath), parentLive02ManifestSha256: m.parentManifest.sha256,
  clientDefault: 'replacement',
  verifiedAt: { blockNumber: m.verifiedAt.finalizedBlock.number, blockHash: m.verifiedAt.finalizedBlock.hash },
  replacement: {
    router: { ...ref(m.replacement.router), depth: m.replacement.router.depth, size: m.replacement.router.size,
      minWeight: String(m.replacement.router.minWeight) },
    hookA: ref(m.replacement.hookA), hookB: ref(m.replacement.hookB),
    hookIds: { A: m.replacement.registryIds.hookA, B: m.replacement.registryIds.hookB },
    pools: pools(m.replacement.pools), routerPosition: m.replacement.shardMembership.position,
  },
  legacy: {
    router: ref(m.legacy.router), hookA: ref(m.legacy.hookA), hookB: ref(m.legacy.hookB),
    hookIds: { A: m.legacy.registryIds.hookA, B: m.legacy.registryIds.hookB }, pools: pools(m.legacy.pools),
    routerPosition: m.legacy.shardMembership.position,
  },
  acceptance: { status: 'passed', reportSha256: m.acceptance.reportSha256,
    transactions: m.acceptance.transactions.map(t => t.hash) },
}

const body = [
  '// Generated by scripts/gen-router02.mjs from the release-fingerprinted replacement router artifact.',
  `export const ROUTER02_ARTIFACT_SHA256 = '${routerArtifact.artifactSha256}'`,
  'export const router02Abis = {',
  '  router: [', ...artifact.abi.map(entry => `    ${JSON.stringify(entry)},`), '  ],',
  '} as const',
  `export const router02Builds = {\n  router: ${JSON.stringify(build)},\n} as const`,
  '',
].join('\n')

function output(path, contents) {
  const destination = new URL(path, root)
  if (check) {
    if (readFileSync(destination, 'utf8') !== contents) throw Error(`Stale generated file: ${path}`)
  } else {
    writeFileSync(destination, contents)
  }
}
output('sdk/src/generated/router02.ts', body)
output('sdk/src/deployments/router02-sepolia.json', JSON.stringify(projection, null, 2) + '\n')

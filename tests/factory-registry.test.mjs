// The factory registry at startup and on import: one stored factory that no longer loads must not stop the
// service, and an imported factory keeps the schema files its workspace state points to.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { parse, stringify } from 'yaml'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { isFactorySourcePath } from '../packages/ofs-loader/src/source-paths.mjs'
import { behaviorFactoryYaml, sampleManifest, writeBehavior } from './helpers/behaviors.mjs'

const git = promisify(execFile)

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function open(t, env) {
  const app = await startServer(readConfig({ BSF_FACTORY_DIR: resolve('factories/minimal'), BSF_PORT: '0', ...env }))
  const origin = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const request = async (path, payload, method = payload ? 'POST' : 'GET') => {
    const response = await fetch(origin + path, { method, headers: payload ? { 'Content-Type': 'application/json' } : {},
      body: payload && JSON.stringify(payload) })
    return { status: response.status, body: await response.json() }
  }
  let closed = false
  const close = async () => { if (!closed) { closed = true; await app.close() } }
  t.after(close)
  return { request, close }
}

const workers = {
  'workers/lead/worker.md': '---\nworkerRole: foreman\n---\nLead the work.\n',
  'workers/helper/worker.md': '---\nworkerRole: custom\n---\nHelp with the work.\n',
}
const doublerFiles = (major) => ({ ...workers, 'factory.yaml': behaviorFactoryYaml({ use: 'blocks/double@' + major,
  sources: '\n  behaviorSources:\n    blocks: github.com:acme/blocks@main' }) })

test('a stored factory whose shared behavior major is gone is marked unavailable, and the service still starts', async (t) => {
  const repo = await tempDir(t, 'processrig-registry-blocks-')
  const run = (...args) => git('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: repo })
  await writeBehavior(join(repo, 'behaviors'))
  await run('init', '-q', '-b', 'main')
  await run('add', '-A')
  await run('commit', '-qm', 'double v1')
  const env = { BSF_DATA_DIR: await tempDir(t, 'processrig-registry-data-'),
    BSF_OFS_SHARED_SOURCES: JSON.stringify({ 'github.com:acme/blocks': repo }) }

  const first = await open(t, env)
  const { body: starter } = await first.request('/factories/default/source')
  assert.equal((await first.request('/factories', { id: 'healthy', files: starter.files })).status, 201)
  assert.equal((await first.request('/factories', { id: 'doubler', files: doublerFiles(1) })).status, 201)
  await first.close()

  // The shared source moves to a new major, as a merge of the factories repo did on dev.
  await writeBehavior(join(repo, 'behaviors'), { manifest: sampleManifest({ version: '2.0.0' }) })
  await run('commit', '-qam', 'double v2')

  const second = await open(t, env)
  const { status, body } = await second.request('/factories')
  assert.equal(status, 200)
  const byId = Object.fromEntries(body.factories.map((entry) => [entry.id, entry]))
  assert.equal(byId.healthy.unavailable, undefined)
  assert.equal(byId.default.unavailable, undefined)
  assert.equal(byId.doubler.name, 'Behavior sample')
  assert.match(byId.doubler.unavailable, /blocks\/double@1 not found\. blocks\/double has 2\.0\.0/)
  assert.equal((await second.request('/factory?factory=healthy')).status, 200)

  const factory = await second.request('/factory?factory=doubler')
  assert.equal(factory.status, 409)
  assert.match(factory.body.error, /doubler is unavailable: .*double@1 not found/)
  assert.equal((await second.request('/threads?factory=doubler', { title: 'Run', prompt: 'Go.' })).status, 409)

  // An import repairs it: the source stays readable and a new revision replaces the broken one.
  const source = await second.request('/factories/doubler/source')
  assert.equal(source.status, 200)
  assert.deepEqual(source.body.files, doublerFiles(1))
  const saved = await second.request('/factories/doubler/source', { files: doublerFiles(2), revision: source.body.revision }, 'PUT')
  assert.equal(saved.status, 200, saved.body.error)
  const repaired = (await second.request('/factories')).body.factories.find(({ id }) => id === 'doubler')
  assert.equal(repaired.unavailable, undefined)
  assert.equal((await second.request('/factory?factory=doubler')).status, 200)
})

test('schema files under schemas/ are factory source, so an imported workspace factory keeps them', async (t) => {
  assert.equal(isFactorySourcePath('schemas/state.json'), true)
  assert.equal(isFactorySourcePath('schemas/health-state.schema.json'), true)
  assert.equal(isFactorySourcePath('schemas/health/state.schema.yaml'), true)
  assert.equal(isFactorySourcePath('schemas/.hidden.json'), false)
  assert.equal(isFactorySourcePath('schemas/state.yml'), true)
  assert.equal(isFactorySourcePath('schemas/state.txt'), false)
  assert.equal(isFactorySourcePath('schemas/../factory.yaml'), false)

  const { request } = await open(t, { BSF_DATA_DIR: await tempDir(t, 'processrig-registry-data-') })
  const { body: starter } = await request('/factories/default/source')
  const manifest = parse(starter.files['factory.yaml'])
  manifest['x-blackarc'].governance = { ...manifest['x-blackarc'].governance, allowAutomaticDelivery: false }
  manifest['x-blackarc'].workspaces = [{ id: 'tally', purpose: 'Counters.', write: 'read', readers: 'all',
    state: [{ file: 'state.json', schema: { file: 'schemas/state.json' } }] }]
  const schema = JSON.stringify({ type: 'object', required: ['counters'] })
  const files = { ...starter.files, 'factory.yaml': stringify(manifest), 'schemas/state.json': schema }

  const created = await request('/factories', { id: 'tallied', files })
  assert.equal(created.status, 201, created.body.error)
  const source = await request('/factories/tallied/source')
  assert.equal(source.body.files['schemas/state.json'], schema)
  const tooLarge = await request('/factories', { id: 'too-large', files: { ...files, 'schemas/state.json': 'x'.repeat(40_001) } })
  assert.equal(tooLarge.status, 400)
  assert.equal((await request('/factories', { id: 'bad-schema-path', files: { ...files, 'schemas/state.txt': schema } })).status, 400)
  const definition = await request('/factory?factory=tallied')
  assert.deepEqual(definition.body.workspaces.map(({ id, state }) => [id, state]), [['tally', ['state.json']]])
})

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { readBehavior } from '../packages/behaviors/src/manifest.mjs'
import { tallyManifest, writeWorkspaceFactory } from './helpers/workspace-factory.mjs'
import { stateSchema } from './helpers/workspace-factory.mjs'

test('behavior.yaml takes mounts with an optional edit list', async () => {
  const tree = (manifest) => ({ list: async () => ['behavior.yaml', 'fixtures/a/input.json', 'fixtures/a/expected.json', 'fixtures/b/input.json', 'fixtures/b/expected.json',
    'fixtures/a/mounts/state/state.json'],
  read: async (path) => path === 'behavior.yaml' ? JSON.stringify(manifest) : path.endsWith('state.json') ? '{"counters":{}}' : path.endsWith('input.json') ? '{"by":1}' : '{"status":"ok","runs":1}' })
  const behavior = await readBehavior(tree(tallyManifest), { label: 'tally' })
  assert.deepEqual(behavior.mounts, { state: { edit: ['state.json'] } })
  assert.deepEqual(behavior.fixtures[0].mounts, { state: { 'state.json': '{"counters":{}}' } })
  await assert.rejects(readBehavior(tree({ ...tallyManifest, mounts: { 'Bad Name': {} } }), { label: 'tally' }), /mount names/)
  await assert.rejects(readBehavior(tree({ ...tallyManifest, mounts: { state: { edit: ['../x'] } } }), { label: 'tally' }), /edit/)
})

test('a valid workspace factory loads and keeps the declarations on the definition', async (t) => {
  const definition = await loadFactory(await writeWorkspaceFactory(t))
  assert.deepEqual(definition.workspaces.map(({ id, write, readers, editors }) => [id, write, readers, editors]),
    [['notes', 'read', 'all', 'none'], ['tally', 'gate', 'code', 'code']])
  assert.equal(definition.workspaces[1].state[0].file, 'state.json')
  const stages = definition.blueprints[0].stages
  assert.deepEqual(stages.find(({ id }) => id === 'intake').workspaces, [{ id: 'notes', edit: false }])
  assert.deepEqual(stages.find(({ id }) => id === 'count').behavior.mounts, { state: 'tally' })
  assert.deepEqual(stages.find(({ id }) => id === 'confirm').writeBack, [{ id: 'tally' }])
})

test('the loader refuses unsafe workspace declarations', async (t) => {
  const refuse = async (options, pattern) => assert.rejects(loadFactory(await writeWorkspaceFactory(t, options)), pattern)
  const declare = (extra, base = `    - id: tally
      purpose: Counters.
      write: gate
      readers: code
      editors: code`) => ({ declare: base + extra })
  await refuse(declare(`
      path: /etc
      state: [{ file: state.json, schema: ${stateSchema} }]`), /host owns/)
  await refuse(declare(`
      state: [{ file: state.json }]`), /schema/)
  await refuse(declare(`
      state: [{ file: state.txt, schema: { type: object } }]`), /\.json, \.yaml or \.yml/)
  await refuse({ declare: declare(`
      state: [{ file: state.json, schema: ${stateSchema} }]
    - id: notes
      purpose: Notes.
      write: read
      readers: code`).declare }, /readers: code/)
  await refuse({ declare: declare(`
      state: [{ file: state.json, schema: ${stateSchema} }]
    - id: notes
      purpose: Notes.
      write: read
      readers: all`).declare.replace('readers: all', 'readers: all\n      editors: all') }, /write: read/)
  await refuse({ declare: declare(`
      state: [{ file: state.json, schema: ${stateSchema} }]
    - id: notes
      purpose: Notes.
      write: gate
      history: backup
      readers: all`).declare }, /host owns/)
  await refuse({ countExtra: '', confirm: `    confirm:
      worker: lead
      prompt: Show the changes.
      x-blackarc: { writeBack: [tally] }
      to: end` }, /unconditional gate/)
  await refuse({ confirm: `    confirm:
      worker: lead
      prompt: Show the changes.
      gates:
        apply: { prompt: Write?, outputs: Approval }
      to: end` }, /needs exactly one write-back stage/)
  await refuse({ confirm: `    confirm:
      worker: lead
      prompt: Show the changes.
      gates:
        apply: { prompt: Write?, outputs: Approval }
      x-blackarc: { writeBack: [tally] }
      to: end` }, /rejectTo/)
  await refuse({ governance: 'allowAutomaticDelivery: true' }, /allowAutomaticDelivery: false/)
  await refuse({ intakeWorkspaces: '[{ id: notes, edit: true }]' }, /editors: all/)
  await refuse({ intakeWorkspaces: '[missing]' }, /unknown workspace/)
})

test('the loader refuses bad behavior mounts and state references', async (t) => {
  const refuse = async (options, pattern) => assert.rejects(loadFactory(await writeWorkspaceFactory(t, options)), pattern)
  const dir = await writeWorkspaceFactory(t)
  const yaml = (await import('node:fs/promises')).readFile
  const text = await yaml(join(dir, 'factory.yaml'), 'utf8')
  const write = (await import('node:fs/promises')).writeFile
  await write(join(dir, 'factory.yaml'), text.replace('mounts: { state: tally }', 'mounts: { other: tally }'))
  await assert.rejects(loadFactory(dir), /mount other/)
  await write(join(dir, 'factory.yaml'), text.replace('mounts: { state: tally }', 'mounts: { state: nowhere }'))
  await assert.rejects(loadFactory(dir), /unknown workspace nowhere/)
  await write(join(dir, 'factory.yaml'), text.replace('mounts: { state: tally }', ''))
  await assert.rejects(loadFactory(dir), /must bind mount state/)
  await write(join(dir, 'factory.yaml'), text.replace('with: { by: 1 }', 'with: { by: { state: tally, file: other.json, path: /counters/runs } }'))
  await assert.rejects(loadFactory(dir), /state file other.json/)
  await write(join(dir, 'factory.yaml'), text.replace('with: { by: 1 }', 'with: { by: { state: tally, file: state.json, path: /counters/runs } }'))
  await loadFactory(dir)
  await refuse({ stagesExtra: `    fan:
      worker: helper
      x-blackarc: { parallel: true }
      start: { to: one }
      stages:
        one:
          worker: helper
          prompt: One.
          x-blackarc: { writeBack: [tally] }
          to: end
      to: end`, countTo: 'to: confirm' }, /cannot sit inside a parallel scope/)
})

test('thread create refuses a factory mode above the host ceiling, and an unbound workspace', async (t) => {
  const dir = await writeWorkspaceFactory(t)
  const folder = await mkdtemp(join(tmpdir(), 'processrig-ws-bind-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const start = async (bindings) => {
    const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, '.data-' + Object.keys(bindings).length + Math.random()), BSF_FACTORY_DIR: dir, BSF_PORT: '0',
      BSF_WORKSPACES: JSON.stringify(bindings) }))
    t.after(() => app.close())
    return (body) => fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1/threads', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  }
  const notes = { path: folder, include: ['*.md'], write: 'read' }
  let post = await start({ notes })
  let response = await post({ title: 'Count', prompt: 'Go' })
  assert.equal(response.status, 422)
  assert.match((await response.json()).error, /tally/)
  post = await start({ notes, tally: { path: folder + '-tally', include: ['state.json'], write: 'read' } })
  response = await post({ title: 'Count', prompt: 'Go' })
  assert.equal(response.status, 422)
  assert.match((await response.json()).error, /tally.*read/)
  post = await start({ notes, tally: { path: folder + '-tally', include: ['state.json'], write: 'auto', history: 'git' } })
  assert.equal((await post({ title: 'Count', prompt: 'Go' })).status, 201)
})

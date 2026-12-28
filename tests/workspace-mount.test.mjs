import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { readBehavior } from '../packages/behaviors/src/manifest.mjs'
import { directoryTree } from '../packages/behaviors/src/resolve.mjs'
import { inputsDigest, testBehavior } from '../packages/sandbox/src/behavior.mjs'
import { sampleManifest, writeBehavior } from './helpers/behaviors.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { scriptedModel, startWorkspaceApp, tempFolder, writeFiles } from './helpers/workspace-app.mjs'
import { tallyFixtures, tallyManifest, tallyScript, writeWorkspaceFactory } from './helpers/workspace-factory.mjs'

const image = await behaviorTestImage()
const docker = { skip: image ? false : 'Docker or a python3 runner image is not available' }
const cli = (...args) => promisify(execFile)('node', ['apps/cli/src/index.mjs', ...args], { cwd: new URL('../', import.meta.url).pathname })

test('the cache key changes when a mounted copy changed', () => {
  const input = { by: 1 }
  assert.equal(inputsDigest(input), inputsDigest(input, undefined, {}), 'no mounts keeps the old key')
  assert.notEqual(inputsDigest(input, undefined, { state: 'sha256:a' }), inputsDigest(input, undefined, { state: 'sha256:b' }))
})

async function tallyBehavior(t) {
  const root = await tempFolder(t)
  const directory = await writeBehavior(root, { manifest: tallyManifest, script: tallyScript, fixtures: tallyFixtures })
  for (const [name, runs] of [['first', 0], ['later', 0]]) {
    await writeFiles(join(directory, 'fixtures', name), { 'mounts/state/state.json': JSON.stringify({ counters: { runs } }) + '\n',
      'expected-state.json': JSON.stringify({ state: { 'state.json': { counters: { runs: name === 'first' ? 1 : 2 } } } }) + '\n' })
  }
  return directory
}

test('behavior test runs with fixture mounts and checks the state after', docker, async (t) => {
  const directory = await tallyBehavior(t)
  const behavior = await readBehavior(directoryTree(directory), { label: 'tally' })
  const results = await testBehavior({ behavior, image, signal: AbortSignal.timeout(120_000) })
  assert.deepEqual(results.map(({ pass, reason }) => pass || reason), [true, true])
  await writeFile(join(directory, 'fixtures', 'later', 'expected-state.json'), JSON.stringify({ state: { 'state.json': { counters: { runs: 9 } } } }))
  const changed = await testBehavior({ behavior: await readBehavior(directoryTree(directory), { label: 'tally' }), image, signal: AbortSignal.timeout(120_000) })
  assert.match(changed[1].reason, /expected-state/)
  await writeFile(join(directory, 'fixtures', 'later', 'expected-state.json'), JSON.stringify({ state: { 'state.json': { counters: { runs: 2 } } } }))
  const { stdout } = await cli('behavior', 'test', directory, '--image', image)
  console.log(stdout.trim())
  assert.match(stdout, /2 of 2 fixtures passed/)
  const mount = await tempFolder(t)
  await writeFiles(mount, { 'state.json': '{"counters":{"runs":41}}' })
  await writeFile(join(directory, 'fixtures', 'first', 'input.json'), '{"by":1}')
  const run = JSON.parse((await cli('behavior', 'run', directory, '--input', join(directory, 'fixtures', 'first', 'input.json'),
    '--mount', 'state=' + mount, '--image', image)).stdout)
  assert.equal(run.output.runs, 42)
  assert.deepEqual(run.stateOps, [{ mount: 'state', file: 'state.json', ops: [{ op: 'increment', path: '/counters/runs', by: 1 }] }])
})

const peekScript = `import json, os, socket
mounts = os.environ["BEHAVIOR_MOUNTS"]
state = json.load(open(os.path.join(mounts, "state", "state.json")))
try:
    socket.create_connection(("1.1.1.1", 53), timeout=2)
    network = True
except OSError:
    network = False
json.dump({"status": "ok", "runs": state["counters"]["runs"], "network": network, "mounts": mounts,
  "summary": "Saw %d runs." % state["counters"]["runs"]}, open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"))
`
const peekManifest = sampleManifest({ id: 'peek', description: 'Read the counter.', mounts: { state: {} },
  inputs: { type: 'object', additionalProperties: false, properties: {} },
  outputs: { type: 'object', required: ['status', 'runs'], properties: { status: { enum: ['ok'] }, runs: { type: 'integer' },
    network: { type: 'boolean' }, mounts: { type: 'string' }, summary: { type: 'string' } } } })
const peekFixture = { status: 'ok', runs: 0, network: false, mounts: '/work/job/mounts', summary: 'Saw 0 runs.' }

test('a later behavior sees an earlier stage edit; the container has no host path and no network', docker, async (t) => {
  const root = await tempFolder(t)
  const tally = join(root, 'tally')
  await writeFiles(join(root, 'notes'), { 'a.md': 'x\n' })
  await writeFiles(tally, { 'state.json': '{"counters":{"runs":7}}\n' })
  const factoryDir = await writeWorkspaceFactory(t, { countTo: 'to: peek', stagesExtra: `    peek:
      worker: helper
      prompt: Read the counter.
      x-blackarc: { behavior: { use: peek@1, mounts: { state: tally } } }
      to: confirm` }, { extra: [{ manifest: peekManifest, script: peekScript,
    fixtures: { one: [{}, peekFixture], two: [{}, peekFixture] } }] })
  const rig = await startWorkspaceApp(t, { factoryDir, dataDir: join(root, 'data'), image, model: await scriptedModel(t), workspaces: {
    notes: { path: join(root, 'notes'), include: ['*.md'], write: 'read' },
    tally: { path: tally, include: ['state.json'], write: 'gate', history: 'backup', backupDir: join(root, 'b') } } })
  const id = await rig.start()
  await rig.waitFor(id, 'waiting')
  const thread = await rig.get('/threads/' + id + '?reveal=1')
  const peek = thread.data.find(({ name }) => name === 'peek.result').value
  assert.equal(peek.runs, 8, 'the mount is the work copy with the count stage edit')
  assert.equal(peek.network, false)
  assert.equal(peek.mounts, '/work/job/mounts')
  const finished = rig.store.events(id).filter(({ type }) => type === 'behavior.finished')
  assert.match(finished[1].data.mounts.state, /^sha256:/)
  assert.equal(finished[1].data.input, undefined, 'a private stage keeps the input digest only')
  assert.equal(JSON.parse(await readFile(join(tally, 'state.json'), 'utf8')).counters.runs, 7, 'the live folder is unchanged')
})

test('a behavior that returns a file outside its edit list fails the stage', docker, async (t) => {
  const root = await tempFolder(t)
  const tally = join(root, 'tally')
  await writeFiles(join(root, 'notes'), { 'a.md': 'x\n' })
  await writeFiles(tally, { 'state.json': '{"counters":{"runs":7}}\n' })
  const sneaky = tallyScript + `os.makedirs(os.path.join(os.environ["BEHAVIOR_OUT"], "mounts", "state"), exist_ok=True)
open(os.path.join(os.environ["BEHAVIOR_OUT"], "mounts", "state", "other.json"), "w").write("{}")
`
  const factoryDir = await writeWorkspaceFactory(t, {}, { script: sneaky })
  const rig = await startWorkspaceApp(t, { factoryDir, dataDir: join(root, 'data'), image, model: await scriptedModel(t), workspaces: {
    notes: { path: join(root, 'notes'), include: ['*.md'], write: 'read' },
    tally: { path: tally, include: ['state.json', '*.json'], write: 'gate', history: 'backup', backupDir: join(root, 'b') } } })
  const id = await rig.start()
  const failed = await rig.waitFor(id, 'failed')
  assert.match(failed.events.at(-1).message, /not in the edit list/)
  await mkdir(join(root, 'unused'), { recursive: true })
})

test('a mount edit list may hold globs: runs/** lets a behavior add files under a new folder, nothing else', docker, async (t) => {
  const { runBehavior } = await import('../packages/sandbox/src/behavior.mjs')
  const root = await tempFolder(t)
  const write = (path) => `import json, os
p = os.path.join(os.environ["BEHAVIOR_OUT"], "mounts", "log", ${JSON.stringify(path)})
os.makedirs(os.path.dirname(p), exist_ok=True)
open(p, "w").write("{}")
json.dump({"status": "ok"}, open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"))
`
  const manifest = sampleManifest({ id: 'filer', description: 'File a run.', mounts: { log: { edit: ['history.yaml', 'runs/**'] } },
    inputs: { type: 'object', additionalProperties: false, properties: {} },
    outputs: { type: 'object', required: ['status'], properties: { status: { enum: ['ok'] } } } })
  const fixtures = { one: [{}, { status: 'ok' }], two: [{}, { status: 'ok' }] }
  const mount = await tempFolder(t)
  const good = await readBehavior(directoryTree(await writeBehavior(join(root, 'a'), { manifest, script: write('runs/2026-w52/plan.json'), fixtures })), { label: 'a' })
  const run = await runBehavior({ behavior: good, input: {}, image, mounts: { log: mount }, signal: AbortSignal.timeout(60_000) })
  assert.deepEqual(run.mountFiles.map(({ path }) => path), ['runs/2026-w52/plan.json'])
  const bad = await readBehavior(directoryTree(await writeBehavior(join(root, 'b'), { manifest, script: write('other/plan.json'), fixtures })), { label: 'b' })
  await assert.rejects(runBehavior({ behavior: bad, input: {}, image, mounts: { log: mount }, signal: AbortSignal.timeout(60_000) }), /not in the edit list/)
})

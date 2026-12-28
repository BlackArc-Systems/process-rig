import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { bind, declaration, liveFolder, run } from './helpers/writeback-kit.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { scriptedModel, startWorkspaceApp, tempFolder, writeFiles } from './helpers/workspace-app.mjs'
import { behaviorConfirm, writeWorkspaceFactory } from './helpers/workspace-factory.mjs'

const yaml = 'counters:\n  runs: 1 # every run\n  other: 0\nlog:\n  - first\nx: 1\ny: 1\n'

test('plain files: a live change to another file merges; a change to the same file conflicts and writes nothing', async (t) => {
  const live = await liveFolder(t, { 'docs/a.md': 'a\n', 'docs/b.md': 'b\n', 'state.yaml': yaml })
  const binding = bind(live)
  const decl = declaration({ overwrite: true })
  const one = await run(t, binding, decl)
  await one.write('docs/a.md', 'a from the run\n')
  await writeFile(join(live, 'docs/b.md'), 'b changed live\n')
  const applied = await one.apply(await one.freeze())
  assert.equal(applied.status, 'applied')
  assert.equal(await readFile(join(live, 'docs/a.md'), 'utf8'), 'a from the run\n')
  assert.equal(await readFile(join(live, 'docs/b.md'), 'utf8'), 'b changed live\n')
  const two = await run(t, binding, decl)
  await two.write('docs/a.md', 'run two\n')
  await two.state('state.yaml', [{ op: 'increment', path: '/counters/runs' }])
  await writeFile(join(live, 'docs/a.md'), 'changed live meanwhile\n')
  const conflict = await two.apply(await two.freeze())
  assert.equal(conflict.status, 'conflict')
  assert.deepEqual(conflict.conflicts.map(({ path }) => path), ['docs/a.md'])
  assert.equal(await readFile(join(live, 'docs/a.md'), 'utf8'), 'changed live meanwhile\n')
  assert.equal(await readFile(join(live, 'state.yaml'), 'utf8'), yaml, 'a changeset applies whole or not at all')
  assert.equal(two.audits.at(-1).data.status, 'conflict', 'a conflict gets an audit row too')
})

test('state files merge per key: different keys both apply, the same key conflicts', async (t) => {
  const live = await liveFolder(t, { 'state.yaml': yaml })
  const binding = bind(live)
  const one = await run(t, binding)
  await one.state('state.yaml', [{ op: 'set', path: '/y', value: 2 }])
  await writeFile(join(live, 'state.yaml'), yaml.replace('x: 1', 'x: 5'))
  const merged = await one.apply(await one.freeze())
  assert.equal(merged.status, 'applied')
  assert.equal(merged.merged, true)
  assert.equal(await readFile(join(live, 'state.yaml'), 'utf8'), yaml.replace('x: 1', 'x: 5').replace('y: 1', 'y: 2'))
  const two = await run(t, binding)
  await two.state('state.yaml', [{ op: 'set', path: '/x', value: 7 }])
  await writeFile(join(live, 'state.yaml'), (await readFile(join(live, 'state.yaml'), 'utf8')).replace('x: 5', 'x: 6'))
  const conflict = await two.apply(await two.freeze())
  assert.equal(conflict.status, 'conflict')
  assert.deepEqual(conflict.conflicts.map(({ path, key }) => [path, key]), [['state.yaml', '/x']])
  assert.doesNotMatch(JSON.stringify(conflict), /"value"/, 'a conflict names keys and digests, not values')
})

test('two runs that both increment count twice, and two appends both land in apply order', async (t) => {
  const live = await liveFolder(t, { 'state.yaml': yaml })
  const binding = bind(live)
  const one = await run(t, binding)
  const two = await run(t, binding)
  for (const [kit, item] of [[one, 'from one'], [two, 'from two']]) {
    await kit.state('state.yaml', [{ op: 'increment', path: '/counters/runs' }, { op: 'append', path: '/log', value: item }])
  }
  assert.equal((await one.apply(await one.freeze())).status, 'applied')
  const second = await two.apply(await two.freeze())
  assert.equal(second.status, 'applied')
  assert.equal(second.merged, true)
  assert.equal(await readFile(join(live, 'state.yaml'), 'utf8'),
    'counters:\n  runs: 3 # every run\n  other: 0\nlog:\n  - first\n  - from one\n  - from two\nx: 1\ny: 1\n')
})

test('a merge that breaks the schema is a conflict, and merge: file turns per-key merging off', async (t) => {
  const live = await liveFolder(t, { 'state.yaml': yaml })
  const binding = bind(live)
  const one = await run(t, binding)
  await one.state('state.yaml', [{ op: 'set', path: '/y', value: 2 }])
  await writeFile(join(live, 'state.yaml'), yaml.replace('other: 0', 'other: -1'))
  const broken = await one.apply(await one.freeze())
  assert.equal(broken.status, 'conflict')
  assert.match(broken.conflicts[0].reason, /schema/)
  const strict = bind(live, { merge: 'file' })
  await writeFile(join(live, 'state.yaml'), yaml)
  const two = await run(t, strict)
  await two.state('state.yaml', [{ op: 'set', path: '/y', value: 2 }])
  await writeFile(join(live, 'state.yaml'), yaml.replace('x: 1', 'x: 2'))
  assert.equal((await two.apply(await two.freeze())).status, 'conflict')
})

const image = await behaviorTestImage()
const docker = { skip: image ? false : 'Docker or a python3 runner image is not available' }

async function gatedRig(t) {
  const root = await tempFolder(t)
  const tally = join(root, 'tally')
  await writeFiles(join(root, 'notes'), { 'a.md': 'note\n' })
  await writeFiles(tally, { 'state.json': '{\n  "counters": {\n    "runs": 4\n  }\n}\n' })
  const factoryDir = await writeWorkspaceFactory(t, { confirm: behaviorConfirm })
  const rig = await startWorkspaceApp(t, { factoryDir, dataDir: join(root, 'data'), image, model: await scriptedModel(t), workspaces: {
    notes: { path: join(root, 'notes'), include: ['*.md'], write: 'read' },
    tally: { path: tally, include: ['state.json'], write: 'gate', history: 'backup', backupDir: join(root, 'backups') } } })
  return { ...rig, tally }
}

test('the run routes on run.writeback: the same key changed live ends at its conflict stage with the file untouched', docker, async (t) => {
  const rig = await gatedRig(t)
  const id = await rig.start()
  const waiting = await rig.waitFor(id, 'waiting')
  // The run increments /counters/runs; someone removed that key meanwhile. (A live number change would merge: increments add.)
  await writeFile(join(rig.tally, 'state.json'), '{\n  "counters": {\n    "total": 40\n  }\n}\n')
  await rig.approve(id, waiting)
  const done = await rig.waitFor(id, 'completed')
  assert.deepEqual(done.outputs.map(({ stageId }) => stageId), ['intake', 'count', 'confirm', 'clash'])
  assert.equal(done.writebackResults.tally.status, 'conflict')
  assert.deepEqual(done.writebackResults.tally.conflicts.map(({ key }) => key), ['/counters/runs'])
  assert.deepEqual(JSON.parse(await readFile(join(rig.tally, 'state.json'), 'utf8')).counters, { total: 40 })
})

test('a different key changed live merges: the run ends at done with both changes present', docker, async (t) => {
  const rig = await gatedRig(t)
  const id = await rig.start()
  const waiting = await rig.waitFor(id, 'waiting')
  await writeFile(join(rig.tally, 'state.json'), '{\n  "counters": {\n    "runs": 4,\n    "manual": 1\n  }\n}\n')
  await rig.approve(id, waiting)
  const done = await rig.waitFor(id, 'completed')
  assert.deepEqual(done.outputs.map(({ stageId }) => stageId), ['intake', 'count', 'confirm', 'done'])
  assert.equal(done.writebackResults.tally.merged, true)
  assert.deepEqual(JSON.parse(await readFile(join(rig.tally, 'state.json'), 'utf8')).counters, { runs: 5, manual: 1 })
})

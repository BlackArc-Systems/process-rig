import assert from 'node:assert/strict'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { pinWorkspace, readWorkspaces, sha256, treeVersion } from '../packages/workspaces/src/index.mjs'
import { pinnedPath } from '../packages/sandbox/src/index.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { scriptedModel, startWorkspaceApp, tempFolder, writeFiles } from './helpers/workspace-app.mjs'
import { behaviorConfirm, writeWorkspaceFactory } from './helpers/workspace-factory.mjs'

const image = await behaviorTestImage()

function binding(path, entry) {
  return readWorkspaces({ BSF_WORKSPACES: JSON.stringify({ ws: { path, write: 'read', ...entry } }) }, {}, '/nowhere/data').get('ws')
}

test('a pin copies only included regular files into base and work and records the version', async (t) => {
  const live = await tempFolder(t)
  const copy = await tempFolder(t)
  await writeFiles(live, { 'a.json': '{"a":1}\n', 'notes/b.md': 'hello\n', 'skip.txt': 'no\n', '.git/config': 'x' })
  await symlink(join(live, 'a.json'), join(live, 'link.json'))
  const pin = await pinWorkspace({ binding: binding(live, { include: ['*.json', 'notes/**'] }), root: copy })
  assert.deepEqual(pin.files.map(({ path }) => path), ['a.json', 'notes/b.md'], 'the link, .git and non-matching files are skipped')
  assert.equal(pin.files[0].sha256, sha256('{"a":1}\n'))
  assert.equal(pin.version, treeVersion(pin.files))
  assert.match(pin.version, /^sha256:[0-9a-f]{64}$/)
  assert.equal(await readFile(join(copy, 'base', 'notes', 'b.md'), 'utf8'), 'hello\n')
  assert.equal(await readFile(join(copy, 'work', 'a.json'), 'utf8'), '{"a":1}\n')
  await writeFile(join(live, 'a.json'), '{"a":2}\n')
  assert.equal(await readFile(join(copy, 'work', 'a.json'), 'utf8'), '{"a":1}\n', 'the copy keeps the bytes it read')
  const again = await pinWorkspace({ binding: binding(live, { include: ['*.json', 'notes/**'] }), root: copy, pin: 2 })
  assert.notEqual(again.version, pin.version, 'the version is content, not time')
})

test('a pin over the limits fails with a plain message, and content: false keeps names and sizes only', async (t) => {
  const live = await tempFolder(t)
  const copy = await tempFolder(t)
  await writeFiles(live, { 'big.bin': 'x'.repeat(2048), 'a.json': '{}' })
  await assert.rejects(pinWorkspace({ binding: binding(live, { include: ['*'] }), root: copy, limits: { bytes: 1024 } }), /over its/)
  await assert.rejects(pinWorkspace({ binding: binding(live, { include: ['*'] }), root: copy, limits: { files: 1 } }), /more than 1/)
  const names = await pinWorkspace({ binding: binding(live, { include: ['*'], content: false }), root: copy })
  assert.deepEqual(names.files, [{ path: 'a.json', bytes: 2 }, { path: 'big.bin', bytes: 2048 }])
})

test('a run pins its workspaces when it starts and reads the pinned bytes after the live file changes',
  { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
    const root = await tempFolder(t)
    const factoryDir = await writeWorkspaceFactory(t, { countTo: 'to: confirm', stagesExtra: '' })
    const notes = join(root, 'notes')
    const tally = join(root, 'tally')
    await writeFiles(notes, { 'a.md': 'note\n' })
    await writeFiles(tally, { 'state.json': '{\n  "counters": {\n    "runs": 4\n  }\n}\n' })
    const model = await scriptedModel(t)
    const rig = await startWorkspaceApp(t, { factoryDir, dataDir: join(root, 'data'), image, model, workspaces: {
      notes: { path: notes, include: ['*.md'], write: 'read' },
      tally: { path: tally, include: ['state.json'], write: 'gate', history: 'backup', backupDir: join(root, 'backups') } } })
    const summary = await rig.get('/factory')
    assert.deepEqual(summary.workspaces.map(({ id: name, write, bound }) => [name, write, bound]), [['notes', 'read', true], ['tally', 'gate', true]])
    assert.ok(!JSON.stringify(summary).includes(tally), 'the factory summary never shows a host path')
    const id = await rig.start()
    const waiting = await rig.waitFor(id, 'waiting')
    assert.deepEqual(waiting.workspacePins.map(({ id: name, pin }) => [name, pin]), [['notes', 1], ['tally', 1]])
    const pinned = rig.store.events(id).filter(({ type }) => type === 'workspace.pinned')
    assert.equal(pinned.length, 2)
    assert.deepEqual(Object.keys(pinned[1].data).sort(), ['bytes', 'files', 'id', 'pin', 'version'])
    assert.equal(waiting.data.find(({ name }) => name === 'count.result').value, undefined, 'a private record hides its values')
    const revealed = await rig.get('/threads/' + id + '?reveal=1')
    assert.equal(revealed.data.find(({ name }) => name === 'count.result').value.runs, 5, 'the behavior read the pinned copy')
    await writeFile(join(tally, 'state.json'), '{"counters":{"runs":40}}\n')
    const work = JSON.parse(await readFile(join(pinnedPath(join(root, 'data'), id, 'tally'), 'work', 'state.json'), 'utf8'))
    assert.equal(work.counters.runs, 5, 'the run copy has the run edit on the old bytes, not the live change')
  })

test('repin takes pin 2 before a stage, and is refused once the run has edits',
  { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
    const root = await tempFolder(t)
    const notes = join(root, 'notes')
    const tally = join(root, 'tally')
    await writeFiles(notes, { 'a.md': 'note\n' })
    await writeFiles(tally, { 'state.json': '{"counters":{"runs":1}}\n' })
    const model = await scriptedModel(t)
    const workspaces = { notes: { path: notes, include: ['*.md'], write: 'read' },
      tally: { path: tally, include: ['state.json'], write: 'gate', history: 'backup', backupDir: join(root, 'backups') } }
    const fresh = await writeWorkspaceFactory(t, { countExtra: '\n        repin: [tally]' })
    let rig = await startWorkspaceApp(t, { factoryDir: fresh, dataDir: join(root, 'data-1'), image, model, workspaces })
    let id = await rig.start()
    await mkdir(join(root, 'tick'), { recursive: true })
    const waiting = await rig.waitFor(id, 'waiting')
    assert.deepEqual(waiting.workspacePins.filter(({ id: name }) => name === 'tally').map(({ pin, stage }) => [pin, stage]), [[1, null], [2, 'count']])
    // A second edit stage that asks for a repin after count edited the copy.
    const late = await writeWorkspaceFactory(t, { countTo: 'to: again', stagesExtra: `    again:
      worker: helper
      prompt: Count again.
      x-blackarc:
        repin: [tally]
        behavior:
          use: tally@1
          mounts: { state: tally }
          with: { by: 1 }
      to: confirm` })
    rig = await startWorkspaceApp(t, { factoryDir: late, dataDir: join(root, 'data-2'), image, model, workspaces })
    id = await rig.start()
    const failed = await rig.waitFor(id, 'failed')
    assert.match(failed.events.at(-1).message, /repin/i)
  })

test('after a rejected write-back, a repin stage starts again from the live bytes', { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
  const root = await tempFolder(t)
  const tally = join(root, 'tally')
  await writeFiles(join(root, 'notes'), { 'a.md': 'note\n' })
  await writeFiles(tally, { 'state.json': '{"counters":{"runs":4}}\n' })
  const factoryDir = await writeWorkspaceFactory(t, { countExtra: '\n        repin: [tally]', confirm: behaviorConfirm })
  const rig = await startWorkspaceApp(t, { factoryDir, dataDir: join(root, 'data'), image, model: await scriptedModel(t), workspaces: {
    notes: { path: join(root, 'notes'), include: ['*.md'], write: 'read' },
    tally: { path: tally, include: ['state.json'], write: 'gate', history: 'backup', backupDir: join(root, 'b') } } })
  const id = await rig.start()
  const first = await rig.waitFor(id, 'waiting')
  await rig.reject(id, first, 'Count again.')
  let second
  for (let attempt = 0; attempt < 400; attempt++) {
    second = await rig.get('/threads/' + id)
    if (['waiting', 'failed'].includes(second.status) && second.gate?.instance !== first.gate.instance) break
    await new Promise((done) => setTimeout(done, 25))
  }
  assert.equal(second.status, 'waiting', second.events?.at(-1)?.message)
  assert.deepEqual(second.workspacePins.filter(({ id: name }) => name === 'tally').map(({ pin }) => pin), [1, 2, 3])
  const view = await rig.get('/threads/' + id + '/workspaces/tally/changeset')
  assert.deepEqual(view.files[0].keys, [{ path: '/counters/runs', before: 4, after: 5 }], 'the rework counts once, not on top of the rejected edit')
})

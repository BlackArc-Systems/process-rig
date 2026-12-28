import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { bind, declaration, liveFolder, run } from './helpers/writeback-kit.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { scriptedModel, startWorkspaceApp, tempFolder, writeFiles } from './helpers/workspace-app.mjs'
import { behaviorConfirm, writeWorkspaceFactory } from './helpers/workspace-factory.mjs'

const git = (cwd, ...args) => promisify(execFile)('git', ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', ...args], { cwd })
const json = '{\n  "counters": {\n    "runs": 1\n  }\n}\n'

test('a changeset lists per-key changes for state files and a text diff for plain files', async (t) => {
  const live = await liveFolder(t, { 'state.json': json, 'docs/a.md': 'old\n' })
  const kit = await run(t, bind(live), declaration({ overwrite: true }))
  await kit.state('state.json', [{ op: 'increment', path: '/counters/runs' }, { op: 'set', path: '/counters/new', value: 0 }])
  await kit.write('docs/a.md', 'new\n')
  await kit.write('docs/b.md', 'added\n')
  const changeset = await kit.freeze()
  assert.match(changeset.id, /^cs_sha256:[0-9a-f]{64}$/)
  assert.equal(changeset.baseVersion, kit.pin.version)
  const state = changeset.files.find(({ path }) => path === 'state.json')
  assert.deepEqual(state.ops, [{ op: 'increment', path: '/counters/runs' }, { op: 'set', path: '/counters/new', value: 0 }])
  assert.deepEqual(state.keys, [{ path: '/counters/runs', before: 1, after: 2 }, { path: '/counters/new', after: 0 }])
  assert.equal(changeset.files.find(({ path }) => path === 'docs/a.md').change, 'modify')
  assert.match(changeset.files.find(({ path }) => path === 'docs/a.md').diff, /-old\n\+new/)
  assert.equal(changeset.files.find(({ path }) => path === 'docs/b.md').change, 'add')
  assert.deepEqual(JSON.parse(await readFile(join(kit.root, 'changeset.json'), 'utf8')), changeset)
  assert.equal((await kit.freeze()).id, changeset.id, 'the same edits give the same changeset ID')
})

test('apply with backup: the backup holds the old bytes, one audit row has the run ID and base version, never a value', async (t) => {
  const live = await liveFolder(t, { 'state.json': json })
  const kit = await run(t, bind(live))
  await kit.state('state.json', [{ op: 'increment', path: '/counters/runs', by: 41 }])
  const changeset = await kit.freeze()
  const result = await kit.apply(changeset)
  assert.equal(result.status, 'applied')
  assert.equal(result.files, 1)
  assert.equal(result.keys, 1)
  assert.equal(JSON.parse(await readFile(join(live, 'state.json'), 'utf8')).counters.runs, 42)
  const [folder] = await readdir(live + '-backups')
  assert.match(folder, new RegExp('^\\d{8}T\\d{6}Z-' + kit.threadId + '$'))
  assert.equal(await readFile(join(live + '-backups', folder, 'state.json'), 'utf8'), json)
  assert.equal(kit.audits.length, 1)
  const [row] = kit.audits
  assert.equal(row.type, 'workspace.writeback')
  assert.equal(row.data.threadId, kit.threadId)
  assert.equal(row.data.baseVersion, kit.pin.version)
  assert.deepEqual(row.data.files[0].keys, ['/counters/runs'])
  assert.doesNotMatch(JSON.stringify(row), /\b42\b/, 'paths, keys and digests only')
  const again = await kit.apply(changeset)
  assert.deepEqual(again, result, 'a retry returns the saved result')
  assert.equal((await readdir(live + '-backups')).length, 1, 'no second backup')
  assert.equal(kit.audits.length, 1, 'no second audit row')
})

test('an empty changeset is nothing, and auto mode refuses to replace an existing plain file', async (t) => {
  const live = await liveFolder(t, { 'state.json': json, 'docs/a.md': 'keep\n' })
  const empty = await run(t, bind(live))
  const nothing = await empty.apply(await empty.freeze())
  assert.equal(nothing.status, 'nothing')
  assert.deepEqual(await readdir(live + '-backups').catch(() => []), [])
  const replace = await run(t, bind(live))
  await replace.write('docs/a.md', 'replaced\n')
  const refused = await replace.apply(await replace.freeze())
  assert.equal(refused.status, 'refused')
  assert.match(refused.reason, /replace/)
  assert.equal(await readFile(join(live, 'docs/a.md'), 'utf8'), 'keep\n')
})

test('gate mode needs the approval for this changeset ID', async (t) => {
  const live = await liveFolder(t, { 'state.json': json })
  const decl = declaration({ write: 'gate' })
  const kit = await run(t, bind(live, { write: 'gate' }), decl)
  await kit.state('state.json', [{ op: 'increment', path: '/counters/runs' }])
  const changeset = await kit.freeze()
  assert.equal((await kit.apply(changeset, { approval: { changeset: 'cs_sha256:other' } })).status, 'refused')
  assert.equal((await kit.apply(changeset, { approval: { changeset: changeset.id } })).status, 'applied')
})

test('an approved gate creates a new nested folder in the live workspace', async (t) => {
  const live = await liveFolder(t, { 'state.json': json, 'docs/a.md': 'keep\n' })
  const decl = declaration({ write: 'gate' })
  const kit = await run(t, bind(live, { write: 'gate' }), decl)
  await kit.write('docs/new/deep/c.md', 'nested\n')
  const changeset = await kit.freeze()
  const result = await kit.apply(changeset, { approval: { changeset: changeset.id } })
  assert.equal(result.status, 'applied')
  assert.equal(await readFile(join(live, 'docs/new/deep/c.md'), 'utf8'), 'nested\n')
})

test('a new parent folder through a symbolic link that leaves the root is refused and nothing is written outside', async (t) => {
  const live = await liveFolder(t, { 'state.json': json, 'docs/a.md': 'keep\n' })
  const outside = await tempFolder(t, 'processrig-outside-')
  const kit = await run(t, bind(live))
  await kit.write('docs/link/new/c.md', 'escaped\n')
  const changeset = await kit.freeze()
  await symlink(outside, join(live, 'docs/link'))
  await assert.rejects(kit.apply(changeset), /symbolic links/)
  assert.deepEqual(await readdir(outside), [])
})

test('a changeset path with .. is refused and nothing is written outside the root', async (t) => {
  const live = await liveFolder(t, { 'state.json': json, 'docs/a.md': 'keep\n' })
  const kit = await run(t, bind(live))
  await kit.write('docs/new/c.md', 'escaped\n')
  const changeset = await kit.freeze()
  changeset.files[0].path = 'docs/new/../../../escape/c.md'
  const result = await kit.apply(changeset)
  assert.equal(result.status, 'refused')
  assert.match(result.reason, /not a safe relative path/)
  await assert.rejects(readFile(join(live, '..', 'escape/c.md')), { code: 'ENOENT' })
  await assert.rejects(readdir(join(live, 'docs/new')), { code: 'ENOENT' })
})

test('a fault after the rename and before done: the retry marks it done and the counter rose once', async (t) => {
  const live = await liveFolder(t, { 'state.json': json })
  const kit = await run(t, bind(live))
  await kit.state('state.json', [{ op: 'increment', path: '/counters/runs' }])
  const changeset = await kit.freeze()
  await assert.rejects(kit.apply(changeset, { onAfterWrite: () => { throw new Error('power cut') } }), /power cut/)
  assert.equal(kit.journal.read().status, 'intent')
  const result = await kit.apply(changeset)
  assert.equal(result.status, 'applied')
  assert.equal(JSON.parse(await readFile(join(live, 'state.json'), 'utf8')).counters.runs, 2)
  assert.equal((await readdir(live + '-backups')).length, 1, 'one backup')
  assert.equal(kit.audits.length, 1, 'one audit row')
  await writeFile(join(live, 'state.json'), '{"counters":{"runs":9}}\n')
  const crash = await run(t, bind(live))
  await crash.state('state.json', [{ op: 'increment', path: '/counters/runs' }])
  const second = await crash.freeze()
  await assert.rejects(crash.apply(second, { onAfterWrite: () => { throw new Error('power cut') } }))
  await writeFile(join(live, 'state.json'), '{"counters":{"runs":77}}\n')
  assert.equal((await crash.apply(second)).status, 'conflict', 'a file changed in the crash window stops for a person')
})

test('history: git commits only the written paths, before and after, and leaves other dirty files alone', async (t) => {
  const live = await liveFolder(t, { 'state.json': json, 'docs/a.md': 'a\n', 'other.txt': 'x\n' })
  await git(live, 'init', '-q')
  await git(live, 'add', '-A')
  await git(live, 'commit', '-qm', 'base')
  await writeFile(join(live, 'state.json'), '{"counters":{"runs":5}}\n')
  const binding = bind(live, { history: 'git', backupDir: undefined })
  const kit = await run(t, binding, declaration({ overwrite: true }))
  await writeFile(join(live, 'other.txt'), 'dirty and not ours\n')
  await kit.state('state.json', [{ op: 'increment', path: '/counters/runs' }])
  const result = await kit.apply(await kit.freeze())
  assert.equal(result.status, 'applied')
  const log = (await git(live, 'log', '--format=%s', '--name-only')).stdout
  assert.match(log, /^processrig: sample thr_\w+ save cs_sha256:[0-9a-f]{12}/m)
  assert.match(log, /processrig: before sample thr_\w+/)
  const subjects = (await git(live, 'log', '--format=%s')).stdout.trim().split('\n')
  assert.equal(subjects.length, 3, 'two commits after the base')
  assert.match((await git(live, 'status', '--porcelain')).stdout, /^ M other.txt$/m)
  assert.equal(JSON.parse(await readFile(join(live, 'state.json'), 'utf8')).counters.runs, 6)
})

// Runs through a real server: a scripted model, the behaviors image, bound temp folders.
const image = await behaviorTestImage()
const docker = { skip: image ? false : 'Docker or a python3 runner image is not available' }

async function gatedRig(t, { confirm = behaviorConfirm, initial = '{\n  "counters": {\n    "runs": 4\n  }\n}\n' } = {}) {
  const root = await tempFolder(t)
  const notes = join(root, 'notes')
  const tally = join(root, 'tally')
  await writeFiles(notes, { 'a.md': 'note\n' })
  await writeFiles(tally, { 'state.json': initial })
  const factoryDir = await writeWorkspaceFactory(t, { confirm })
  const rig = await startWorkspaceApp(t, { factoryDir, dataDir: join(root, 'data'), image, model: await scriptedModel(t), workspaces: {
    notes: { path: notes, include: ['*.md'], write: 'read' },
    tally: { path: tally, include: ['state.json'], write: 'gate', history: 'backup', backupDir: join(root, 'backups') } } })
  return { ...rig, root, tally, backups: join(root, 'backups') }
}

test('gate on a behavior stage: approved, the file is updated with a backup and one audit row; the route reads run.writeback', docker, async (t) => {
  const rig = await gatedRig(t)
  const id = await rig.start()
  const waiting = await rig.waitFor(id, 'waiting')
  assert.equal(waiting.stageId, 'confirm')
  assert.deepEqual(waiting.pendingWriteback.tally.changeset.files[0].keys, ['/counters/runs'])
  const shown = await rig.get('/threads/' + id + '/workspaces/tally/changeset')
  assert.deepEqual(shown.files[0].keys, [{ path: '/counters/runs', before: 4, after: 5 }], 'the gate view reads values from the run folder')
  assert.equal(JSON.parse(await readFile(join(rig.tally, 'state.json'), 'utf8')).counters.runs, 4, 'nothing is written before the gate')
  await rig.approve(id, waiting)
  const done = await rig.waitFor(id, 'completed')
  assert.equal(JSON.parse(await readFile(join(rig.tally, 'state.json'), 'utf8')).counters.runs, 5)
  assert.deepEqual(done.outputs.map(({ stageId }) => stageId), ['intake', 'count', 'confirm', 'done'])
  assert.equal(done.writebackResults.tally.status, 'applied')
  const [folder] = await readdir(rig.backups)
  assert.equal(JSON.parse(await readFile(join(rig.backups, folder, 'state.json'), 'utf8')).counters.runs, 4)
  const rows = rig.store.audit('default').filter(({ type }) => type === 'workspace.writeback')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].data.threadId, id)
  assert.equal(rows[0].data.baseVersion, waiting.workspacePins.find(({ id: name }) => name === 'tally').version)
  assert.equal(rows[0].data.gateId, 'apply')
})

test('rejected: nothing is written; the rework makes a new changeset that needs a new approval', docker, async (t) => {
  const rig = await gatedRig(t)
  const id = await rig.start()
  const first = await rig.waitFor(id, 'waiting')
  await rig.reject(id, first, 'Count once more.')
  let second
  for (let attempt = 0; attempt < 400; attempt++) {
    second = await rig.get('/threads/' + id)
    if (second.status === 'waiting' && second.gate.instance !== first.gate.instance) break
    await new Promise((done) => setTimeout(done, 25))
  }
  assert.equal(JSON.parse(await readFile(join(rig.tally, 'state.json'), 'utf8')).counters.runs, 4, 'a rejection writes nothing')
  assert.notEqual(second.pendingWriteback.tally.changeset.id, first.pendingWriteback.tally.changeset.id)
  await rig.approve(id, second)
  await rig.waitFor(id, 'completed')
  assert.equal(JSON.parse(await readFile(join(rig.tally, 'state.json'), 'utf8')).counters.runs, 6, 'the approved changeset holds both counts')
  assert.equal(rig.store.audit('default').filter(({ type }) => type === 'workspace.writeback').length, 1)
})

test('a canceled run at the gate writes nothing', docker, async (t) => {
  const rig = await gatedRig(t)
  const id = await rig.start()
  await rig.waitFor(id, 'waiting')
  await rig.post('/threads/' + id + '/cancel')
  await rig.waitFor(id, 'canceled')
  assert.equal(JSON.parse(await readFile(join(rig.tally, 'state.json'), 'utf8')).counters.runs, 4)
  assert.equal(rig.store.audit('default').filter(({ type }) => type === 'workspace.writeback').length, 0)
})

async function autoRig(t, { at = 'end', record = '', failRecord = false, countExtra = '' } = {}) {
  const root = await tempFolder(t)
  const runlog = join(root, 'runlog')
  await writeFiles(runlog, { 'state.json': '{"counters":{"runs":0}}\n' })
  await writeFiles(join(root, 'notes'), { 'a.md': 'x\n' })
  const declare = `    - id: notes
      purpose: Notes.
      write: read
      readers: all
    - id: tally
      purpose: The run log.
      write: auto
      readers: code
      editors: code
      writeBack: { at: ${at} }
      state:
        - file: state.json
          schema: { type: object, required: [counters], properties: { counters: { type: object, additionalProperties: { type: integer, minimum: 0 } } } }`
  const confirm = `    confirm:
      worker: lead
      prompt: Finish.${failRecord ? '\n      x-blackarc: { behavior: { use: tally@1, mounts: { state: tally }, with: { by: -100 } } }' : ''}
      to: end${record}`
  const factoryDir = await writeWorkspaceFactory(t, { declare, confirm, countExtra })
  const rig = await startWorkspaceApp(t, { factoryDir, dataDir: join(root, 'data'), image, model: await scriptedModel(t), workspaces: {
    notes: { path: join(root, 'notes'), include: ['*.md'], write: 'read' },
    tally: { path: runlog, include: ['state.json'], write: 'auto', history: 'backup', backupDir: join(root, 'b') } } })
  return { ...rig, runlog }
}

test('auto at end: applied with no gate when the run completes', docker, async (t) => {
  const rig = await autoRig(t)
  const id = await rig.start()
  const done = await rig.waitFor(id, 'completed')
  assert.equal(done.writebackResults.tally.status, 'applied')
  assert.equal(JSON.parse(await readFile(join(rig.runlog, 'state.json'), 'utf8')).counters.runs, 1)
  const skipped = await autoRig(t, { at: 'count', countExtra: '\n        writeBack: [{ id: tally, if: { data: count.result, path: /runs, equals: 99 } }]' })
  const other = await skipped.waitFor(await skipped.start(), 'completed')
  assert.equal(other.writebackResults.tally.status, 'skipped')
  assert.equal(JSON.parse(await readFile(join(skipped.runlog, 'state.json'), 'utf8')).counters.runs, 0)
})

test('auto at end: not applied when the run fails', docker, async (t) => {
  const rig = await autoRig(t, { failRecord: true })
  const id = await rig.start()
  await rig.waitFor(id, 'failed')
  assert.equal(JSON.parse(await readFile(join(rig.runlog, 'state.json'), 'utf8')).counters.runs, 0)
})

test('auto at a stage: applied right after it; a false data test skips it', docker, async (t) => {
  const rig = await autoRig(t, { at: 'count' })
  const id = await rig.start()
  const done = await rig.waitFor(id, 'completed')
  assert.equal(done.writebackResults.tally.status, 'applied')
  assert.equal(JSON.parse(await readFile(join(rig.runlog, 'state.json'), 'utf8')).counters.runs, 1)
  const skipped = await autoRig(t, { at: 'count', countExtra: '\n        writeBack: [{ id: tally, if: { data: count.result, path: /runs, equals: 99 } }]' })
  const other = await skipped.waitFor(await skipped.start(), 'completed')
  assert.equal(other.writebackResults.tally.status, 'skipped')
  assert.equal(JSON.parse(await readFile(join(skipped.runlog, 'state.json'), 'utf8')).counters.runs, 0)
})

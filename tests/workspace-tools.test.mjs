import assert from 'node:assert/strict'
import { readFile, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { readWorkspaces } from '../packages/workspaces/src/index.mjs'
import { listCopy, readPart, readStateFile, searchCopy, writeCopy, patchCopy, updateStateFile } from '../packages/workspaces/src/copy.mjs'
import { pinWorkspace } from '../packages/workspaces/src/index.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { scriptedModel, startWorkspaceApp, tempFolder, writeFiles } from './helpers/workspace-app.mjs'
import { writeWorkspaceFactory } from './helpers/workspace-factory.mjs'

const image = await behaviorTestImage()

async function pinned(t, files, include = ['**']) {
  const live = await tempFolder(t)
  const root = await tempFolder(t)
  await writeFiles(live, files)
  const binding = readWorkspaces({ BSF_WORKSPACES: JSON.stringify({ ws: { path: live, include, write: 'auto', history: 'git' } }) }, {}, '/nowhere').get('ws')
  await pinWorkspace({ binding, root })
  const declaration = { id: 'ws', state: [{ file: 'state.yaml', format: 'yaml', schema: { type: 'object', required: ['n'], properties: { n: { type: 'integer' } } } }] }
  return { live, root, binding, declaration, work: join(root, 'work') }
}

test('read tools page, list and search the run copy', async (t) => {
  const big = Array.from({ length: 9000 }, (_, index) => 'line ' + index + ' ' + 'x'.repeat(30)).join('\n') + '\n'
  const { work } = await pinned(t, { 'big.txt': big, 'docs/a.md': 'Alpha\nbeta ALPHA\n', 'docs/b.md': 'alpha\n' })
  const parts = []
  let offset = 1
  do {
    const part = await readPart(work, 'big.txt', offset, 4000)
    assert.ok(Buffer.byteLength(part.text) <= 128 * 1024)
    parts.push(part)
    offset = part.nextOffset
  } while (offset)
  assert.equal(new Set(parts.map(({ sha256 }) => sha256)).size, 1, 'each part reports the same file digest')
  assert.equal(parts.map(({ text }) => text).join(''), big)
  assert.equal(parts[0].totalLines, 9000)
  assert.deepEqual((await listCopy(work)).entries.map(({ name, type }) => [name, type]), [['big.txt', 'file'], ['docs', 'directory']])
  const found = await searchCopy(work, 'alpha', { ignoreCase: true, path: 'docs' })
  assert.deepEqual(found.matches.map(({ path, line }) => [path, line]), [['docs/a.md', 1], ['docs/a.md', 2], ['docs/b.md', 1]])
  const limited = await searchCopy(work, 'alpha', { ignoreCase: true, maxResults: 2 })
  assert.equal(limited.matches.length, 2)
  assert.equal(limited.truncated, true)
  await assert.rejects(searchCopy(work, 'a'), /2 to 200/)
})

test('one update of a state file can hold hundreds of changes, as when a behavior writes a whole new state', async (t) => {
  const { work, binding, declaration, root } = await pinned(t, { 'state.yaml': 'n: 1\n' }, ['state.yaml'])
  const ops = Array.from({ length: 400 }, (_, index) => ({ op: 'set', path: '/key' + index, value: index }))
  const update = await updateStateFile({ root, work, binding, declaration, file: 'state.yaml', ops, stage: 'edit' })
  assert.equal(update.changed.length, 400)
  assert.equal((await readStateFile({ work, declaration, file: 'state.yaml', path: '/key399' })).value, 399)
  await assert.rejects(updateStateFile({ root, work, binding, declaration, file: 'state.yaml', ops: [], stage: 'edit' }), /at least one/)
})

test('edit tools change only the run copy, inside include, and never a state file', async (t) => {
  const { live, work, binding, declaration, root } = await pinned(t, { 'notes/a.md': 'one two two\n', 'state.yaml': 'n: 1 # count\n' }, ['notes/**', 'state.yaml'])
  await writeCopy({ work, binding, declaration, path: 'notes/new.md', content: 'hi\n' })
  await patchCopy({ work, binding, declaration, path: 'notes/a.md', old: 'one', new: 'ONE' })
  await assert.rejects(patchCopy({ work, binding, declaration, path: 'notes/a.md', old: 'two', new: '2' }), /more than once/)
  await assert.rejects(patchCopy({ work, binding, declaration, path: 'notes/a.md', old: 'zzz', new: '2' }), /not found/)
  await patchCopy({ work, binding, declaration, path: 'notes/a.md', old: 'two', new: '2', replaceAll: true })
  assert.equal(await readFile(join(work, 'notes/a.md'), 'utf8'), 'ONE 2 2\n')
  await assert.rejects(writeCopy({ work, binding, declaration, path: 'state.yaml', content: 'n: 2\n' }), /state_update/)
  await assert.rejects(writeCopy({ work, binding, declaration, path: 'other.md', content: 'x' }), /include/)
  await assert.rejects(writeCopy({ work, binding, declaration, path: '../escape.md', content: 'x' }), /protected|relative/)
  await symlink('/etc/hostname', join(work, 'notes', 'link.md'))
  await assert.rejects(readPart(work, 'notes/link.md'), /symbolic/)
  await assert.rejects(writeCopy({ work, binding, declaration, path: 'notes/link.md', content: 'x' }), /symbolic/)
  const update = await updateStateFile({ root, work, binding, declaration, file: 'state.yaml', ops: [{ op: 'increment', path: '/n' }], stage: 'edit' })
  assert.deepEqual(update.changed, ['/n'])
  assert.equal(await readFile(join(work, 'state.yaml'), 'utf8'), 'n: 2 # count\n')
  await assert.rejects(updateStateFile({ root, work, binding, declaration, file: 'state.yaml', ops: [{ op: 'set', path: '/n', value: 'x' }], stage: 'edit' }), /\/n must be integer/)
  assert.equal(await readFile(join(work, 'state.yaml'), 'utf8'), 'n: 2 # count\n', 'a schema failure changes nothing')
  assert.deepEqual((await readStateFile({ work, declaration, file: 'state.yaml', path: '/n' })).value, 2)
  const log = (await readFile(join(root, 'ops.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual(log.map(({ stage, file, ops }) => [stage, file, ops.length]), [['edit', 'state.yaml', 1]])
  assert.equal(await readFile(join(live, 'notes/a.md'), 'utf8'), 'one two two\n', 'the live folder is untouched')
  assert.equal(await readFile(join(live, 'state.yaml'), 'utf8'), 'n: 1 # count\n')
})

test('a worker stage gets read tools only for the workspaces it lists',
  { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
    const root = await tempFolder(t)
    const notes = join(root, 'notes')
    const tally = join(root, 'tally')
    await writeFiles(notes, { 'a.md': 'remember the milk\n' })
    await writeFiles(tally, { 'state.json': '{"counters":{"runs":1}}\n' })
    let read
    const model = await scriptedModel(t, (messages, body) => {
      const names = body.tools?.map(({ function: { name } }) => name) ?? []
      const prompt = messages.map(({ content }) => content ?? '').join('\n')
      if (prompt.includes('Read the request and the notes.') && !messages.some(({ role }) => role === 'tool')) {
        return { tool_calls: [{ id: 'r1', function: { name: 'workspace_read', arguments: JSON.stringify({ workspace: 'notes', path: 'a.md' }) } }] }
      }
      if (messages.at(-1).role === 'tool' && !read) read = JSON.parse(messages.at(-1).content)
      return { content: 'Done. Tools: ' + names.join(',') }
    })
    const factoryDir = await writeWorkspaceFactory(t)
    const rig = await startWorkspaceApp(t, { factoryDir, dataDir: join(root, 'data'), image, model, workspaces: {
      notes: { path: notes, include: ['*.md'], write: 'read' },
      tally: { path: tally, include: ['state.json'], write: 'gate', history: 'backup', backupDir: join(root, 'b') } } })
    const id = await rig.start()
    const waiting = await rig.waitFor(id, 'waiting')
    const tools = (index) => model.requests[index].tools.map(({ function: { name } }) => name)
    const intake = model.requests.findIndex(({ messages }) => messages.some(({ content }) => content?.includes('Read the request and the notes.')))
    const confirm = model.requests.findIndex(({ messages }) => messages.some(({ content }) => content?.includes('Show the changes.')))
    console.log('intake tools:', tools(intake).join(', '), '| confirm tools:', tools(confirm).join(', '))
    assert.deepEqual(tools(intake).filter((name) => /^(workspace_|state_)/.test(name)), ['workspace_list', 'workspace_read', 'workspace_search'],
      'state_get comes only with a workspace that declares state files')
    assert.deepEqual(tools(confirm).filter((name) => /^(workspace_|state_)/.test(name)), [])
    assert.equal(read.text, 'remember the milk\n')
    const trace = rig.store.events(id).find(({ type, data }) => type === 'tool.finished' && data.name === 'workspace_read')
    assert.equal(trace.data.workspace, 'notes')
    assert.equal(trace.data.path, 'a.md')
    assert.match(trace.data.sha256, /^[0-9a-f]{64}$/)
    assert.ok(!JSON.stringify(rig.store.events(id)).includes('remember the milk'), 'no file text in events')
    assert.equal(waiting.status, 'waiting')
  })

test('two parallel branches cannot both edit one workspace copy', async (t) => {
  const { createWorkspaceRuntime } = await import('../apps/server/src/services/workspace-runtime.mjs')
  const dataDir = await tempFolder(t)
  const live = await tempFolder(t)
  await writeFiles(live, { 'notes/a.md': 'x\n' })
  const workspaces = readWorkspaces({ BSF_WORKSPACES: JSON.stringify({ ws: { path: live, include: ['notes/**'], write: 'gate', history: 'git' } }) }, {}, dataDir)
  const runtime = createWorkspaceRuntime({ config: { dataDir, workspaces }, runData: null })
  const declaration = { id: 'ws', write: 'gate', readers: 'all', editors: 'all', state: [] }
  const branch = (id) => ({ id, name: id, parentId: 'fan', workspaces: [{ id: 'ws', edit: true }] })
  const thread = { id: 'thread-1', blueprintId: 'main', definition: { workspaces: [declaration],
    blueprints: [{ id: 'main', stages: [{ id: 'fan', kind: 'scope', parallel: true }, branch('left'), branch('right')] }] } }
  const pinned = await runtime.pinAll(thread, () => {})
  const write = (stage) => runtime.tools(pinned, branch(stage)).find(({ definition }) => definition.function.name === 'workspace_write')
  await write('left').execute({ workspace: 'ws', path: 'notes/left.md', content: 'l\n' })
  await write('left').execute({ workspace: 'ws', path: 'notes/left2.md', content: 'l\n' })
  await assert.rejects(write('right').execute({ workspace: 'ws', path: 'notes/right.md', content: 'r\n' }), /one branch.*left/)
  await assert.rejects(runtime.applyBehaviorChanges(pinned, { ...branch('right'), behavior: { mounts: { m: 'ws' } } },
    { files: [{ mount: 'm', path: 'notes/r.md', text: 'r' }] }), /one branch.*left/)
})

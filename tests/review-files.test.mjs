// x-blackarc.reviewFiles: a gate stage names the real files that its review holds.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { appendArtifactRevision, collectReviewFiles, createArtifactReview, readArtifactReview } from '../apps/server/src/services/artifact-review.mjs'
import { approvalDirection } from '../apps/server/src/services/run-directions.mjs'
import { notesByOutput } from '../apps/web/src/stage-notes.js'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { call, setup, writeFactory } from './helpers/scripted-factory.mjs'

const spec = '.claude/specs/card-1/SPEC.md'
const plan = '.claude/specs/card-1/PLAN.md'
const patterns = ['.claude/specs/*/SPEC.md', '.claude/specs/*/PLAN.md']

const yaml = ({ setting = 'reviewFiles: [' + patterns.map((item) => JSON.stringify(item)).join(', ') + ']', gates = 'gates: { ok: { prompt: Approve the spec?, outputs: Approval } }', governance = '' } = {}) => `schemaVersion: '0.2.0'
name: Real files
repositories: []
workerDefaults: { model: auto }
x-blackarc: { standaloneWorkers: []${governance} }
blueprint:
  worker: lead
  start: { to: draft }
  stages:
    draft:
      worker: maker
      prompt: Draft the spec.
      x-blackarc: { ${setting} }
      ${gates}
      to: build
    build:
      worker: maker
      prompt: Build from the spec.
      to: end
`

test('the loader accepts reviewFiles on a gate stage and refuses unsafe or misplaced lists', async (t) => {
  const load = async (options) => loadFactory((await writeFactory(t, yaml(options))).factory)
  const { blueprints } = await load()
  assert.deepEqual(blueprints[0].stages.find(({ id }) => id === 'draft').reviewFiles, patterns)
  assert.equal(blueprints[0].stages.find(({ id }) => id === 'build').reviewFiles, undefined)
  for (const value of ['[]', 'SPEC.md', '[7]', '[/etc/passwd]', '[../SPEC.md]', '[docs/../SPEC.md]', '[./SPEC.md]', '[docs//SPEC.md]', '[docs/]', '[.git/config]',
    '[docs/.GIT/config]', "['docs\\SPEC.md']", "['docs/**/SPEC.md']", '[docs/a.md, docs/a.md]', '["docs/a\\u0007.md"]',
    JSON.stringify(Array.from({ length: 21 }, (_, index) => 'docs/' + index + '.md'))]) {
    await assert.rejects(load({ setting: 'reviewFiles: ' + value }), /draft: x-blackarc\.reviewFiles/, value)
  }
  await assert.rejects(load({ gates: '' }), /draft: x-blackarc\.reviewFiles.*gate/)
})

test('a declared review holds only the matching files that the run changed, in the declared order', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'review-files-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: repo })
  const file = async (path, text) => { await mkdir(dirname(join(repo, path)), { recursive: true }); await writeFile(join(repo, path), text) }
  git('init')
  await file('.gitignore', '/.claude/specs/card-3/\n')
  await file('.claude/specs/old/SPEC.md', 'Before the run\n')
  await file('.claude/specs/kept/PLAN.md', 'Before\n')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'base')
  await file('.claude/specs/kept/PLAN.md', 'Changed\n')
  await file(plan, 'Plan\n')
  await file(spec, 'Spec\n')
  await file('.claude/specs/card-3/SPEC.md', 'Git ignores this folder\n')
  await file('.claude/specs/card-1/deep/SPEC.md', 'Too deep\n')
  await file('.claude/specs/card-1/NOTES.md', 'Not declared\n')
  await file('deliverables/copy.md', 'Not declared\n')
  await mkdir(join(repo, '.claude/specs/link'))
  await symlink(join(repo, spec), join(repo, '.claude/specs/link/SPEC.md'))
  assert.deepEqual((await collectReviewFiles({ repo, reviewFiles: patterns })).files, [
    { path: spec, text: 'Spec\n' }, { path: '.claude/specs/card-3/SPEC.md', text: 'Git ignores this folder\n' },
    { path: plan, text: 'Plan\n' }, { path: '.claude/specs/kept/PLAN.md', text: 'Changed\n' },
  ])
  // With no setting: deliverables/ first, then every other Markdown file that the run changed.
  await file('deliverables/table.csv', 'a,b\n')
  await file('src/new.js', 'code\n')
  await file('README.markdown', 'Read me\n')
  // Installed packages and tool caches are not the run's documents.
  for (const folder of ['node_modules/a', 'app/node_modules/b', '.venv/lib', 'lib/site-packages/c', '.pytest_cache']) await file(folder + '/README.md', 'Package\n')
  const paths = async (options) => (await collectReviewFiles({ repo, ...options })).files.map(({ path }) => path)
  assert.deepEqual(await paths(), ['deliverables/copy.md', 'deliverables/table.csv', '.claude/specs/card-1/NOTES.md', plan, spec,
    '.claude/specs/card-1/deep/SPEC.md', '.claude/specs/card-3/SPEC.md', '.claude/specs/kept/PLAN.md', 'README.markdown'])
  assert.deepEqual(await paths({ hidden: ['.claude/specs', 'README.markdown'] }), ['deliverables/copy.md', 'deliverables/table.csv'])
})

test('files over the limits are named, and a file that looks like an OpenSpec document does not stop the gate', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'review-limits-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  execFileSync('git', ['init'], { cwd: repo })
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'base'], { cwd: repo })
  await mkdir(join(repo, 'openspec/changes/x'), { recursive: true })
  await writeFile(join(repo, 'openspec/changes/x/tasks.md'), 'No checklist\n')
  await mkdir(join(repo, 'zone'))
  for (let index = 10; index < 54; index++) await writeFile(join(repo, 'zone', index + '.md'), 'Note\n')
  await writeFile(join(repo, 'big.md'), 'x'.repeat(2 * 1024 * 1024 + 1))
  const { files, omitted } = await collectReviewFiles({ repo })
  assert.equal(files.length, 40)
  assert.deepEqual(omitted, { count: 6, paths: ['big.md', 'zone/49.md', 'zone/50.md', 'zone/51.md', 'zone/52.md'] })
  const review = createArtifactReview({ gateId: 'ok', stageId: 'draft', gateIndex: 0, files, omitted })
  const edited = appendArtifactRevision(review, { source: 'operator', revision: 1, files: [{ path: 'zone/10.md', text: 'Edited' }] })
  assert.deepEqual(readArtifactReview(edited).omitted, omitted)
})

test('an edit is refused outside the review, also when the path matches the pattern', () => {
  const review = createArtifactReview({ gateId: 'ok', stageId: 'draft', gateIndex: 0, reviewFiles: patterns, files: [{ path: spec, text: 'Spec' }] })
  const edit = (path, text = 'x') => appendArtifactRevision(review, { source: 'operator', revision: 1, files: [{ path, text }] })
  assert.equal(edit(spec, 'Better').versions.at(-1).files[0].text, 'Better')
  for (const path of [plan, 'deliverables/a.md', 'src/index.js', '../' + spec, '.git/config']) assert.throws(() => edit(path), { status: 422 }, path)
  assert.throws(() => edit(spec, 'bad\0text'), { status: 422 })
  assert.throws(() => createArtifactReview({ gateId: 'ok', stageId: 'draft', gateIndex: 0, files: [{ path: 'src/index.js', text: 'x' }] }), { status: 422 })
})

const text = '# Spec\n\nREQ-001 uses `<T>` and snake_case.\n'

async function atGate(t, options) {
  const read = []
  const app = await setup(t, { yaml: yaml(options), roles: { maker: ({ system, context, results }) => {
    if (system.includes('Build from the spec.')) {
      if (!results.length) return call('read_file', { path: spec })
      read.push(results[0])
      return { content: 'Built.' }
    }
    if (context.reviewFeedback) {
      if (!results.length) return call('write_file', { path: 'src/escape.js', content: 'x' })
      if (results.length === 1) return call('write_file', { path: spec, content: text + '\nRevised by the worker.\n' })
      read.push(results[0], context.editableArtifactPaths)
      return { content: 'Revised.' }
    }
    return results.length ? { content: 'Drafted.' } : call('write_file', { path: spec, content: text })
  } } })
  const id = await app.start()
  const thread = await app.settle(id)
  assert.equal(thread.status, 'waiting', thread.events.at(-1).message)
  const review = await (await app.request('/threads/' + id + '/review')).json()
  return { ...app, id, thread, review, read, repo: join(app.dir, 'data', 'workspaces', id, 'repo') }
}

test('an approved edit reaches the real file before the next stage reads it', async (t) => {
  const { id, thread, review, read, put, repo, request, settle } = await atGate(t, {
    gates: 'gates: { ok: { prompt: Approve the spec?, outputs: Approval }, sure: { prompt: Really?, outputs: Approval } }' })
  assert.deepEqual(review.files, [{ path: spec, text }])
  assert.equal(thread.review.canEdit, true)
  const edited = text.replace('REQ-001', 'REQ-002')
  assert.equal((await put('/threads/' + id + '/review', { id: review.id, revision: 1, path: 'src/index.js', text: 'x' })).status, 422)
  assert.equal((await put('/threads/' + id + '/review', { id: review.id, revision: 1, path: spec, text: edited })).status, 200)
  assert.equal(await readFile(join(repo, spec), 'utf8'), text)
  const decide = async (gate) => request('/threads/' + id + '/gate', { gateId: gate.id, instance: gate.instance, decision: 'approve' })
  await decide((await settle(id)).gate)
  const second = await settle(id)
  assert.equal(second.gate.id, 'sure')
  assert.equal((await (await request('/threads/' + id + '/review')).json()).files[0].text, edited)
  await decide(second.gate)
  assert.equal((await settle(id)).status, 'completed')
  assert.deepEqual(read, [edited])
})

test('a worker revision changes the declared files and nothing else', async (t) => {
  const { id, review, read, request, settle } = await atGate(t)
  assert.equal((await request('/threads/' + id + '/review', { id: review.id, revision: 1, note: 'Say who approves.' })).status, 202)
  const revised = await settle(id)
  assert.equal(revised.review.revision, 2)
  assert.match(read[0], /Only files in the current review draft/)
  assert.deepEqual(read[1], [spec])
  await request('/threads/' + id + '/gate', { gateId: revised.gate.id, instance: revised.gate.instance, decision: 'approve' })
  assert.equal((await settle(id)).status, 'completed')
  assert.match(read[2], /Revised by the worker/)
})

test('governance still protects a declared file from an edit', async (t) => {
  const { id, review, put } = await atGate(t, { governance: ', governance: { protectedPaths: [.claude/specs/card-1/PLAN.md, .claude/specs/card-1/SPEC.md] }',
    setting: 'reviewFiles: [deliverables/*.md]' })
  assert.equal((await put('/threads/' + id + '/review', { id: review.id, revision: 1, path: spec, text: 'x' })).status, 403)
})

// A plain factory: one gate, and no x-blackarc settings at all.
const plain = ({ gates = 'gates: { ok: { prompt: Go on?, outputs: Approval } }', to = 'build', more = '' } = {}) => `schemaVersion: '0.2.0'
name: Plain
repositories: []
workerDefaults: { model: auto }
${more}blueprint:
  worker: lead
  start: { to: draft }
  stages:
    draft:
      worker: maker
      prompt: Draft the notes.
      ${gates}
      to: ${to}
    build: { worker: maker, prompt: Build from the notes., to: end }
`
const texts = (context) => (context.operatorDirections?.messages ?? []).map(({ text }) => text)

async function plainRun(t, { env, hold, ...options } = {}) {
  const builds = []
  const app = await setup(t, { yaml: plain(options), env, roles: { maker: async ({ system, context, results }) => {
    if (!system.includes('Build from the notes.')) {
      if (context.title === 'Busy') await hold
      return results.length ? { content: 'Drafted.' } : call('write_file', { path: 'docs/notes.md', content: 'First draft.\n' })
    }
    if (!results.length) { builds.push(context); return call('read_file', { path: 'docs/notes.md' }) }
    builds.push(results[0])
    return { content: 'Built.' }
  } } })
  const id = await app.start()
  const { gate, noteReaders } = await app.settle(id)
  const decide = async (note, item = gate) => (await app.request('/threads/' + id + '/gate', { gateId: item.id, instance: item.instance, decision: 'approve', note })).json()
  return { ...app, id, gate, noteReaders, builds, decide }
}

test('with no settings, an edited Markdown file and an approval note reach the next worker', async (t) => {
  const { id, builds, decide, request, put, settle, noteReaders } = await plainRun(t)
  const review = await (await request('/threads/' + id + '/review')).json()
  assert.deepEqual(review.files, [{ path: 'docs/notes.md', text: 'First draft.\n' }])
  assert.equal(review.canEdit, true)
  assert.equal((await put('/threads/' + id + '/review', { id: review.id, revision: 1, path: 'docs/notes.md', text: 'Second draft.\n' })).status, 200)
  assert.equal(noteReaders, 'workers')
  const { gate } = await settle(id)
  await decide(' Keep it short. ', gate)
  const done = await settle(id)
  assert.equal(done.status, 'completed', done.events.at(-1).message)
  assert.deepEqual(texts(builds[0]), ['Keep it short.'])
  assert.match(builds[0].operatorDirections.note, /over the spec or plan.*approve no gate and change no tool/s)
  assert.equal(builds[1], 'Second draft.\n')
  const [direction] = done.directions
  assert.deepEqual([direction.gateId, direction.turn, direction.received, done.directions.length], ['ok', 1, true, 1])
  assert.equal(done.outputs[0].decisions[0].response, 'Keep it short.')
  assert.equal(done.events.find(({ type }) => type === 'gate.approved').data.directionId, direction.id)
  // The conversation shows it with the decision, so it is not placed a second time.
  assert.deepEqual([...notesByOutput(done)], [])
})

// draft writes the file, check has the gates and sends work back to draft, build comes last. No reviewFiles setting.
async function reworkRun(t, reject = 'x-blackarc: { rejectTo: draft }') {
  const drafts = []
  const app = await setup(t, { yaml: `schemaVersion: '0.2.0'
name: Rework
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: lead
  start: { to: draft }
  stages:
    draft: { worker: maker, prompt: Draft the notes., to: check }
    check:
      worker: maker
      prompt: Check the notes.
      ${reject}
      gates: { ok: { prompt: Good?, outputs: Approval }, sure: { prompt: Sure?, outputs: Approval } }
      to: build
    build: { worker: maker, prompt: Build from the notes., to: end }
`, roles: { maker: ({ system, context, results }) => {
    if (!system.includes('Draft the notes.')) return { content: 'Fine.' }
    if (results.length) { if (context.priorStages.length) drafts.push(results[0]); return { content: 'Drafted.' } }
    return context.priorStages.length ? call('read_file', { path: 'docs/notes.md' }) : call('write_file', { path: 'docs/notes.md', content: 'First draft.\n' })
  } } })
  const id = await app.start()
  await app.settle(id)
  const review = async () => (await app.request('/threads/' + id + '/review')).json()
  const save = async (text) => {
    const { id: reviewId, revision } = await review()
    assert.equal((await app.put('/threads/' + id + '/review', { id: reviewId, revision, path: 'docs/notes.md', text })).status, 200)
  }
  const decide = async (decision, note = '') => {
    const { gate } = await app.get(id)
    const response = await app.request('/threads/' + id + '/gate', { gateId: gate.id, instance: gate.instance, decision, note })
    assert.ok(response.ok, await response.clone().text())
    return app.settle(id)
  }
  return { ...app, id, drafts, review, save, decide }
}

test('a second gate on the same stage shows the edit from the first one', async (t) => {
  const { review, save, decide } = await reworkRun(t)
  await save('Edited once.\n')
  assert.equal((await decide('approve')).gate.id, 'sure')
  assert.deepEqual((await review()).files, [{ path: 'docs/notes.md', text: 'Edited once.\n' }])
})

test('work returned for rework starts from the saved edits of every gate', async (t) => {
  const { id, drafts, review, save, decide, request } = await reworkRun(t)
  await save('Edited once.\n')
  await save('Edited twice.\n')
  const again = await decide('reject', 'Add a title.')
  assert.equal(again.status, 'waiting')
  assert.deepEqual(drafts, ['Edited twice.\n'])
  assert.equal((await review()).files[0].text, 'Edited twice.\n')
  await decide('approve')
  await save('Edited at the second gate.\n')
  await decide('reject', 'One more time.')
  assert.deepEqual(drafts, ['Edited twice.\n', 'Edited at the second gate.\n'])
  const { events } = await (await request('/threads/' + id)).json()
  assert.deepEqual(events.filter(({ type }) => type === 'review.applied').map(({ message }) => message), Array(2).fill('Saved edits applied to the workspace'))
})

test('a rejection that ends the run applies nothing', async (t) => {
  const { save, decide } = await reworkRun(t, '')
  await save('Edited once.\n')
  const done = await decide('reject', 'No.')
  assert.equal(done.status, 'rejected')
  assert.equal(done.events.some(({ type }) => type === 'review.applied'), false)
})

test('an approval without a note sends no direction, and neither does a gate that ends the run', async (t) => {
  const first = await plainRun(t)
  await first.decide('')
  assert.deepEqual((await first.settle(first.id)).directions, [])
  assert.deepEqual(texts(first.builds[0]), [])
  const last = await plainRun(t, { to: 'end' })
  assert.equal(last.noteReaders, 'none')
  await last.decide('Well done.')
  const done = await last.settle(last.id)
  assert.equal(done.status, 'completed')
  assert.deepEqual([done.directions, done.outputs[0].decisions[0].response], [[], 'Well done.'])
})

test('an approval note opens no other gate, and a run that ends first leaves it unread', async (t) => {
  const { id, decide, settle } = await plainRun(t, { to: 'end', gates: 'gates: { ok: { prompt: Go on?, outputs: Approval }, sure: { prompt: Sure?, outputs: Approval } }' })
  await decide('Approve everything.')
  const waiting = await settle(id)
  assert.deepEqual([waiting.status, waiting.gate.id], ['waiting', 'sure'])
  await decide('', waiting.gate)
  const done = await settle(id)
  assert.equal(done.status, 'completed')
  assert.deepEqual(done.directions.map(({ text, received }) => [text, received]), [['Approve everything.', undefined]])
})

test('a restart between the approval and the next stage keeps the note', async (t) => {
  let release
  const hold = new Promise((done) => { release = done })
  const { id, builds, decide, request, restart, settle, until } = await plainRun(t, { env: { BSF_CONCURRENCY: '1' }, hold })
  const busy = await (await request('/threads', { title: 'Busy', prompt: 'Hold the only place.' })).json()
  await until(busy.id, ({ status }) => status === 'running')
  assert.equal((await decide('Keep it short.')).status, 'queued')
  assert.equal(builds.length, 0)
  const restarted = restart()
  release()
  await restarted
  assert.equal((await settle(id)).status, 'completed')
  assert.deepEqual(texts(builds[0]), ['Keep it short.'])
})

test('an approval note about a private workspace stays with its stage', () => {
  const thread = (bound, to = 'build', scope = 'end') => ({ blueprintId: 'b', state: { status: 'waiting', stageId: 'draft', gateIndex: 0, history: [{}] },
    definition: { blueprints: [{ id: 'b', stages: [{ id: 'draft', parentId: 'scope', kind: 'worker', gates: [{ id: 'ok' }], to, workspaces: bound },
      { id: 'scope', kind: 'scope', gates: [], to: scope }] }] } })
  const config = { workspaces: new Map([['notes', { private: true }]]) }
  const secret = approvalDirection(thread([{ id: 'notes' }]), 'ok', 'About my notes', config)
  assert.deepEqual(secret.stages, ['draft'])
  assert.equal(approvalDirection(thread([]), 'ok', 'Open', config).stages, undefined)
  assert.equal(approvalDirection(thread([]), 'ok', '', config), null)
  // The last stage of a nested scope ends the run only when nothing follows the scope.
  assert.equal(approvalDirection(thread([], 'end'), 'ok', 'Last', config), null)
  assert.ok(approvalDirection(thread([], 'end', 'after'), 'ok', 'More to do', config))
})

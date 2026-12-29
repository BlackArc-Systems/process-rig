// x-blackarc.reviewFiles: a gate stage names the real files that its review holds.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { appendArtifactRevision, collectReviewFiles, createArtifactReview } from '../apps/server/src/services/artifact-review.mjs'
import { gateChoice } from '../apps/web/src/gate-choice.js'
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
  assert.deepEqual(await collectReviewFiles({ repo, reviewFiles: patterns }), [
    { path: spec, text: 'Spec\n' }, { path: '.claude/specs/card-3/SPEC.md', text: 'Git ignores this folder\n' },
    { path: plan, text: 'Plan\n' }, { path: '.claude/specs/kept/PLAN.md', text: 'Changed\n' },
  ])
  assert.deepEqual((await collectReviewFiles({ repo })).map(({ path }) => path), ['deliverables/copy.md'])
})

test('an edit is refused outside the review, also when the path matches the pattern', () => {
  const review = createArtifactReview({ gateId: 'ok', stageId: 'draft', gateIndex: 0, reviewFiles: patterns, files: [{ path: spec, text: 'Spec' }] })
  const edit = (path, text = 'x') => appendArtifactRevision(review, { source: 'operator', revision: 1, files: [{ path, text }] })
  assert.equal(edit(spec, 'Better').versions.at(-1).files[0].text, 'Better')
  for (const path of [plan, 'deliverables/a.md', 'src/index.js', '../' + spec, '.git/config']) assert.throws(() => edit(path), { status: 422 }, path)
  assert.throws(() => edit(spec, 'bad\0text'), { status: 422 })
  assert.throws(() => createArtifactReview({ gateId: 'ok', stageId: 'draft', gateIndex: 0, files: [{ path: spec, text: 'Spec' }] }), { status: 422 })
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

test('a note that asks for changes cannot be approved by mistake', () => {
  const note = 'Please change the title.'
  assert.deepEqual(gateChoice({ rejectTo: 'draft', note }), { approve: false, primary: 'reject',
    hint: 'To have it changed, choose Return for rework. To approve, clear the note.' })
  assert.deepEqual(gateChoice({ rejectTo: 'draft', canRequestChanges: true, note }).primary, 'reject')
  assert.deepEqual(gateChoice({ canRequestChanges: true, note }), { approve: false, primary: 'request',
    hint: 'To have it changed, choose Request changes. To approve, clear the note.' })
  for (const open of [{ rejectTo: 'draft', note: ' \n' }, { canRequestChanges: true, note: '' }, { note }]) {
    assert.deepEqual(gateChoice(open), { approve: true, primary: 'approve', hint: '' })
  }
})

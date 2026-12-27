import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readBehavior } from '../packages/behaviors/src/manifest.mjs'
import { directoryTree } from '../packages/behaviors/src/resolve.mjs'
import { testBehavior } from '../packages/sandbox/src/behavior.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { sampleManifest, writeBehavior } from './helpers/behaviors.mjs'

const listScript = `import json, os
root = os.environ["BEHAVIOR_WORKSPACE"]
names = sorted(os.path.relpath(os.path.join(base, name), root) for base, _, files in os.walk(root) for name in files)
json.dump({"status": "ok", "files": names}, open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"))
`

test('a fixture can carry a workspace folder that a workspace: read behavior sees', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-fixture-workspace-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const manifest = sampleManifest({ id: 'lister', workspace: 'read', inputs: { type: 'object' },
    outputs: { type: 'object', required: ['status', 'files'], properties: { status: { enum: ['ok'] }, files: { type: 'array' } } } })
  const folder = await writeBehavior(dir, { manifest, script: listScript, fixtures: {
    two: [{}, { status: 'ok', files: ['a.txt', 'docs/b.md'] }], none: [{}, { status: 'ok', files: [] }],
  } })
  await mkdir(join(folder, 'fixtures', 'two', 'workspace', 'docs'), { recursive: true })
  await writeFile(join(folder, 'fixtures', 'two', 'workspace', 'a.txt'), 'a\n')
  await writeFile(join(folder, 'fixtures', 'two', 'workspace', 'docs', 'b.md'), 'b\n')
  const behavior = await readBehavior(directoryTree(folder), { label: 'test' })
  assert.deepEqual(behavior.fixtures.find(({ name }) => name === 'two').workspace, { 'a.txt': 'a\n', 'docs/b.md': 'b\n' })
  const results = await testBehavior({ behavior, sandbox: false, signal: AbortSignal.timeout(20_000) })
  assert.deepEqual(results.map(({ fixture, pass, reason }) => [fixture, pass, reason]), [['none', true, undefined], ['two', true, undefined]])
})

// The eight shared Wave 4 behaviors live in the private factories repo (_shared/behaviors).
// Point PROCESSRIG_SHARED_BEHAVIORS at that folder to test them; Docker is used when an image is present.
const shared = process.env.PROCESSRIG_SHARED_BEHAVIORS
const eight = ['allowed-files', 'count-reconcile', 'diff-classify', 'inputs-present', 'notebook-run-clean',
  'proof-attached', 'render-html-pdf', 'smoke-run']

test('the eight shared behaviors each pass their fixtures and say when to use them',
  { skip: shared ? false : 'set PROCESSRIG_SHARED_BEHAVIORS to the _shared/behaviors folder' }, async () => {
    const image = await behaviorTestImage()
    const found = (await readdir(shared, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort()
    for (const id of eight) assert.ok(found.includes(id), id + ' is missing')
    for (const id of eight) {
      const behavior = await readBehavior(directoryTree(join(shared, id)), { label: id })
      assert.ok(behavior.guidance?.when?.startsWith('Use when'), id + ' needs guidance.when')
      assert.ok(behavior.fixtures.length >= 2, id + ' needs two fixtures')
      const results = await testBehavior({ behavior, image, sandbox: Boolean(image), signal: AbortSignal.timeout(240_000) })
      for (const result of results) assert.ok(result.pass, id + '/' + result.fixture + ': ' + result.reason + ' ' + JSON.stringify(result.actual ?? ''))
    }
  })

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { parseBehaviorRef } from '../packages/behaviors/src/manifest.mjs'
import { behaviorFactoryYaml, sampleManifest, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'

const git = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))

async function fixture(t, options = {}, behavior = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-behavior-loader-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeBehaviorFactory(dir, behaviorFactoryYaml(options))
  await writeBehavior(join(dir, 'behaviors'), behavior)
  return dir
}

test('behavior references name an optional source, an id and a pinned major', () => {
  assert.deepEqual(parseBehaviorRef('blocks/quote-price@1'), { source: 'blocks', id: 'quote-price', major: 1 })
  assert.deepEqual(parseBehaviorRef('double@2'), { source: null, id: 'double', major: 2 })
  assert.throws(() => parseBehaviorRef('double'), /major/)
})

test('a factory with a behavior stage validates and marks the stage kind behavior', async (t) => {
  const dir = await fixture(t)
  const factory = await loadFactory(dir)
  const stage = factory.blueprints[0].stages.find(({ id }) => id === 'compute')
  assert.equal(stage.kind, 'behavior')
  assert.equal(stage.worker, 'helper')
  assert.match(stage.prompt, /documents the step/)
  assert.equal(stage.behavior.use, 'double@1')
  assert.equal(stage.behavior.save, 'result')
  assert.equal(stage.behavior.data, 'compute.result')
  assert.deepEqual(stage.behavior.with, { value: 21 })
  assert.equal(stage.behavior.manifest.version, '1.0.0')
  assert.equal(stage.behavior.manifest.fixtures.length, 2)
  assert.match(stage.behavior.manifest.digest, /^[a-f0-9]{64}$/)
  assert.ok(stage.behavior.manifest.code['run.py'])
  assert.equal(JSON.parse(JSON.stringify(factory)).blueprints[0].stages[1].behavior.manifest.id, 'double')
})

test('a behavior with fewer than two fixtures fails validation', async (t) => {
  const dir = await fixture(t, {}, { fixtures: { only: [{ value: 1 }, { status: 'ok', value: 2, summary: 'Doubled 1 to 2.' }] } })
  await assert.rejects(loadFactory(dir), /double: at least two fixtures/)
})

test('a behavior with an invalid schema fails validation', async (t) => {
  const dir = await fixture(t, {}, { manifest: sampleManifest({ outputs: { type: 'nonsense' } }) })
  await assert.rejects(loadFactory(dir), /double: outputs is not a valid JSON Schema/)
})

test('a fixture that breaks its own schema fails validation', async (t) => {
  const dir = await fixture(t, {}, { fixtures: {
    a: [{ value: 'two' }, { status: 'ok', value: 4 }], b: [{ value: 3 }, { status: 'ok', value: 6 }],
  } })
  await assert.rejects(loadFactory(dir), /double: fixture a input does not match the input schema/)
})

test('an unknown major fails validation', async (t) => {
  const dir = await fixture(t, { use: 'double@2' })
  await assert.rejects(loadFactory(dir), /Stage compute: double@2 not found.*has 1\.0\.0/)
})

test('a behavior stage without a prompt fails with a clear message', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-behavior-loader-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeBehaviorFactory(dir, behaviorFactoryYaml().replace('      prompt: Double the value. This text documents the step.\n', ''))
  await writeBehavior(join(dir, 'behaviors'))
  await assert.rejects(loadFactory(dir), /Stage compute: a behavior stage still needs prompt/)
})

test('with values must name declared inputs and cover required ones', async (t) => {
  await assert.rejects(loadFactory(await fixture(t, { withValue: '{ value: 1, extra: 2 }' })), /Stage compute: with.extra is not an input of double/)
  await assert.rejects(loadFactory(await fixture(t, { withValue: '{}' })), /Stage compute: with must set required input value/)
  await assert.rejects(loadFactory(await fixture(t, { withValue: '{ value: { from: nowhere.result } }' })), /Stage compute: with.value reads unknown data nowhere.result/)
  const ok = await loadFactory(await fixture(t, { withValue: '{ value: { from: run.request, path: /count } }' }))
  assert.deepEqual(ok.blueprints[0].stages[1].behavior.with.value, { from: 'run.request', path: '/count' })
})

test('a behavior from a registered Git source resolves at its pinned ref', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'processrig-behavior-source-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  await writeBehavior(join(repo, 'behaviors'))
  const run = (...args) => git('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: repo })
  await run('init', '-q', '-b', 'main')
  await run('add', '-A')
  await run('commit', '-qm', 'blocks')
  const head = (await run('rev-parse', 'HEAD')).stdout.trim()
  await writeFile(join(repo, 'behaviors', 'double', 'run.py'), 'uncommitted edit\n')
  const dir = await mkdtemp(join(tmpdir(), 'processrig-behavior-loader-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeBehaviorFactory(dir, behaviorFactoryYaml({ use: 'blocks/double@1',
    sources: '\n  behaviorSources:\n    blocks: github.com:acme/blocks@main' }))
  const factory = await loadFactory(dir, { sharedSources: new Map([['github.com:acme/blocks', repo]]) })
  const { manifest } = factory.blueprints[0].stages[1].behavior
  assert.equal(manifest.sourceCommit, head)
  assert.doesNotMatch(manifest.code['run.py'], /uncommitted/)
  await assert.rejects(loadFactory(dir), /not registered/)
})

test('the existing example factories still validate', async () => {
  for (const path of ['factories/minimal', 'factories/examples/quoting', 'factories/examples/service-intake']) {
    assert.ok((await loadFactory(join(root, path))).name, path)
  }
})

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { evaluate } from '../packages/evaluation/src/judge.mjs'
import { behaviorFactoryYaml, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'

const dataScorer = (check = '{ data: compute.result, path: /status, equals: ok }') => `---
name: Doubled in range
stages: [compute]
labels:
  - value: in-range
    score: 1
  - value: out-of-range
    score: 0
passingScore: 1
x-blackarc:
  method: data
  if: ${check}
---
Pass when the behavior says the doubled value is in range.
`

async function fixture(t, scorer = dataScorer()) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-data-scorer-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeBehaviorFactory(dir, behaviorFactoryYaml())
  await writeBehavior(join(dir, 'behaviors'))
  await mkdir(join(dir, 'scorers', 'range'), { recursive: true })
  await writeFile(join(dir, 'scorers', 'range', 'scorer.md'), scorer)
  return dir
}

const record = (version, status) => ({ name: 'compute.result', version, producer: 'behavior', value: { status, value: 4 } })
const thread = (data) => ({ id: 'thread_1', events: [], outputs: [{ stageId: 'compute', worker: 'helper', text: 'Doubled.' }], data })

test('a data scorer loads with its test', async (t) => {
  const factory = await loadFactory(await fixture(t))
  const scorer = factory.scorers.find(({ id }) => id === 'range')
  assert.equal(scorer.method, 'data')
  assert.deepEqual(scorer.test, { data: 'compute.result', path: '/status', equals: 'ok' })
})

test('a data scorer passes and fails on a field with no model call', async (t) => {
  const { scorers } = await loadFactory(await fixture(t))
  const scorer = scorers.find(({ id }) => id === 'range')
  const config = { get model() { throw new Error('the model config was read') } }
  const threads = { patch() { throw new Error('the patch was read') } }
  const pass = await evaluate(config, threads, thread([record(1, 'ok')]), scorer, { stageId: 'compute' })
  assert.deepEqual(pass, { label: 'in-range', score: 1, passed: true, rationale: 'Data test passed: compute.result /status equals "ok".' })
  const fail = await evaluate(config, threads, thread([record(1, 'ok'), record(2, 'too_big')]), scorer, { stageId: 'compute' })
  assert.equal(fail.passed, false)
  assert.equal(fail.label, 'out-of-range')
  assert.match(fail.rationale, /Data test failed/)
  const missing = await evaluate(config, threads, thread([]), scorer, { stageId: 'compute' })
  assert.equal(missing.passed, false)
})

test('a data scorer can pin a version and combine tests', async (t) => {
  const { scorers } = await loadFactory(await fixture(t, dataScorer(
    '{ all: [{ data: compute.result, version: 1, path: /status, equals: ok }, { data: compute.result, path: /value, gte: 4 }] }')))
  const scorer = scorers.find(({ id }) => id === 'range')
  const result = await evaluate({}, {}, thread([record(1, 'ok'), record(2, 'too_big')]), scorer, {})
  assert.equal(result.passed, true)
  assert.match(result.rationale, /all of 2 tests/)
})

test('data scorer validation names the problem', async (t) => {
  await assert.rejects(loadFactory(await fixture(t, dataScorer().replace(/  if: .*\n/, ''))), /scorers\/range\/scorer.md: a data scorer needs x-blackarc.if/)
  await assert.rejects(loadFactory(await fixture(t, dataScorer('{ data: nowhere.result, equals: 1 }'))), /scorer.md: x-blackarc.if reads unknown data nowhere.result/)
  await assert.rejects(loadFactory(await fixture(t, dataScorer('{ data: compute.result, matches: ok }'))), /scorer.md.*a test names data/)
  await assert.rejects(loadFactory(await fixture(t, dataScorer().replace('method: data', 'method: judge'))), /scorer.md: x-blackarc.if is only for method data/)
})

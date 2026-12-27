import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { settleState, testCondition } from '../packages/engine/src/index.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { behaviorFactoryYaml, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'

const branchEdges = `to:
        - stage: big
          when: The value is too big.
          x-blackarc: { if: { data: compute.result, path: /status, equals: too_big } }
        - stage: report
          when: The value is fine.
          x-blackarc: { if: { data: compute.result, path: /status, equals: ok } }`
const bigStage = `    big:
      worker: helper
      prompt: Handle a big value.
      to: end
`

async function factoryDir(t, yaml, extra = async () => {}) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-data-routing-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeBehaviorFactory(dir, yaml)
  await writeBehavior(join(dir, 'behaviors'))
  await extra(dir)
  return dir
}

test('data tests cover equals, notEquals, in, comparisons, exists, all and any', () => {
  const values = { 'a.result': { status: 'ok', count: 3, tags: ['x'] } }
  const read = ({ from, path }) => path.split('/').slice(1).reduce((value, key) => value?.[key], values[from])
  const is = (condition) => testCondition(condition, read)
  assert.equal(is({ data: 'a.result', path: '/status', equals: 'ok' }), true)
  assert.equal(is({ data: 'a.result', path: '/status', notEquals: 'ok' }), false)
  assert.equal(is({ data: 'a.result', path: '/status', in: ['ok', 'fine'] }), true)
  assert.equal(is({ data: 'a.result', path: '/count', gt: 2 }), true)
  assert.equal(is({ data: 'a.result', path: '/count', gte: 3 }), true)
  assert.equal(is({ data: 'a.result', path: '/count', lt: 3 }), false)
  assert.equal(is({ data: 'a.result', path: '/count', lte: 3 }), true)
  assert.equal(is({ data: 'a.result', path: '/missing', exists: false }), true)
  assert.equal(is({ data: 'a.result', path: '/missing', equals: 'x' }), false)
  assert.equal(is({ all: [{ data: 'a.result', path: '/count', gt: 1 }, { data: 'a.result', path: '/status', equals: 'ok' }] }), true)
  assert.equal(is({ any: [{ data: 'a.result', path: '/count', gt: 9 }, { data: 'a.result', path: '/status', equals: 'no' }] }), false)
})

test('with if present on edges and gates the judge is called zero times', async () => {
  const definition = { blueprints: [{ id: 'b', start: 'first', stages: [
    { id: 'first', kind: 'worker', worker: 'w', gates: [], to: [
      { stage: 'second', when: 'Low', 'x-blackarc': { if: { data: 'first.result', path: '/n', lt: 5 } } },
      { stage: 'third', when: 'High', 'x-blackarc': { if: { data: 'first.result', path: '/n', gte: 5 } } },
    ] },
    { id: 'second', kind: 'worker', worker: 'w', gates: [], to: 'end' },
    { id: 'third', kind: 'worker', worker: 'w', to: 'end', gates: [
      { id: 'check', prompt: 'Check?', 'x-blackarc': { if: { data: 'first.result', path: '/n', gt: 8 } } },
    ] },
  ] }] }
  let judged = 0
  const judge = async () => { judged += 1; return 0 }
  const routed = (n) => settleState(definition, 'b', { status: 'routing', stageId: 'first', history: [{ stageId: 'first', output: 'x', decisions: [] }],
    scopes: [], pending: { type: 'edges', edges: definition.blueprints[0].stages[0].to, scopeId: null, sourceId: 'first' } },
  judge, undefined, ({ from, path }) => from === 'first.result' ? { n }[path.slice(1)] : undefined)
  assert.equal((await routed(2)).stageId, 'second')
  assert.equal((await routed(7)).stageId, 'third')
  const gated = (n) => settleState(definition, 'b', { status: 'routing', stageId: 'third', history: [{ stageId: 'third', output: 'x', decisions: [] }],
    scopes: [], pending: { type: 'gates', index: 0 } }, judge, undefined, () => n)
  assert.equal((await gated(9)).status, 'waiting')
  assert.equal((await gated(3)).status, 'completed', 'a false gate test skips the gate')
  await assert.rejects(routed(undefined), /No transition condition matched at first/)
  assert.equal(judged, 0)
})

test('old when edges still route through the judge', async () => {
  const definition = { blueprints: [{ id: 'b', start: 'first', stages: [
    { id: 'first', kind: 'worker', worker: 'w', gates: [], to: [{ stage: 'second', when: 'A' }, { stage: 'third', when: 'B' }] },
    { id: 'second', kind: 'worker', worker: 'w', gates: [], to: 'end' },
    { id: 'third', kind: 'worker', worker: 'w', gates: [], to: 'end' },
  ] }] }
  const calls = []
  const state = await settleState(definition, 'b', { status: 'routing', stageId: 'first', history: [], scopes: [],
    pending: { type: 'edges', edges: definition.blueprints[0].stages[0].to, scopeId: null, sourceId: 'first' } },
  async (decision) => { calls.push(decision.conditions); return 1 })
  assert.equal(state.stageId, 'third')
  assert.deepEqual(calls, [['A', 'B']])
})

test('a conditional edge after a behavior must carry if', async (t) => {
  const yaml = behaviorFactoryYaml({ priceEdges: `to:
        - stage: big
          when: The value is too big.
        - stage: report
          when: The value is fine.`, extraStage: bigStage })
  await assert.rejects(loadFactory(await factoryDir(t, yaml)), /Stage compute: a conditional edge after a behavior needs x-blackarc.if/)
  assert.ok(await loadFactory(await factoryDir(t, behaviorFactoryYaml({ priceEdges: branchEdges, extraStage: bigStage }))))
})

test('a test on unknown data or a mix of if and judged edges fails validation', async (t) => {
  await assert.rejects(loadFactory(await factoryDir(t, behaviorFactoryYaml({ priceEdges: branchEdges.replace('data: compute.result, path: /status, equals: too_big', 'data: nope.result, path: /status, equals: too_big'), extraStage: bigStage }))),
    /Stage compute: edge to big tests unknown data nope.result/)
  await assert.rejects(loadFactory(await factoryDir(t, behaviorFactoryYaml({ priceEdges: branchEdges.replace("\n          x-blackarc: { if: { data: compute.result, path: /status, equals: ok } }", ''), extraStage: bigStage }))),
    /Stage compute: a conditional edge after a behavior needs x-blackarc.if/)
})

const workerTyped = (field, gateTest) => `schemaVersion: '0.2.0'
name: Typed routes
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: lead
  start: { to: classify }
  stages:
    classify:
      worker: lead
      prompt: Classify the request.
      x-blackarc: { produces: { name: kind, schema: schemas/kind.schema.json } }
      to:
        - stage: fix
          when: A bug.
          x-blackarc: { if: { data: classify.kind, path: ${field}, equals: bug } }
        - stage: compute
          when: Anything else.
          x-blackarc: { if: { data: classify.kind, path: ${field}, notEquals: bug } }
    compute:
      worker: helper
      prompt: Double a value.
      x-blackarc: { behavior: { use: double@1, with: { value: 2 } } }
      to: fix
    fix:
      worker: helper
      prompt: Fix it.
      gates:
        approve:
          prompt: Approve?
          outputs: Approval
          x-blackarc: { if: ${gateTest} }
      to: end
`
const kindSchema = async (dir) => {
  await mkdir(join(dir, 'schemas'))
  await writeFile(join(dir, 'schemas', 'kind.schema.json'), JSON.stringify({ type: 'object', required: ['category', 'note'],
    properties: { category: { enum: ['bug', 'feature'] }, note: { type: 'string' }, risky: { type: 'boolean' } } }))
}

test('a test may read a worker field only when the schema makes it an enum or a boolean', async (t) => {
  const behaviorGate = '{ data: compute.result, path: /status, equals: ok }'
  assert.ok(await loadFactory(await factoryDir(t, workerTyped('/category', behaviorGate), kindSchema)))
  await assert.rejects(loadFactory(await factoryDir(t, workerTyped('/note', behaviorGate), kindSchema)),
    /Stage classify: edge to fix reads worker field classify.kind\/note, which must be an enum or a boolean/)
})

test('a gate may be skipped only on a field a behavior made', async (t) => {
  await assert.rejects(loadFactory(await factoryDir(t, workerTyped('/category', '{ data: classify.kind, path: /risky, equals: true }'), kindSchema)),
    /Stage fix: gate approve can be skipped only on data a behavior made; classify.kind comes from a worker/)
})

test('a thread routes on behavior data in code', async (t) => {
  const dir = await factoryDir(t, behaviorFactoryYaml({ priceEdges: branchEdges, extraStage: bigStage }))
  const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, '.data'), BSF_FACTORY_DIR: dir, BSF_PORT: '0' }))
  t.after(() => app.close())
  const request = async (path, body) => (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json()
  const started = await request('/threads', { title: 'Route', prompt: 'Double 21.' })
  let thread
  for (let attempt = 0; attempt < 200; attempt++) {
    thread = await request('/threads/' + started.id)
    if (['completed', 'failed'].includes(thread.status)) break
    await delay(25)
  }
  assert.equal(thread.status, 'completed', thread.events.at(-1).message)
  // Demo fallback returns the first fixture (status too_big), so the code route picks big.
  assert.deepEqual(thread.outputs.map(({ stageId }) => stageId), ['intake', 'compute', 'big'])
  assert.ok(!thread.events.some(({ type, stageId }) => type === 'routing.finished' && stageId === 'compute'))
})

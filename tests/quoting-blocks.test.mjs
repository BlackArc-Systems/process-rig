import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { readBehavior } from '../packages/behaviors/src/manifest.mjs'
import { directoryTree } from '../packages/behaviors/src/resolve.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { testBehavior } from '../packages/sandbox/src/behavior.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { startErpStub } from './fixtures/erp-stub.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const image = await behaviorTestImage()
const names = ['erp-cost-lookup', 'quote-price', 'quote-verify']

test('the three quoting behaviors pass their fixtures', async () => {
  for (const name of names) {
    const behavior = await readBehavior(directoryTree(join(root, 'behaviors', name)), { label: name })
    const results = await testBehavior({ behavior, image, sandbox: Boolean(image), signal: AbortSignal.timeout(120_000) })
    assert.ok(results.every(({ pass }) => pass), name + ': ' + JSON.stringify(results))
    assert.ok(behavior.guidance.when)
  }
})

test('quote-price fixtures hold the hand-computed totals in minor units', async () => {
  const behavior = await readBehavior(directoryTree(join(root, 'behaviors', 'quote-price')), { label: 'quote-price' })
  assert.deepEqual(behavior.fixtures.map(({ expected }) => expected.totalMinor), [62398, 236040])
  assert.doesNotMatch(behavior.fixtures[0].expected.customerQuote, /ERP-|12\.00|89\.99/)
})

test('quoting-blocks validates and routes every behavior branch in code', async () => {
  const factory = await loadFactory(join(root, 'factories/examples/quoting-blocks'))
  const stages = factory.blueprints[0].stages
  assert.deepEqual(stages.filter(({ kind }) => kind === 'behavior').map(({ id }) => id), ['costs', 'price', 'verify'])
  assert.equal(stages.find(({ id }) => id === 'intake').produces.data, 'intake.rfq')
})

test('with no model configured the behavior stages of quoting-blocks run and produce the right totals',
  { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
    const stub = await startErpStub()
    t.after(() => stub.close())
    const dir = await mkdtemp(join(tmpdir(), 'processrig-quoting-blocks-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const app = await startServer(readConfig({
      BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: join(root, 'factories/examples/quoting-blocks'), BSF_PORT: '0',
      BSF_BEHAVIOR_RUNNERS: JSON.stringify({ 'behaviors-python': image }), BSF_RUNNER_IMAGES: JSON.stringify([image]),
      BSF_HTTP_TOOLS: JSON.stringify({ erp_cost_lookup: { url: stub.url, description: 'ERP cost lookup',
        parameters: { type: 'object', properties: { sku: { type: 'string' }, quantity: { type: 'integer' }, currency: { type: 'string' },
          warehouse: { type: 'string' }, asOf: { type: 'string' } }, required: ['sku', 'quantity', 'currency', 'warehouse', 'asOf'] } } }),
    }))
    t.after(() => app.close())
    const request = async (path, body) => (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json()
    const started = await request('/threads', { title: 'RFQ NW-4471', prompt: 'Quote the attached email.' })
    let thread
    for (let attempt = 0; attempt < 600; attempt++) {
      thread = await request('/threads/' + started.id)
      if (['waiting', 'failed', 'needs-input'].includes(thread.status)) break
      await delay(50)
    }
    assert.equal(thread.status, 'waiting', thread.events.at(-1).message)
    const data = Object.fromEntries(thread.data.map((record) => [record.name, record]))
    assert.equal(data['intake.rfq'].demo, true)
    assert.equal(data['costs.result'].value.status, 'ok')
    assert.equal(data['costs.result'].demo, false)
    assert.equal(data['price.result'].value.totalMinor, 62398)
    assert.equal(data['verify.result'].value.status, 'pass')
    assert.equal(stub.calls.length, 2)
    assert.deepEqual(thread.outputs.map(({ stageId }) => stageId), ['intake', 'costs', 'price', 'verify', 'review'])
  })

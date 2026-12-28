import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { readBehavior } from '../packages/behaviors/src/manifest.mjs'
import { directoryTree } from '../packages/behaviors/src/resolve.mjs'
import { callConnections } from '../packages/behaviors/src/connections.mjs'
import { noAnswerReason, readHttpTools } from '../packages/http-tools/src/index.mjs'
import { createServer } from 'node:http'
import { normalizeNetwork } from '../packages/factory-policy/src/index.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { sampleManifest, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'
import { startErpStub } from './fixtures/erp-stub.mjs'

const image = await behaviorTestImage()
const token = 'stub-token-' + 'x'.repeat(24)

const lookupScript = `import json, os, sys
phase = sys.argv[1]
source = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")))
out = os.environ["BEHAVIOR_OUT"]
if phase == "plan":
    plan = [{"key": sku, "tool": "erp_cost_lookup", "args": {"sku": sku, "quantity": 1, "currency": "USD", "warehouse": "CHI-01", "asOf": "2026-12-26"}} for sku in source["skus"]]
    json.dump(plan, open(os.path.join(out, "plan.json"), "w"), sort_keys=True)
else:
    responses = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "responses.json")))
    lines = [{"sku": sku, "status": responses[sku]["status"], "echo": responses[sku].get("debugAuthorization")} for sku in source["skus"]]
    json.dump({"status": "ok", "lines": lines, "summary": "Looked up %d SKUs." % len(lines)}, open(os.path.join(out, "output.json"), "w"), sort_keys=True)
`

const lookupManifest = sampleManifest({
  id: 'lookup', description: 'Look up SKU costs through the host.', connections: ['erp_cost_lookup'], effects: 'read',
  secrets: ['STUB_TOKEN'],
  inputs: { type: 'object', required: ['skus'], additionalProperties: false, properties: { skus: { type: 'array', items: { type: 'string' } } } },
  outputs: { type: 'object', required: ['status', 'lines'], properties: { status: { enum: ['ok'] }, lines: { type: 'array' }, summary: { type: 'string' } } },
})
const found = (sku) => ({ status: 'found', sku })
const fixtures = {
  one: [{ skus: ['CAB-1M'] }, { lines: [{ echo: null, sku: 'CAB-1M', status: 'found' }], status: 'ok', summary: 'Looked up 1 SKUs.' },
    { 'responses.json': { 'CAB-1M': found('CAB-1M') } }],
  two: [{ skus: ['CAB-1M', 'SW-8P'] }, { lines: [{ echo: null, sku: 'CAB-1M', status: 'found' }, { echo: null, sku: 'SW-8P', status: 'found' }],
    status: 'ok', summary: 'Looked up 2 SKUs.' }, { 'responses.json': { 'CAB-1M': found('CAB-1M'), 'SW-8P': found('SW-8P') } }],
}

const toolEnv = (url) => ({
  BSF_HTTP_TOOLS: JSON.stringify({ erp_cost_lookup: { url, description: 'ERP cost lookup', tokenEnv: 'STUB_TOKEN',
    parameters: { type: 'object', additionalProperties: false, required: ['sku', 'quantity', 'currency', 'warehouse', 'asOf'],
      properties: { sku: { type: 'string' }, quantity: { type: 'integer', minimum: 1 }, currency: { type: 'string' },
        warehouse: { type: 'string' }, asOf: { type: 'string' } } } } }),
  STUB_TOKEN: token,
})

async function lookupBehavior(t) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-connections-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const folder = await writeBehavior(dir, { manifest: lookupManifest, script: lookupScript, fixtures })
  return readBehavior(directoryTree(folder), { label: 'test' })
}

const plan = (...skus) => skus.map((sku) => ({ key: sku, tool: 'erp_cost_lookup',
  args: { sku, quantity: 1, currency: 'USD', warehouse: 'CHI-01', asOf: '2026-12-26' } }))

test('a plan of three calls reaches the host tool three times, with the token kept on the host', async (t) => {
  const stub = await startErpStub({ echoAuthorization: true })
  t.after(() => stub.close())
  const behavior = await lookupBehavior(t)
  const httpTools = readHttpTools(toolEnv(stub.url))
  const { responses, calls } = await callConnections({ behavior, plan: plan('CAB-1M', 'SW-8P', 'XYZ-999'), httpTools, signal: AbortSignal.timeout(10_000) })
  assert.equal(calls, 3)
  assert.equal(stub.calls.length, 3)
  assert.equal(stub.calls[0].authorization, 'Bearer ' + token, 'the host sends the token')
  assert.equal(responses['XYZ-999'].status, 'not_found')
  assert.doesNotMatch(JSON.stringify(responses), new RegExp(token))
})

test('a tool not in connections, bad args, a denied host, or too many calls are refused before any call', async (t) => {
  const stub = await startErpStub()
  t.after(() => stub.close())
  const behavior = await lookupBehavior(t)
  const httpTools = readHttpTools(toolEnv(stub.url))
  const signal = AbortSignal.timeout(10_000)
  await assert.rejects(callConnections({ behavior, plan: [...plan('CAB-1M'), { key: 'x', tool: 'erp_write', args: {} }], httpTools, signal }),
    /lookup: tool erp_write is not in its connections/)
  await assert.rejects(callConnections({ behavior, plan: [{ key: 'x', tool: 'erp_cost_lookup', args: { sku: 'CAB-1M' } }], httpTools, signal }),
    /lookup: request x does not match the erp_cost_lookup schema/)
  await assert.rejects(callConnections({ behavior, plan: plan('CAB-1M'), httpTools, signal,
    network: [normalizeNetwork({ deniedHosts: ['127.0.0.1'] })] }), /lookup: the network policy denies 127.0.0.1 for erp_cost_lookup/)
  await assert.rejects(callConnections({ behavior, plan: plan(...Array.from({ length: 51 }, (_, index) => 'SKU-' + index)), httpTools, signal }),
    /at most 50 calls/)
  assert.equal(stub.calls.length, 0)
})

/** A loopback port with nothing listening on it, so a call there is refused. */
async function closedPort() {
  const server = createServer()
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  await new Promise((done) => server.close(done))
  return 'http://127.0.0.1:' + port + '/'
}

/** A loopback server that always answers with one HTTP status. */
async function statusServer(t, status) {
  const server = createServer((request, response) => response.writeHead(status, { 'Content-Type': 'application/json' }).end('{"error":"down"}'))
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => new Promise((done) => server.close(done)))
  return 'http://127.0.0.1:' + server.address().port + '/'
}

test('a call marked allowNoAnswer that gets no answer returns noAnswer to the behavior; the default still fails', async (t) => {
  const behavior = await lookupBehavior(t)
  const signal = AbortSignal.timeout(10_000)
  const offline = readHttpTools(toolEnv(await closedPort()))
  const [asleep] = plan('CAB-1M')
  await assert.rejects(callConnections({ behavior, plan: [asleep], httpTools: offline, signal }), /fetch failed|ECONNREFUSED/,
    'without the flag no answer fails as before')
  const { responses, calls } = await callConnections({ behavior, plan: [{ ...asleep, allowNoAnswer: true }], httpTools: offline, signal })
  assert.deepEqual(responses, { 'CAB-1M': { noAnswer: true, reason: 'refused' } })
  assert.equal(calls, 1)
  // A tool that answers, even with an error status, has answered: that still fails the stage.
  const failing = readHttpTools(toolEnv(await statusServer(t, 500)))
  await assert.rejects(callConnections({ behavior, plan: [{ ...asleep, allowNoAnswer: true }], httpTools: failing, signal }),
    /returned status 500/)
  await assert.rejects(callConnections({ behavior, plan: [{ ...asleep, allowNoAnswer: 'yes' }], httpTools: offline, signal }),
    /allowNoAnswer must be true or false/)
})

test('an answer that breaks off after it started is an answer, so it still fails with allowNoAnswer', async (t) => {
  const broken = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.write('{"status":')
    setTimeout(() => response.destroy(), 20)
  })
  await new Promise((done) => broken.listen(0, '127.0.0.1', done))
  t.after(() => new Promise((done) => broken.close(done)))
  const behavior = await lookupBehavior(t)
  const httpTools = readHttpTools(toolEnv('http://127.0.0.1:' + broken.address().port + '/'))
  await assert.rejects(callConnections({ behavior, plan: plan('CAB-1M').map((item) => ({ ...item, allowNoAnswer: true })), httpTools,
    signal: AbortSignal.timeout(10_000) }))
})

test('a stage that is stopped while a call waits fails, even when the call allows no answer', async (t) => {
  const hang = createServer(() => {})
  await new Promise((done) => hang.listen(0, '127.0.0.1', done))
  t.after(() => { hang.closeAllConnections(); return new Promise((done) => hang.close(done)) })
  const behavior = await lookupBehavior(t)
  const httpTools = readHttpTools(toolEnv('http://127.0.0.1:' + hang.address().port + '/'))
  await assert.rejects(callConnections({ behavior, plan: plan('CAB-1M').map((item) => ({ ...item, allowNoAnswer: true })), httpTools,
    signal: AbortSignal.timeout(300) }), (error) => error.name === 'TimeoutError' || error.name === 'AbortError')
})

test('noAnswerReason names timeout, refused, dns and unreachable, and nothing for an answer', () => {
  const cause = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) })
  assert.equal(noAnswerReason(new DOMException('timed out', 'TimeoutError')), 'timeout')
  assert.equal(noAnswerReason(cause('UND_ERR_CONNECT_TIMEOUT')), 'timeout')
  assert.equal(noAnswerReason(cause('ETIMEDOUT')), 'timeout')
  assert.equal(noAnswerReason(cause('ECONNREFUSED')), 'refused')
  assert.equal(noAnswerReason(cause('ENOTFOUND')), 'dns')
  assert.equal(noAnswerReason(cause('EAI_AGAIN')), 'dns')
  assert.equal(noAnswerReason(cause('EHOSTUNREACH')), 'unreachable')
  assert.equal(noAnswerReason(cause('ENETUNREACH')), 'unreachable')
  assert.equal(noAnswerReason(cause('EHOSTDOWN')), 'unreachable')
  assert.equal(noAnswerReason(new Error('The HTTP tool returned status 503')), null)
  assert.equal(noAnswerReason(new Error('The HTTP tool exceeded its response limit')), null)
  assert.equal(noAnswerReason(new SyntaxError('Unexpected token')), null)
})

async function threadSetup(t, env) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-connections-thread-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const factory = join(dir, 'factory')
  await writeBehaviorFactory(factory, `schemaVersion: '0.2.0'
name: Connections
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: lead
  start: { to: costs }
  stages:
    costs:
      worker: helper
      prompt: Look up the costs.
      x-blackarc: { behavior: { use: lookup@1, with: { skus: [CAB-1M, SW-8P, XYZ-999] } } }
      to: end
`)
  await writeBehavior(join(factory, 'behaviors'), { manifest: lookupManifest, script: lookupScript, fixtures })
  const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0', ...env }))
  t.after(() => app.close())
  const request = async (path, body) => (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json()
  const started = await request('/threads', { title: 'Costs', prompt: 'Look up costs.' })
  for (let attempt = 0; attempt < 400; attempt++) {
    const thread = await request('/threads/' + started.id)
    if (['completed', 'failed'].includes(thread.status)) return thread
    await delay(25)
  }
  assert.fail('thread did not finish')
}

test('a missing secret name stops the stage before the container starts', async (t) => {
  const stub = await startErpStub()
  t.after(() => stub.close())
  const env = toolEnv(stub.url)
  const thread = await threadSetup(t, { BSF_HTTP_TOOLS: env.BSF_HTTP_TOOLS.replace('"tokenEnv":"STUB_TOKEN",', '') })
  assert.equal(thread.status, 'failed')
  assert.match(thread.events.at(-1).message, /add the secret STUB_TOKEN in Settings/)
  assert.ok(!thread.events.some(({ type }) => type === 'behavior.finished'))
  assert.equal(stub.calls.length, 0)
})

test('a connection behavior stage plans, the host calls, and no token text reaches records or events',
  { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
    const stub = await startErpStub({ echoAuthorization: true })
    t.after(() => stub.close())
    const thread = await threadSetup(t, { ...toolEnv(stub.url),
      BSF_BEHAVIOR_RUNNERS: JSON.stringify({ 'behaviors-python': image }), BSF_RUNNER_IMAGES: JSON.stringify([image]) })
    assert.equal(thread.status, 'completed', thread.events.at(-1).message)
    assert.equal(stub.calls.length, 3)
    const [record] = thread.data
    assert.deepEqual(record.value.lines.map(({ status }) => status), ['found', 'found', 'not_found'])
    assert.equal(record.value.lines[0].echo, 'Bearer [redacted]')
    assert.equal(thread.events.find(({ type }) => type === 'behavior.finished').data.calls, 3)
    assert.doesNotMatch(JSON.stringify(thread), new RegExp(token))
  })

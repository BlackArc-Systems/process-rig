import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { sampleManifest, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'

const image = await behaviorTestImage()

// A write behavior: the plan asks the host to load one batch; the run phase fails if the target refused it.
const pushScript = `import json, os, sys
phase = sys.argv[1]
source = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")))
out = os.environ["BEHAVIOR_OUT"]
if phase == "plan":
    json.dump([{"key": "load", "tool": "erp_load", "args": {"batch": source["batch"]}}], open(os.path.join(out, "plan.json"), "w"))
else:
    answer = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "responses.json")))["load"]
    if answer["status"] != "loaded":
        sys.stderr.write("the target refused the batch\\n")
        sys.exit(3)
    json.dump({"status": "ok", "rows": answer["rows"], "summary": "Loaded %d rows." % answer["rows"]}, open(os.path.join(out, "output.json"), "w"), sort_keys=True)
`
const pushManifest = sampleManifest({
  id: 'push', description: 'Load a batch into the target system.', connections: ['erp_load'], effects: 'write',
  inputs: { type: 'object', required: ['batch'], additionalProperties: false, properties: { batch: { type: 'string' } } },
  outputs: { type: 'object', required: ['status', 'rows'], properties: { status: { enum: ['ok'] }, rows: { type: 'integer' }, summary: { type: 'string' } } },
})
const loaded = { 'responses.json': { load: { status: 'loaded', rows: 3 } } }
const fixtures = {
  small: [{ batch: 'a' }, { rows: 3, status: 'ok', summary: 'Loaded 3 rows.' }, loaded],
  other: [{ batch: 'b' }, { rows: 3, status: 'ok', summary: 'Loaded 3 rows.' }, loaded],
}

const gated = `      gates:
        approve: { prompt: Load this batch?, outputs: Approval }
`
function factoryYaml({ start = 'intake', intakeGates = gated, intakeTo = 'to: load', extra = '' } = {}) {
  return `schemaVersion: '0.2.0'
name: Write sample
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: lead
  start: { to: ${start} }
  stages:
    intake:
      worker: lead
      prompt: Read the request.
${intakeGates}      ${intakeTo}
    load:
      worker: helper
      prompt: Load the batch. This text documents the step.
      x-blackarc: { behavior: { use: push@1, with: { batch: { from: run.request, path: /prompt } } } }
      to: end
${extra}`
}

async function factory(t, options) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-write-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeBehaviorFactory(dir, factoryYaml(options))
  await writeBehavior(join(dir, 'behaviors'), { manifest: pushManifest, script: pushScript, fixtures })
  return dir
}

test('a write behavior loads only behind an unconditional human gate', async (t) => {
  const factoryLoaded = await loadFactory(await factory(t))
  assert.equal(factoryLoaded.blueprints[0].stages.find(({ id }) => id === 'load').behavior.manifest.effects, 'write')
  const rule = /Stage load: a write behavior must be reached only through an unconditional human gate/
  await assert.rejects(loadFactory(await factory(t, { intakeGates: '' })), new RegExp(rule.source + '.*intake has none'))
  await assert.rejects(loadFactory(await factory(t, { intakeGates: gated.replace('outputs: Approval', 'outputs: Approval, when: The batch is large.') })),
    new RegExp(rule.source + '.*intake has none'))
  await assert.rejects(loadFactory(await factory(t, { start: 'load' })), new RegExp(rule.source + '.*the start reaches it'))
  await assert.rejects(loadFactory(await factory(t, { intakeTo: `to:
        - { stage: load, when: The batch is ready. }
        - { stage: end, when: Nothing to load. }` })), new RegExp(rule.source + '.*a rejection at intake can still route onward'))
  await assert.rejects(loadFactory(await factory(t, { extra: `    review:
      worker: lead
      prompt: Review.
${gated}      x-blackarc: { rejectTo: load }
      to: end
` })), new RegExp(rule.source + '.*review rejects into it'))
})

async function startTarget() {
  const calls = []
  const server = createServer(async (request, response) => {
    // Ports are reused across parallel test files; a stray request from another test is not a write.
    if (request.method !== 'POST' || request.url !== '/load') return response.writeHead(404).end()
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    calls.push(body)
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ status: body.batch.includes('broken') ? 'refused' : 'loaded', rows: 3 }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { calls, url: 'http://127.0.0.1:' + server.address().port + '/load', close: () => new Promise((done) => server.close(done)) }
}

test('after approval the target receives the write once, and a stage retry does not send it again',
  { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
    const target = await startTarget()
    t.after(() => target.close())
    const dir = await factory(t)
    const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, '.data'), BSF_FACTORY_DIR: dir, BSF_PORT: '0',
      BSF_BEHAVIOR_RUNNERS: JSON.stringify({ 'behaviors-python': image }), BSF_RUNNER_IMAGES: JSON.stringify([image]),
      BSF_HTTP_TOOLS: JSON.stringify({ erp_load: { url: target.url, description: 'Load a batch',
        parameters: { type: 'object', additionalProperties: false, required: ['batch'], properties: { batch: { type: 'string' } } } } }) }))
    t.after(() => app.close())
    const post = (path, body) => fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const read = async (path) => (await post(path)).json()
    async function waitFor(path, status) {
      let current
      for (let attempt = 0; attempt < 400; attempt++) {
        current = await read(path)
        if (current.status === status) return current
        await delay(25)
      }
      assert.fail('Expected ' + status + ', got ' + current.status + ': ' + current.events?.at(-1)?.message)
    }

    const good = '/threads/' + (await (await post('/threads', { title: 'Load', prompt: 'batch-1' })).json()).id
    const waiting = await waitFor(good, 'waiting')
    assert.equal(target.calls.length, 0, 'nothing is written before the gate')
    await post(good + '/gate', { gateId: 'approve', decision: 'approve', instance: waiting.gate.instance })
    const done = await waitFor(good, 'completed')
    assert.deepEqual(target.calls, [{ batch: 'batch-1' }])
    assert.equal(done.data.find(({ name }) => name === 'load.result').value.rows, 3)
    assert.equal(done.events.find(({ type }) => type === 'behavior.finished').data.calls, 1)

    const bad = '/threads/' + (await (await post('/threads', { title: 'Load', prompt: 'broken-batch' })).json()).id
    const gate = await waitFor(bad, 'waiting')
    await post(bad + '/gate', { gateId: 'approve', decision: 'approve', instance: gate.gate.instance })
    const failed = await waitFor(bad, 'failed')
    assert.equal(target.calls.length, 2, 'the approved write was sent once')
    assert.equal((await post(bad + '/retry-stage', { attemptId: failed.retryStageId })).status, 202)
    await delay(50)
    const again = await waitFor(bad, 'failed')
    assert.notEqual(again.retryStageId, failed.retryStageId, 'the stage ran again')
    assert.equal(target.calls.length, 2, 'a stage retry does not send the write twice')
    assert.ok(again.events.some(({ type, data }) => type === 'behavior.writes' && data?.replayed === true))
  })

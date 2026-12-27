import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { behaviorFactoryYaml, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'

const image = await behaviorTestImage()

// worker -> behavior -> worker, with a gate on the last stage that can send the work back to the behavior.
const gatedReport = `    report:
      worker: helper
      prompt: Report the result.
      gates:
        approve: { prompt: Approve the result?, outputs: Approval }
      x-blackarc: { rejectTo: compute }
      to: end
`

async function start(t, env = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-behavior-stage-'))
  const factory = join(dir, 'factory')
  await writeBehaviorFactory(factory, behaviorFactoryYaml().replace(/    report:\n[\s\S]*$/, gatedReport))
  await writeBehavior(join(factory, 'behaviors'))
  const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0', ...env }))
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }) })
  const request = async (path, body) => (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json()
  async function waitFor(path, status) {
    let current
    for (let attempt = 0; attempt < 400; attempt++) {
      current = await request(path)
      if (current.status === status) return current
      if (current.status === 'failed') assert.fail(current.events.at(-1).message)
      await delay(25)
    }
    assert.fail('Expected ' + status + ', got ' + current.status)
  }
  return { request, waitFor }
}

test('a worker, behavior, worker factory runs the behavior for real in demo mode and reuses it on rework',
  { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
    const { request, waitFor } = await start(t, {
      BSF_BEHAVIOR_RUNNERS: JSON.stringify({ 'behaviors-python': image }), BSF_RUNNER_IMAGES: JSON.stringify([image]),
    })
    const started = await request('/threads', { title: 'Double it', prompt: 'Double 21.' })
    const path = '/threads/' + started.id
    const waiting = await waitFor(path, 'waiting')
    assert.deepEqual(waiting.outputs.map(({ stageId }) => stageId), ['intake', 'compute', 'report'])
    assert.equal(waiting.outputs[1].text, 'Doubled 21 to 42.')
    assert.equal(waiting.data.length, 1)
    const [record] = waiting.data
    assert.equal(record.name, 'compute.result')
    assert.equal(record.version, 1)
    assert.equal(record.producer, 'behavior')
    assert.equal(record.demo, false)
    assert.deepEqual(record.value, { status: 'ok', summary: 'Doubled 21 to 42.', value: 42 })
    assert.equal(record.behavior, 'double')
    assert.equal(record.behaviorVersion, '1.0.0')
    const finished = waiting.events.filter(({ type }) => type === 'behavior.finished')
    assert.equal(finished.length, 1)
    assert.equal(finished[0].data.exitCode, 0)
    assert.equal(finished[0].data.cached, false)
    assert.equal(finished[0].data.digest, record.digest)
    assert.ok(finished[0].data.durationMs >= 0)

    await request(path + '/gate', { gateId: 'approve', decision: 'reject', note: 'Run it again.', instance: waiting.gate.instance })
    const again = await waitFor(path, 'waiting')
    const reruns = again.events.filter(({ type }) => type === 'behavior.finished')
    assert.equal(reruns.length, 2)
    assert.equal(reruns[1].data.cached, true, 'same digest and same input reuse the saved result')
    assert.equal(again.data.length, 1, 'a cached result adds no version')
    await request(path + '/gate', { gateId: 'approve', decision: 'approve', instance: again.gate.instance })
    await waitFor(path, 'completed')
  })

test('without an approved runner a demo thread uses the first fixture and marks the record demo', async (t) => {
  const { request, waitFor } = await start(t)
  const started = await request('/threads', { title: 'Double it', prompt: 'Double 21.' })
  const waiting = await waitFor('/threads/' + started.id, 'waiting')
  const [record] = waiting.data
  assert.equal(record.demo, true)
  assert.deepEqual(record.value, { status: 'too_big', summary: 'Doubled 60 to 120.', value: 120 })
  assert.equal(waiting.events.find(({ type }) => type === 'behavior.finished').data.demo, true)
})

test('an image that is not approved is never used', async (t) => {
  const { request, waitFor } = await start(t, { BSF_BEHAVIOR_RUNNERS: JSON.stringify({ 'behaviors-python': 'unapproved/image:1' }) })
  const started = await request('/threads', { title: 'Double it', prompt: 'Double 21.' })
  const waiting = await waitFor('/threads/' + started.id, 'waiting')
  assert.equal(waiting.data[0].demo, true)
})

test('the behavior.finished event carries a short copy of the input for the trace view', async (t) => {
  const { request, waitFor } = await start(t)
  const started = await request('/threads', { title: 'Double it', prompt: 'Double 21.' })
  const waiting = await waitFor('/threads/' + started.id, 'waiting')
  const finished = waiting.events.find(({ type }) => type === 'behavior.finished')
  assert.equal(finished.data.input, '{"value":21}')
  assert.equal(finished.data.dataName, 'compute.result')
  assert.equal(finished.data.dataVersion, 1)
})

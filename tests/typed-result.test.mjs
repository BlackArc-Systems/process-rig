import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

const call = (name, args) => ({ tool_calls: [{ id: name + '-' + Math.random().toString(16).slice(2), function: { name, arguments: JSON.stringify(args) } }] })

const factoryYaml = `schemaVersion: '0.2.0'
name: Typed results
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: lead
  start: { to: classify }
  stages:
    classify:
      worker: lead
      prompt: Classify the request.
      x-blackarc: { produces: { name: kind, schema: schemas/kind.schema.json, demo: schemas/kind.demo.json } }
      to:
        - stage: answer
          when: A bug.
          x-blackarc: { if: { data: classify.kind, path: /category, equals: bug } }
        - stage: other
          when: Anything else.
          x-blackarc: { if: { data: classify.kind, path: /category, notEquals: bug } }
    answer:
      worker: helper
      prompt: Answer using the classification.
      x-blackarc: { reads: [classify.kind] }
      to: end
    other:
      worker: helper
      prompt: Handle other requests.
      to: end
`

async function setup(t, { model } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-typed-result-'))
  const factory = join(dir, 'factory')
  for (const [id, role] of [['lead', 'foreman'], ['helper', 'custom']]) {
    await mkdir(join(factory, 'workers', id), { recursive: true })
    await writeFile(join(factory, 'workers', id, 'worker.md'), `---\nworkerRole: ${role}\n---\nDo the stage.\n`)
  }
  await mkdir(join(factory, 'schemas'))
  await writeFile(join(factory, 'schemas', 'kind.schema.json'), JSON.stringify({ type: 'object', additionalProperties: false,
    required: ['category', 'note'], properties: { category: { enum: ['bug', 'feature'] }, note: { type: 'string' } } }))
  await writeFile(join(factory, 'schemas', 'kind.demo.json'), JSON.stringify({ category: 'feature', note: 'Demo classification.' }))
  await writeFile(join(factory, 'factory.yaml'), factoryYaml)
  let server
  const env = { BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0' }
  if (model) {
    server = createServer(async (request, response) => {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ choices: [{ message: model(body) }], usage: { prompt_tokens: 10, completion_tokens: 2 } }))
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    env.BSF_PROVIDERS = JSON.stringify({ fixture: { type: 'openai', baseUrl: 'http://127.0.0.1:' + server.address().port, defaultModel: 'fixture' } })
  }
  const app = await startServer(readConfig(env))
  t.after(async () => {
    await app.close()
    if (server) await new Promise((done) => server.close(done))
    await rm(dir, { recursive: true, force: true })
  })
  const request = async (path, body) => (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json()
  async function settle(id) {
    let current
    for (let attempt = 0; attempt < 300; attempt++) {
      current = await request('/threads/' + id)
      if (['completed', 'failed', 'waiting'].includes(current.status)) return current
      await delay(25)
    }
    assert.fail('Thread did not settle: ' + current.status)
  }
  return { request, settle }
}

function fixtureModel(seen) {
  return ({ messages, tools }) => {
    const system = messages[0].content
    const context = JSON.parse(messages[1].content)
    const last = messages.at(-1)
    if (system.includes('Classify the request.')) {
      seen.classifyTools = tools.map(({ function: entry }) => entry.name)
      const tries = messages.filter(({ role }) => role === 'tool').length
      if (context.title === 'valid') return call('submit_result', { category: 'bug', note: 'Crash on save.' })
      if (context.title === 'long') return call('submit_result', { category: 'bug', note: 'x'.repeat(12_000) })
      if (context.title === 'retry') return tries === 0 ? call('submit_result', { category: 'nope', note: 'x' })
        : call('submit_result', { category: 'bug', note: 'Second try.' })
      return call('submit_result', { category: 'maybe', note: 'Never valid.' })
    }
    if (system.includes('Answer using the classification.')) {
      seen.stageData = context.stageData
      return { content: 'Answered.' }
    }
    assert.notEqual(last.role, 'tool')
    return { content: 'Other.' }
  }
}

test('a valid typed result is saved with producer worker and routes in code; reads reach the next worker', async (t) => {
  const seen = {}
  const { request, settle } = await setup(t, { model: fixtureModel(seen) })
  const thread = await settle((await request('/threads', { title: 'valid', prompt: 'The app crashes.' })).id)
  assert.equal(thread.status, 'completed', thread.events.at(-1).message)
  assert.ok(seen.classifyTools.includes('submit_result'))
  const [record] = thread.data
  assert.equal(record.name, 'classify.kind')
  assert.equal(record.producer, 'worker')
  assert.deepEqual(record.value, { category: 'bug', note: 'Crash on save.' })
  assert.deepEqual(thread.outputs.map(({ stageId }) => stageId), ['classify', 'answer'])
  assert.deepEqual(seen.stageData, [{ name: 'classify.kind', version: 1, producer: 'worker', value: { category: 'bug', note: 'Crash on save.' } }])
  assert.ok(!thread.events.some(({ type }) => type === 'routing.finished'), 'no routing model call')
})

test('a long typed result is shown whole, so the page can lay it out', async (t) => {
  const { request, settle } = await setup(t, { model: fixtureModel({}) })
  const thread = await settle((await request('/threads', { title: 'long', prompt: 'The app crashes.' })).id)
  assert.equal(thread.status, 'completed', thread.events.at(-1).message)
  assert.deepEqual(JSON.parse(thread.outputs[0].text), thread.data[0].value)
})

test('a finished run starts again through the API', async (t) => {
  const { request, settle } = await setup(t)
  const first = await settle((await request('/threads', { title: 'demo', prompt: 'Anything.' })).id)
  assert.equal(first.canRunAgain, true)
  const again = await request('/threads/' + first.id + '/run-again', {})
  assert.ok(again.id && again.id !== first.id, JSON.stringify(again))
  assert.equal((await settle(again.id)).prompt, first.prompt)
})

test('an invalid typed result gets one retry with the error, then the stage fails', async (t) => {
  const seen = {}
  const { request, settle } = await setup(t, { model: fixtureModel(seen) })
  const retried = await settle((await request('/threads', { title: 'retry', prompt: 'The app crashes.' })).id)
  assert.equal(retried.status, 'completed', retried.events.at(-1).message)
  assert.equal(retried.data[0].value.note, 'Second try.')
  const failed = await settle((await request('/threads', { title: 'broken', prompt: 'The app crashes.' })).id)
  assert.equal(failed.status, 'failed')
  assert.match(failed.events.at(-1).message, /invalid typed result twice/)
  assert.equal(failed.data.length, 0)
})

test('in demo mode a typed stage saves its demo record', async (t) => {
  const { request, settle } = await setup(t)
  const thread = await settle((await request('/threads', { title: 'demo', prompt: 'Anything.' })).id)
  assert.equal(thread.status, 'completed', thread.events.at(-1).message)
  assert.equal(thread.data[0].demo, true)
  assert.deepEqual(thread.outputs.map(({ stageId }) => stageId), ['classify', 'other'])
})

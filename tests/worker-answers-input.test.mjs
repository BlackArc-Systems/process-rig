// x-blackarc.answerInputWith: a named worker answers another worker's request_input inside the running stage.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { answererFor } from '../apps/server/src/services/input-answers.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'

const call = (name, args) => ({ tool_calls: [{ id: name + '-' + Math.random().toString(16).slice(2), function: { name, arguments: JSON.stringify(args) } }] })
const ask = (question = 'Which rate?') => call('request_input', { question, reason: 'The source is missing it.' })
const decide = (extra) => call('submit_result', { answer: 'Use 6%.', why: 'The rate sheet says so.', confidence: 'high', flag: false, declined: false, ...extra })
const read = '\n      x-blackarc: { reads: [run.answers] }'

function factoryYaml({ setting = 'answerInputWith: decider', stage = '', tools = '' } = {}) {
  return `schemaVersion: '0.2.0'
name: Answers
repositories: []
workerDefaults: { model: auto }
x-blackarc:
  standaloneWorkers: []
  ${setting}
  ${tools}
blueprint:
  worker: lead
  start: { to: first }
  stages:
    first:
      worker: lead
      prompt: Open the work.${read}
      to: build
    build:
      worker: maker
      prompt: Build the thing.${stage}
      to: close
    close:
      worker: lead
      prompt: Write it up.${read}
      to: end
`
}

async function writeFactory(t, yaml, { decider = '', files = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-answers-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const factory = join(dir, 'factory')
  const all = {
    'factory.yaml': yaml,
    'workers/lead/worker.md': '---\nworkerRole: foreman\n---\nLead the run.\n',
    'workers/maker/worker.md': '---\nworkerRole: custom\n---\nMake things.\n',
    'workers/decider/worker.md': `---\nworkerRole: custom\n${decider}---\nDecide for the owner.\n`, ...files,
  }
  for (const [path, text] of Object.entries(all)) {
    await mkdir(dirname(join(factory, path)), { recursive: true })
    await writeFile(join(factory, path), text)
  }
  return { dir, factory }
}

// roles.maker(turn) and roles.decider(turn) script the two workers. The lead records what it reads and ends.
async function setup(t, { yaml = factoryYaml(), roles, ...options }) {
  const { dir, factory } = await writeFactory(t, yaml, options)
  const seen = { answers: [], deciders: [], starts: 0 }
  const model = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages, tools = [] } = JSON.parse(Buffer.concat(chunks))
    const system = messages[0].content
    const turn = { system, messages, context: JSON.parse(messages[1].content), last: messages.at(-1), tools: tools.map(({ function: item }) => item.name),
      results: messages.filter(({ role }) => role === 'tool').map(({ content }) => content) }
    let message
    if (system.includes('Decide for the owner.')) {
      seen.deciders.push(turn)
      message = await roles.decider(turn, seen)
    } else if (system.includes('Lead the run.')) {
      seen.answers.push(turn.context.stageData?.[0]?.value)
      message = { content: 'Noted.' }
    } else {
      if (turn.last.role === 'user') seen.starts += 1
      message = await roles.maker(turn, seen)
    }
    response.setHeader('Content-Type', 'application/json')
    if (!message) response.statusCode = 400
    response.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 7, completion_tokens: 3 } }))
  }).listen(0, '127.0.0.1')
  await once(model, 'listening')
  const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0',
    BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', baseUrl: 'http://127.0.0.1:' + model.address().port, defaultModel: 'fixture' } }) }))
  t.after(async () => { await app.close(); model.closeAllConnections(); await new Promise((done) => model.close(done)) })
  const request = (path, body) => fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const get = async (id) => (await request('/threads/' + id)).json()
  async function until(id, check) {
    let current
    for (let attempt = 0; attempt < 300; attempt++) {
      current = await get(id)
      if (check(current)) return current
      await delay(20)
    }
    assert.fail('Thread stopped at ' + current.status + ': ' + current.events.at(-1).message)
  }
  const settle = (id) => until(id, ({ status }) => ['completed', 'failed', 'waiting', 'needs-input', 'canceled'].includes(status))
  const start = async () => (await (await request('/threads', { title: 'Answers', prompt: 'Do the work.' })).json()).id
  return { request, until, settle, start, seen, get }
}
const types = (thread) => thread.events.map(({ type }) => type)
const askOnce = ({ results }) => results.length ? { content: 'Built with: ' + results[0] } : ask()

test('the loader resolves the setting on each worker stage and rejects a bad one', async (t) => {
  const load = async (options) => (await loadFactory((await writeFactory(t, factoryYaml(options))).factory)).blueprints[0].stages
    .map(({ answerInputWith }) => answerInputWith)
  const on = { worker: 'decider', pauseWhenFlagged: true }
  assert.deepEqual(await load(), [on, on, on])
  assert.deepEqual(await load({ setting: 'answerInputWith: { worker: decider, pauseWhenFlagged: false }' }), Array(3).fill({ ...on, pauseWhenFlagged: false }))
  assert.deepEqual(await load({ stage: '\n      x-blackarc: { answerInputWith: lead }' }), [on, { ...on, worker: 'lead' }, on])
  assert.deepEqual(await load({ stage: '\n      x-blackarc: { answerInputWith: operator }' }), [on, undefined, on])
  assert.deepEqual(await load({ setting: 'githubDelivery: manual' }), [undefined, undefined, undefined])
  await assert.rejects(load({ setting: 'answerInputWith: ghost' }), /factory\.yaml: x-blackarc\.answerInputWith.*ghost/)
  await assert.rejects(load({ stage: '\n      x-blackarc: { answerInputWith: ghost }' }), /build: x-blackarc\.answerInputWith.*ghost/)
  await assert.rejects(load({ setting: 'answerInputWith: { worker: decider, pause: true }' }), /answerInputWith/)
  await assert.rejects(load({ setting: 'answerInputWith: { worker: decider, pauseWhenFlagged: maybe }' }), /answerInputWith/)
  const scope = factoryYaml().replace('      prompt: Build the thing.\n',
    '      x-blackarc: { answerInputWith: decider }\n      start: { to: inner }\n      stages:\n        inner: { worker: decider, prompt: Inner., to: end }\n')
  await assert.rejects(writeFactory(t, scope).then(({ factory }) => loadFactory(factory)), /build: x-blackarc\.answerInputWith applies to worker stages/)
})

test('a question is answered in the running stage, recorded, and readable later', async (t) => {
  const { start, settle, seen } = await setup(t, { roles: { maker: askOnce, decider: () => decide() },
    yaml: factoryYaml({ tools: 'tools: [list_files, read_file, write_file, delete_file, verify, web_search, web_fetch]' }) })
  const thread = await settle(await start())
  assert.equal(thread.status, 'completed', thread.events.at(-1).message)
  assert.equal(seen.starts, 1)
  assert.equal(types(thread).includes('input.requested'), false)
  assert.match(thread.outputs[1].text, /Use 6%/)
  assert.match(thread.outputs[1].text, /decider/)
  assert.deepEqual(seen.deciders[0].tools, ['list_files', 'read_file', 'submit_result'])
  assert.equal(seen.deciders[0].context.question, 'Which rate?')
  assert.match(seen.deciders[0].system, /credential/)
  assert.doesNotMatch(seen.deciders[0].system, /Build the thing/)
  const answering = thread.events.find(({ type }) => type === 'input.answering').data
  const answered = thread.events.find(({ type }) => type === 'input.answered').data
  assert.deepEqual(answering, { inputId: answered.inputId, stageId: 'build', worker: 'maker', answeredBy: 'decider', question: 'Which rate?', reason: 'The source is missing it.' })
  assert.deepEqual(answered, { inputId: answered.inputId, stageId: 'build', worker: 'maker', answeredBy: 'decider', answer: 'Use 6%.',
    why: 'The rate sheet says so.', confidence: 'high', flag: false })
  assert.ok(thread.events.some(({ type, data }) => type === 'model.finished' && data.worker === 'decider' && data.inputTokens === 7))
  assert.ok(thread.models.decider)
  assert.deepEqual(seen.answers[0], [])
  const [record] = seen.answers[1]
  assert.deepEqual({ ...record, time: undefined }, { stageId: 'build', worker: 'maker', answeredBy: 'decider', question: 'Which rate?', answer: 'Use 6%.',
    why: 'The rate sheet says so.', confidence: 'high', flag: false, time: undefined })
  assert.ok(record.time)
  assert.equal(thread.answeredInputs.length, 1)
})

test('an unusable answer goes to the operator with the original question', async (t) => {
  const cases = {
    declined: [() => decide({ declined: true, answer: '' }), 'declined', undefined],
    flagged: [() => decide({ flag: true }), 'flagged', 'Use 6%.'],
    unsure: [() => decide({ confidence: 'low' }), 'flagged', 'Use 6%.'],
    invalid: [() => decide({ confidence: 'very' }), 'failed', undefined],
    failed: [() => null, 'failed', undefined],
  }
  await Promise.all(Object.entries(cases).map(([name, [decider, cause, unused]]) => t.test(name, async (t) => {
    const { start, settle, request, seen } = await setup(t, { roles: { decider,
      maker: ({ context }) => context.operatorInputs?.length ? { content: 'Built: ' + JSON.stringify(context.operatorInputs) } : ask() } })
    const id = await start()
    const paused = await settle(id)
    assert.equal(paused.status, 'needs-input')
    assert.equal(paused.inputRequest.question, 'Which rate?')
    assert.equal(paused.inputRequest.suggestion?.answer, unused)
    const escalated = paused.events.find(({ type }) => type === 'input.escalated').data
    assert.equal(escalated.cause, cause)
    assert.equal(escalated.inputId, paused.inputRequest.id)
    assert.equal((await request('/threads/' + id + '/input', { id: paused.inputRequest.id, response: 'Use 7%.' })).status, 202)
    const done = await settle(id)
    assert.equal(done.status, 'completed', done.events.at(-1).message)
    assert.match(done.outputs[1].text, /Use 7%/)
    assert.equal(seen.answers[1][0].answeredBy, 'operator')
    assert.equal(seen.answers[1][0].answer, 'Use 7%.')
  })))
})

test('with pauseWhenFlagged off, a flagged answer is used and marked', async (t) => {
  const { start, settle } = await setup(t, { yaml: factoryYaml({ setting: 'answerInputWith: { worker: decider, pauseWhenFlagged: false }' }),
    roles: { maker: askOnce, decider: () => decide({ confidence: 'low' }) } })
  const thread = await settle(await start())
  assert.equal(thread.status, 'completed')
  assert.equal(thread.answeredInputs[0].flag, true)
})

test('the seventh question gets an error and the answering worker does not run', async (t) => {
  const { start, settle, seen } = await setup(t, { roles: { decider: () => decide(),
    maker: ({ results }) => results.length < 7 ? ask('Question ' + results.length + '?') : { content: results.at(-1) } } })
  const thread = await settle(await start())
  assert.equal(thread.status, 'completed', thread.events.at(-1).message)
  assert.equal(seen.deciders.length, 6)
  assert.match(thread.outputs[1].text, /Tool error: .*reasonable choice/)
})

test('a retried stage already has the earlier answer', async (t) => {
  const { start, settle, request, seen } = await setup(t, { roles: { decider: () => decide(),
    maker: ({ context, results }) => context.operatorInputs?.length ? { content: 'Kept ' + JSON.stringify(context.operatorInputs) } : results.length ? { content: '' } : ask() } })
  const id = await start()
  const failed = await settle(id)
  assert.equal(failed.status, 'failed')
  assert.equal((await request('/threads/' + id + '/retry-stage', { attemptId: failed.retryStageId })).status, 202)
  const done = await settle(id)
  assert.equal(done.status, 'completed', done.events.at(-1).message)
  assert.equal(seen.deciders.length, 1)
  assert.match(done.outputs[1].text, /Use 6%.*"answeredBy":"decider"/)
})

test('parallel branches ask at once and neither starts again', async (t) => {
  const yaml = factoryYaml().replace('      prompt: Build the thing.\n', `      x-blackarc: { parallel: true }
      start: { to: left }
      stages:
        left: { worker: helper, prompt: Build left., to: end }
        right: { worker: helper, prompt: Build right., to: end }
`)
  let release
  const both = new Promise((done) => { release = done })
  const { start, settle, seen } = await setup(t, { yaml, files: { 'workers/helper/worker.md': '---\nworkerRole: custom\n---\nHelp.\n' }, roles: {
    maker: ({ system, results }) => results.length ? { content: results[0] } : ask(system.includes('left') ? 'Left?' : 'Right?'),
    async decider({ context }, seen) {
      if (seen.deciders.length === 2) release()
      await both
      return decide({ answer: 'For ' + context.question })
    } } })
  const thread = await settle(await start())
  assert.equal(thread.status, 'completed', thread.events.at(-1).message)
  assert.equal(seen.starts, 2)
  assert.deepEqual(thread.answeredInputs.map(({ stageId, answer }) => [stageId, answer]).sort(), [['left', 'For Left?'], ['right', 'For Right?']])
})

test('the operator keeps gates, a worker’s question to itself, and a cancel', async (t) => {
  await t.test('gate', async (t) => {
    const { start, settle } = await setup(t, { roles: { maker: askOnce, decider: () => decide() },
      yaml: factoryYaml({ stage: '\n      gates: { ok: { prompt: Ship it?, outputs: Approval } }' }) })
    const thread = await settle(await start())
    assert.equal(thread.status, 'waiting')
    assert.equal(thread.answeredInputs.length, 1)
  })
  await t.test('itself', async (t) => {
    const { start, settle, seen } = await setup(t, { yaml: factoryYaml({ setting: 'answerInputWith: maker' }), roles: { maker: askOnce, decider: () => decide() } })
    assert.equal((await settle(await start())).status, 'needs-input')
    assert.equal(seen.deciders.length, 0)
  })
  await t.test('cancel', async (t) => {
    const { start, until, request, get, seen } = await setup(t, { roles: { maker: askOnce, decider: () => new Promise(() => {}) } })
    const id = await start()
    await until(id, () => seen.deciders.length === 1)
    await request('/threads/' + id + '/cancel', {})
    await delay(150)
    const thread = await get(id)
    assert.equal(thread.status, 'canceled')
    assert.equal(thread.inputRequest ?? null, null)
    assert.equal(types(thread).some((type) => ['input.escalated', 'input.requested'].includes(type)), false)
  })
})

test('an answering worker that cannot run stops the thread at creation', async (t) => {
  const { request } = await setup(t, { decider: 'secrets: [TOKEN]\n', roles: {} })
  const response = await request('/threads', { title: 'Answers', prompt: 'Do the work.' })
  assert.equal(response.status, 422)
  assert.match((await response.json()).error, /secret/i)
})

test('a private or provider-limited workspace keeps its questions with the operator', () => {
  const decider = { id: 'decider' }
  const thread = { definition: { workers: [decider] }, modelSelection: { decider: { provider: 'cloud' } } }
  const stage = { id: 'build', worker: 'maker', answerInputWith: { worker: 'decider', pauseWhenFlagged: true }, workspaces: [{ id: 'notes' }] }
  const pick = (workspace, extra) => answererFor({ ...stage, ...extra }, thread, { workspaces: new Map([['notes', workspace]]) })
  assert.equal(pick({ private: false }), decider)
  assert.equal(pick({ private: true }), null)
  assert.equal(pick({}), null)
  assert.equal(pick({ private: false, providers: ['dgx'] }), null)
  assert.equal(pick({ private: false, providers: ['cloud'] }), decider)
  assert.equal(pick({ private: false }, { answerInputWith: undefined }), null)
})

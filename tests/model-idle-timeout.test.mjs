// One model call that hangs forever is a different risk from a long stage. Each request has an idle
// timeout that resets whenever bytes arrive, so a long streaming answer is never cut.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { chatgptPlan } from '../packages/model-providers/src/chatgpt-plan.mjs'
import { minute, nextCall, start, stubModel, tick } from './helpers/model-stub.mjs'

test('BSF_MODEL_IDLE_TIMEOUT_MINUTES defaults to 10 and cannot be turned off', () => {
  assert.equal(readConfig({}).modelIdleTimeoutMs, 10 * minute)
  assert.equal(readConfig({ BSF_MODEL_IDLE_TIMEOUT_MINUTES: '45' }).modelIdleTimeoutMs, 45 * minute)
  for (const value of ['0', '-3', '2.5', '1441']) {
    assert.throws(() => readConfig({ BSF_MODEL_IDLE_TIMEOUT_MINUTES: value }), /BSF_MODEL_IDLE_TIMEOUT_MINUTES/)
  }
})

test('a model call that sends nothing for the idle window fails, without a stage limit', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const calls = stubModel(t)
  const run = start({ modelIdleMs: 10 * minute })
  const outcome = assert.rejects(run, /sent no data for 10 minutes/)
  await nextCall(calls, 1)
  mock.timers.tick(9 * minute)
  await tick()
  mock.timers.tick(minute)
  await outcome
})

// A ChatGPT plan stream the test feeds by hand: one event per push, the stream errors on abort like fetch.
function handStream(init) {
  let feed
  const body = new ReadableStream({ start(controller) { feed = controller } })
  init.signal.addEventListener('abort', () => feed.error(init.signal.reason), { once: true })
  const encoder = new TextEncoder()
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    push: (event) => feed.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n')),
  }
}
const planProfile = { id: 'chatgpt-personal', apiKey: 'provisioned-fixture-token' }
const planMessages = [{ role: 'user', content: 'Write a long answer.' }]
const completed = { type: 'response.completed', response: { status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Long answer.' }] }] } }
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)) }

test('a streaming answer that keeps sending runs past two hours and is never cut', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  let stream
  const answer = chatgptPlan({ profile: planProfile, model: 'fixture-model', messages: planMessages, signal: new AbortController().signal,
    idleMs: 10 * minute, fetchImpl: async (_url, init) => (stream = handStream(init)).response })
  await settle()
  for (let step = 0; step < 30; step++) {
    mock.timers.tick(5 * minute)
    stream.push({ type: 'response.output_text.delta', delta: 'more ' })
    await settle()
  }
  stream.push(completed)
  assert.equal((await answer).message.content, 'Long answer.')
})

test('a streaming answer that goes silent for the idle window fails with a clear message', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  let stream
  const answer = chatgptPlan({ profile: planProfile, model: 'fixture-model', messages: planMessages, signal: new AbortController().signal,
    idleMs: 10 * minute, fetchImpl: async (_url, init) => (stream = handStream(init)).response })
  const outcome = assert.rejects(answer, /sent no data for 10 minutes/)
  await settle()
  stream.push({ type: 'response.created' })
  await settle()
  mock.timers.tick(10 * minute)
  await outcome
})

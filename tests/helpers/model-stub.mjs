// A model endpoint stub for runWorker tests: each call waits until the test answers it, and honors
// the abort signal like fetch. No network.
import assert from 'node:assert/strict'
import { runWorker } from '../../packages/harness-api/src/index.mjs'

export const minute = 60_000
export const tick = () => new Promise((resolve) => setImmediate(resolve))

export function stubModel(t) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    const call = { url: String(url), body: JSON.parse(init.body), answer(message) {
      resolve(new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }))
    } }
    if (init.signal.aborted) return reject(init.signal.reason)
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
    calls.push(call)
  })
  t.after(() => { globalThis.fetch = original })
  return calls
}

export const modelConfig = {
  profiles: new Map([['stub', { id: 'stub', type: 'openai', label: 'Stub', baseUrl: 'http://model.invalid/v1', configured: true,
    models: ['stub-model'], defaultModel: 'stub-model', maxOutputTokens: 4096, tokenField: 'max_tokens' }]]),
  roleModels: {}, roleProviders: {}, defaultProvider: 'stub',
}

export function start({ stage = {}, worker = {}, defaultTimeoutMinutes = null, modelIdleMs = 10 * minute, signal } = {}) {
  return runWorker({
    config: modelConfig, signal: signal ?? new AbortController().signal,
    worker: { id: 'lead', name: 'Lead', model: 'auto', automationLevel: 1, ...worker },
    stage: { id: 'work', name: 'Work', prompt: 'Work for a long time.', ...stage },
    thread: { title: 'Long job', prompt: 'Run it.', definition: { blueprints: [] }, state: { history: [] }, messages: [] },
    defaultTimeoutMinutes, modelIdleMs,
    onTrace() {}, onLifecycle() {},
  })
}

export const toolRound = (index) => ({ content: null, tool_calls: [{ id: 'call-' + index, type: 'function',
  function: { name: 'missing_tool', arguments: '{}' } }] })

export async function nextCall(calls, count) {
  for (let attempt = 0; attempt < 500 && calls.length < count; attempt++) await tick()
  assert.equal(calls.length, count, 'the worker should have made model call ' + count)
  return calls[count - 1]
}

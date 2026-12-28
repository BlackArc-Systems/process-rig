import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runWorker } from '../packages/harness-api/src/index.mjs'
import { checkWebUrl, chooseWebModel, webRequest } from '../packages/model-providers/src/web.mjs'
import { normalizeNetwork } from '../packages/factory-policy/src/index.mjs'
import { stageProviders } from '../apps/server/src/services/workspace-runtime.mjs'

const official = {
  anthropic: { id: 'claude-key', type: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'fixture-key', configured: true, models: [], defaultModel: 'claude-sonnet-5-6', maxOutputTokens: 4096 },
  openai: { id: 'openai-key', type: 'openai-responses', baseUrl: 'https://api.openai.com/v1', apiKey: 'fixture-key', configured: true, models: [], defaultModel: 'gpt', maxOutputTokens: 4096 },
  gemini: { id: 'gemini-key', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'fixture-key', configured: true, models: [], defaultModel: 'gemini-x', maxOutputTokens: 4096 },
  plan: { id: 'chatgpt-account', type: 'chatgpt-plan', baseUrl: 'https://api.openai.com/v1', apiKey: 'fixture-key', configured: true, models: ['plan-model'], defaultModel: 'plan-model' },
}
const local = { id: 'dgx', type: 'openai', baseUrl: 'http://dgx:4000/v1', configured: true, models: [], defaultModel: 'qwen', tokenField: 'max_tokens', maxOutputTokens: 4096 }
const config = (...profiles) => ({ profiles: new Map(profiles.map((profile) => [profile.id, profile])), roleModels: {}, roleProviders: {}, defaultProvider: profiles[0].id })

function stubFetch(t, reply) {
  const transport = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, options) => {
    const request = { url: String(url), body: JSON.parse(options.body) }
    requests.push(request)
    return reply(request, requests.length)
  }
  t.after(() => { globalThis.fetch = transport })
  return requests
}
const signal = () => AbortSignal.timeout(5000)
const search = (profile) => webRequest({ profile, model: profile.defaultModel }, { kind: 'search', query: 'newest release' }, signal())
const found = { type: 'message', content: [{ type: 'output_text', text: 'Version 9.', annotations: [{ type: 'url_citation', url: 'https://example.com/a', title: 'A' }] }] }

test('Claude search uses the hosted tool, continues a paused turn and returns cited sources', async (t) => {
  const requests = stubFetch(t, (_request, count) => Response.json(count === 1
    ? { stop_reason: 'pause_turn', content: [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }] }
    : { stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 2 }, content: [
      { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', url: 'https://example.com/a', title: 'A' }] },
      { type: 'text', text: 'Version 9.', citations: [{ type: 'web_search_result_location', url: 'https://example.com/a', title: 'A' }] }] }))
  const result = await search(official.anthropic)
  assert.equal(result.text, 'Version 9.')
  assert.deepEqual(result.sources, [{ url: 'https://example.com/a', title: 'A' }])
  assert.equal(requests[0].body.tools[0].type, 'web_search_20250305')
  assert.equal(requests[1].body.messages.at(-1).role, 'assistant')
})

test('Claude page reading is held to the one site, and a failed page is an error', async (t) => {
  let failed = false
  const requests = stubFetch(t, () => Response.json({ stop_reason: 'end_turn', content: [
    { type: 'web_fetch_tool_result', tool_use_id: 'f1', content: failed ? { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' }
      : { type: 'web_fetch_result', url: 'https://example.com/a' } }, { type: 'text', text: 'It says 9.' }] }))
  const read = () => webRequest({ profile: official.anthropic, model: 'm' }, { kind: 'fetch', url: 'https://example.com/a', question: 'Which version?' }, signal())
  assert.deepEqual(await read(), { text: 'It says 9.', sources: [{ url: 'https://example.com/a', title: '' }], usage: undefined })
  assert.deepEqual(requests[0].body.tools[0].allowed_domains, ['example.com'])
  assert.match(JSON.stringify(requests[0].body.messages), /https:\/\/example\.com\/a/)
  failed = true
  await assert.rejects(read(), /could not open the page/)
})

test('OpenAI, ChatGPT and Gemini searches return sources, and an answer without a search is refused', async (t) => {
  let searched = true
  const requests = stubFetch(t, ({ url }) => {
    if (url.includes('generativelanguage')) return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Version 9.' }] },
      ...(searched && { groundingMetadata: { webSearchQueries: ['q'], groundingChunks: [{ web: { uri: 'https://example.com/a', title: 'A' } }] } }) }] })
    const result = { status: 'completed', output: [...(searched ? [{ type: 'web_search_call' }] : []), found], usage: { input_tokens: 1, output_tokens: 1 } }
    return url.includes('stream') ? null : result && (requests.at(-1).body.stream
      ? new Response('data: ' + JSON.stringify({ type: 'response.completed', response: result }) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
      : Response.json(result))
  })
  for (const profile of [official.openai, official.plan, official.gemini]) {
    searched = true
    const result = await search(profile)
    assert.equal(result.text, 'Version 9.', profile.id)
    assert.deepEqual(result.sources, [{ url: 'https://example.com/a', title: 'A' }], profile.id)
    searched = false
    await assert.rejects(search(profile), /without searching the web/, profile.id)
  }
  const plan = requests.find(({ body }) => body.stream).body
  assert.deepEqual(plan.tools, [{ type: 'web_search' }])
  assert.equal(plan.store, false)
  assert.equal('max_output_tokens' in plan, false)
})

test('the worker model does its own web research when it can, else a signed-in account, within any provider limit', () => {
  const all = config(local, official.openai, official.plan)
  const own = { profile: official.openai, model: 'special' }
  assert.equal(chooseWebModel(all, own).model, 'special')
  assert.equal(chooseWebModel(all, { profile: local, model: 'qwen' }).profile.id, 'chatgpt-account')
  assert.equal(chooseWebModel(all, { profile: local, model: 'qwen' }, ['dgx', 'openai-key']).profile.id, 'openai-key')
  assert.equal(chooseWebModel(all, { profile: local, model: 'qwen' }, ['dgx']), null)
  assert.equal(chooseWebModel(config(local), { profile: local, model: 'qwen' }), null)
  assert.equal(chooseWebModel(config({ ...official.anthropic, baseUrl: 'https://gateway.example/v1' }), { profile: local, model: 'qwen' }), null)
  const limits = { workspaces: new Map([['a', { providers: ['dgx', 'x'] }], ['b', { providers: ['dgx'] }], ['c', {}]]) }
  assert.deepEqual(stageProviders({ workspaces: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }, limits), ['dgx'])
  assert.equal(stageProviders({ workspaces: [{ id: 'c' }] }, limits), null)
})

test('only public https pages can be read', () => {
  assert.equal(checkWebUrl('https://example.com/a?b=1').hostname, 'example.com')
  for (const url of ['http://example.com', 'https://localhost/x', 'https://10.0.0.1/', 'https://[::1]/', 'https://dgx/', 'https://dgx.tail1.ts.net/',
    'https://a:b@example.com', 'file:///etc/passwd', 'nonsense', 'https://127.1/', 'https://nas.local/']) assert.throws(() => checkWebUrl(url), /public https/, url)
})

// The worker runs on a local model; each web tool call goes to the connected account.
async function work(t, { tools, workerTools, network, webProviders, calls, profiles = [local, official.openai] }) {
  const requests = stubFetch(t, ({ url, body }) => {
    if (url.startsWith('http://dgx')) {
      const call = calls[body.messages.filter(({ role }) => role === 'tool').length]
      return Response.json({ choices: [{ message: call
        ? { content: null, tool_calls: [{ id: 'c' + body.messages.length, function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }
        : { content: 'Done.' } }] })
    }
    return Response.json({ status: 'completed', output: [{ type: 'web_search_call' }, found], usage: { input_tokens: 9, output_tokens: 4 } })
  })
  const traces = []
  const worker = { id: 'scout', name: 'Scout', model: 'auto', prompt: 'Research.', tools: workerTools }
  const stage = { id: 'research', worker: 'scout', prompt: 'Look it up.' }
  const output = await runWorker({ config: config(...profiles), worker, stage, signal: signal(), hooks: [], webProviders,
    thread: { title: 'T', prompt: 'P', blueprintId: 'b', state: { history: [] }, definition: { tools, blueprints: [{ id: 'b', stages: [] }],
      governance: { networkPolicy: network && normalizeNetwork(network) } } },
    onTrace: (type, data) => traces.push({ type, ...data }) })
  const asked = requests.filter(({ url }) => url.startsWith('http://dgx'))
  return { output, traces, asked, offered: (asked[0].body.tools ?? []).map(({ function: tool }) => tool.name),
    results: asked.at(-1).body.messages.filter(({ role }) => role === 'tool').map(({ content }) => content), web: requests.filter(({ url }) => !url.startsWith('http://dgx')) }
}

test('a worker on a local model searches the web through a connected account', async (t) => {
  const run = await work(t, { tools: ['read_file', 'web_search', 'web_fetch'], calls: [['web_search', { query: 'newest release' }]] })
  assert.equal(run.output, 'Done.')
  assert.ok(run.offered.includes('web_search') && run.offered.includes('web_fetch'))
  assert.match(run.asked[0].body.messages[0].content, /untrusted/)
  assert.doesNotMatch(run.asked[0].body.messages[0].content, /Web access is unavailable/)
  assert.deepEqual(JSON.parse(run.results[0]), { answer: 'Version 9.', sources: [{ url: 'https://example.com/a', title: 'A' }] })
  const trace = run.traces.find(({ name }) => name === 'web_search')
  assert.equal(trace.ok, true)
  assert.deepEqual(trace.web, { provider: 'openai-key', sources: 1, inputTokens: 9, outputTokens: 4 })
  assert.doesNotMatch(JSON.stringify(run.traces), /newest release/)
})

test('web tools stay off unless the factory lists them, a provider is allowed and the network policy permits', async (t) => {
  await t.test('not listed', async (t) => {
    const run = await work(t, { tools: ['read_file'], calls: [['web_search', { query: 'x' }]] })
    assert.equal(run.offered.includes('web_search'), false)
    assert.match(run.asked[0].body.messages[0].content, /Web access is unavailable/)
    assert.match(run.results[0], /unavailable/)
    assert.equal(run.web.length, 0)
  })
  await t.test('worker leaves it out', async (t) => {
    assert.deepEqual((await work(t, { tools: ['read_file', 'web_search'], workerTools: ['read_file'], calls: [] })).offered, ['read_file'])
  })
  await t.test('provider limit', async (t) => {
    assert.equal((await work(t, { tools: ['web_search'], webProviders: ['dgx'], calls: [] })).offered.length, 0)
  })
  await t.test('network policy', async (t) => {
    const run = await work(t, { tools: ['web_search', 'web_fetch'], network: { allowedHosts: ['example.com'] },
      calls: [['web_fetch', { url: 'https://other.example/x', question: 'q' }], ['web_fetch', { url: 'https://example.com/x', question: 'q' }]] })
    assert.deepEqual(run.offered, ['web_fetch'])
    assert.match(run.results[0], /network policy/)
    assert.match(run.results[1], /Version 9/)
    assert.equal(run.web.length, 1)
  })
})

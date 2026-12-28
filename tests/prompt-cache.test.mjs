import assert from 'node:assert/strict'
import { test } from 'node:test'
import { anthropic } from '../packages/model-providers/src/anthropic.mjs'
import { chatgptPlan } from '../packages/model-providers/src/chatgpt-plan.mjs'
import { conversationBlocks } from '../packages/model-providers/src/claude-code.mjs'
import { gemini } from '../packages/model-providers/src/gemini.mjs'
import { chat, responses } from '../packages/model-providers/src/openai.mjs'

const signal = new AbortController().signal
const call = (id) => ({ id, type: 'function', function: { name: 'read_file', arguments: '{}' } })
const first = [{ role: 'system', content: 'Rules.' }, { role: 'user', content: 'Request.' }]
const second = [...first, { role: 'assistant', content: null, tool_calls: [call('a'), call('b')] },
  { role: 'tool', tool_call_id: 'a', content: 'A' }, { role: 'tool', tool_call_id: 'b', content: 'B' }]
const other = [first[0], { role: 'user', content: 'Another request.' }]
const tools = [{ type: 'function', function: { name: 'read_file', description: 'Read', parameters: { type: 'object' } } }]
const stream = (response) => new Response('data: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })

test('Anthropic marks the fixed instructions and the newest block, and nothing in between', async () => {
  let body
  const send = async (request) => { body = request.body; return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }],
    usage: { input_tokens: 2, cache_read_input_tokens: 30, cache_creation_input_tokens: 4, output_tokens: 1 } } }
  const { usage } = await anthropic({ profile: { baseUrl: 'https://claude.example/v1' }, model: 'm', messages: second, tools, signal, send })
  const mark = { type: 'ephemeral' }
  assert.deepEqual(body.system, [{ type: 'text', text: 'Rules.', cache_control: mark }])
  assert.deepEqual(body.messages.at(-1).content.map((block) => block.cache_control), [undefined, mark])
  assert.equal(JSON.stringify(body).split('cache_control').length - 1, 2)
  assert.deepEqual(usage, { prompt_tokens: 36, completion_tokens: 1, cached_tokens: 30, cache_write_tokens: 4 })
})

test('the Claude account gets one block per turn, and earlier blocks never change', () => {
  const turns = (messages) => conversationBlocks(messages.filter(({ role }) => role !== 'system'))
  const before = turns(first)
  const after = turns(second)
  assert.equal(before.length, 1)
  assert.equal(after.length, 2, 'many tool results in one turn stay in one block')
  assert.deepEqual(after[0], before[0])
  assert.deepEqual(after.flatMap(({ text }) => JSON.parse(text)), second.slice(1))
})

test('OpenAI requests keep one cache key for a conversation and report cached tokens', async () => {
  const usageReply = { input_tokens: 50, output_tokens: 5, input_tokens_details: { cached_tokens: 40, cache_write_tokens: 8 } }
  const viaResponses = async (messages) => {
    let body
    const { usage } = await responses({ profile: { baseUrl: 'https://api.openai.com/v1' }, model: 'm', messages, tools, signal,
      send: async (request) => { body = request.body; return { output: [], usage: usageReply } } })
    return { key: body.prompt_cache_key, usage }
  }
  const viaPlan = async (messages) => {
    let body
    const { usage } = await chatgptPlan({ profile: { id: 'p', apiKey: 'token' }, model: 'm', messages, tools, signal,
      fetchImpl: async (_url, request) => { body = JSON.parse(request.body); return stream({ output: [], usage: usageReply }) } })
    return { key: body.prompt_cache_key, usage }
  }
  for (const run of [viaResponses, viaPlan]) {
    const { key, usage } = await run(first)
    assert.match(key, /^[0-9a-f]{32}$/)
    assert.equal((await run(second)).key, key)
    assert.notEqual((await run(other)).key, key)
    assert.deepEqual(usage, { prompt_tokens: 50, completion_tokens: 5, cached_tokens: 40, cache_write_tokens: 8 })
  }
})

test('Chat Completions adds cache fields only for services that document them', async () => {
  const run = async (baseUrl, model) => {
    let body
    const { usage } = await chat({ profile: { baseUrl, tokenField: 'max_tokens' }, model, messages: first, tools, signal, send: async (request) => {
      body = request.body
      return { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 9, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 7 } } }
    } })
    assert.deepEqual(usage, { prompt_tokens: 9, completion_tokens: 1, cached_tokens: 7 })
    return body
  }
  assert.ok((await run('https://api.openai.com/v1', 'm')).prompt_cache_key)
  const claude = await run('https://openrouter.ai/api/v1', 'anthropic/claude')
  assert.ok(claude.session_id)
  assert.deepEqual(claude.cache_control, { type: 'ephemeral' })
  assert.equal((await run('https://openrouter.ai/api/v1', 'openai/gpt')).cache_control, undefined)
  const local = await run('http://127.0.0.1:8000/v1', 'm')
  for (const field of ['prompt_cache_key', 'session_id', 'cache_control']) assert.equal(local[field], undefined)
})

test('Gemini reports the tokens its automatic cache served', async () => {
  const { usage } = await gemini({ profile: { baseUrl: 'https://g.example' }, model: 'm', messages: first, tools, signal,
    send: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }],
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2, cachedContentTokenCount: 15 } }) })
  assert.deepEqual(usage, { prompt_tokens: 20, completion_tokens: 2, cached_tokens: 15 })
})

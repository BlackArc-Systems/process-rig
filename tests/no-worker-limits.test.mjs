// A worker on a large job has no fixed cap on model calls, conversation size, tool calls or answer length.
// Cancel and x-blackarc.timeoutMinutes still stop it, and the model's own context window is the real bound.
import assert from 'node:assert/strict'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nextCall, start, stubModel, toolRound } from './helpers/model-stub.mjs'
import { chatgptPlan } from '../packages/model-providers/src/chatgpt-plan.mjs'
import { requestModel } from '../packages/model-providers/src/index.mjs'

const mebibyte = 1024 * 1024

test('a worker keeps going after 25 model calls', async (t) => {
  const calls = stubModel(t)
  const result = start()
  for (let round = 1; round <= 60; round += 1) (await nextCall(calls, round)).answer(toolRound(round))
  ;(await nextCall(calls, 61)).answer({ content: 'Finished.' })
  assert.equal(await result, 'Finished.')
})

test('a conversation of several megabytes goes to the model', async (t) => {
  const calls = stubModel(t)
  const result = start({ worker: { prompt: 'x'.repeat(3 * mebibyte) } })
  const call = await nextCall(calls, 1)
  assert.ok(JSON.stringify(call.body).length > 3 * mebibyte)
  call.answer({ content: 'Read it all.' })
  assert.equal(await result, 'Read it all.')
})

test('one turn can ask for many tools, and a long final answer is kept whole', async (t) => {
  const calls = stubModel(t)
  const result = start()
  const many = Array.from({ length: 40 }, (_, index) => toolRound(index).tool_calls[0])
  ;(await nextCall(calls, 1)).answer({ content: null, tool_calls: many })
  const second = await nextCall(calls, 2)
  assert.equal(second.body.messages.filter(({ role }) => role === 'tool').length, 40)
  const long = 'a'.repeat(200_000)
  second.answer({ content: long })
  assert.equal((await result).length, long.length)
})

test('cancel still stops a worker with no limits', async (t) => {
  const calls = stubModel(t)
  const cancel = new AbortController()
  const result = start({ signal: cancel.signal })
  await nextCall(calls, 1)
  cancel.abort()
  await assert.rejects(result)
})

const messages = [{ role: 'system', content: 'Work.' }, { role: 'user', content: 'y'.repeat(3 * mebibyte) }]

test('a ChatGPT account takes a large request and a long streamed answer', async () => {
  const text = 'z'.repeat(1000)
  const deltas = Array.from({ length: 4000 }, () => 'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: text }) + '\n\n')
  const done = 'data: ' + JSON.stringify({ type: 'response.completed', response: { status: 'completed',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] }] } }) + '\n\n'
  const { message } = await chatgptPlan({ profile: { id: 'plan', apiKey: 'fixture-token' }, model: 'fixture', messages, tools: [],
    fetchImpl: async (_url, { body }) => {
      assert.ok(body.length > 3 * mebibyte)
      return new Response(deltas.join('') + done, { headers: { 'Content-Type': 'text/event-stream' } })
    } })
  assert.equal(message.content, 'Done.')
})

async function claudeProgram(t, body) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-claude-stub-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const command = join(dir, 'claude')
  await writeFile(command, '#!' + process.execPath + '\n' + body)
  await chmod(command, 0o755)
  return { id: 'claude-account', type: 'claude-code', configured: true, command }
}

const tool = { type: 'function', function: { name: 'read_file', description: 'Read', parameters: { type: 'object' } } }

test('a Claude account may ask for many tools and stream a long answer', async (t) => {
  const profile = await claudeProgram(t, `
const schema = JSON.parse(process.argv[process.argv.indexOf('--json-schema') + 1])
if (schema.properties.tool_calls.maxItems !== undefined) process.exit(1)
const line = JSON.stringify({ type: 'stream_event', delta: 'd'.repeat(1000) }) + '\\n'
process.stdin.resume().on('end', async () => {
  for (let index = 0; index < 18000; index += 1) if (!process.stdout.write(line)) await new Promise((done) => process.stdout.once('drain', done))
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, structured_output: { content: 'Done.', tool_calls: [] } }) + '\\n')
})`)
  const { message } = await requestModel({ profile, model: 'opus' }, messages, [tool], new AbortController().signal)
  assert.equal(message.content, 'Done.')
})

test('a conversation that is too long for the model says so', async (t) => {
  const profile = await claudeProgram(t, `
process.stdin.resume().on('end', () => console.log(JSON.stringify({ type: 'result', is_error: true, result: 'Prompt is too long' })))`)
  await assert.rejects(requestModel({ profile, model: 'opus' }, messages, [tool], new AbortController().signal), /longer than the model.s context window/)
})

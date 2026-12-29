// A small factory (lead, maker, decider) on a scripted model endpoint, behind the real server.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readConfig } from '../../apps/server/src/config.mjs'
import { startServer } from '../../apps/server/src/index.mjs'

export const call = (name, args) => ({ tool_calls: [{ id: name + '-' + Math.random().toString(16).slice(2), function: { name, arguments: JSON.stringify(args) } }] })
export const ask = (question = 'Which rate?') => call('request_input', { question, reason: 'The source is missing it.' })
export const decide = (extra) => call('submit_result', { answer: 'Use 6%.', why: 'The rate sheet says so.', confidence: 'high', flag: false, declined: false, ...extra })
const read = '\n      x-blackarc: { reads: [run.answers] }'

export function factoryYaml({ setting = 'answerInputWith: decider', stage = '', tools = '' } = {}) {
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

export async function writeFactory(t, yaml, { decider = '', files = {} } = {}) {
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
export async function setup(t, { yaml = factoryYaml(), roles, env, config, ...options }) {
  const { dir, factory } = await writeFactory(t, yaml, options)
  const seen = { answers: [], leads: [], deciders: [], starts: 0 }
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
      seen.leads.push(turn)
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
  const open = () => startServer(Object.assign(readConfig({ BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0', ...env,
    BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', baseUrl: 'http://127.0.0.1:' + model.address().port, defaultModel: 'fixture' } }) }), config))
  let app = await open()
  const restart = async () => { await app.close(); app = await open() }
  t.after(async () => { await app.close(); model.closeAllConnections(); await new Promise((done) => model.close(done)) })
  const request = (path, body, method = 'POST') => fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const put = (path, body) => request(path, body, 'PUT')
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
  const settle = (id) => until(id, ({ status }) => ['completed', 'failed', 'waiting', 'needs-input', 'canceled', 'rejected'].includes(status))
  const start = async () => (await (await request('/threads', { title: 'Answers', prompt: 'Do the work.' })).json()).id
  return { dir, request, put, until, settle, start, seen, get, restart }
}

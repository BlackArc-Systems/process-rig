import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'
import { parse, stringify } from 'yaml'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { composioBindingsFor, normalizeComposioBindings, writeApproval } from '../packages/composio/src/index.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'

const sms = { slug: 'TWILIO_SEND_SMS', connectedAccountId: 'ca_sms', access: 'write', stages: ['send'],
  approval: { gate: 'approve-text' }, fixed: { from_number: '+15550001111', account_sid: 'AC1' } }
const reply = { ...sms, approval: { preapproved: { field: 'body', replyTo: 'to_number', texts: ['Which controls have you run?', 'Can you work 3:00 to 11:30?'] } } }
const approved = '# Text\n\n- to_number: +15552223333\n\n```text\nHi Luis. Come see the shop.\nReply STOP to opt out.\n```\n'

function manifest(binding, { level = 3 } = {}) {
  return {
    'factory.yaml': stringify({
      schemaVersion: '0.2.0', name: 'Texts', repositories: [], workerDefaults: { model: 'auto' },
      'x-blackarc': { composio: [binding] },
      blueprint: { worker: 'lead', start: { to: 'draft' }, stages: {
        draft: { worker: 'writer', prompt: 'Draft.', to: 'send', gates: { 'approve-text': { prompt: 'Approve?', outputs: 'A decision.' } } },
        send: { worker: 'sender', prompt: 'Send.', to: 'end' },
      } },
    }),
    'workers/lead/worker.md': '---\nworkerRole: foreman\n---\nLead.\n',
    'workers/writer/worker.md': '---\nworkerRole: implement\nx-blackarc: {automationLevel: 2}\n---\nWrite.\n',
    'workers/sender/worker.md': '---\nworkerRole: custom\nx-blackarc: {automationLevel: ' + level + '}\n---\nSend.\n',
  }
}

async function folder(t, files) {
  const directory = await mkdtemp(join(tmpdir(), 'processrig-composio-write-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true })
    await writeFile(join(directory, path), text)
  }
  return directory
}

test('write bindings need explicit access, stages, and an approval that fits the tool', () => {
  const [binding] = normalizeComposioBindings([sms])
  assert.deepEqual([binding.access, binding.stages, binding.approval], ['write', ['send'], { type: 'gate', gate: 'approve-text' }])
  assert.throws(() => normalizeComposioBindings([{ ...sms, access: undefined }]), /read-only/)
  assert.throws(() => normalizeComposioBindings([{ ...sms, access: 'read' }]), /read-only/)
  assert.throws(() => normalizeComposioBindings([{ ...sms, stages: undefined }]), /stage IDs/)
  assert.throws(() => normalizeComposioBindings([{ ...sms, approval: undefined }]), /needs approval/)
  assert.throws(() => normalizeComposioBindings([{ ...sms, approval: 'none' }]), /outside the factory/)
  assert.throws(() => normalizeComposioBindings([{ ...sms, fixed: { body: 'Hi' } }]), /not in fields/)
  assert.throws(() => normalizeComposioBindings([sms, reply]), /once per stage/)
  assert.throws(() => normalizeComposioBindings([{ ...sms, slug: 'GMAIL_SEND_EMAIL' }]), /approved write/)
  assert.equal(normalizeComposioBindings([sms, { ...reply, stages: ['screen'] }]).length, 2)
  const reads = normalizeComposioBindings([{ slug: 'TWILIO_LIST_MESSAGE', connectedAccountId: 'ca_sms', stages: ['screen'] }])
  assert.equal(composioBindingsFor(reads, 'send').length, 0)
  assert.equal(composioBindingsFor(reads, 'screen').length, 1)
})

test('the loader ties write access to real stages, gates, and worker automation levels', async (t) => {
  const load = async (...args) => loadFactory(await folder(t, manifest(...args)))
  const factory = await load(sms)
  assert.equal(factory.workers.find(({ id }) => id === 'sender').automationLevel, 3)
  await assert.rejects(load(sms, { level: 2 }), /automationLevel 3/)
  await assert.rejects(load(reply), /automationLevel 4/)
  await load(reply, { level: 4 })
  await assert.rejects(load(sms, { level: 5 }), /automationLevel must be/)
  await assert.rejects(load({ ...sms, stages: ['missing'] }), /unknown worker stage/)
  await assert.rejects(load({ ...sms, approval: { gate: 'missing' } }), /unknown gate/)
})

test('gate approval covers only the exact values of one approved file', () => {
  const [binding] = normalizeComposioBindings([sms])
  const other = approved.replace('+15552223333', '+15554445555').replace('Hi Luis', 'Hi Kyle')
  const thread = (decisions) => ({
    state: { history: [{ stageId: 'draft', decisions }] },
    artifactReviews: [{ id: 'r1', versions: [{ revision: 1, files: [{ text: approved }, { text: other }] }] }],
  })
  const yes = { gateId: 'approve-text', approved: true, reviewId: 'r1', revision: 1 }
  assert.equal(writeApproval(binding, thread([])), null)
  assert.equal(writeApproval(binding, thread([yes, { ...yes, approved: false }])), null)
  const check = writeApproval(binding, thread([yes]))
  const body = 'Hi Luis. Come see the shop.\nReply STOP to opt out.'
  check({ to_number: '+15552223333', body })
  for (const args of [
    { to_number: '+15554445555', body }, { to_number: '+1555222333', body },
    { to_number: '+15552223333', body: 'Hi Luis. Come see the shop.\nBring a friend.' },
    { to_number: '+15552223333', body: 'Hi Luis. Come see the shop.' }, { to_number: '+15552223333' },
    { to_number: '+15552223333', body: '' }, { to_number: '+15552223333', body: '# Text' }, { to_number: '+15552223333', body: '+15552223333' },
  ]) assert.throws(() => check(args), /one approved file/)
  // Other Markdown in the review is there to read and edit. Only the deliverable approves a value.
  const review = (path, more) => ({ ...thread([yes]), artifactReviews: [{ id: 'r1', ...more, versions: [{ revision: 1, files: [{ path, text: approved }] }] }] })
  assert.equal(writeApproval(binding, review('docs/notes.md')), null)
  for (const allowed of [review('deliverables/text.md'), review('docs/notes.md', { reviewFiles: ['docs/*.md'] })]) writeApproval(binding, allowed)({ to_number: '+15552223333', body })
})

test('preapproved texts only answer the person who wrote in, and never after an opt-out', () => {
  const [binding] = normalizeComposioBindings([reply])
  const thread = (summary) => ({ state: { history: [] }, eventContext: { summary, context: '"+15552223333"' } })
  const check = writeApproval(binding, thread('5AXIS'))
  check({ to_number: '+15552223333', body: 'Which controls have you run?' })
  assert.throws(() => check({ to_number: '+15559990000', body: 'Which controls have you run?' }), /sender of this event/)
  assert.throws(() => check({ to_number: '+15552223333', body: 'How old are you?' }), /preapproved texts/)
  assert.equal(writeApproval(binding, thread(' Stop. ')), null)
  assert.equal(writeApproval(binding, { state: { history: [] } }), null)
})

async function runtime(t, { accept = true, inbound } = {}) {
  const sent = []
  const results = []
  const offered = {}
  const model = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages, tools = [] } = JSON.parse(Buffer.concat(chunks))
    const role = /^(Lead|Write|Send)\./.exec(messages[0].content)?.[1]
    offered[role] = tools.map((tool) => tool.function)
    const last = messages.at(-1)
    if (last.role === 'tool') results.push(last.content)
    const turn = messages.filter((message) => message.role === 'tool').length
    const call = (name, args) => ({ content: null, tool_calls: [{ id: 'c' + turn, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
    const body = 'Hi Luis. Come see the shop.\nReply STOP to opt out.'
    const plan = {
      Write: [call('write_file', { path: 'deliverables/luis.md', content: approved })],
      Send: [
        call('TWILIO_SEND_SMS', { to_number: '+15552223333', body: 'Unapproved text' }),
        call('TWILIO_SEND_SMS', { to_number: '+15552223333', body, from_number: '+19998887777' }),
        call('TWILIO_SEND_SMS', { to_number: '+15552223333', body }),
        call('TWILIO_SEND_SMS', { to_number: '+15552223333', body }),
      ],
    }[role] ?? []
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message: plan[turn] ?? { content: 'Finished.' } }] }))
  })
  await new Promise((done) => model.listen(0, '127.0.0.1', done))
  const files = manifest(sms)
  if (inbound) {
    const source = parse(files['factory.yaml'])
    source['x-blackarc'].composio.push({ slug: 'TWILIO_LIST_MESSAGE', connectedAccountId: 'ca_sms', stages: ['draft'] })
    files['factory.yaml'] = stringify(source)
    files['automations/texts/automation.md'] = '---\n' + stringify({ triggers: [{ provider: 'cron', event: 'tick', filter: { schedule: '0 0 29 2 *', timezone: 'UTC' } }],
      stage: 'draft', 'x-blackarc': { enabled: true, poll: { kind: 'composio', tool: 'TWILIO_LIST_MESSAGE', arguments: {},
        itemsPath: 'messages', idPath: 'sid', titlePath: 'sid', promptPath: 'body', contextPath: 'from' } } }) + '---\nRead the text.\n'
  }
  const directory = await folder(t, files)
  const data = await mkdtemp(join(tmpdir(), 'processrig-composio-data-'))
  const config = readConfig({
    BSF_DATA_DIR: data, BSF_FACTORY_DIR: directory, BSF_PORT: '0', BSF_COMPOSIO_API_KEY: 'fixture-only',
    BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', baseUrl: 'http://127.0.0.1:' + model.address().port, defaultModel: 'fixture' } }),
  })
  config.composio.fetchImpl = async (url, options) => {
    if (url.pathname.endsWith('/connected_accounts/ca_sms')) return Response.json({ id: 'ca_sms', status: 'ACTIVE', toolkit: { slug: 'twilio' } })
    if (url.pathname.endsWith('/tools/TWILIO_SEND_SMS')) {
      return Response.json({ slug: 'TWILIO_SEND_SMS', version: 'fixture', toolkit: { slug: 'twilio' }, description: 'Send a text',
        input_parameters: { type: 'object', required: ['to_number', 'from_number', 'account_sid', 'body'],
          properties: Object.fromEntries(['to_number', 'from_number', 'account_sid', 'body'].map((name) => [name, { type: 'string' }])) } })
    }
    if (url.pathname.endsWith('/tools/TWILIO_LIST_MESSAGE')) {
      return Response.json({ slug: 'TWILIO_LIST_MESSAGE', version: 'fixture', toolkit: { slug: 'twilio' }, description: 'List texts',
        input_parameters: { type: 'object', properties: {} } })
    }
    if (url.pathname.endsWith('/execute/TWILIO_LIST_MESSAGE')) return Response.json({ successful: true, data: { messages: [inbound] } })
    sent.push(JSON.parse(options.body).arguments)
    return Response.json(accept ? { successful: true, data: { sid: 'SM1' } } : { successful: false, error: 'Rejected' })
  }
  let app
  t.after(async () => {
    await app?.close()
    await new Promise((done) => model.close(done))
    await rm(data, { recursive: true, force: true })
  })
  app = await startServer(config)
  const origin = 'http://127.0.0.1:' + app.server.address().port + '/api/v1/threads'
  const request = async (path, body) => {
    const response = await fetch(origin + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const value = await response.json()
    assert.ok(response.ok, JSON.stringify(value))
    return value
  }
  const until = async (id, status) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const thread = await request('/' + id)
      if (thread.status === status) return thread
      if (thread.status === 'failed') assert.fail(thread.events.at(-1).message)
      await wait(25)
    }
    assert.fail('The run did not reach ' + status)
  }
  const { id } = await request('', { title: 'Text Luis', prompt: 'Invite Luis.' })
  const paused = await until(id, 'waiting')
  assert.equal(sent.length, 0)
  assert.ok(!offered.Write.some(({ name }) => name === 'TWILIO_SEND_SMS'))
  if (inbound) {
    const polled = await fetch(origin.replace('/threads', '/factories/default/automations/texts/run'), { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{}' })
    assert.equal(polled.status, 200, await polled.text())
  }
  await request('/' + id + '/gate', { gateId: 'approve-text', decision: 'approve', instance: paused.gate.instance })
  return { thread: await until(id, 'completed'), sent, results, offered }
}

test('an approved run sends the approved text once with the operator settings', async (t) => {
  const { thread, sent, results, offered } = await runtime(t)
  const tool = offered.Send.find(({ name }) => name === 'TWILIO_SEND_SMS')
  assert.deepEqual(Object.keys(tool.parameters.properties), ['to_number', 'body'])
  assert.deepEqual(sent, [{ to_number: '+15552223333', body: 'Hi Luis. Come see the shop.\nReply STOP to opt out.',
    from_number: '+15550001111', account_sid: 'AC1' }])
  assert.match(results[1], /one approved file/)
  assert.match(results[2], /tool schema/)
  assert.match(results[4], /already made that exact change/)
  const events = thread.events.filter(({ type }) => type === 'connector.write')
  assert.equal(events.length, 1)
  assert.equal(events[0].data.approval, 'approve-text')
  assert.ok(!JSON.stringify(events).includes('+1555'))
})

test('a write the provider rejects can be tried again', async (t) => {
  const { thread, sent } = await runtime(t, { accept: false })
  assert.equal(sent.length, 2)
  assert.equal(thread.events.filter(({ type }) => type === 'connector.write_failed').length, 2)
})

test('an opt-out that arrives while a text waits for approval still blocks it', async (t) => {
  const { sent, results } = await runtime(t, { inbound: { sid: 'SM_stop', from: '+15552223333', body: 'STOP' } })
  assert.equal(sent.length, 0)
  assert.ok(results.some((result) => /opted out/.test(result)))
})

test('an ordinary inbound text or another number\'s opt-out does not block an approved text', async (t) => {
  for (const inbound of [
    { sid: 'SM_1', from: '+15552223333', body: 'Can I come by?' }, { sid: 'SM_2', from: '+15554445555', body: 'STOP' },
  ]) assert.equal((await runtime(t, { inbound })).sent.length, 1)
})

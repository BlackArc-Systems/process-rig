import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nextSchedule, normalizePoll, normalizeSchedules, scheduleSlot } from '../packages/automation/src/index.mjs'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

test('calendar triggers honor the configured timezone and match only the due minute', () => {
  const [schedule] = normalizeSchedules([{ provider: 'schedule', schedule: { cron: '0 9 * * MON-FRI' } }], {
    timezone: 'America/Chicago',
  })
  assert.equal(scheduleSlot(schedule, Date.parse('2026-12-25T15:00:32Z')), '2026-12-25T15:00:00.000Z')
  assert.equal(scheduleSlot(schedule, Date.parse('2026-12-25T15:01:00Z')), null)
  assert.equal(nextSchedule(schedule, Date.parse('2026-12-25T16:00:00Z')).toISOString(), '2026-12-28T15:00:00.000Z')
})

test('tool schedules create one thread per event across repeated polls and process restarts', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'processrig-schedule-'))
  let sourceRequests = 0
  const source = createServer((_request, response) => {
    sourceRequests += 1
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ issues: [{ key: 'LAB-7', title: 'Attachment intake', notes: 'Fixture evidence' }] }))
  })
  let runtime
  t.after(async () => {
    await runtime?.close()
    await new Promise((resolve) => source.close(resolve))
    await rm(folder, { recursive: true, force: true })
  })
  await new Promise((resolve) => source.listen(0, '127.0.0.1', resolve))
  const config = readConfig({
    BSF_DATA_DIR: folder, BSF_PORT: '0',
    BSF_HTTP_TOOLS: JSON.stringify({
      tickets: {
        url: 'http://127.0.0.1:' + source.address().port + '/tickets',
        description: 'List matching tickets', parameters: { type: 'object', properties: {} }, automationSafe: true,
      },
    }),
  })
  async function call(path, body, method = body ? 'POST' : 'GET') {
    const response = await fetch('http://127.0.0.1:' + runtime.server.address().port + '/api/v1' + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    })
    return { status: response.status, payload: await response.json() }
  }
  runtime = await startServer(config)
  assert.equal((await call('/factories', { id: 'scheduled', name: 'Scheduled work', template: 'aldc' })).status, 201)
  const manifest = '/factories/scheduled/source'
  const { payload: initial } = await call(manifest)
  initial.files['factory.yaml'] += '\n'
  initial.files['factory.yaml'] = initial.files['factory.yaml'].replace('x-blackarc:\n', 'x-blackarc:\n  customTools: [tickets]\n')
  const { payload: { revision } } = await call(manifest, initial, 'PUT')
  assert.ok(revision)
  const path = '/factories/scheduled/automations/jira-fixture'
  assert.equal((await call(path, {
    revision, name: 'Ticket checks', prompt: 'Summarize the matched issue alongside the task policy.',
    cron: '* * * * *', timezone: 'UTC', enabled: true, blueprintId: 'folio',
    poll: { kind: 'http', tool: 'tickets', itemsPath: 'issues', idPath: 'key' },
  }, 'PUT')).status, 200)
  const first = (await call(path + '/run', {})).payload
  const list = (await call('/threads?factory=scheduled')).payload.threads
  assert.equal(first.matched, 1)
  assert.equal(list.length, 1)
  assert.equal(list[0].title, 'Attachment intake')
  assert.ok(!JSON.stringify(list[0]).includes('Fixture evidence'))
  await runtime.close()
  runtime = await startServer(config)
  const second = (await call(path + '/run', {})).payload
  assert.equal(second.created, 0)
  assert.equal((await call('/threads?factory=scheduled')).payload.threads.length, 1)
  assert.ok(sourceRequests >= 2)
})

test('two automations share one Jira connection, each with its own filter', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'processrig-jira-filter-'))
  const asked = []
  const jira = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const { jql } = JSON.parse(body)
    asked.push(jql)
    const small = jql.includes('factory-small')
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ isLast: true, issues: [{ id: small ? '2' : '1', key: small ? 'LAB-2' : 'LAB-1', fields: { summary: small ? 'Small card' : 'Large card' } }] }))
  })
  let runtime
  t.after(async () => {
    await runtime?.close()
    await new Promise((resolve) => jira.close(resolve))
    await rm(folder, { recursive: true, force: true })
  })
  await new Promise((resolve) => jira.listen(0, '127.0.0.1', resolve))
  runtime = await startServer(readConfig({ BSF_DATA_DIR: folder, BSF_PORT: '0', BSF_EVENT_SOURCES: JSON.stringify({
    cards: { type: 'jira', url: 'http://127.0.0.1:' + jira.address().port, jql: 'labels = factory' } }) }))
  const origin = 'http://127.0.0.1:' + runtime.server.address().port + '/api/v1'
  const call = async (path, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(origin + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
    return { status: response.status, payload: await response.json() }
  }
  assert.equal((await call('/factories', { id: 'filters', name: 'Filters', template: 'aldc' })).status, 201)
  const { payload: source } = await call('/factories/filters/source')
  const automation = (extra) => '---\ndisplayName: Cards\ntriggers:\n  - {provider: schedule, event: cron_fired, schedule: {cron: "0 */6 * * *"}}\n' +
    'x-blackarc:\n  blueprintId: folio\n  eventSource: cards\n' + extra + '---\nWork on this card.\n'
  source.files['automations/large/automation.md'] = automation('')
  source.files['automations/small/automation.md'] = automation('  jql: labels = "factory-small"\n')
  const saved = await call('/factories/filters/source', source, 'PUT')
  assert.equal(saved.status, 200, JSON.stringify(saved.payload))
  for (const id of ['large', 'small']) assert.equal((await call('/factories/filters/automations/' + id + '/run', {})).payload.created, 1)
  assert.deepEqual(asked, ['labels = factory', 'labels = "factory-small"'])
  const { payload: { threads } } = await call('/threads?factory=filters')
  assert.deepEqual(threads.map(({ title }) => title).sort(), ['Large card', 'Small card'])
})

test('a Jira filter on an automation is bounded text and needs an event source', () => {
  assert.deepEqual(normalizePoll({ eventSource: 'cards', jql: ' labels = x ' }), { source: 'cards', jql: 'labels = x' })
  for (const extension of [{ jql: 'labels = x' }, { eventSource: 'cards', jql: '  ' }, { eventSource: 'cards', jql: 4 }, { eventSource: 'cards', jql: 'x'.repeat(4001) }]) {
    assert.throws(() => normalizePoll(extension), /Jira filter/)
  }
})

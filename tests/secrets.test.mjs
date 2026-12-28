import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { bindHttpTools } from '../packages/http-tools/src/index.mjs'

const parameters = { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false }

async function dataDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'bsf-secrets-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

// Echoes the credentials it receives, so a test sees what was sent and that it is redacted on the way back.
async function echoService(t) {
  const seen = []
  const server = createServer((request, response) => {
    seen.push(request.headers)
    request.resume()
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ auth: request.headers.authorization ?? null, key: request.headers['x-api-key'] ?? null }))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  return { url: 'http://127.0.0.1:' + server.address().port + '/lookup', seen }
}

async function start(t, env) {
  const config = readConfig({ BSF_PORT: '0', ...env })
  const app = await startServer(config)
  let open = true
  const close = async () => { if (open) { open = false; await app.close() } }
  t.after(close)
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const call = async (path, method = 'GET', body) => {
    const response = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  return { config, call, close }
}

test('a secret saved in Settings reaches HTTP tools by name at once and after a restart, and never comes back out', async (t) => {
  const service = await echoService(t)
  const env = { BSF_DATA_DIR: await dataDir(t), BSF_HTTP_TOOLS: JSON.stringify({
    by_token: { url: service.url, description: 'Bearer lookup', parameters, tokenEnv: 'QUOTE_TOKEN' },
    by_header: { url: service.url, description: 'Header lookup', parameters, headers: { 'X-Api-Key': '{{secrets.QUOTE_TOKEN}}' } },
  }) }
  const first = await start(t, env)
  const run = (config, id) => bindHttpTools(config.httpTools, [id])[0].execute({ id: '7' }, AbortSignal.timeout(5000))

  await assert.rejects(run(first.config, 'by_token'), /Add the secret QUOTE_TOKEN in Settings/)
  await assert.rejects(run(first.config, 'by_header'), /Add the secret QUOTE_TOKEN in Settings/)
  assert.equal(service.seen.length, 0)

  assert.equal((await first.call('/secrets/QUOTE_TOKEN', 'PUT', { value: 'fixture-secret-one' })).status, 200)
  assert.deepEqual(JSON.parse(await run(first.config, 'by_token')), { auth: 'Bearer [redacted]', key: null })
  assert.deepEqual(JSON.parse(await run(first.config, 'by_header')), { auth: null, key: '[redacted]' })
  assert.equal(service.seen[0].authorization, 'Bearer fixture-secret-one')
  assert.equal(service.seen[1]['x-api-key'], 'fixture-secret-one')

  const listed = await first.call('/secrets')
  assert.deepEqual(listed.body, { secrets: [{ name: 'QUOTE_TOKEN' }] })
  const stored = join(env.BSF_DATA_DIR, 'secrets.json')
  assert.doesNotMatch(await readFile(stored, 'utf8'), /fixture-secret|QUOTE_TOKEN/)
  assert.equal((await stat(stored)).mode & 0o777, 0o600)
  await first.close()

  const second = await start(t, env)
  await run(second.config, 'by_token')
  assert.equal(service.seen.at(-1).authorization, 'Bearer fixture-secret-one')
  assert.equal((await second.call('/secrets/QUOTE_TOKEN', 'DELETE')).status, 200)
  await assert.rejects(run(second.config, 'by_token'), /Add the secret QUOTE_TOKEN/)
})

test('a saved secret wins over the host environment, and removing it returns to the host value', async (t) => {
  const { config, call } = await start(t, { BSF_DATA_DIR: await dataDir(t), STUB_TOKEN: 'from-host' })
  assert.equal(config.secrets.get('STUB_TOKEN'), 'from-host')
  await call('/secrets/STUB_TOKEN', 'PUT', { value: 'from-settings' })
  assert.equal(config.secrets.get('STUB_TOKEN'), 'from-settings')
  assert.equal(config.hostSecret('STUB_TOKEN'), true)
  await call('/secrets/STUB_TOKEN', 'DELETE')
  assert.equal(config.secrets.get('STUB_TOKEN'), 'from-host')
  assert.equal(config.hostSecret('MISSING_ONE'), false)
})

test('secret names and values are checked, and errors never repeat the value', async (t) => {
  const { call } = await start(t, { BSF_DATA_DIR: await dataDir(t) })
  for (const name of ['lower_case', '9KEY', 'BSF_TOKEN', 'A'.repeat(65)]) {
    const result = await call('/secrets/' + name, 'PUT', { value: 'fixture-secret' })
    assert.equal(result.status, 400, name)
    assert.doesNotMatch(JSON.stringify(result.body), /fixture-secret/)
  }
  for (const value of ['', 'has space', 'line\nbreak', 7]) {
    assert.equal((await call('/secrets/GOOD_NAME', 'PUT', { value })).status, 400)
  }
  assert.equal((await call('/secrets/NOT_THERE', 'DELETE')).status, 404)
})

test('MCP servers, event sources and webhooks read saved secrets too', async (t) => {
  const { config, call } = await start(t, { BSF_DATA_DIR: await dataDir(t),
    BSF_MCP_SERVERS: JSON.stringify({ quotes: { url: 'http://127.0.0.1:9/mcp', tokenEnv: 'MCP_TOKEN', tools: ['lookup'] } }),
    BSF_EVENT_SOURCES: JSON.stringify({ orders: { type: 'json', url: 'http://127.0.0.1:9/events', tokenEnv: 'FEED_TOKEN' } }),
    BSF_WEBHOOK_SECRETS: JSON.stringify({ intake: 'INTAKE_TOKEN' }),
  })
  assert.throws(() => config.mcp.get('quotes').token, /Add the secret MCP_TOKEN/)
  assert.throws(() => config.eventSources.get('orders').authorization, /Add the secret FEED_TOKEN/)
  assert.equal(config.webhookSecrets.has('intake'), false)

  await call('/secrets/MCP_TOKEN', 'PUT', { value: 'mcp-value' })
  await call('/secrets/FEED_TOKEN', 'PUT', { value: 'feed-value' })
  await call('/secrets/INTAKE_TOKEN', 'PUT', { value: 'too-short' })
  assert.equal(config.webhookSecrets.has('intake'), false)
  await call('/secrets/INTAKE_TOKEN', 'PUT', { value: 'w'.repeat(24) })
  assert.equal(config.mcp.get('quotes').token, 'mcp-value')
  assert.equal(config.eventSources.get('orders').authorization, 'Bearer feed-value')
  assert.deepEqual(config.eventSources.get('orders').credentials, ['feed-value', 'Bearer feed-value', 'feed-value'])
  assert.equal(config.webhookSecrets.get('intake'), 'w'.repeat(24))
  assert.deepEqual([...config.webhookSecrets.values()], ['w'.repeat(24)])
})

test('HTTP tool headers accept secret references only in the approved form', () => {
  const read = (headers) => readConfig({ BSF_HTTP_TOOLS: JSON.stringify({ lookup: { url: 'https://api.example/x', description: 'x', parameters, headers } }) })
  assert.ok(read({ 'X-Api-Key': '{{secrets.KEY_ONE}}', Accept: 'application/json' }))
  for (const headers of [{ 'X-Api-Key': '{{secrets.lower}}' }, { 'Content-Type': 'text/plain' }, { Host: 'evil.example' }, { 'Bad Name': 'x' }, { A: 'x\ny' }, []]) {
    assert.throws(() => read(headers), /headers/)
  }
})

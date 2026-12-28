import assert from 'node:assert/strict'
import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { plainHttpAllowed } from '../packages/model-providers/src/address.mjs'
import { requestModel } from '../packages/model-providers/src/index.mjs'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' }
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function idToken(claims) {
  const text = encode({ alg: 'RS256', kid: 'fixture' }) + '.' + encode(claims)
  return text + '.' + createSign('RSA-SHA256').update(text).sign(privateKey).toString('base64url')
}
const grant = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'

async function start(t, { env = {}, openai } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'bsf-accounts-'))
  const transport = globalThis.fetch
  if (openai) globalThis.fetch = async (url, options) => {
    const target = new URL(url)
    return target.hostname.endsWith('openai.com') ? openai(target, options) : transport(url, options)
  }
  const config = readConfig({ BSF_DATA_DIR: dir, BSF_PORT: '0', ...env })
  let app = await startServer(config)
  t.after(async () => { globalThis.fetch = transport; await app.close(); await rm(dir, { recursive: true, force: true }) })
  const base = () => 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  return {
    dir, get config() { return config },
    async call(path, method = 'GET', body) {
      const response = await transport(base() + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) })
      return { status: response.status, body: await response.json() }
    },
    visit: (url) => transport(url),
  }
}

// A stand-in for auth.openai.com and the plan API. It checks PKCE and the values the docs require.
function openaiStub() {
  const state = { authorize: null, refreshes: 0, revoked: 0, nonce: null, sub: 'user-1', scope: grant, expires: 3600, refreshError: null }
  state.handle = async (url, options = {}) => {
    if (url.pathname === '/.well-known/jwks.json') return Response.json({ keys: [jwk] })
    if (url.pathname === '/v1/models') {
      state.modelAuth = options.headers.Authorization
      return Response.json({ models: [{ slug: 'plan-model', visibility: 'list' }] })
    }
    const form = new URLSearchParams(options.body)
    if (url.pathname.endsWith('/oauth/revoke')) { state.revoked += 1; return new Response('') }
    assert.equal(url.pathname, '/api/accounts/oauth/token')
    assert.equal(form.get('client_id'), 'oaiapp_fixture')
    assert.equal(form.get('resource'), 'https://api.openai.com/v1')
    if (form.get('grant_type') === 'refresh_token') {
      state.refreshes += 1
      if (state.refreshError) return Response.json({ error: state.refreshError }, { status: 400 })
      assert.equal(form.get('refresh_token'), 'refresh-' + (state.refreshes - 1))
      assert.equal(form.has('scope'), false)
      return Response.json({ access_token: 'access-' + state.refreshes, refresh_token: 'refresh-' + state.refreshes, expires_in: 3600, scope: state.scope })
    }
    assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), state.authorize.get('code_challenge'))
    assert.equal(form.get('redirect_uri'), state.authorize.get('redirect_uri'))
    return Response.json({ access_token: 'access-0', refresh_token: 'refresh-0', expires_in: state.expires, scope: state.scope,
      id_token: idToken({ iss: 'https://auth.openai.com', aud: 'oaiapp_fixture', sub: state.sub, email: 'person@example.com',
        exp: Math.floor(Date.now() / 1000) + 600, nonce: state.nonce ?? state.authorize.get('nonce') }) })
  }
  return state
}

async function begin(rig, stub) {
  const started = await rig.call('/model-accounts/chatgpt', 'POST', {})
  assert.equal(started.status, 200)
  const url = new URL(started.body.url)
  stub.authorize = url.searchParams
  const callback = new URL(url.searchParams.get('redirect_uri'))
  callback.search = new URLSearchParams({ code: 'fixture-code', state: url.searchParams.get('state'), client_id: 'oaiapp_fixture' })
  return { url, callback }
}

test('Sign in with ChatGPT registers, signs in through the loopback callback, refreshes and signs out', async (t) => {
  const stub = openaiStub()
  const rig = await start(t, { openai: stub.handle })
  const { url, callback } = await begin(rig, stub)
  assert.equal(url.origin + url.pathname, 'https://auth.openai.com/api/accounts/authorize')
  assert.equal(url.searchParams.get('client_id'), 'dynamic_agent_client')
  assert.equal(url.searchParams.get('agent_name_hint'), 'ProcessRig')
  assert.equal(url.searchParams.get('scope'), grant)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.match(url.searchParams.get('ext_agent_host_id'), /^urn:uuid:/)
  assert.equal(callback.hostname, '127.0.0.1')
  assert.equal(callback.pathname, '/auth/callback')

  stub.expires = 60
  const page = await rig.visit(callback)
  assert.equal(page.status, 200)
  assert.doesNotMatch(await page.text(), /access-|refresh-|fixture-code/)
  const { body } = await rig.call('/model-accounts')
  assert.equal(body.chatgpt.connected, true)
  assert.equal(body.chatgpt.email, 'person@example.com')
  assert.doesNotMatch(JSON.stringify(body), /access-|refresh-/)
  const listed = (await rig.call('/providers')).body.providers.find(({ id }) => id === 'chatgpt-account')
  assert.equal(listed.defaultModel, 'plan-model')
  assert.doesNotMatch(await readFile(join(rig.dir, 'model-accounts.json'), 'utf8'), /access-|refresh-|person@/)

  // The token is near its end, so parallel requests share one refresh and use the new token.
  const discover = () => rig.call('/providers/chatgpt-account/discover', 'POST', {})
  stub.refreshes = 0
  const results = await Promise.all([discover(), discover(), discover()])
  assert.deepEqual(results.map(({ status }) => status), [200, 200, 200])
  assert.equal(stub.refreshes <= 1, true)
  assert.equal(stub.modelAuth, 'Bearer access-1')

  assert.equal((await rig.call('/model-accounts/chatgpt', 'DELETE')).body.chatgpt.connected, false)
  assert.equal(stub.revoked, 1)
  assert.equal((await rig.call('/providers')).body.providers.some(({ id }) => id === 'chatgpt-account'), false)

  // A later sign-in reuses the issued client and must be the same person.
  const again = await begin(rig, stub)
  assert.equal(again.url.searchParams.get('client_id'), 'oaiapp_fixture')
  assert.equal(again.url.searchParams.has('agent_name_hint'), false)
  assert.equal(again.url.searchParams.get('ext_agent_host_id'), url.searchParams.get('ext_agent_host_id'))
  stub.sub = 'someone-else'
  const wrong = await rig.call('/model-accounts/chatgpt', 'PUT', { callbackUrl: String(again.callback) })
  assert.equal(wrong.status, 422)
  assert.equal(wrong.body.error.includes('different account'), true)
})

test('a pasted callback address completes sign-in, and bad callbacks are refused', async (t) => {
  const stub = openaiStub()
  const rig = await start(t, { openai: stub.handle })
  const finish = (url) => rig.call('/model-accounts/chatgpt', 'PUT', { callbackUrl: String(url) })
  assert.equal((await finish('http://127.0.0.1:1/auth/callback?code=a&state=b')).status, 409)

  const forged = (await begin(rig, stub)).callback
  forged.searchParams.set('state', 'forged')
  assert.equal((await finish(forged)).status, 400)

  stub.nonce = 'replayed'
  assert.equal((await finish((await begin(rig, stub)).callback)).status, 422)
  stub.nonce = null
  stub.scope = 'openid profile email'
  assert.match((await finish((await begin(rig, stub)).callback)).body.error, /did not allow/)
  assert.equal((await rig.call('/model-accounts')).body.chatgpt.connected, false)

  stub.scope = grant
  assert.equal((await finish((await begin(rig, stub)).callback)).body.chatgpt.connected, true)
})

test('an ended ChatGPT session asks for a new sign-in', async (t) => {
  const stub = openaiStub()
  const rig = await start(t, { openai: stub.handle })
  stub.expires = 60
  stub.refreshError = 'invalid_grant'
  const { callback } = await begin(rig, stub)
  await rig.call('/model-accounts/chatgpt', 'PUT', { callbackUrl: String(callback) })
  const result = await rig.call('/providers/chatgpt-account/discover', 'POST', {})
  assert.notEqual(result.status, 200)
  assert.equal((await rig.call('/model-accounts')).body.chatgpt.connected, false)
})

// A stand-in for the official program. It records how it was started and replies from a script.
async function claudeStub(t, reply) {
  const dir = await mkdtemp(join(tmpdir(), 'bsf-claude-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'claude')
  await writeFile(path, `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'person@example.com' })); process.exit(0) }
const file = args[args.indexOf('--system-prompt-file') + 1]
fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args, system: fs.readFileSync(file, 'utf8'), input: fs.readFileSync(0, 'utf8'), env: process.env }))
for (const line of ${JSON.stringify(reply)}) console.log(JSON.stringify(line))
`)
  await chmod(path, 0o755)
  return { path, seen: async () => JSON.parse(await readFile(join(dir, 'seen.json'), 'utf8')) }
}

test('a connected Claude account runs worker turns through the official program with its own tools off', async (t) => {
  const claude = await claudeStub(t, [{ type: 'system' }, { type: 'result', subtype: 'success', is_error: false,
    structured_output: { content: 'Reading it.', tool_calls: [{ name: 'read_file', arguments: '{"path":"a.txt"}' }] },
    usage: { input_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 0, output_tokens: 3 } }])
  process.env.ANTHROPIC_API_KEY = 'must-not-leak'
  t.after(() => { delete process.env.ANTHROPIC_API_KEY })
  const rig = await start(t, { env: { BSF_CLAUDE_PATH: claude.path } })
  const before = (await rig.call('/model-accounts')).body.claude
  assert.deepEqual(before, { connected: false, installed: true, signedIn: true, plan: 'max' })
  assert.equal((await rig.call('/model-accounts/claude', 'POST', {})).body.claude.connected, true)
  const profile = rig.config.model.profiles.get('claude-account')
  const tools = [{ type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object' } } }]
  const { message, usage } = await requestModel({ profile, model: 'sonnet' }, [
    { role: 'system', content: 'You are Rivet.' }, { role: 'user', content: 'Read a.txt' },
  ], tools, AbortSignal.timeout(10_000))
  assert.equal(message.content, 'Reading it.')
  assert.equal(message.tool_calls[0].function.name, 'read_file')
  assert.equal(message.tool_calls[0].function.arguments, '{"path":"a.txt"}')
  assert.deepEqual(usage, { prompt_tokens: 12, completion_tokens: 3, cached_tokens: 7, cache_write_tokens: 0 })
  const seen = await claude.seen()
  assert.equal(seen.args[seen.args.indexOf('--tools') + 1], '')
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence']) assert.ok(seen.args.includes(flag), flag)
  assert.match(seen.system, /You are Rivet\./)
  assert.match(seen.system, /read_file/)
  assert.match(seen.input, /Read a\.txt/)
  assert.equal(seen.env.ANTHROPIC_API_KEY, undefined)
  assert.equal((await rig.call('/model-accounts/claude', 'DELETE')).body.claude.connected, false)
  assert.equal(rig.config.model, null)
})

test('Claude program errors are plain and a made-up tool is refused', async (t) => {
  const run = async (reply) => {
    const claude = await claudeStub(t, reply)
    return requestModel({ model: 'sonnet', profile: { id: 'claude-account', type: 'claude-code', configured: true, command: claude.path } },
      [{ role: 'user', content: 'x' }], [], AbortSignal.timeout(10_000))
  }
  await assert.rejects(run([]), /did not return a result/)
  await assert.rejects(run([{ type: 'result', is_error: true, result: 'Not logged in · Please run /login' }]), /claude auth login/)
  await assert.rejects(run([{ type: 'result', is_error: false, structured_output: { content: '', tool_calls: [{ name: 'rm', arguments: '{}' }] } }]), /invalid tool call/)
  const missing = { id: 'claude-account', type: 'claude-code', configured: true, command: '/nonexistent/claude' }
  await assert.rejects(requestModel({ model: 'sonnet', profile: missing }, [{ role: 'user', content: 'x' }], [], AbortSignal.timeout(5000)), /Install Claude Code/)
})

test('a LiteLLM or other compatible server can be added by address, with or without a key', async (t) => {
  const rig = await start(t)
  const add = (body) => rig.call('/provider-credentials', 'POST', { template: 'builtin-compatible', ...body })
  assert.equal((await add({ id: 'no-address' })).status, 400)
  assert.equal((await add({ id: 'public', baseUrl: 'http://models.example.com/v1' })).status, 400)
  assert.equal((await add({ id: 'with-login', baseUrl: 'https://a:b@models.example.com' })).status, 400)
  const added = await add({ id: 'dgx', label: 'DGX', baseUrl: 'http://dgx.tail1234.ts.net:4000', defaultModel: 'local/qwen' })
  assert.equal(added.status, 201)
  assert.equal(added.body.baseUrl, 'http://dgx.tail1234.ts.net:4000/v1')
  const profile = rig.config.model.profiles.get('dgx')
  assert.equal(profile.type, 'openai')
  assert.equal(profile.apiKey, undefined)
  assert.equal(profile.configured, true)
  assert.equal(profile.tokenField, 'max_tokens')
  assert.equal((await rig.call('/provider-credentials/dgx', 'PUT', { apiKey: 'sk-fixture' })).status, 200)
  assert.equal(rig.config.model.profiles.get('dgx').apiKey, 'sk-fixture')
  assert.equal(rig.config.model.profiles.get('dgx').baseUrl, 'http://dgx.tail1234.ts.net:4000/v1')
  assert.equal((await rig.call('/provider-credentials', 'POST', { id: 'claude-account', template: 'builtin-openai', apiKey: 'k' })).status, 409)
})

test('plain HTTP is allowed only on this machine, a private network or a tailnet', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', '100.64.0.1', '100.127.255.254', '10.1.2.3', '192.168.1.9', '172.16.0.4', 'dgx', 'dgx.tail1234.ts.net', '[fd7a:115c:a1e0::1]']) {
    assert.equal(plainHttpAllowed(host), true, host)
  }
  for (const host of ['example.com', '8.8.8.8', '100.128.0.1', '172.32.0.1', 'evil-ts.net', 'ts.net.example.com', '[2606:4700::1]']) {
    assert.equal(plainHttpAllowed(host), false, host)
  }
})

test('a new provider does not take over as the default, and the choice survives a restart', async (t) => {
  const claude = await claudeStub(t, [])
  const dir = await mkdtemp(join(tmpdir(), 'bsf-default-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const run = async (use) => {
    const app = await startServer(readConfig({ BSF_DATA_DIR: dir, BSF_PORT: '0', BSF_CLAUDE_PATH: claude.path }))
    const call = async (path, method = 'GET', body) => (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path,
      { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) })).json()
    const current = async () => (await call('/providers')).defaultProvider
    try { await use(call, current) } finally { await app.close() }
  }
  await run(async (call, current) => {
    await call('/model-accounts/claude', 'POST', {})
    await call('/provider-credentials', 'POST', { id: 'dgx', template: 'builtin-compatible', baseUrl: 'http://dgx:4000', defaultModel: 'm' })
    assert.equal(await current(), 'claude-account')
  })
  await run(async (call, current) => {
    assert.equal(await current(), 'claude-account')
    assert.match((await call('/providers/default', 'PUT', { id: 'missing' })).error, /not found/)
    assert.equal((await call('/providers/default', 'PUT', { id: 'dgx' })).defaultProvider, 'dgx')
  })
  await run(async (call, current) => {
    assert.equal(await current(), 'dgx')
    await call('/provider-credentials/dgx', 'DELETE')
    assert.equal(await current(), 'claude-account')
  })
})

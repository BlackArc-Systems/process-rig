import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

const files = {
  'factory.yaml': `schemaVersion: "0.2.0"
name: MCP release review
repositories: []
workerDefaults:
  model: auto
blueprint:
  worker: reviewer
  start: {to: review}
  stages:
    review:
      worker: reviewer
      prompt: Review the release evidence.
      outputs: A brief review.
      gates:
        approve:
          prompt: Is this ready?
          outputs: Approved handoff.
      to: end
`,
  'workers/reviewer/worker.md': '---\nworkerRole: foreman\ndescription: Reviews a release.\n---\nReport any gaps.\n',
}

test('local stdio MCP validates and revises a factory, then runs it up to the operator gate', { timeout: 30_000 }, async () => {
  const data = await mkdtemp(join(tmpdir(), 'processrig-local-mcp-'))
  const token = 'separate-test-mcp-token-123456'
  const runtime = await startServer(readConfig({
    BSF_PORT: '0', BSF_DATA_DIR: data, BSF_TOKEN: 'test-operator-token-123456', BSF_MCP_TOKEN: token,
  }))
  const url = 'http://127.0.0.1:' + runtime.server.address().port
  const client = new Client({ name: 'mcp-test', version: '1' }, { versionNegotiation: { mode: 'legacy' } })
  const transport = new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL('../apps/mcp/src/index.mjs', import.meta.url))],
    env: { PROCESSRIG_URL: url, PROCESSRIG_MCP_TOKEN: token },
  })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    assert.ok(tools.some(({ name }) => name === 'start_run'))
    assert.ok(!tools.some(({ name }) => name.includes('approve')))
    const resource = await client.readResource({ uri: 'processrig://guide/map' })
    assert.match(resource.contents[0].text, /Open Factory Spec/)

    async function call(name, args, failure) {
      const result = await client.callTool({ name, arguments: args })
      const text = result.content[0].text
      if (failure) {
        assert.equal(result.isError, true)
        assert.match(text, failure)
        return
      }
      assert.ok(!result.isError, text)
      return JSON.parse(text)
    }

    const factoryId = 'mcp-review'
    await call('validate_factory', { files: { 'factory.yaml': 'name: missing spec version' } }, /422/)
    const validated = await call('validate_factory', { files })
    assert.equal(validated.valid, true)
    assert.ok(!(await call('list_factories', {})).factories.some(({ id }) => id === factoryId))
    assert.equal((await call('create_factory', { factoryId, files })).id, factoryId)
    const source = await call('get_factory_source', { factoryId })
    const revised = await call('update_factory', {
      factoryId, revision: source.revision, files: { 'workers/reviewer/worker.md': files['workers/reviewer/worker.md'] + 'Record evidence.\n' },
    })
    assert.notEqual(revised.revision, source.revision)
    await call('update_factory', { factoryId, revision: source.revision, files }, /source changed/i)

    const factory = await call('get_factory', { factoryId })
    assert.equal(factory.mode, 'demo')
    const { id: runId } = await call('start_run', {
      factoryId, blueprintId: factory.blueprints[0].id, title: 'Review release', prompt: 'Review the candidate notes.',
    })
    let run
    for (let attempt = 0; attempt < 40; attempt++) {
      run = await call('get_run', { runId })
      if (run.status === 'waiting') break
      await delay(50)
    }
    assert.equal(run.status, 'waiting')
    assert.ok(run.gate)
    assert.ok((await call('read_run_review', { runId })).id)
    assert.equal((await call('list_runs', { factoryId })).runs[0].id, runId)

    for (const [path, method] of [
      ['/threads/' + runId + '/gate', 'POST'], ['/threads/' + runId + '?reveal=1', 'GET'], ['/secrets', 'GET'],
    ]) {
      const denied = await fetch(url + '/api/v1' + path, { method, headers: { Authorization: 'Bearer ' + token } })
      assert.equal(denied.status, 403)
    }
    assert.equal((await call('cancel_run', { runId })).status, 'canceled')
  } finally {
    await client.close()
    await runtime.close()
    await rm(data, { recursive: true, force: true })
  }
})

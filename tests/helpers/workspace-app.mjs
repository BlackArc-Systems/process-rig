// A ProcessRig instance for workspace tests: a temp data dir, bound host folders, a scripted model,
// the behaviors Python image. Never the service, never a real folder of the operator.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readConfig } from '../../apps/server/src/config.mjs'
import { startServer } from '../../apps/server/src/index.mjs'

export async function tempFolder(t, prefix = 'processrig-ws-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

export async function writeFiles(root, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
}

// respond(messages, body) returns the assistant message for one model call. Default: finish at once.
export async function scriptedModel(t, respond = () => ({ content: 'Done.' })) {
  const requests = []
  const model = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    requests.push(body)
    const message = await respond(body.messages, body)
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
  }).listen(0, '127.0.0.1')
  await once(model, 'listening')
  t.after(() => { model.closeAllConnections(); return new Promise((done) => model.close(done)) })
  return { requests, url: 'http://127.0.0.1:' + model.address().port }
}

export async function startWorkspaceApp(t, { factoryDir, dataDir, workspaces, image, model, env = {} }) {
  const app = await startServer(readConfig({ BSF_DATA_DIR: dataDir, BSF_FACTORY_DIR: factoryDir, BSF_PORT: '0',
    BSF_WORKSPACES: JSON.stringify(workspaces),
    ...(model && { BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', baseUrl: model.url, defaultModel: 'fixture' } }) }),
    ...(image && { BSF_BEHAVIOR_RUNNERS: JSON.stringify({ 'behaviors-python': image }), BSF_RUNNER_IMAGES: JSON.stringify([image]) }),
    ...env }))
  t.after(() => app.close())
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })
  const get = async (path) => (await fetch(base + path)).json()
  async function waitFor(id, statuses) {
    const wanted = [statuses].flat()
    let thread
    for (let attempt = 0; attempt < 800; attempt++) {
      thread = await get('/threads/' + id)
      if (wanted.includes(thread.status)) return thread
      if (['failed', 'canceled', 'rejected'].includes(thread.status) && !wanted.includes(thread.status)) break
      await delay(25)
    }
    assert.fail('Expected ' + wanted.join(' or ') + ', got ' + thread.status + ': ' + thread.events.at(-1)?.message)
  }
  async function start(body = { title: 'Run', prompt: 'Go.' }) {
    const response = await post('/threads', body)
    const result = await response.json()
    assert.equal(response.status, 201, result.error)
    return result.id
  }
  async function approve(id, thread) {
    const response = await post('/threads/' + id + '/gate', { gateId: thread.gate.id, decision: 'approve', instance: thread.gate.instance })
    assert.equal(response.status, 200, (await response.clone().json()).error)
  }
  async function reject(id, thread, note = 'Not yet.') {
    const response = await post('/threads/' + id + '/gate', { gateId: thread.gate.id, decision: 'reject', instance: thread.gate.instance, note })
    assert.equal(response.status, 200, (await response.clone().json()).error)
  }
  return { app, base, post, get, waitFor, start, approve, reject, store: app.store }
}

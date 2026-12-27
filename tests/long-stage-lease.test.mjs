// A stage that runs for hours keeps its place: the control plane holds the data-dir lease for as long as it
// runs, no timer expires the lease or reaps the thread, and the thread completes when the worker is done.
// Only a restart marks a running stage as interrupted (tested in stage-recovery).
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { openRunStore } from '../packages/run-store/src/index.mjs'

const minute = 60_000
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('a model stage that runs for six hours keeps its lease, stays running, and completes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-long-stage-'))
  const factory = join(dir, 'factory')
  await mkdir(join(factory, 'workers', 'lead'), { recursive: true })
  await writeFile(join(factory, 'workers', 'lead', 'worker.md'), '---\nworkerRole: foreman\n---\nDo the stage.\n')
  await writeFile(join(factory, 'factory.yaml'), `schemaVersion: '0.2.0'
name: Long stage
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: lead
  start: { to: work }
  stages:
    work: { worker: lead, prompt: Work for hours., to: end }
`)
  // The model endpoint answers only when the test says so. Every other request goes to the real fetch.
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = (url, init) => {
    if (!String(url).startsWith('http://model.invalid/')) return realFetch(url, init)
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
      calls.push((message) => resolve(new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })))
    })
  }
  const env = { BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0', BSF_MODEL_IDLE_TIMEOUT_MINUTES: '20',
    BSF_PROVIDERS: JSON.stringify({ stub: { type: 'openai', baseUrl: 'http://model.invalid/v1', defaultModel: 'stub-model' } }) }
  const app = await startServer(readConfig(env))
  t.after(async () => {
    mock.timers.reset()
    globalThis.fetch = realFetch
    await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  const api = async (path, body) => (await realFetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json()
  async function nextCall(count) {
    // Wait on wall-clock time, not a fixed number of turns: the first call waits on real file I/O.
    const deadline = Date.now() + 15_000
    while (calls.length < count && Date.now() < deadline) await tick()
    assert.equal(calls.length, count, 'model call ' + count + ' should have started')
    return calls[count - 1]
  }

  const started = await api('/threads', { title: 'Hours of work', prompt: 'Keep going.' })
  mock.timers.enable({ apis: ['setTimeout'] })
  // 24 tool rounds of 15 minutes each, then a final answer: over six hours on one stage.
  // The model idle window is 20 minutes here, so each 15-minute call is slow but alive.
  for (let round = 1; round <= 24; round++) {
    const answer = await nextCall(round)
    mock.timers.tick(15 * minute)
    answer({ content: null, tool_calls: [{ id: 'call-' + round, type: 'function', function: { name: 'missing_tool', arguments: '{}' } }] })
    if (round % 8 === 0) {
      const current = await api('/threads/' + started.id)
      assert.equal(current.status, 'running', 'the stage is still running after ' + round * 15 + ' minutes')
      assert.throws(() => openRunStore(join(env.BSF_DATA_DIR, 'runtime.sqlite')), /already owns this data directory/)
    }
  }
  const last = await nextCall(25)
  mock.timers.tick(15 * minute)
  last({ content: 'Finished after six hours.' })
  let done
  for (let attempt = 0; attempt < 2000; attempt++) {
    done = await api('/threads/' + started.id)
    if (done.status !== 'running' && done.status !== 'queued') break
    await tick()
  }
  assert.equal(done.status, 'completed', done.events?.at(-1)?.message)
  assert.equal(done.outputs.at(-1).text, 'Finished after six hours.')
  assert.ok(!done.events.some(({ type }) => type === 'thread.interrupted' || type === 'stage.failed'))
})

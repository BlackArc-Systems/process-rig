// Regression guard for the thread pump (apps/server/src/services/threads.mjs) before behavior stages touch it.
// A plain worker factory with a gate and a rework loop must keep the same event sequence and outputs.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

test('a worker-only factory runs, rejects back, and completes with the same event sequence in demo mode', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-pump-regression-'))
  const factory = join(dir, 'factory')
  for (const [id, role] of [['lead', 'foreman'], ['helper', 'custom']]) {
    await mkdir(join(factory, 'workers', id), { recursive: true })
    await writeFile(join(factory, 'workers', id, 'worker.md'), `---\nworkerRole: ${role}\n---\nDo the stage.\n`)
  }
  await writeFile(join(factory, 'factory.yaml'), `schemaVersion: '0.2.0'
name: Pump regression
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: lead
  start: { to: intake }
  stages:
    intake: { worker: lead, prompt: Read the request., to: draft }
    draft: { worker: helper, prompt: Draft., to: review }
    review:
      worker: helper
      prompt: Review.
      gates:
        approve: { prompt: Approve?, outputs: Approval }
      x-blackarc: { rejectTo: draft }
      to: end
`)
  const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0' }))
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }) })
  const request = async (path, body) => (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json()
  async function waitFor(path, status) {
    let current
    for (let attempt = 0; attempt < 200; attempt++) {
      current = await request(path)
      if (current.status === status) return current
      if (current.status === 'failed') assert.fail(current.events.at(-1).message)
      await delay(25)
    }
    assert.fail('Expected ' + status + ', got ' + current.status)
  }
  const started = await request('/threads', { title: 'Regression', prompt: 'Draft and review.' })
  const path = '/threads/' + started.id
  const first = await waitFor(path, 'waiting')
  assert.equal(first.gate.id, 'approve')
  await request(path + '/gate', { gateId: 'approve', decision: 'reject', note: 'Redo the draft.', instance: first.gate.instance })
  const second = await waitFor(path, 'waiting')
  await request(path + '/gate', { gateId: 'approve', decision: 'approve', instance: second.gate.instance })
  const done = await waitFor(path, 'completed')
  assert.deepEqual(done.outputs.map(({ stageId }) => stageId), ['intake', 'draft', 'review', 'draft', 'review'])
  assert.deepEqual(done.outputs.map(({ decisions }) => decisions.map(({ approved }) => approved)), [[], [], [false], [], [true]])
  const types = done.events.map(({ type }) => type).filter((type) => !type.endsWith('.finished'))
  assert.deepEqual(types.filter((type) => ['stage.entered', 'stage.completed', 'gate.opened', 'thread.completed'].includes(type)), [
    'stage.entered', 'stage.completed', 'stage.entered', 'stage.completed', 'stage.entered', 'stage.completed', 'gate.opened',
    'stage.entered', 'stage.completed', 'stage.entered', 'stage.completed', 'gate.opened', 'thread.completed',
  ])
})

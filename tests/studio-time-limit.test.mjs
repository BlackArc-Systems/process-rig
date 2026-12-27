// Studio shows each worker stage's time limit. The factory payload carries what it needs:
// the stage and worker x-blackarc.timeoutMinutes and the host default.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

test('the factory payload carries stage, worker and host time limits for Studio', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-studio-limit-'))
  const factory = join(dir, 'factory')
  await mkdir(join(factory, 'workers', 'lead'), { recursive: true })
  await writeFile(join(factory, 'workers', 'lead', 'worker.md'), '---\nworkerRole: foreman\nx-blackarc: { timeoutMinutes: 120 }\n---\nDo the stage.\n')
  await writeFile(join(factory, 'factory.yaml'), `schemaVersion: '0.2.0'
name: Studio limits
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: lead
  start: { to: first }
  stages:
    first: { worker: lead, prompt: Work., x-blackarc: { timeoutMinutes: 45 }, to: second }
    second: { worker: lead, prompt: Work more., to: end }
`)
  const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0',
    BSF_WORKER_TIMEOUT_MINUTES: '240' }))
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }) })
  const payload = await (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1/factory')).json()
  assert.equal(payload.workerTimeoutMinutes, 240)
  assert.equal(payload.workers.find(({ id }) => id === 'lead').timeoutMinutes, 120)
  const stages = payload.blueprints[0].stages
  assert.equal(stages.find(({ id }) => id === 'first').timeoutMinutes, 45)
  assert.equal(stages.find(({ id }) => id === 'second').timeoutMinutes, undefined)
})

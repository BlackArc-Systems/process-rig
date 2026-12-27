// A worker stage has no time limit unless the factory or the host sets one.
// Most specific wins: x-blackarc.timeoutMinutes on the stage, then on the worker, then BSF_WORKER_TIMEOUT_MINUTES.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { minute, nextCall, start, stubModel, toolRound } from './helpers/model-stub.mjs'
import { stageDeadline, stageTimeLimit } from '../packages/harness-api/src/time-limit.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'

test('the stage limit wins over the worker limit, which wins over the host default; 0 means no limit', () => {
  assert.equal(stageTimeLimit({}, {}, null), null)
  assert.equal(stageTimeLimit({}, {}, 0), null)
  assert.equal(stageTimeLimit({}, {}, 45), 45)
  assert.equal(stageTimeLimit({}, { timeoutMinutes: 30 }, 45), 30)
  assert.equal(stageTimeLimit({ timeoutMinutes: 90 }, { timeoutMinutes: 30 }, 45), 90)
  assert.equal(stageTimeLimit({ timeoutMinutes: 0 }, { timeoutMinutes: 30 }, 45), null)
  assert.equal(stageTimeLimit({}, { timeoutMinutes: 0 }, 45), null)
})

test('BSF_WORKER_TIMEOUT_MINUTES is unset or 0 for no limit, or a whole number of minutes', () => {
  assert.equal(readConfig({}).workerTimeoutMinutes, null)
  assert.equal(readConfig({ BSF_WORKER_TIMEOUT_MINUTES: '0' }).workerTimeoutMinutes, null)
  assert.equal(readConfig({ BSF_WORKER_TIMEOUT_MINUTES: '240' }).workerTimeoutMinutes, 240)
  for (const value of ['-1', '1.5', 'soon', '10081']) {
    assert.throws(() => readConfig({ BSF_WORKER_TIMEOUT_MINUTES: value }), /BSF_WORKER_TIMEOUT_MINUTES/)
  }
})

test('a stage deadline with no limit never fires, a set limit fires, and cancel fires at once', (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const open = new AbortController()
  const unlimited = stageDeadline(open.signal, null)
  mock.timers.tick(12 * 60 * minute)
  assert.equal(unlimited.signal.aborted, false)
  unlimited.clear()

  const limited = stageDeadline(new AbortController().signal, 30)
  mock.timers.tick(29 * minute)
  assert.equal(limited.signal.aborted, false)
  mock.timers.tick(minute)
  assert.equal(limited.signal.aborted, true)
  assert.equal(limited.signal.reason.name, 'TimeoutError')
  assert.match(limited.signal.reason.message, /30 minutes/)

  const cancel = new AbortController()
  const stopped = stageDeadline(cancel.signal, 30)
  cancel.abort()
  assert.equal(stopped.signal.aborted, true)
  assert.notEqual(stopped.signal.reason.name, 'TimeoutError')
})

async function writeFactory(dir, { worker = '', stage = '', helperStage = '' } = {}) {
  for (const [id, role, extra] of [['lead', 'foreman', worker], ['helper', 'custom', '']]) {
    await mkdir(join(dir, 'workers', id), { recursive: true })
    await writeFile(join(dir, 'workers', id, 'worker.md'), `---\nworkerRole: ${role}\n${extra}---\nDo the stage.\n`)
  }
  await writeFile(join(dir, 'factory.yaml'), `schemaVersion: '0.2.0'
name: Time limits
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: lead
  start: { to: first }
  stages:
    first:
      worker: lead
      prompt: Work.
${stage}      to: second
    second:
      worker: helper
      prompt: Work more.
${helperStage}      to: end
`)
}

test('the loader reads x-blackarc.timeoutMinutes on workers and worker stages', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-time-limit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFactory(dir, { worker: 'x-blackarc: { timeoutMinutes: 30 }\n', stage: '      x-blackarc: { timeoutMinutes: 0 }\n' })
  const factory = await loadFactory(dir)
  assert.equal(factory.workers.find(({ id }) => id === 'lead').timeoutMinutes, 30)
  assert.equal(factory.workers.find(({ id }) => id === 'helper').timeoutMinutes, undefined)
  const stages = factory.blueprints[0].stages
  assert.equal(stages.find(({ id }) => id === 'first').timeoutMinutes, 0)
  assert.equal(stages.find(({ id }) => id === 'second').timeoutMinutes, undefined)
})

test('the loader refuses a time limit that is not a whole number of minutes', async (t) => {
  for (const [options, pattern] of [
    [{ worker: 'x-blackarc: { timeoutMinutes: -5 }\n' }, /worker\.md: x-blackarc\.timeoutMinutes/],
    [{ worker: 'x-blackarc: { timeoutMinutes: "1h" }\n' }, /worker\.md: x-blackarc\.timeoutMinutes/],
    [{ stage: '      x-blackarc: { timeoutMinutes: 2.5 }\n' }, /first: x-blackarc\.timeoutMinutes/],
    [{ helperStage: '      x-blackarc: { timeoutMinutes: 10081 }\n' }, /second: x-blackarc\.timeoutMinutes/],
  ]) {
    const dir = await mkdtemp(join(tmpdir(), 'processrig-time-limit-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await writeFactory(dir, options)
    await assert.rejects(loadFactory(dir), pattern)
  }
})

test('with no limit a stage runs for hours across many model calls and finishes', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const calls = stubModel(t)
  const run = start()
  // 24 rounds of 9 minutes each: 3.6 hours of model work, each answer inside the 10-minute idle window.
  for (let round = 1; round <= 24; round++) {
    const call = await nextCall(calls, round)
    mock.timers.tick(9 * minute)
    call.answer(toolRound(round))
  }
  const last = await nextCall(calls, 25)
  mock.timers.tick(9 * minute)
  last.answer({ content: 'Done after hours.' })
  assert.equal(await run, 'Done after hours.')
})

test('a stage limit stops the stage with a time-limit error once it passes', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const calls = stubModel(t)
  const run = start({ stage: { timeoutMinutes: 30 }, worker: { timeoutMinutes: 600 }, defaultTimeoutMinutes: 5 })
  const outcome = assert.rejects(run, (error) => error.name === 'TimeoutError' && /30 minutes/.test(error.message))
  for (let round = 1; round <= 3; round++) {
    const call = await nextCall(calls, round)
    mock.timers.tick(9 * minute)
    call.answer(toolRound(round))
  }
  await nextCall(calls, 4)
  mock.timers.tick(3 * minute)
  await outcome
})

test('the host default applies when the stage and worker set nothing', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const calls = stubModel(t)
  const run = start({ defaultTimeoutMinutes: 5 })
  const outcome = assert.rejects(run, (error) => error.name === 'TimeoutError' && /5 minutes/.test(error.message))
  await nextCall(calls, 1)
  mock.timers.tick(5 * minute)
  await outcome
})

test('cancel stops an unlimited stage at once, with no clock movement', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const calls = stubModel(t)
  const controller = new AbortController()
  const run = start({ signal: controller.signal })
  await nextCall(calls, 1)
  controller.abort()
  await assert.rejects(run, (error) => error.name === 'AbortError')
})

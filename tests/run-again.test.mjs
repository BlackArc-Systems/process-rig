import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { openRunStore } from '../packages/run-store/src/index.mjs'
import { createThreads } from '../apps/server/src/services/threads.mjs'
import { factoryYaml, setup } from './helpers/scripted-factory.mjs'

test('a finished run starts again with the same card and the current factory', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'run-again-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = openRunStore(join(dir, 'runtime.sqlite'))
  t.after(() => store.close?.())
  const factory = await loadFactory(new URL('../factories/minimal', import.meta.url).pathname)
  let definition = factory
  const threads = createThreads(readConfig({ BSF_DATA_DIR: dir }), { get: () => ({ definition }) }, store)
  const event = { summary: 'Card text', context: '{}', id: '1', reference: { kind: 'jira', key: 'CE-1', url: 'https://example.atlassian.net/browse/CE-1' } }
  const first = threads.create({ title: 'Card', prompt: 'Build it' }, 'default', 'rule:1', event)
  assert.throws(() => threads.runAgain(first.id), /finish/)
  threads.cancel(first.id)
  definition = { ...factory, digest: 'newer' }
  const second = threads.runAgain(first.id)
  assert.notEqual(second.id, first.id)
  assert.equal(second.title, 'Card')
  assert.deepEqual(second.intake, event.reference)
  assert.equal(second.definitionDigest, 'newer')
  threads.cancel(second.id)
})

test('what the operator said in the first run goes to the new run, unless they leave it out', async (t) => {
  const seen = []
  const run = await setup(t, { roles: { maker: ({ context }) => { seen.push((context.operatorDirections?.messages ?? []).map(({ text }) => text)); return { content: 'Made.' } } },
    yaml: factoryYaml({ setting: 'githubDelivery: manual', stage: `
      gates: { sign: { prompt: 'Approve?', outputs: Approval } }
      x-blackarc: { rejectTo: first }` }) })
  const id = await run.start()
  const decide = async (decision, note) => {
    const thread = await run.settle(id)
    await run.request('/threads/' + id + '/gate', { gateId: 'sign', instance: thread.gate.instance, decision, note, ...(thread.review && { reviewId: thread.review.id, revision: thread.review.revision }) })
  }
  await decide('reject', 'Use blue.')
  await run.until(id, ({ status, outputs }) => status === 'waiting' && outputs.length === 4)
  await decide('approve', 'And round it up.')
  const first = await run.settle(id)
  assert.equal(first.status, 'completed', first.events.at(-1).message)
  assert.equal(first.earlierMessages, 2)
  const again = async (body) => (await run.settle((await (await run.request('/threads/' + id + '/run-again', body)).json()).id))
  seen.length = 0
  const second = await again({})
  assert.deepEqual(seen, [['Use blue.', 'And round it up.']])
  assert.deepEqual(second.directions.map(({ text, earlierRun }) => [text, earlierRun]), [['Use blue.', id], ['And round it up.', id]])
  await again({ messages: false })
  assert.deepEqual(seen[1], [])
})

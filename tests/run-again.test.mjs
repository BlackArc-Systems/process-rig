import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { openRunStore } from '../packages/run-store/src/index.mjs'
import { createThreads } from '../apps/server/src/services/threads.mjs'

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

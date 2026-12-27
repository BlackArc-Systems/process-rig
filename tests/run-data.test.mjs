import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openRunStore } from '../packages/run-store/src/index.mjs'
import { createRunData, pointerGet, RunDataMissing } from '../packages/run-data/src/index.mjs'

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-run-data-'))
  const store = openRunStore(join(dir, 'runtime.sqlite'))
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const thread = (id) => store.save({ id, status: 'queued', createdAt: new Date().toISOString(), factoryId: 'default' }, 'thread.created', 'Thread queued')
  thread('thr_a')
  thread('thr_b')
  return { store, data: createRunData(store) }
}

const meta = { producer: 'behavior', behavior: 'quote-price', behaviorVersion: '1.2.0', digest: 'a'.repeat(64), inputsDigest: 'b'.repeat(64), attempt: 1 }

test('two saves under one name give versions 1 and 2, and both stay readable', async (t) => {
  const { data } = await setup(t)
  assert.equal(data.save('thr_a', 'price.result', { totalMinor: 100 }, meta).version, 1)
  assert.equal(data.save('thr_a', 'price.result', { totalMinor: 200 }, meta).version, 2)
  assert.equal(data.read('thr_a', 'price.result').value.totalMinor, 200)
  assert.equal(data.read('thr_a', 'price.result', { version: 1 }).value.totalMinor, 100)
  const record = data.read('thr_a', 'price.result')
  assert.equal(record.producer, 'behavior')
  assert.equal(record.behavior, 'quote-price')
  assert.equal(record.behaviorVersion, '1.2.0')
  assert.equal(record.name, 'price.result')
  assert.equal(data.save('thr_b', 'price.result', { totalMinor: 5 }, meta).version, 1, 'versions count per thread')
})

test('a read of missing data throws', async (t) => {
  const { data } = await setup(t)
  assert.throws(() => data.read('thr_a', 'costs.result'), RunDataMissing)
  data.save('thr_a', 'costs.result', { lines: [] }, meta)
  assert.throws(() => data.read('thr_a', 'costs.result', { version: 2 }), /costs.result version 2/)
  assert.throws(() => data.resolve('thr_a', { from: 'costs.result', path: '/missing' }), /costs.result has no value at \/missing/)
  assert.deepEqual(data.resolve('thr_a', { from: 'costs.result', path: '/lines' }), [])
})

test('records are checked against a schema and capped at 1 MiB', async (t) => {
  const { data } = await setup(t)
  const schema = { type: 'object', required: ['status'], properties: { status: { enum: ['ok'] } } }
  assert.throws(() => data.save('thr_a', 'x.result', { status: 'nope' }, { ...meta, schema }), /does not match its schema/)
  assert.throws(() => data.save('thr_a', 'x.result', { blob: 'x'.repeat(1024 * 1024) }, meta), /1 MiB/)
  assert.equal(data.list('thr_a').length, 0)
})

test('the cache finds a record by behavior digest and input digest in the same thread only', async (t) => {
  const { data } = await setup(t)
  data.save('thr_a', 'price.result', { totalMinor: 100 }, meta)
  assert.equal(data.cached('thr_a', 'price.result', meta.digest, meta.inputsDigest).value.totalMinor, 100)
  assert.equal(data.cached('thr_a', 'price.result', meta.digest, 'c'.repeat(64)), undefined)
  assert.equal(data.cached('thr_b', 'price.result', meta.digest, meta.inputsDigest), undefined)
})

test('deleting a thread deletes its data', async (t) => {
  const { store, data } = await setup(t)
  data.save('thr_a', 'price.result', { totalMinor: 100 }, meta)
  data.save('thr_b', 'price.result', { totalMinor: 7 }, meta)
  store.deleteThread('thr_a')
  assert.equal(store.get('thr_a'), undefined)
  assert.equal(data.list('thr_a').length, 0)
  assert.equal(data.read('thr_b', 'price.result').value.totalMinor, 7)
})

test('JSON pointers read nested values', () => {
  assert.equal(pointerGet({ a: [{ 'b/c': 3 }] }, '/a/0/b~1c'), 3)
  assert.deepEqual(pointerGet({ a: 1 }, ''), { a: 1 })
  assert.equal(pointerGet({ a: 1 }, '/b'), undefined)
})

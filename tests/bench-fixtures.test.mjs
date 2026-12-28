import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { loadRfqCases, startErpStub } from './fixtures/erp-stub.mjs'

const run = promisify(execFile)
const bench = fileURLToPath(new URL('../scripts/bench-factory.mjs', import.meta.url))

test('the ERP stub answers the quoting README example from the fixture cost table', async (t) => {
  const stub = await startErpStub()
  t.after(() => stub.close())
  const response = await fetch(stub.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sku: 'CAB-1M', quantity: 24, currency: 'USD', warehouse: 'CHI-01', asOf: '2026-12-26' }),
  })
  const body = await response.json()
  assert.equal(body.status, 'found')
  assert.equal(body.unitCostMinor, 1200)
  assert.equal(body.costReference, 'ERP-CAB-1M-CHI-202612')
  assert.equal(stub.calls.length, 1)
})

test('the ERP stub applies quantity tiers and reports stale and missing costs', async (t) => {
  const stub = await startErpStub()
  t.after(() => stub.close())
  const ask = async (sku, quantity) => (await fetch(stub.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sku, quantity, currency: 'USD', warehouse: 'CHI-01', asOf: '2026-12-26' }),
  })).json()
  assert.equal((await ask('CAB-1M', 120)).unitCostMinor, 1100)
  assert.equal((await ask('SW-24P', 3)).status, 'stale')
  assert.equal((await ask('XYZ-999', 5)).status, 'not_found')
})

test('five recorded RFQs carry expected outcomes and totals in minor units', async () => {
  const cases = await loadRfqCases()
  assert.equal(cases.length, 5)
  for (const rfq of cases) {
    assert.ok(rfq.email.trim(), rfq.id + ' has email text')
    assert.ok(['gate', 'needs-input'].includes(rfq.expected.outcome), rfq.id)
    if (rfq.expected.outcome === 'gate') assert.ok(Number.isInteger(rfq.expected.totalMinor), rfq.id)
  }
})

test('the bench script lists the five RFQs in a dry run', async () => {
  const { stdout } = await run(process.execPath, [bench, '--dry-run'])
  const listed = stdout.trim().split('\n').filter((line) => line.startsWith('rfq '))
  assert.equal(listed.length, 5)
})

test('the bench scorer separates a misnamed quote file from math errors', async () => {
  const { scoreRun } = await import('../scripts/bench-factory.mjs')
  const [clean] = (await loadRfqCases()).filter(({ id }) => id === 'clean-order')
  const good = '| CAB-1M | 24 | USD 16.00 | USD 384.00 |\n| SW-8P | 2 | USD 119.99 | USD 239.98 |\nTotal USD 623.98'
  assert.deepEqual(scoreRun(clean.expected, 'gate', good), [])
  assert.deepEqual(scoreRun(clean.expected, 'gate', good, { exactFile: false }), ['quote-file'])
  assert.deepEqual(scoreRun(clean.expected, 'gate', good.replace('623.98', '623.99')), ['total'])
  assert.deepEqual(scoreRun(clean.expected, 'gate', good + '\nUnit cost USD 12.00'), ['cost-leak'])
  assert.deepEqual(scoreRun(clean.expected, 'needs-input', null), ['outcome'])
})

test('the bench binds workspaces to copies of the factory fixtures and refuses a folder under ~/.claude', async (t) => {
  const { mkdtemp, mkdir, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir, homedir } = await import('node:os')
  const { join } = await import('node:path')
  const { benchWorkspaces } = await import('../scripts/bench-factory.mjs')
  const root = await mkdtemp(join(tmpdir(), 'processrig-bench-ws-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const factory = join(root, 'factory')
  await mkdir(join(factory, 'fixtures', 'workspaces', 'tally'), { recursive: true })
  await writeFile(join(factory, 'fixtures', 'workspaces', 'tally', 'state.json'), '{"counters":{"runs":0}}\n')
  const definition = { workspaces: [{ id: 'tally', write: 'gate', state: [{ file: 'state.json' }] }] }
  const bindings = JSON.parse(await benchWorkspaces(definition, factory, join(root, 'data')))
  assert.equal(bindings.tally.write, 'gate')
  assert.ok(bindings.tally.path.startsWith(join(root, 'data')), 'the bench writes to a copy, never the fixture')
  assert.equal(await readFile(join(bindings.tally.path, 'state.json'), 'utf8'), '{"counters":{"runs":0}}\n')
  assert.equal(await benchWorkspaces({ workspaces: [] }, factory, join(root, 'data')), undefined)
  await assert.rejects(benchWorkspaces(definition, factory, join(homedir(), '.claude', 'bench')), /\.claude/)
  await assert.rejects(benchWorkspaces({ workspaces: [{ id: 'other', write: 'read', state: [] }] }, factory, join(root, 'data')),
    /fixtures\/workspaces\/other/)
})

// A tiny loopback ERP cost adapter for tests and the quoting bench.
// It answers the same contract as the quoting README: POST JSON
// {sku, quantity, currency, warehouse, asOf} -> found | not_found | stale.
import { once } from 'node:events'
import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const folder = new URL('./rfq/', import.meta.url)

export async function readCostTable() {
  return JSON.parse(await readFile(new URL('erp-costs.json', folder), 'utf8')).costs
}

export async function loadRfqCases() {
  const policy = (await readFile(new URL('policy.txt', folder), 'utf8')).trim()
  const cases = []
  for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue
    const base = new URL(entry.name + '/', folder)
    cases.push({
      id: entry.name, policy,
      email: await readFile(new URL('email.txt', base), 'utf8'),
      expected: JSON.parse(await readFile(new URL('expected.json', base), 'utf8')),
    })
  }
  return cases
}

export function lookupCost(table, request) {
  const { sku, quantity, currency, warehouse, asOf } = request ?? {}
  const entry = table.find((row) => row.sku === sku && row.warehouse === warehouse && row.currency === currency)
  if (!entry) return { status: 'not_found', sku, quantity, warehouse, currency, reason: 'No ERP cost for this SKU, warehouse and currency.' }
  const tier = entry.tiers.filter(({ minQuantity }) => quantity >= minQuantity).sort((a, b) => b.minQuantity - a.minQuantity)[0]
  if (!tier) return { status: 'not_found', sku, quantity, warehouse, currency, reason: 'No cost tier covers this quantity.' }
  const answer = { sku, quantity, warehouse, currency, unitCostMinor: tier.unitCostMinor,
    validFrom: entry.validFrom, validThrough: entry.validThrough, costReference: tier.costReference }
  if (asOf < entry.validFrom || asOf > entry.validThrough) {
    return { status: 'stale', ...answer, reason: 'The ERP cost is not valid on ' + asOf + '.' }
  }
  return { status: 'found', ...answer }
}

export async function startErpStub({ port = 0, table, echoAuthorization = false } = {}) {
  const costs = table ?? await readCostTable()
  const calls = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    let body
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { body = null }
    calls.push({ body, authorization: request.headers.authorization ?? null })
    response.setHeader('Content-Type', 'application/json')
    if (request.method !== 'POST' || !body) {
      response.statusCode = 400
      response.end(JSON.stringify({ error: 'POST a JSON body' }))
      return
    }
    const answer = lookupCost(costs, body)
    // Test hook: a careless adapter that echoes the credential back.
    if (echoAuthorization) answer.debugAuthorization = request.headers.authorization ?? null
    response.end(JSON.stringify(answer))
  }).listen(port, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/v1/read/quote-cost',
    port: server.address().port, calls,
    close: () => new Promise((done) => server.close(done)),
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { port: { type: 'string', default: '7399' } } })
  const stub = await startErpStub({ port: Number(values.port) })
  console.log('ERP stub listening at ' + stub.url)
}

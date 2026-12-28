#!/usr/bin/env node
// Bench a quoting factory against the five recorded RFQs.
// Starts its own ProcessRig instance (never the service) on --port with its own data folder,
// plus the loopback ERP stub, then runs each RFQ --runs times up to the approval gate.
import { cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { parseDocument } from 'yaml'
import { loadRfqCases, startErpStub } from '../tests/fixtures/erp-stub.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const erpTool = (url) => ({
  erp_cost_lookup: {
    url, description: 'Read the applicable unit cost and effective dates for an RFQ line.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['sku', 'quantity', 'currency', 'warehouse', 'asOf'],
      properties: {
        sku: { type: 'string', minLength: 1, maxLength: 64 }, quantity: { type: 'integer', minimum: 1 },
        currency: { type: 'string', pattern: '^[A-Z]{3}$' }, warehouse: { type: 'string', minLength: 1, maxLength: 32 },
        asOf: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
      },
    },
  },
})

// A factory with persistent workspaces benches on copies of fixtures/workspaces/<id>, never on real folders.
// Returns the BSF_WORKSPACES value, or undefined when the factory declares no workspace.
export async function benchWorkspaces(definition, factoryDir, dataDir) {
  if (!definition.workspaces?.length) return undefined
  const guarded = resolve(homedir(), '.claude')
  const inside = (path) => { const part = relative(guarded, resolve(path)); return part === '' || (!part.startsWith('..') && !part.startsWith(sep)) }
  if (inside(dataDir) || inside(factoryDir)) throw new Error('The bench never reads or writes a folder under ~/.claude')
  const bindings = {}
  for (const workspace of definition.workspaces) {
    const fixture = join(factoryDir, 'fixtures', 'workspaces', workspace.id)
    if (!(await stat(fixture).catch(() => null))?.isDirectory()) throw new Error('Workspace ' + workspace.id + ' needs fixtures/workspaces/' + workspace.id)
    const copy = join(dataDir, 'bench-workspaces', workspace.id)
    await rm(copy, { recursive: true, force: true })
    await cp(fixture, copy, { recursive: true })
    bindings[workspace.id] = { path: copy, include: ['**'], write: workspace.write, history: 'backup', backupDir: join(dataDir, 'bench-backups') }
  }
  return JSON.stringify(bindings)
}

export function requestText(rfq) {
  return 'Customer email (request evidence):\n\n' + rfq.email.trim() + '\n\n' + rfq.policy
}

const money = (minor) => {
  const major = (minor / 100).toFixed(2)
  const grouped = Number(major).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return [...new Set([major, grouped])]
}
const amountPattern = (text) => new RegExp('(?<![\\d.,])' + text.replace(/[.,]/g, '\\$&') + '(?![\\d])')
const mentions = (text, minor) => money(minor).some((form) => amountPattern(form).test(text))

// Errors, the same rule for every factory:
// outcome  - the run did not stop where it should (gate for a priceable RFQ, operator input otherwise)
// failed   - a stage failed
// total    - the customer quote does not show the expected total
// line     - a requested SKU or its extension is missing from the customer quote
// cost-leak- a unit cost, extended cost or ERP reference is visible in the customer quote
// quote-file - the customer quote is not at deliverables/quote.md (scored from deliverables/quote*.md instead)
export function scoreRun(expected, outcome, quote, { exactFile = true } = {}) {
  const errors = []
  if (expected.outcome === 'gate' && outcome === 'gate' && quote != null && !exactFile) errors.push('quote-file')
  if (outcome === 'failed') errors.push('failed')
  if (outcome !== expected.outcome) errors.push('outcome')
  if (expected.outcome === 'gate' && outcome === 'gate') {
    const text = quote ?? ''
    if (!mentions(text, expected.totalMinor)) errors.push('total')
    if (expected.lines.some(({ sku, extensionMinor }) => !text.includes(sku) || !mentions(text, extensionMinor))) errors.push('line')
    if (/ERP-[A-Z0-9-]+/.test(text) || expected.costFigures.some((minor) => mentions(text, minor))) errors.push('cost-leak')
  }
  return errors
}

// The customer quote: deliverables/quote.md, else the first other deliverables/quote*.md a model chose to write.
export async function findQuote(repo) {
  const exact = await readFile(join(repo, 'deliverables', 'quote.md'), 'utf8').catch(() => null)
  if (exact != null) return { quote: exact, exactFile: true }
  const names = (await readdir(join(repo, 'deliverables')).catch(() => [])).filter((name) => /^quote.*\.md$/i.test(name)).sort()
  return names.length ? { quote: await readFile(join(repo, 'deliverables', names[0]), 'utf8'), exactFile: false } : { quote: null, exactFile: true }
}

export function summarize(runs) {
  const sum = (key) => runs.reduce((total, run) => total + run[key], 0)
  return {
    runs: runs.length, tokens: sum('tokens'), tokensIn: sum('tokensIn'), tokensOut: sum('tokensOut'),
    requests: sum('requests'), seconds: Math.round(sum('seconds') * 10) / 10,
    errors: runs.reduce((total, run) => total + run.errors.length, 0),
    mathErrors: runs.filter(({ errors }) => errors.includes('total') || errors.includes('line')).length,
    runsWithErrors: runs.filter(({ errors }) => errors.length).length,
  }
}

function metrics(events) {
  let tokensIn = 0, tokensOut = 0, requests = 0, behaviors = 0
  for (const { type, data } of events) {
    const counted = type === 'model.finished' || (type === 'routing.finished' && data?.provider)
    if (counted) {
      requests += 1
      tokensIn += data?.inputTokens ?? 0
      tokensOut += data?.outputTokens ?? 0
    }
    if (type === 'behavior.finished') behaviors += 1
  }
  const seconds = (Date.parse(events.at(-1).time) - Date.parse(events[0].time)) / 1000
  return { tokensIn, tokensOut, tokens: tokensIn + tokensOut, requests, behaviors, seconds }
}

async function prepareFactory(source, customTool) {
  const directory = await mkdtemp(join(tmpdir(), 'processrig-bench-factory-'))
  await cp(source, directory, { recursive: true })
  if (customTool) {
    const file = join(directory, 'factory.yaml')
    const document = parseDocument(await readFile(file, 'utf8'))
    const tools = document.getIn(['x-blackarc', 'customTools'])?.toJSON?.() ?? []
    if (!tools.includes(customTool)) document.setIn(['x-blackarc', 'customTools'], [...tools, customTool])
    await writeFile(file, String(document))
  }
  return directory
}

async function main() {
  const { values } = parseArgs({ options: {
    'dry-run': { type: 'boolean' }, factory: { type: 'string', default: 'factories/examples/quoting' },
    label: { type: 'string' }, runs: { type: 'string', default: '3' }, port: { type: 'string', default: '7311' },
    'data-dir': { type: 'string', default: '.blackarc-bench' }, out: { type: 'string' },
    'custom-tool': { type: 'string' }, cases: { type: 'string' }, rescore: { type: 'string' },
    'model-url': { type: 'string', default: 'http://127.0.0.1:8001/v1' }, model: { type: 'string', default: 'nemotron' },
    timeout: { type: 'string', default: '900' },
  } })
  const all = await loadRfqCases()
  const cases = values.cases ? all.filter(({ id }) => values.cases.split(',').includes(id)) : all
  if (values.rescore) {
    // Score a saved report again from its kept workspaces, with the current rule.
    const report = JSON.parse(await readFile(resolve(root, values.rescore), 'utf8'))
    const dataDir = resolve(root, values['data-dir'], values.label ?? report.label ?? 'run')
    for (const run of report.runs) {
      const rfq = all.find(({ id }) => id === run.rfq)
      const { quote, exactFile } = await findQuote(join(dataDir, 'workspaces', run.threadId, 'repo'))
      run.errors = scoreRun(rfq.expected, run.outcome, quote, { exactFile })
    }
    report.summary = summarize(report.runs)
    report.rescoredAt = new Date().toISOString()
    await writeFile(resolve(root, values.out ?? values.rescore), JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify(report.summary))
    return 0
  }
  if (values['dry-run']) {
    for (const rfq of cases) {
      console.log(`rfq ${rfq.id}: expect ${rfq.expected.outcome}` + (rfq.expected.totalMinor ? ` total ${rfq.expected.totalMinor} minor` : ''))
    }
    return 0
  }
  const port = Number(values.port)
  if (port === 7310) throw new Error('Port 7310 belongs to the service. Use another port.')
  const dataDir = resolve(root, values['data-dir'], values.label ?? 'run')
  await rm(dataDir, { recursive: true, force: true })
  const stub = await startErpStub()
  const factoryDir = await prepareFactory(resolve(root, values.factory), values['custom-tool'])
  const { readConfig } = await import('../apps/server/src/config.mjs')
  const { startServer } = await import('../apps/server/src/index.mjs')
  const { loadFactory } = await import('../packages/ofs-loader/src/index.mjs')
  const workspaces = await benchWorkspaces(await loadFactory(factoryDir), resolve(root, values.factory), dataDir)
  const config = readConfig({
    ...(workspaces && { BSF_WORKSPACES: workspaces }),
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('BSF_BEHAVIOR') || key === 'BSF_RUNNER_IMAGES')),
    BSF_PORT: String(port), BSF_DATA_DIR: dataDir, BSF_FACTORY_DIR: factoryDir,
    BSF_PROVIDERS: JSON.stringify({ bench: { type: 'openai', baseUrl: values['model-url'], defaultModel: values.model, maxOutputTokens: 16384 } }),
    BSF_HTTP_TOOLS: JSON.stringify(erpTool(stub.url)),
  })
  config.concurrency = 1
  const app = await startServer(config)
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const api = async (path, body) => (await fetch(base + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json()
  const runs = []
  try {
    for (let trial = 1; trial <= Number(values.runs); trial += 1) {
      for (const rfq of cases) {
        const started = await api('/threads', { title: 'RFQ ' + (rfq.expected.reference ?? rfq.id), prompt: requestText(rfq) })
        if (!started.id) throw new Error('Could not start a thread: ' + JSON.stringify(started))
        let thread
        const deadline = Date.now() + Number(values.timeout) * 1000
        while (Date.now() < deadline) {
          thread = await api('/threads/' + started.id)
          if (['waiting', 'needs-input', 'failed', 'completed', 'rejected'].includes(thread.status)) break
          await delay(1000)
        }
        const outcome = { waiting: 'gate', 'needs-input': 'needs-input', failed: 'failed' }[thread.status] ?? thread.status
        if (!['waiting', 'needs-input', 'failed', 'completed', 'rejected'].includes(thread.status)) await api('/threads/' + started.id + '/cancel', {})
        const { quote, exactFile } = await findQuote(join(dataDir, 'workspaces', started.id, 'repo'))
        const record = { rfq: rfq.id, trial, threadId: started.id, outcome, ...metrics(thread.events),
          errors: scoreRun(rfq.expected, outcome, quote, { exactFile }),
          failure: thread.status === 'failed' ? thread.events.at(-1).message.slice(0, 300) : undefined }
        runs.push(record)
        console.log(JSON.stringify(record))
      }
    }
  } finally {
    await app.close()
    await stub.close()
    await rm(factoryDir, { recursive: true, force: true })
  }
  const summary = summarize(runs)
  const report = { factory: values.factory, label: values.label, model: values.model, modelUrl: values['model-url'],
    port, dataDir: values['data-dir'], finishedAt: new Date().toISOString(), summary, runs }
  if (values.out) await writeFile(resolve(root, values.out), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(summary))
  return 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main().catch((error) => { console.error(error.message); return 1 })
}

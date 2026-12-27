// Task 17 stage loop: a proof behavior after the edit stage. A planted AI tell fails the proof,
// routing in code sends the run back to edit with the findings, and the clean second edit passes.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { sampleManifest, writeBehavior } from './helpers/behaviors.mjs'

const image = await behaviorTestImage()
const call = (name, args) => ({ tool_calls: [{ id: name + '-' + Math.random().toString(16).slice(2), function: { name, arguments: JSON.stringify(args) } }] })

// A small stand-in for the stack's ai-tells check: pass or fail, findings as data, never edits.
const proofScript = `import json, os, re
source = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")))
tells = ["stands as a testament", "delve", "seamless"]
findings = [t for t in tells if re.search(re.escape(t), source["text"], re.I)]
result = {"pass": not findings, "checks": [{"id": "ai-tells", "pass": not findings, "findings": findings}],
          "summary": "ai-tells: " + ("pass" if not findings else "fail: " + ", ".join(findings))}
with open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w") as handle:
    json.dump(result, handle, sort_keys=True)
`
const proofManifest = sampleManifest({
  id: 'proof-demo-post', description: 'Run the stack proof checks on a draft.',
  guidance: { when: 'Use after the edit stage of a skill stack.' },
  inputs: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string' } } },
  outputs: { type: 'object', required: ['pass', 'checks', 'summary'], additionalProperties: false, properties: {
    pass: { type: 'boolean' }, summary: { type: 'string' },
    checks: { type: 'array', items: { type: 'object', required: ['id', 'pass', 'findings'] } } } },
})
const proofFixtures = {
  clean: [{ text: 'Quote time fell from 3 days to 1.' }, { pass: true, checks: [{ id: 'ai-tells', pass: true, findings: [] }], summary: 'ai-tells: pass' }],
  tell: [{ text: 'It stands as a testament.' }, { pass: false, checks: [{ id: 'ai-tells', pass: false, findings: ['stands as a testament'] }],
    summary: 'ai-tells: fail: stands as a testament' }],
}

const factoryYaml = `schemaVersion: '0.2.0'
name: Stack proof loop
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: writer
  start: { to: write }
  stages:
    write:
      worker: writer
      prompt: Write the draft.
      to: edit
    edit:
      worker: editor
      prompt: Edit the draft. Clean, then voice, then register.
      x-blackarc: { produces: { name: draft, schema: schemas/draft.schema.json } }
      to: proof
    proof:
      worker: editor
      prompt: Run the stack proof checks in code.
      x-blackarc:
        behavior:
          use: proof-demo-post@1
          with: { text: { from: edit.draft, path: /text } }
      to:
        - stage: end
          when: Every check passed.
          x-blackarc: { if: { data: proof.result, path: /pass, equals: true } }
        - stage: edit
          when: A check failed.
          x-blackarc: { if: { data: proof.result, path: /pass, equals: false } }
`

async function setup(t, model) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-stack-loop-'))
  const factory = join(dir, 'factory')
  for (const [id, role] of [['writer', 'foreman'], ['editor', 'custom']]) {
    await mkdir(join(factory, 'workers', id), { recursive: true })
    await writeFile(join(factory, 'workers', id, 'worker.md'), `---\nworkerRole: ${role}\n---\nDo the stage.\n`)
  }
  await mkdir(join(factory, 'schemas'))
  await writeFile(join(factory, 'schemas', 'draft.schema.json'), JSON.stringify({ type: 'object', additionalProperties: false,
    required: ['text'], properties: { text: { type: 'string' } } }))
  await writeFile(join(factory, 'factory.yaml'), factoryYaml)
  await writeBehavior(join(factory, 'behaviors'), { manifest: proofManifest, script: proofScript, fixtures: proofFixtures })
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message: model(body) }], usage: { prompt_tokens: 10, completion_tokens: 2 } }))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
    await rm(dir, { recursive: true, force: true })
  })
  const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0',
    BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', baseUrl: 'http://127.0.0.1:' + server.address().port, defaultModel: 'fixture' } }),
    BSF_BEHAVIOR_RUNNERS: JSON.stringify({ 'behaviors-python': image }), BSF_RUNNER_IMAGES: JSON.stringify([image]) }))
  t.after(() => app.close())
  const request = async (path, body) => (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()
  async function settle(id) {
    let current
    for (let attempt = 0; attempt < 400; attempt++) {
      current = await request('/threads/' + id)
      if (['completed', 'failed', 'waiting'].includes(current.status)) return current
      await delay(25)
    }
    assert.fail('Thread did not settle: ' + current.status)
  }
  return { request, settle }
}

test('a planted AI tell fails the proof, the run goes back to edit with the findings, then passes',
  { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
    const edits = []
    const model = ({ messages }) => {
      const system = messages[0].content
      if (system.includes('Write the draft.')) return { content: 'Our quoting tool stands as a testament to speed. Quotes went from 3 days to 1.' }
      if (system.includes('Edit the draft.')) {
        const answered = messages.filter(({ role }) => role === 'tool').length
        if (answered) return { content: 'Submitted.' }
        edits.push(JSON.stringify(messages))
        return edits.length === 1
          ? call('submit_result', { text: 'Our quoting tool stands as a testament to speed. Quotes went from 3 days to 1.' })
          : call('submit_result', { text: 'Quotes went from 3 days to 1.' })
      }
      return { content: 'Done.' }
    }
    const { request, settle } = await setup(t, model)
    const thread = await settle((await request('/threads', { title: 'Post', prompt: 'Write a post about quote time.' })).id)
    assert.equal(thread.status, 'completed', thread.events.at(-1).message)
    assert.deepEqual(thread.outputs.map(({ stageId }) => stageId), ['write', 'edit', 'proof', 'edit', 'proof'])
    assert.equal(edits.length, 2, 'the failed proof sent the run back to edit once')
    assert.match(edits[1], /ai-tells: fail: stands as a testament/, 'the second edit saw the findings')
    const proofs = thread.data.filter(({ name }) => name === 'proof.result').map(({ version, value }) => [version, value.pass])
      .sort(([a], [b]) => a - b)
    assert.deepEqual(proofs, [[1, false], [2, true]], 'each proof run is a new version, nothing overwritten')
    const finished = thread.events.filter(({ type }) => type === 'behavior.finished')
    assert.equal(finished.length, 2)
    assert.ok(finished.every(({ data }) => data.demo !== true), 'the proof ran for real, twice')
    assert.ok(!thread.events.some(({ type }) => type === 'routing.finished'), 'no routing model call')
  })

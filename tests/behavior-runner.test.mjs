import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { readBehavior } from '../packages/behaviors/src/manifest.mjs'
import { directoryTree } from '../packages/behaviors/src/resolve.mjs'
import { BehaviorInputError, runBehavior, testBehavior } from '../packages/sandbox/src/behavior.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { sampleManifest, writeBehavior } from './helpers/behaviors.mjs'

const run = promisify(execFile)
const cli = fileURLToPath(new URL('../apps/cli/src/index.mjs', import.meta.url))
const image = await behaviorTestImage()
const dockerOnly = { skip: image ? false : 'Docker or a python3 runner image is not available' }

async function sample(t, options) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-behavior-runner-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const folder = await writeBehavior(dir, options)
  return { folder, behavior: await readBehavior(directoryTree(folder), { label: 'test' }) }
}

const networkScript = `import json, os, socket
reached = True
try:
    socket.create_connection(("1.1.1.1", 53), timeout=3).close()
except OSError:
    reached = False
json.dump({"status": "ok", "value": 0, "summary": "reached" if reached else "offline"}, open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"))
`

const clockScript = `import json, os, time
json.dump({"status": "ok", "value": time.time_ns() % 1000000007, "summary": "clock"}, open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"))
`

test('a behavior loads when its folder is reached through a symlink', async (t) => {
  const { folder } = await sample(t)
  const link = join(folder, '..', 'link')
  await symlink(folder, link)
  const behavior = await readBehavior(directoryTree(link), { label: 'test' })
  assert.equal(behavior.id, 'double')
})

test('bad input is rejected before any container starts', async (t) => {
  const { behavior } = await sample(t)
  let started = false
  await assert.rejects(runBehavior({ behavior, input: { value: 'two' }, image: 'never-used', signal: AbortSignal.timeout(5000),
    onStart: () => { started = true } }), (error) => error instanceof BehaviorInputError && /input does not match/.test(error.message))
  assert.equal(started, false)
})

test('a sample behavior returns schema-valid output in the locked container', dockerOnly, async (t) => {
  const { behavior } = await sample(t)
  const result = await runBehavior({ behavior, input: { value: 21 }, image, signal: AbortSignal.timeout(60_000) })
  assert.deepEqual(result.output, { status: 'ok', summary: 'Doubled 21 to 42.', value: 42 })
  assert.equal(result.exitCode, 0)
  assert.match(result.inputsDigest, /^[a-f0-9]{64}$/)
})

test('a network call inside the container fails', dockerOnly, async (t) => {
  const { behavior } = await sample(t, { script: networkScript, fixtures: {
    a: [{ value: 1 }, { status: 'ok', value: 0, summary: 'offline' }], b: [{ value: 2 }, { status: 'ok', value: 0, summary: 'offline' }],
  } })
  const result = await runBehavior({ behavior, input: { value: 1 }, image, signal: AbortSignal.timeout(60_000) })
  assert.equal(result.output.summary, 'offline')
})

test('output that breaks the output schema fails the run', async (t) => {
  const { behavior } = await sample(t, { script: `import json, os\njson.dump({"status": "maybe", "value": 1}, open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"))\n` })
  await assert.rejects(runBehavior({ behavior, input: { value: 1 }, sandbox: false, signal: AbortSignal.timeout(20_000) }),
    /output does not match the output schema/)
})

test('a file the manifest does not list is refused', async (t) => {
  const { behavior } = await sample(t, { manifest: sampleManifest({ files: ['deliverables/quote.md'] }), script: `import json, os
out = os.environ["BEHAVIOR_OUT"]
os.makedirs(os.path.join(out, "files", "deliverables"), exist_ok=True)
open(os.path.join(out, "files", "deliverables", "other.md"), "w").write("x")
json.dump({"status": "ok", "value": 1}, open(os.path.join(out, "output.json"), "w"))
` })
  await assert.rejects(runBehavior({ behavior, input: { value: 1 }, sandbox: false, signal: AbortSignal.timeout(20_000) }),
    /deliverables\/other.md is not listed in files/)
  const pattern = async (glob) => runBehavior({ behavior: { ...behavior, files: (await sample(t, { manifest: sampleManifest({ files: [glob] }) })).behavior.files },
    input: { value: 1 }, sandbox: false, signal: AbortSignal.timeout(20_000) })
  assert.deepEqual((await pattern('*/other.md')).files.map(({ path }) => path), ['deliverables/other.md'])
  await assert.rejects(pattern('*.md'), /is not listed in files/, 'a * stays inside one folder')
  await assert.rejects(pattern('**/other.md'), /files/)
})

test('behavior test passes a deterministic behavior and fails one that prints the clock', async (t) => {
  const good = await sample(t)
  const pass = await testBehavior({ behavior: good.behavior, sandbox: false, signal: AbortSignal.timeout(60_000) })
  assert.ok(pass.every(({ pass }) => pass), JSON.stringify(pass))
  const clock = await sample(t, { script: clockScript, fixtures: {
    a: [{ value: 1 }, { status: 'ok', value: 1, summary: 'clock' }], b: [{ value: 2 }, { status: 'ok', value: 2, summary: 'clock' }],
  } })
  const fail = await testBehavior({ behavior: clock.behavior, sandbox: false, signal: AbortSignal.timeout(60_000) })
  assert.ok(fail.every(({ pass }) => !pass))
  assert.match(fail[0].reason, /not deterministic/)
})

test('the CLI runs and tests a behavior folder', async (t) => {
  const good = await sample(t)
  const input = join(good.folder, '..', 'in.json')
  await writeFile(input, JSON.stringify({ value: 5 }))
  const { stdout } = await run(process.execPath, [cli, 'behavior', 'run', good.folder, '--input', input, '--no-sandbox'])
  assert.equal(JSON.parse(stdout).output.value, 10)
  const tested = await run(process.execPath, [cli, 'behavior', 'test', good.folder, '--no-sandbox'])
  assert.match(tested.stdout, /2 of 2 fixtures passed/)
  const clock = await sample(t, { script: clockScript, fixtures: {
    a: [{ value: 1 }, { status: 'ok', value: 1, summary: 'clock' }], b: [{ value: 2 }, { status: 'ok', value: 2, summary: 'clock' }],
  } })
  await assert.rejects(run(process.execPath, [cli, 'behavior', 'test', clock.folder, '--no-sandbox']),
    (error) => error.code === 1 && /not deterministic/.test(error.stdout))
})

test('behavior test runs fixtures inside the container', dockerOnly, async (t) => {
  const good = await sample(t)
  const results = await testBehavior({ behavior: good.behavior, image, signal: AbortSignal.timeout(120_000) })
  assert.ok(results.every(({ pass }) => pass), JSON.stringify(results))
})

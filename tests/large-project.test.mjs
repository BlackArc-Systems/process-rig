import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runBehavior } from '../packages/sandbox/src/behavior.mjs'
import { startRunner, verifyRemotely } from '../packages/sandbox/src/remote-runner.mjs'
import { verifyWorkspace } from '../packages/sandbox/src/runner.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'

const image = await behaviorTestImage()
const megabytes = 450
const signal = () => AbortSignal.timeout(120_000)
const count = 'cat part-* | wc -c'
const bytes = megabytes * 1024 * 1024

async function largeProject(t) {
  const directory = await mkdtemp(join(tmpdir(), 'large-project-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const part = randomBytes(50 * 1024 * 1024)
  for (let index = 0; index < megabytes / 50; index += 1) await writeFile(join(directory, 'part-' + index), part)
  return directory
}

test('a check, a remote check and a behavior run on a 450 MB project', { skip: !image && 'needs Docker and a test image' }, async (t) => {
  const project = await largeProject(t)

  await t.test('local check', async () => {
    const result = await verifyWorkspace(project, image, count + '; echo changed > part-0; exit 3', signal())
    assert.equal(result.stdout.trim(), String(bytes))
    assert.equal(result.exitCode, 3)
  })

  await t.test('remote check', async () => {
    const token = 'a-test-token-of-24-characters'
    const runner = await startRunner({ BSF_RUNNER_TOKEN: token, BSF_RUNNER_IMAGE: image, BSF_RUNNER_PORT: '0' })
    try {
      const config = { url: 'http://127.0.0.1:' + runner.server.address().port + '/verify', token }
      const result = await verifyRemotely(project, config, count, signal())
      assert.deepEqual([result.exitCode, result.stdout.trim()], [0, String(bytes)])
    } finally { await runner.close() }
  })

  await t.test('behavior', async () => {
    const behavior = {
      id: 'count', runner: 'python', entry: ['python3', 'run.py'], connections: [], files: [], mounts: {}, workspace: 'read', timeoutSeconds: 60,
      inputs: { type: 'object' }, outputs: { type: 'object', properties: { bytes: { type: 'integer' } }, required: ['bytes'] },
      code: { 'run.py': 'import json, os\nfrom pathlib import Path\n' +
        'total = sum(p.stat().st_size for p in Path(os.environ["BEHAVIOR_WORKSPACE"]).iterdir())\n' +
        'Path(os.environ["BEHAVIOR_OUT"], "output.json").write_text(json.dumps({"bytes": total}))\n' },
    }
    const result = await runBehavior({ behavior, input: {}, image, workspace: project, signal: signal() })
    assert.equal(result.output.bytes, bytes)
  })
})

test('file attributes add no warnings and no extra files', { skip: (!image || process.platform !== 'darwin') && 'needs macOS, Docker and a test image' }, async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'attributes-'))
  t.after(() => rm(project, { recursive: true, force: true }))
  await writeFile(join(project, 'a.txt'), 'a')
  execFileSync('xattr', ['-w', 'com.example.note', 'x', join(project, 'a.txt')])
  const result = await verifyWorkspace(project, image, 'ls -A', signal())
  assert.deepEqual([result.stdout, result.stderr], ['a.txt\n', ''])
})

test('a project that cannot be packed fails the check instead of testing half of it', { skip: !image && 'needs Docker and a test image' }, async () => {
  await assert.rejects(verifyWorkspace('/no/such/project', image, 'true', signal()), /Could not copy the project/)
})

test('a check that runs past its time limit is stopped', { skip: !image && 'needs Docker and a test image' }, async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'small-project-'))
  t.after(() => rm(project, { recursive: true, force: true }))
  await assert.rejects(verifyWorkspace(project, image, 'sleep 30', AbortSignal.timeout(4000)), { name: 'TimeoutError' })
})

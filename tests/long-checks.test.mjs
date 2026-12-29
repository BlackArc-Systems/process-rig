import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { startRunner, verifyRemotely } from '../packages/sandbox/src/remote-runner.mjs'
import { runBehavior } from '../packages/sandbox/src/behavior.mjs'
import { checkTimeLimitMs, verifyWorkspace } from '../packages/sandbox/src/runner.mjs'
import { behaviorFactoryYaml, sampleManifest, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'

const image = await behaviorTestImage()
const hour = 3600

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-long-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('a code step can run for hours, up to one day', async (t) => {
  const load = async (timeoutSeconds) => {
    const dir = await folder(t)
    await writeBehaviorFactory(dir, behaviorFactoryYaml())
    await writeBehavior(join(dir, 'behaviors'), { manifest: sampleManifest({ timeoutSeconds }) })
    return loadFactory(dir)
  }
  const factory = await load(24 * hour)
  assert.equal(factory.blueprints[0].stages.find(({ id }) => id === 'compute').behavior.manifest.timeoutSeconds, 24 * hour)
  await assert.rejects(load(24 * hour + 1), /timeoutSeconds must be 1 to 86400/)
})

test('a code step gets the processors and memory it asks for', { skip: image ? false : 'Docker is not available' }, async (t) => {
  const load = async (instanceShape) => {
    const dir = await folder(t)
    await writeBehaviorFactory(dir, behaviorFactoryYaml())
    await writeBehavior(join(dir, 'behaviors'), { manifest: sampleManifest({ instanceShape }) })
    return (await loadFactory(dir)).blueprints[0].stages.find(({ id }) => id === 'compute').behavior.manifest
  }
  const behavior = { ...await load({ vcpus: 1, memoryGb: 1 }), entry: ['python3', 'run.py'], files: [], inputs: {}, outputs: {}, code: { 'run.py':
    'import json, os\nread = lambda name: open("/sys/fs/cgroup/" + name).read().split()\n' +
    'open(os.environ["BEHAVIOR_OUT"] + "/output.json", "w").write(json.dumps({"cpu": read("cpu.max"), "memory": read("memory.max")}))\n' } }
  const { output } = await runBehavior({ behavior, input: {}, image, signal: AbortSignal.timeout(60_000) })
  assert.deepEqual(output, { cpu: ['100000', '100000'], memory: [String(1024 ** 3)] })
  for (const shape of [{ vcpus: 17, memoryGb: 1 }, { vcpus: 1, memoryGb: 33 }, { vcpus: 1 }, 'large']) await assert.rejects(load(shape), /instanceShape/)
})

test("a worker's check can run for hours", () => {
  assert.ok(checkTimeLimitMs >= 4 * hour * 1000)
})

test('a check can start as many processes as a large test suite', { skip: image ? false : 'Docker is not available' }, async (t) => {
  const dir = await folder(t)
  await writeFile(join(dir, 'many.py'), 'import subprocess\nkids = [subprocess.Popen(["sleep", "5"]) for _ in range(400)]\nprint(len(kids))\n[kid.kill() for kid in kids]\n')
  const { exitCode, stdout, stderr } = await verifyWorkspace(dir, image, 'python3 many.py', AbortSignal.timeout(60_000))
  assert.equal(exitCode, 0, stderr.slice(-500))
  assert.equal(stdout.trim(), '400')
})

test('a check that prints a lot keeps the end, where the failures are', { skip: image ? false : 'Docker is not available' }, async (t) => {
  const dir = await folder(t)
  const { exitCode, stdout } = await verifyWorkspace(dir, image, 'python3 -c "print(\'x\' * 999 + chr(10), end=chr(0)) or [print(\'line\', n, \'y\' * 90) for n in range(5000)]"; echo LAST; exit 2', AbortSignal.timeout(60_000))
  assert.equal(exitCode, 2)
  assert.equal(stdout.length, 128 * 1024)
  assert.ok(stdout.endsWith('LAST\n'))
})

test('a remote runner that refuses the check says so', async (t) => {
  const token = 'a-test-token-of-24-characters'
  const runner = await startRunner({ BSF_RUNNER_TOKEN: token, BSF_RUNNER_IMAGE: 'any:image', BSF_RUNNER_PORT: '0' })
  t.after(() => runner.close())
  const url = 'http://127.0.0.1:' + runner.server.address().port + '/verify'
  await assert.rejects(verifyRemotely(await folder(t), { url, token: 'another-token-of-24-characters' }, 'true', AbortSignal.timeout(20_000)), /returned HTTP 401/)
})

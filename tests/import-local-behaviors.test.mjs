// A factory that keeps its own behaviors next to factory.yaml must work the same imported through the API
// as loaded from disk: behaviors/<id>/ is factory source, under path, type, size and secret rules.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { stringify } from 'yaml'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { readFactorySource } from '../packages/ofs-loader/src/factory-source.mjs'
import { isFactorySourcePath } from '../packages/ofs-loader/src/source-paths.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { behaviorFactoryYaml, doubleScript, sampleManifest, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'

const run = promisify(execFile)
const image = await behaviorTestImage()

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function open(t, env = {}) {
  const dataDir = await tempDir(t, 'processrig-import-behaviors-data-')
  const app = await startServer(readConfig({ BSF_FACTORY_DIR: resolve('factories/minimal'), BSF_PORT: '0', BSF_DATA_DIR: dataDir, ...env }))
  t.after(() => app.close())
  const origin = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const request = async (path, payload, method = payload ? 'POST' : 'GET') => {
    const response = await fetch(origin + path, { method, headers: payload ? { 'Content-Type': 'application/json' } : {},
      body: payload && JSON.stringify(payload) })
    return { status: response.status, body: await response.json() }
  }
  return { request, dataDir }
}

const fixture = (value) => JSON.stringify(value) + '\n'
const behaviorFiles = (script = doubleScript) => ({
  'behaviors/double/behavior.yaml': stringify(sampleManifest()),
  'behaviors/double/run.py': script,
  'behaviors/double/fixtures/small/input.json': fixture({ value: 2 }),
  'behaviors/double/fixtures/small/expected.json': fixture({ status: 'ok', summary: 'Doubled 2 to 4.', value: 4 }),
  'behaviors/double/fixtures/large/input.json': fixture({ value: 60 }),
  'behaviors/double/fixtures/large/expected.json': fixture({ status: 'too_big', summary: 'Doubled 60 to 120.', value: 120 }),
})
const factoryFiles = (extra = {}) => ({
  'factory.yaml': behaviorFactoryYaml(),
  'workers/lead/worker.md': '---\nworkerRole: foreman\n---\nLead the work.\n',
  'workers/helper/worker.md': '---\nworkerRole: custom\n---\nHelp with the work.\n',
  ...behaviorFiles(), ...extra,
})

test('behavior paths: behaviors/<id>/ files of a supported text type, inside the folder, up to six folders deep', () => {
  for (const path of ['behaviors/double/behavior.yaml', 'behaviors/double/run.py', 'behaviors/double/lib/util.py',
    'behaviors/double/fixtures/small/input.json', 'behaviors/double/fixtures/a/mounts/state/raw/history.jsonl',
    'behaviors/double/fixtures/a/workspace/VERSION', 'behaviors/double/fixtures/a/mounts/s/.keep', 'behaviors/double/prepare']) {
    assert.equal(isFactorySourcePath(path), true, path)
  }
  for (const path of ['behaviors/double', 'behaviors/Double/run.py', 'behaviors/double/../x.py', 'behaviors/double/./run.py',
    '/behaviors/double/run.py', 'behaviors//run.py', 'behaviors/double/lib.so', 'behaviors/double/run.pyc',
    'behaviors/double/.git/config', 'behaviors/double/.env', 'behaviors/double/key.pem', 'behaviors/double/a\\b.py',
    'behaviors/double/a/b/c/d/e/f/g/deep.py']) {
    assert.equal(isFactorySourcePath(path), false, path)
  }
})

test('an imported factory with its own behavior loads, tests, runs, and a re-import replaces its behavior files', async (t) => {
  const env = image ? { BSF_BEHAVIOR_RUNNERS: JSON.stringify({ 'behaviors-python': image }), BSF_RUNNER_IMAGES: JSON.stringify([image]) } : {}
  const { request, dataDir } = await open(t, env)
  const files = factoryFiles({ 'behaviors/double/lib/notes.md': 'Helper notes.\n' })
  const created = await request('/factories', { id: 'local-double', files })
  assert.equal(created.status, 201, created.body.error)
  const source = await request('/factories/local-double/source')
  assert.deepEqual(source.body.files, files)
  assert.equal((await request('/factory?factory=local-double')).status, 200)

  // The behavior test path: the stored revision holds the behavior folder, so the CLI tests it as on disk.
  const folder = join(dataDir, 'factories', 'local-double', 'revisions', source.body.revision, 'behaviors', 'double')
  const tested = await run(process.execPath, ['apps/cli/src/index.mjs', 'behavior', 'test', folder, '--no-sandbox'])
  assert.match(tested.stdout, /double@1\.0\.0: 2 of 2 fixtures passed without a sandbox/)
  if (image) {
    const boxed = await run(process.execPath, ['apps/cli/src/index.mjs', 'behavior', 'test', folder, '--image', image])
    assert.match(boxed.stdout, /2 of 2 fixtures passed in /)
  }

  // A re-import is a new revision: changed files change it, a dropped file is gone from it, the old one keeps it.
  const next = factoryFiles()
  next['behaviors/double/run.py'] = '# version two\n' + doubleScript
  const saved = await request('/factories/local-double/source', { files: next, revision: source.body.revision }, 'PUT')
  assert.equal(saved.status, 200, saved.body.error)
  assert.notEqual(saved.body.revision, source.body.revision)
  assert.deepEqual((await request('/factories/local-double/source')).body.files, next)
  const revisionDir = (revision) => join(dataDir, 'factories', 'local-double', 'revisions', revision, 'behaviors', 'double')
  await assert.rejects(readFile(join(revisionDir(saved.body.revision), 'lib', 'notes.md')), { code: 'ENOENT' })
  const old = await request('/factories/local-double/revisions?revision=' + source.body.revision)
  assert.equal(old.body.files['behaviors/double/lib/notes.md'], 'Helper notes.\n')
  assert.equal(old.body.files['behaviors/double/run.py'], doubleScript)

  // A run of the imported factory uses the imported behavior, in the sandbox when a runner image is approved.
  const thread = await request('/threads?factory=local-double', { title: 'Double it', prompt: 'Double 21.' })
  assert.equal(thread.status, 201, thread.body.error)
  let current
  for (let attempt = 0; attempt < 400; attempt++) {
    current = (await request('/threads/' + thread.body.id + '?factory=local-double')).body
    if (['waiting', 'completed', 'failed'].includes(current.status)) break
    await delay(25)
  }
  assert.notEqual(current.status, 'failed', current.events?.at(-1)?.message)
  const record = current.data.find(({ name }) => name === 'compute.result')
  assert.ok(record, 'the behavior stage saved its result')
  assert.equal(record.behavior, 'double')
  if (image) {
    assert.deepEqual(record.value, { status: 'ok', summary: 'Doubled 21 to 42.', value: 42 })
    const finished = current.events.find(({ type }) => type === 'behavior.finished')
    assert.equal(finished.data.exitCode, 0)
    assert.equal(record.demo, false)
  }
})

test('an import refuses unsafe behavior files and stores nothing', async (t) => {
  const { request } = await open(t)
  const big = 'x'.repeat(256 * 1024 + 1)
  const cases = [
    ['path escape', { 'behaviors/double/../../factory.yaml': 'x' }, 400, /supported factory paths|behavior file/],
    ['absolute path', { '/etc/cron.d/job': 'x' }, 400, /supported factory paths/],
    ['hidden folder', { 'behaviors/double/.git/config': 'x' }, 400, /behavior file/],
    ['forbidden type', { 'behaviors/double/lib.so': 'x' }, 400, /behavior file .*supported text type/],
    ['oversize file', { 'behaviors/double/big.txt': big }, 400, /256 KiB/],
    ['oversize total', Object.fromEntries(Array.from({ length: 17 }, (_, index) => ['behaviors/double/data/' + index + '.txt', 'y'.repeat(250 * 1024)])),
      413, /behavior files exceed 4 MiB/],
    ['secret shape', { 'behaviors/double/run.py': doubleScript + '# AKIA' + 'ABCDEFGHIJKLMNOP\n' }, 400, /secret shape/],
    ['binary text', { 'behaviors/double/data.txt': 'a\u0000b' }, 400, /text/],
    ['file and folder', { 'behaviors/double/fixtures': 'x' }, 400, /both a file and a folder/],
  ]
  for (const [label, extra, status, message] of cases) {
    const result = await request('/factories', { id: 'refused', files: factoryFiles(extra) })
    assert.equal(result.status, status, label + ': ' + result.body.error)
    assert.match(result.body.error, message, label)
  }
  const listed = (await request('/factories')).body.factories.map(({ id }) => id)
  assert.equal(listed.includes('refused'), false)
})

test('the folder reader sends behaviors, reports files it skips, and refuses symlinks', async (t) => {
  const root = await tempDir(t, 'processrig-import-behaviors-folder-')
  const factory = join(root, 'factory')
  await writeBehaviorFactory(factory, behaviorFactoryYaml())
  await writeBehavior(join(factory, 'behaviors'))
  await mkdir(join(factory, 'behaviors', 'double', '__pycache__'))
  await writeFile(join(factory, 'behaviors', 'double', '__pycache__', 'run.cpython-312.pyc'), 'compiled')
  const { files, skipped } = await readFactorySource(factory)
  assert.deepEqual(Object.keys(files).filter((path) => path.startsWith('behaviors/')).sort(), Object.keys(behaviorFiles()).sort())
  assert.deepEqual(skipped, ['behaviors/double/__pycache__/run.cpython-312.pyc'])

  await writeFile(join(root, 'outside.py'), 'print("outside")\n')
  await symlink(join(root, 'outside.py'), join(factory, 'behaviors', 'double', 'helper.py'))
  await assert.rejects(readFactorySource(factory), /behaviors\/double\/helper\.py: symlinks are not supported/)
  await rm(join(factory, 'behaviors', 'double', 'helper.py'))
  await symlink(join(root, 'elsewhere'), join(factory, 'behaviors', 'linked'))
  await assert.rejects(readFactorySource(factory), /behaviors\/linked: symlinks are not supported/)
})

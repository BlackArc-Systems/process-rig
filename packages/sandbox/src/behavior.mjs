// Run a behavior: tar in, tar out, in the same locked container as verification
// (no network, read-only root, all capabilities dropped, user 65534, memory and process limits).
// --no-sandbox runs the entry on the host for shell use and tests; it is not isolated.
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual, promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileSchema, schemaErrors } from '../../behaviors/src/manifest.mjs'
import { applyOps, formatOf, openState } from '../../workspaces/src/state.mjs'
import { globPattern } from '../../workspaces/src/index.mjs'

const execute = promisify(execFile)
const archiveLimit = 32 * 1024 * 1024
const outputLimit = 1024 * 1024
const stderrLimit = 64 * 1024
export const planLimit = 50

export class BehaviorInputError extends Error {}
export class BehaviorFailed extends Error {
  constructor(message, { exitCode, stderr } = {}) {
    super(message)
    this.exitCode = exitCode
    this.stderr = stderr
  }
}

// BSF_BEHAVIOR_RUNNERS maps runner names to Docker images, e.g. {"behaviors-python": "processrig-behaviors-python:0.1.0"}.
// The server also requires each image to be approved in BSF_RUNNER_IMAGES.
export function readBehaviorRunners(env) {
  const raw = JSON.parse(env.BSF_BEHAVIOR_RUNNERS || '{}')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length > 16) {
    throw new Error('BSF_BEHAVIOR_RUNNERS must map up to 16 runner names to Docker images')
  }
  return new Map(Object.entries(raw).map(([name, image]) => {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(name) || typeof image !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9/_.:@-]{0,254}$/.test(image)) {
      throw new Error('Invalid BSF_BEHAVIOR_RUNNERS entry ' + name)
    }
    return [name, image]
  }))
}

const checks = new WeakMap()
function validator(schema, label) {
  if (!checks.has(schema)) checks.set(schema, compileSchema(schema, label))
  return checks.get(schema)
}

// Stable bytes for digests: keys sorted at every level.
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

// The cache key: the input, the answers from connections, and the digest of each mounted work copy.
export const inputsDigest = (input, responses, mounts) =>
  createHash('sha256').update(canonicalJson({ input, responses: responses ?? null, ...(mounts && Object.keys(mounts).length && { mounts }) })).digest('hex')

export function checkBehaviorInput(behavior, input) {
  const check = validator(behavior.inputs, behavior.id + ': inputs')
  if (!check(input)) throw new BehaviorInputError(behavior.id + ': input does not match the input schema: ' + schemaErrors(check))
}

const scriptEnv = (phase) => ({
  TZ: 'UTC', LC_ALL: 'C.UTF-8', PYTHONHASHSEED: '0', PYTHONDONTWRITEBYTECODE: '1', SOURCE_DATE_EPOCH: '0',
  BEHAVIOR_PHASE: phase,
})

async function walkFiles(directory, prefix = '') {
  const found = []
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true }).catch(() => [])) {
    const path = prefix ? prefix + '/' + entry.name : entry.name
    if (entry.isDirectory()) found.push(...await walkFiles(directory, path))
    else if (entry.isFile()) found.push(path)
    else throw new BehaviorFailed('Behavior output may contain regular files only: ' + path)
  }
  return found
}

const hasMounts = (behavior) => Object.keys(behavior.mounts ?? {}).length > 0
const copyTree = (from, to, signal) => execute('sh', ['-c', 'tar -cf - --exclude=.git -C "$1" . | tar -xf - -C "$2"', 'copy', from, to], { signal, timeout: 25_000 })

async function prepareJob(behavior, input, responses, workspace, signal, mounts) {
  const job = await mkdtemp(join(tmpdir(), 'processrig-behavior-'))
  for (const [path, text] of Object.entries(behavior.code)) {
    await mkdir(dirname(join(job, 'behavior', path)), { recursive: true })
    await writeFile(join(job, 'behavior', path), text)
  }
  await mkdir(join(job, 'in'))
  await mkdir(join(job, 'out', 'files'), { recursive: true })
  await writeFile(join(job, 'in', 'input.json'), JSON.stringify(input))
  if (responses) await writeFile(join(job, 'in', 'responses.json'), JSON.stringify(responses))
  if (behavior.workspace === 'read' && workspace) {
    await mkdir(join(job, 'workspace'))
    await execute('sh', ['-c', 'tar -cf - --exclude=.git -C "$1" . | tar -xf - -C "$2"', 'copy', workspace, join(job, 'workspace')],
      { signal, timeout: 25_000 })
  }
  // Mounts: the run's work copy of each persistent workspace the stage binds, at mounts/<name>.
  if (hasMounts(behavior)) {
    for (const name of Object.keys(behavior.mounts)) {
      await mkdir(join(job, 'mounts', name), { recursive: true })
      if (mounts?.[name]) await copyTree(mounts[name], join(job, 'mounts', name), signal)
    }
  }
  return job
}

function command(behavior, phase) {
  return behavior.connections.length ? [...behavior.entry, phase] : behavior.entry
}

async function runInDocker(behavior, job, phase, image, signal) {
  const { stdout: archive } = await execute('tar', ['-cf', '-', '-C', job, 'behavior', 'in', ...(behavior.workspace === 'read' ? ['workspace'] : []),
    ...(hasMounts(behavior) ? ['mounts'] : [])],
    { encoding: 'buffer', maxBuffer: archiveLimit, signal, timeout: 25_000 }).catch((error) => {
    signal.throwIfAborted()
    throw new BehaviorFailed('Could not pack the behavior within the 32 MiB limit', { cause: error })
  })
  const name = 'processrig-behavior-' + randomUUID()
  const env = Object.entries({ ...scriptEnv(phase), HOME: '/tmp', BEHAVIOR_IN: '/work/job/in', BEHAVIOR_OUT: '/work/job/out',
    BEHAVIOR_WORKSPACE: '/work/job/workspace', BEHAVIOR_MOUNTS: '/work/job/mounts' }).flatMap(([key, value]) => ['--env', key + '=' + value])
  const script = 'set -e; mkdir /work/job; cd /work/job; tar -xf - --no-same-owner --no-same-permissions; mkdir -p out/files out/mounts; cd behavior; ' +
    'set +e; "$@" 1>&2; code=$?; cd /work/job; tar -cf - out; exit $code'
  const args = ['run', '--interactive', '--name', name, '--rm', '--pull', 'never', '--network', 'none',
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--user', '65534:65534', '--pids-limit', '128', '--memory', '768m', '--cpus', '2',
    '--tmpfs', '/work:rw,exec,nosuid,nodev,size=384m,mode=1777', '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m,mode=1777',
    ...env, '--workdir', '/work', '--entrypoint', '/bin/sh', image, '-c', script, 'processrig-behavior', ...command(behavior, phase)]
  try {
    const operation = execute('docker', args, { signal, encoding: 'buffer', maxBuffer: archiveLimit,
      timeout: behavior.timeoutSeconds * 1000 + 15_000, killSignal: 'SIGKILL' })
    operation.child.stdin.on('error', () => {})
    operation.child.stdin.end(archive)
    const { stdout, stderr } = await operation
    await mkdir(join(job, 'result'))
    await unpack(stdout, join(job, 'result'), signal)
    return { exitCode: 0, stderr: stderr.toString('utf8').slice(-stderrLimit), out: join(job, 'result', 'out') }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof BehaviorFailed) throw error
    const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString('utf8').slice(-stderrLimit) : ''
    if (typeof error.code === 'number' && error.code !== 125) {
      throw new BehaviorFailed(behavior.id + ' exited with code ' + error.code, { exitCode: error.code, stderr })
    }
    throw new BehaviorFailed('The behavior container could not run. Check the runner image and its approval.', { stderr, cause: error })
  } finally {
    await execute('docker', ['rm', '-f', name], { timeout: 5000 }).catch(() => {})
  }
}

async function unpack(archive, directory, signal) {
  await new Promise((done, fail) => {
    const child = spawn('tar', ['-xf', '-', '--no-same-owner', '--no-same-permissions', '-C', directory], { signal, stdio: ['pipe', 'ignore', 'ignore'] })
    child.on('error', fail)
    child.on('close', (code) => code === 0 ? done() : fail(new BehaviorFailed('The behavior returned an unreadable output archive')))
    child.stdin.on('error', () => {})
    child.stdin.end(archive)
  })
}

async function runOnHost(behavior, job, phase, signal) {
  const [program, ...args] = command(behavior, phase)
  const env = { PATH: process.env.PATH, HOME: job, ...scriptEnv(phase),
    BEHAVIOR_IN: join(job, 'in'), BEHAVIOR_OUT: join(job, 'out'), BEHAVIOR_WORKSPACE: join(job, 'workspace'), BEHAVIOR_MOUNTS: join(job, 'mounts') }
  const result = await new Promise((done, fail) => {
    const child = spawn(program, args, { cwd: join(job, 'behavior'), env, signal, stdio: ['ignore', 'pipe', 'pipe'],
      timeout: behavior.timeoutSeconds * 1000, killSignal: 'SIGKILL' })
    let stderr = ''
    const keep = (chunk) => { stderr = (stderr + chunk).slice(-stderrLimit) }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', fail)
    child.on('close', (code) => done({ code, stderr }))
  })
  signal.throwIfAborted()
  if (result.code !== 0) throw new BehaviorFailed(behavior.id + ' exited with code ' + result.code, { exitCode: result.code, stderr: result.stderr })
  return { exitCode: 0, stderr: result.stderr, out: join(job, 'out') }
}

function checkPlan(behavior, plan) {
  if (!Array.isArray(plan) || plan.length > planLimit) throw new BehaviorFailed(behavior.id + ': the plan must list up to ' + planLimit + ' requests')
  const keys = new Set()
  for (const item of plan) {
    if (!item || typeof item.key !== 'string' || !/^[\w.:@/-]{1,80}$/.test(item.key) || keys.has(item.key) ||
        typeof item.tool !== 'string' || !item.args || typeof item.args !== 'object' || Array.isArray(item.args) ||
        (item.allowNoAnswer !== undefined && typeof item.allowNoAnswer !== 'boolean')) {
      throw new BehaviorFailed(behavior.id + ': each plan request needs a unique key, a tool and an args object (allowNoAnswer, if set, is true or false)')
    }
    keys.add(item.key)
  }
  return plan
}

// Returns { output | plan, raw, files, exitCode, durationMs, stderr, inputsDigest }.
export async function runBehavior({ behavior, input, responses, phase = 'run', image, sandbox = true, workspace, mounts, mountDigests, signal, onStart }) {
  checkBehaviorInput(behavior, input)
  if (sandbox && !image) throw new BehaviorFailed('No approved runner image is configured for ' + behavior.runner)
  const job = await prepareJob(behavior, input, responses, workspace, signal, mounts)
  await mkdir(join(job, 'out', 'mounts'), { recursive: true })
  const started = performance.now()
  try {
    onStart?.()
    const result = sandbox ? await runInDocker(behavior, job, phase, image, signal) : await runOnHost(behavior, job, phase, signal)
    const file = join(result.out, phase === 'plan' ? 'plan.json' : 'output.json')
    const size = await stat(file).then(({ size }) => size, () => -1)
    if (size < 0) throw new BehaviorFailed(behavior.id + ': the behavior wrote no ' + (phase === 'plan' ? 'plan.json' : 'output.json'))
    if (size > outputLimit) throw new BehaviorFailed(behavior.id + ': the output exceeds 1 MiB')
    const raw = await readFile(file, 'utf8')
    let value
    try { value = JSON.parse(raw) } catch { throw new BehaviorFailed(behavior.id + ': the output is not valid JSON') }
    const durationMs = Math.round(performance.now() - started)
    const common = { raw, exitCode: 0, durationMs, stderr: result.stderr, inputsDigest: inputsDigest(input, responses, mountDigests) }
    if (phase === 'plan') return { ...common, plan: checkPlan(behavior, value), files: [] }
    const check = validator(behavior.outputs, behavior.id + ': outputs')
    if (!check(value)) throw new BehaviorFailed(behavior.id + ': output does not match the output schema: ' + schemaErrors(check))
    const files = []
    let size2 = 0
    for (const path of await walkFiles(join(result.out, 'files'))) {
      if (!behavior.files.includes(path)) throw new BehaviorFailed(behavior.id + ': ' + path + ' is not listed in files')
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(join(result.out, 'files', path)))
      size2 += Buffer.byteLength(text)
      if (size2 > outputLimit) throw new BehaviorFailed(behavior.id + ': output files exceed 1 MiB')
      files.push({ path, text })
    }
    const { mountFiles, stateOps } = await collectMountChanges(behavior, result.out)
    return { ...common, output: value, files, mountFiles, stateOps }
  } finally {
    await rm(job, { recursive: true, force: true })
  }
}

// out/mounts/<name>/<path>: a new copy of a file the behavior may edit. out/state.json: state operations.
// Every path must be in the mount's edit list.
async function collectMountChanges(behavior, out) {
  const mountFiles = []
  const editable = (mount, path) => Boolean(behavior.mounts?.[mount]?.edit?.some((entry) => entry === path || (/[*?]/.test(entry) && globPattern(entry).test(path))))
  let size = 0
  for (const path of await walkFiles(join(out, 'mounts'))) {
    const [mount, ...rest] = path.split('/')
    const file = rest.join('/')
    if (!editable(mount, file)) throw new BehaviorFailed(behavior.id + ': ' + path + ' is not in the edit list of mount ' + mount)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(join(out, 'mounts', path)))
    size += Buffer.byteLength(text)
    if (size > outputLimit) throw new BehaviorFailed(behavior.id + ': mount files exceed 1 MiB')
    mountFiles.push({ mount, path: file, text })
  }
  let stateOps = []
  const raw = await readFile(join(out, 'state.json'), 'utf8').catch((error) => { if (error.code === 'ENOENT') return null; throw error })
  if (raw !== null) {
    try { stateOps = JSON.parse(raw) } catch { throw new BehaviorFailed(behavior.id + ': out/state.json is not valid JSON') }
    if (!Array.isArray(stateOps) || stateOps.length > 16 || stateOps.some((item) => !item || typeof item.mount !== 'string' ||
        typeof item.file !== 'string' || !Array.isArray(item.ops) || !item.ops.length || item.ops.length > 50)) {
      throw new BehaviorFailed(behavior.id + ': out/state.json lists { mount, file, ops } entries')
    }
    for (const { mount, file } of stateOps) {
      if (!editable(mount, file)) throw new BehaviorFailed(behavior.id + ': ' + mount + '/' + file + ' is not in the edit list of mount ' + mount)
    }
  }
  return { mountFiles, stateOps }
}

// Run each fixture twice. Pass when both runs give the same bytes and the output equals expected.json.
// For a behavior with connections the plan phase runs first (and must match plan.json when present),
// then the run phase gets the fixture's responses.json.
export async function testBehavior({ behavior, image, sandbox = true, signal, mountDirs = {} }) {
  const results = []
  for (const fixture of behavior.fixtures) {
    let workspace
    const mounts = {}
    const scratch = []
    try {
      if (behavior.workspace === 'read') workspace = await fixtureWorkspace(fixture.workspace ?? {})
      for (const name of Object.keys(behavior.mounts ?? {})) {
        if (mountDirs[name]) { mounts[name] = mountDirs[name]; continue }
        mounts[name] = await fixtureWorkspace(fixture.mounts?.[name] ?? {})
        scratch.push(mounts[name])
      }
      const once = async () => {
        let plan
        if (behavior.connections.length) {
          plan = (await runBehavior({ behavior, input: fixture.input, phase: 'plan', image, sandbox, workspace, signal })).raw
        }
        const run = await runBehavior({ behavior, input: fixture.input, responses: fixture.responses, image, sandbox, workspace, mounts, signal })
        return { plan, run }
      }
      const first = await once()
      const second = await once()
      if (first.run.raw !== second.run.raw || first.plan !== second.plan) {
        results.push({ fixture: fixture.name, pass: false, reason: 'not deterministic: two runs gave different bytes' })
      } else if (fixture.plan && !isDeepStrictEqual(JSON.parse(first.plan), fixture.plan)) {
        results.push({ fixture: fixture.name, pass: false, reason: 'the plan does not match plan.json' })
      } else if (!isDeepStrictEqual(first.run.output, fixture.expected)) {
        results.push({ fixture: fixture.name, pass: false, reason: 'the output does not match expected.json',
          actual: first.run.output })
      } else if (fixture.expectedState && !isDeepStrictEqual(await stateAfter(mounts, first.run, fixture.expectedState), fixture.expectedState)) {
        results.push({ fixture: fixture.name, pass: false, reason: 'the mount state after the run does not match expected-state.json',
          actual: await stateAfter(mounts, first.run, fixture.expectedState) })
      } else {
        results.push({ fixture: fixture.name, pass: true, durationMs: first.run.durationMs })
      }
    } catch (error) {
      signal?.throwIfAborted()
      results.push({ fixture: fixture.name, pass: false, reason: error.message + (error.stderr ? '\n' + error.stderr.slice(-2000) : '') })
    } finally {
      if (workspace) await rm(workspace, { recursive: true, force: true })
      for (const folder of scratch) await rm(folder, { recursive: true, force: true })
    }
  }
  return results
}

// The value of each state file named in expected-state.json after the behavior's mount files and operations.
async function stateAfter(mounts, run, expected) {
  const result = {}
  for (const [mount, files] of Object.entries(expected)) {
    result[mount] = {}
    for (const file of Object.keys(files)) {
      const format = formatOf(file)
      const returned = run.mountFiles.find((item) => item.mount === mount && item.path === file)
      const text = returned ? returned.text : await readFile(join(mounts[mount], file), 'utf8').catch(() => null)
      if (text === null) { result[mount][file] = null; continue }
      const state = openState(text, format)
      const ops = run.stateOps.filter((item) => item.mount === mount && item.file === file).flatMap(({ ops: list }) => list)
      if (ops.length) applyOps(state, ops)
      result[mount][file] = state.value
    }
  }
  return result
}

async function fixtureWorkspace(files) {
  const directory = await mkdtemp(join(tmpdir(), 'processrig-fixture-workspace-'))
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true })
    await writeFile(join(directory, path), text)
  }
  return directory
}

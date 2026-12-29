// Behavior manifests: one job in code with typed input and output, a version and fixtures.
// A behavior is read from a "tree" (a factory folder, the repo, or a pinned Git source) and
// returned as plain data, code included, so a thread can pin exactly what ran.
import { createHash } from 'node:crypto'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { parseDocument } from 'yaml'
import { checkGlob } from '../../workspaces/src/index.mjs'
import { validFilePattern } from '../../ofs-loader/src/review-files.mjs'

export const behaviorId = /^[a-z][a-z0-9-]{0,63}$/
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const runnerName = /^[a-z][a-z0-9-]{0,63}$/
const writableFile = /^[\w.*-]+(?:\/[\w.*-]+)*$/
const relativeFile = /^[\w.-]+(?:\/[\w.-]+)*$/
const secretName = /^[A-Z_][A-Z0-9_]{0,79}$/
const toolName = /^[a-z][a-z0-9_]{0,47}$/
const fileLimit = 256 * 1024
const totalLimit = 1024 * 1024
const maxTimeoutSeconds = 86_400 // one day
export const maxInstanceShape = { vcpus: 16, memoryGb: 32 }
const known = new Set(['id', 'version', 'description', 'guidance', 'runner', 'entry', 'timeoutSeconds', 'instanceShape', 'workspace',
  'inputs', 'outputs', 'files', 'connections', 'secrets', 'effects', 'mounts'])
export const mountName = /^[a-z][a-z0-9_-]{0,31}$/

// mounts: persistent workspaces the stage binds by name. { <name>: { edit?: [files it may change] } }
function readMounts(value, fail) {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 8) fail('mounts must map up to 8 mount names')
  const mounts = {}
  for (const [name, spec] of Object.entries(value)) {
    if (!mountName.test(name)) fail('mount names are short lowercase names: ' + name)
    if (spec !== null && (typeof spec !== 'object' || Array.isArray(spec) || Object.keys(spec).some((key) => key !== 'edit'))) {
      fail('mount ' + name + ' takes only an edit list')
    }
    const edit = spec?.edit
    if (edit !== undefined && (!Array.isArray(edit) || edit.length > 64 || new Set(edit).size !== edit.length ||
        edit.some((path) => typeof path !== 'string' || !(relativeFile.test(path) || /[*?]/.test(path)) || !checkGlob(path)))) {
      fail('mount ' + name + ': edit must list relative file paths or globs (*, **, ?)')
    }
    mounts[name] = edit?.length ? { edit: [...edit] } : {}
  }
  return mounts
}

export function parseBehaviorRef(value) {
  const match = typeof value === 'string' && /^(?:([a-z][a-z0-9-]{0,39})\/)?([a-z][a-z0-9-]{0,63})@([1-9]\d{0,3}|0)$/.exec(value)
  if (!match) throw new Error('Behavior references look like id@major or source/id@major: ' + String(value))
  return { source: match[1] ?? null, id: match[2], major: Number(match[3]) }
}

let ajv
export function schemaCompiler() {
  if (!ajv) {
    ajv = new Ajv2020({ allErrors: true, strict: false })
    addFormats(ajv)
  }
  return ajv
}

export function compileSchema(schema, label) {
  try { return schemaCompiler().compile(schema) }
  catch (error) { throw new Error(label + ' is not a valid JSON Schema: ' + error.message, { cause: error }) }
}

export function schemaErrors(check) {
  return (check.errors ?? []).slice(0, 5).map((error) => (error.instancePath || '/') + ' ' + error.message).join(', ')
}

function parseJson(text, label) {
  try { return JSON.parse(text) }
  catch { throw new Error(label + ' is not valid JSON') }
}

function list(value, pattern, label, max = 32) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > max || new Set(value).size !== value.length ||
      value.some((item) => typeof item !== 'string' || !pattern.test(item))) throw new Error(label + ' must list unique names')
  return value
}

export function folderDigest(code) {
  const hash = createHash('sha256')
  for (const path of Object.keys(code).sort()) hash.update(path + '\0' + code[path] + '\0')
  return hash.digest('hex')
}

// tree: { list(): Promise<string[]> of paths relative to the behavior folder, read(path): Promise<string> }
export async function readBehavior(tree, { label, sourceCommit } = {}) {
  const paths = (await tree.list()).sort()
  if (!paths.includes('behavior.yaml')) throw new Error(label + ': behavior.yaml is missing')
  const code = {}
  let total = 0
  for (const path of paths) {
    if (!relativeFile.test(path) || path.split('/').some((part) => part === '..' || part === '.')) {
      throw new Error(label + ': unsupported file name ' + path)
    }
    const text = await tree.read(path)
    if (Buffer.byteLength(text) > fileLimit) throw new Error(label + ': ' + path + ' exceeds 256 KiB')
    total += Buffer.byteLength(text)
    if (total > totalLimit) throw new Error(label + ': the behavior folder exceeds 1 MiB')
    code[path] = text
  }
  const document = parseDocument(code['behavior.yaml'], { uniqueKeys: true })
  if (document.errors.length) throw new Error(label + ': behavior.yaml: ' + document.errors[0].message)
  const data = document.toJS({ maxAliasCount: 0 })
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(label + ': behavior.yaml must be a mapping')
  const unknown = Object.keys(data).filter((key) => !known.has(key) && !key.startsWith('x-'))
  if (unknown.length) throw new Error(label + ': unknown behavior.yaml keys ' + unknown.join(', '))
  if (typeof data.id !== 'string' || !behaviorId.test(data.id)) throw new Error(label + ': id must be a lowercase name')
  const name = data.id
  const fail = (message) => { throw new Error(name + ': ' + message) }
  const version = semver.exec(data.version ?? '')
  if (!version) fail('version must be semver, such as 1.2.0')
  if (typeof data.description !== 'string' || !data.description.trim() || data.description.length > 500) fail('description is required')
  if (typeof data.guidance?.when !== 'string' || !data.guidance.when.trim()) fail('guidance.when is required')
  if (data.guidance.notes !== undefined && typeof data.guidance.notes !== 'string') fail('guidance.notes must be text')
  if (typeof data.runner !== 'string' || !runnerName.test(data.runner)) fail('runner must name a host runner')
  if (!Array.isArray(data.entry) || !data.entry.length || data.entry.length > 16 ||
      data.entry.some((part) => typeof part !== 'string' || !part || part.length > 200 || /[\0\n]/.test(part))) fail('entry must be a command list')
  const timeoutSeconds = data.timeoutSeconds ?? 60
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > maxTimeoutSeconds) fail('timeoutSeconds must be 1 to ' + maxTimeoutSeconds)
  const { instanceShape } = data
  if (instanceShape !== undefined && (Object.keys(instanceShape ?? {}).sort().join() !== 'memoryGb,vcpus' ||
      Object.entries(instanceShape).some(([key, size]) => !Number.isInteger(size) || size < 1 || size > maxInstanceShape[key]))) {
    fail('instanceShape needs vcpus (1 to ' + maxInstanceShape.vcpus + ') and memoryGb (1 to ' + maxInstanceShape.memoryGb + ')')
  }
  const workspace = data.workspace ?? 'none'
  if (!['none', 'read'].includes(workspace)) fail('workspace must be none or read')
  const effects = data.effects ?? 'none'
  if (!['none', 'read', 'write'].includes(effects)) fail('effects must be none, read or write')
  const files = list(data.files, writableFile, name + ': files', 64)
  if (!files.every(validFilePattern)) fail('files must list relative paths. * matches inside one folder or file name')
  const connections = list(data.connections, toolName, name + ': connections', 16)
  const secrets = list(data.secrets, secretName, name + ': secrets', 16)
  if (connections.length && effects === 'none') fail('a behavior with connections must declare effects read or write')
  const mounts = readMounts(data.mounts, fail)
  const schema = (value, key) => {
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.file === 'string') {
      if (!code[value.file]) fail(key + ' file ' + value.file + ' is missing')
      return parseJson(code[value.file], name + ': ' + value.file)
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(key + ' must be a JSON Schema')
    return value
  }
  const inputs = schema(data.inputs, 'inputs')
  const outputs = schema(data.outputs, 'outputs')
  const checkInput = compileSchema(inputs, name + ': inputs')
  const checkOutput = compileSchema(outputs, name + ': outputs')
  const fixtureNames = [...new Set(paths.filter((path) => /^fixtures\/[\w.-]+\/input\.json$/.test(path)).map((path) => path.split('/')[1]))]
  if (fixtureNames.length < 2) fail('at least two fixtures are required (fixtures/<case>/input.json and expected.json)')
  const fixtures = fixtureNames.map((fixture) => {
    const base = 'fixtures/' + fixture + '/'
    if (!code[base + 'expected.json']) fail('fixture ' + fixture + ' has no expected.json')
    const input = parseJson(code[base + 'input.json'], name + ': ' + base + 'input.json')
    const expected = parseJson(code[base + 'expected.json'], name + ': ' + base + 'expected.json')
    if (!checkInput(input)) fail('fixture ' + fixture + ' input does not match the input schema: ' + schemaErrors(checkInput))
    if (!checkOutput(expected)) fail('fixture ' + fixture + ' expected output does not match the output schema: ' + schemaErrors(checkOutput))
    const responses = code[base + 'responses.json'] && parseJson(code[base + 'responses.json'], name + ': ' + base + 'responses.json')
    const plan = code[base + 'plan.json'] && parseJson(code[base + 'plan.json'], name + ': ' + base + 'plan.json')
    if (connections.length && !responses) fail('fixture ' + fixture + ' needs responses.json because the behavior has connections')
    // fixtures/<case>/workspace/** is the workspace copy a workspace: read behavior sees in behavior test.
    const files = Object.entries(code).filter(([path]) => path.startsWith(base + 'workspace/'))
    const workspace = files.length ? Object.fromEntries(files.map(([path, text]) => [path.slice(base.length + 10), text])) : undefined
    // fixtures/<case>/mounts/<name>/** are the mount copies; expected-state.json is the mount state after the run.
    const mountFiles = Object.entries(code).filter(([path]) => path.startsWith(base + 'mounts/'))
    const fixtureMounts = {}
    for (const [path, text] of mountFiles) {
      const [mount, ...rest] = path.slice(base.length + 7).split('/')
      if (!Object.hasOwn(mounts, mount) || !rest.length) fail('fixture ' + fixture + ' has files for an undeclared mount ' + mount)
      ;(fixtureMounts[mount] ??= {})[rest.join('/')] = text
    }
    const expectedState = code[base + 'expected-state.json'] && parseJson(code[base + 'expected-state.json'], name + ': ' + base + 'expected-state.json')
    return { name: fixture, input, expected, ...(responses && { responses }), ...(plan && { plan }), ...(workspace && { workspace }),
      ...(mountFiles.length && { mounts: fixtureMounts }), ...(expectedState && { expectedState }) }
  })
  return {
    id: name, version: data.version, major: Number(version[1]), description: data.description.trim(),
    guidance: { when: data.guidance.when.trim(), ...(data.guidance.notes && { notes: data.guidance.notes.trim() }) },
    runner: data.runner, entry: data.entry, timeoutSeconds, ...(instanceShape && { instanceShape }), workspace, effects, files, connections, secrets, mounts,
    inputs, outputs, fixtures, code, digest: folderDigest(code), source: label, sourceCommit: sourceCommit ?? null,
  }
}

// A literal or a data reference: { from: <stage>.<name> | run.<field>, path?: /json/pointer, version?: n }
export function isDataRef(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && typeof value.from === 'string' &&
    Object.keys(value).every((key) => ['from', 'path', 'version'].includes(key))
}

// One value from a state file in a persistent workspace: { state: <workspace>, file: <state file>, path?: /json/pointer }
export function isStateRef(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && typeof value.state === 'string' &&
    typeof value.file === 'string' && Object.keys(value).every((key) => ['state', 'file', 'path'].includes(key))
}

export const builtinData = new Set(['run.request', 'run.event', 'run.git', 'run.gates', 'run.answers', 'run.workspaces', 'run.writeback'])
export const dataName = /^[a-zA-Z][\w-]{0,63}\.[a-zA-Z][\w-]{0,39}$/

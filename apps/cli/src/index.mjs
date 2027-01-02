import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { loadFactory } from '../../../packages/ofs-loader/src/index.mjs'
import { readSharedRegistrations } from '../../../packages/ofs-loader/src/shared-git.mjs'
import { readBehavior } from '../../../packages/behaviors/src/manifest.mjs'
import { directoryTree } from '../../../packages/behaviors/src/resolve.mjs'
import { readBehaviorRunners, runBehavior, testBehavior } from '../../../packages/sandbox/src/behavior.mjs'
import { factoryCommand, factoryUsage } from './factory.mjs'

const usage = [
  'Usage: npm run validate -- [factory-directory] [--json]',
  '       node apps/cli/src/index.mjs behavior run <behavior-directory> --input <input.json> [--responses <file>] [--phase plan|run] [--image <image> | --no-sandbox]',
  '       node apps/cli/src/index.mjs behavior test <behavior-directory> [--image <image> | --no-sandbox] [--json]',
  '         behavior run and test take --mount <name>=<folder> (repeat it) for a behavior with mounts',
  '         an imported behavior is at $BSF_DATA_DIR/factories/<factory>/revisions/<revision>/behaviors/<id>',
  '       node apps/cli/src/index.mjs workspace diff <thread-id> <workspace-id> [--data-dir <BSF_DATA_DIR>]',
  factoryUsage,
].join('\n')

// --mount state=/path/to/folder. A run without it gets an empty folder for that mount.
function readMounts(values) {
  const mounts = {}
  for (const item of values.mount ?? []) {
    const match = /^([a-z][a-z0-9_-]{0,31})=(.+)$/.exec(item)
    if (!match) throw new Error('--mount takes name=folder')
    mounts[match[1]] = resolve(match[2])
  }
  return mounts
}

async function workspaceCommand(action, threadId, workspaceId, values) {
  if (action !== 'diff' || !/^[\w-]{1,100}$/.test(threadId ?? '') || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(workspaceId ?? '')) {
    console.error(usage)
    return 2
  }
  const dataDir = resolve(values['data-dir'] ?? process.env.BSF_DATA_DIR ?? '.blackarc')
  const changeset = JSON.parse(await readFile(resolve(dataDir, 'workspaces', threadId, 'pinned', workspaceId, 'changeset.json'), 'utf8'))
  if (values.json) { console.log(JSON.stringify(changeset, null, 2)); return 0 }
  console.log(changeset.id + ' on ' + changeset.baseVersion + ' (stage ' + changeset.stage + ')')
  for (const file of changeset.files) {
    console.log('\n' + file.path + (file.kind === 'state' ? ' (state)' : ' (' + file.change + ')'))
    if (file.kind === 'state') for (const key of file.keys) console.log('  ' + key.path + ': ' + JSON.stringify(key.before) + ' -> ' + JSON.stringify(key.after))
    else console.log(file.diff)
  }
  return 0
}
const defaultFactory = fileURLToPath(new URL('../../../factories/minimal/', import.meta.url))

async function behaviorCommand(action, path, values) {
  if (!['run', 'test'].includes(action) || !path) {
    console.error(usage)
    return 2
  }
  const behavior = await readBehavior(directoryTree(resolve(path)), { label: path })
  const sandbox = !values['no-sandbox']
  const image = values.image ?? readBehaviorRunners(process.env).get(behavior.runner)
  if (sandbox && !image) {
    console.error('Name a runner image with --image, map ' + behavior.runner + ' in BSF_BEHAVIOR_RUNNERS, or pass --no-sandbox.')
    return 2
  }
  const signal = AbortSignal.timeout((behavior.timeoutSeconds * (action === 'test' ? 4 * behavior.fixtures.length : 1) + 30) * 1000)
  if (action === 'run') {
    if (!values.input) {
      console.error(usage)
      return 2
    }
    const input = JSON.parse(await readFile(values.input, 'utf8'))
    const responses = values.responses ? JSON.parse(await readFile(values.responses, 'utf8')) : undefined
    const mounts = readMounts(values)
    const result = await runBehavior({ behavior, input, responses, phase: values.phase ?? 'run', image, sandbox, signal, mounts })
    console.log(JSON.stringify({ behavior: behavior.id, version: behavior.version, digest: behavior.digest,
      ...(result.plan ? { plan: result.plan } : { output: result.output }), files: result.files.map(({ path }) => path),
      ...(result.mountFiles?.length && { mountFiles: result.mountFiles.map(({ mount, path }) => mount + '/' + path) }),
      ...(result.stateOps?.length && { stateOps: result.stateOps }),
      durationMs: result.durationMs }, null, 2))
    return 0
  }
  const results = await testBehavior({ behavior, image, sandbox, signal, mountDirs: readMounts(values) })
  const passed = results.filter(({ pass }) => pass).length
  if (values.json) console.log(JSON.stringify({ behavior: behavior.id, version: behavior.version, results }, null, 2))
  else {
    for (const result of results) console.log((result.pass ? 'pass ' : 'FAIL ') + result.fixture + (result.reason ? ': ' + result.reason : ''))
    console.log(`${behavior.id}@${behavior.version}: ${passed} of ${results.length} fixtures passed${sandbox ? ' in ' + image : ' without a sandbox'}.`)
  }
  return passed === results.length ? 0 : 1
}

async function main() {
  let arguments_
  try {
    arguments_ = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        json: { type: 'boolean' },
        input: { type: 'string' },
        responses: { type: 'string' },
        phase: { type: 'string' },
        image: { type: 'string' },
        'no-sandbox': { type: 'boolean' },
        mount: { type: 'string', multiple: true },
        'data-dir': { type: 'string' },
        blueprint: { type: 'string' },
        title: { type: 'string' },
        prompt: { type: 'string' },
        project: { type: 'string' },
        revision: { type: 'string' },
      },
    })
  } catch (error) {
    console.error(error.message + '\n' + usage)
    return 2
  }
  const { positionals: [command, path, ...extra], values } = arguments_
  if (values.help) {
    console.log(usage)
    return 0
  }
  if (command === 'behavior') {
    try { return await behaviorCommand(path, extra[0], values) }
    catch (error) {
      console.error(error.message)
      return 1
    }
  }
  if (command === 'workspace') {
    try { return await workspaceCommand(path, extra[0], extra[1], values) }
    catch (error) {
      console.error(error.message)
      return 1
    }
  }
  if (command === 'factory') {
    try { console.log(JSON.stringify(await factoryCommand(path, extra, values), null, 2)); return 0 }
    catch (error) { console.error(error.message); return 1 }
  }
  if (command !== 'validate' || extra.length) {
    console.error(usage)
    return 2
  }
  try {
    const factory = await loadFactory(path || process.env.BSF_FACTORY_DIR || defaultFactory, { sharedSources: readSharedRegistrations() })
    if (values.json) {
      console.log(JSON.stringify({
        valid: true,
        name: factory.name,
        version: factory.version,
        digest: factory.digest,
        blueprints: factory.blueprints.map((blueprint) => blueprint.id),
        imports: factory.imports,
      }))
    } else {
      console.log(`${factory.name} is valid (Open Factory Spec ${factory.version}, ${factory.blueprints.length} blueprints).`)
    }
    return 0
  } catch (error) {
    if (values.json) console.log(JSON.stringify({ valid: false, error: error.message }))
    else console.error(error.message)
    return 1
  }
}

process.exitCode = await main()

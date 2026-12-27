import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { loadFactory } from '../../../packages/ofs-loader/src/index.mjs'
import { readSharedRegistrations } from '../../../packages/ofs-loader/src/shared-git.mjs'
import { readBehavior } from '../../../packages/behaviors/src/manifest.mjs'
import { directoryTree } from '../../../packages/behaviors/src/resolve.mjs'
import { readBehaviorRunners, runBehavior, testBehavior } from '../../../packages/sandbox/src/behavior.mjs'

const usage = [
  'Usage: npm run validate -- [factory-directory] [--json]',
  '       node apps/cli/src/index.mjs behavior run <behavior-directory> --input <input.json> [--responses <file>] [--phase plan|run] [--image <image> | --no-sandbox]',
  '       node apps/cli/src/index.mjs behavior test <behavior-directory> [--image <image> | --no-sandbox] [--json]',
].join('\n')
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
    const result = await runBehavior({ behavior, input, responses, phase: values.phase ?? 'run', image, sandbox, signal })
    console.log(JSON.stringify({ behavior: behavior.id, version: behavior.version, digest: behavior.digest,
      ...(result.plan ? { plan: result.plan } : { output: result.output }), files: result.files.map(({ path }) => path),
      durationMs: result.durationMs }, null, 2))
    return 0
  }
  const results = await testBehavior({ behavior, image, sandbox, signal })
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

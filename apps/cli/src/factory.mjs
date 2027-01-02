import { resolve } from 'node:path'
import { readFactorySource } from '../../../packages/ofs-loader/src/factory-source.mjs'
import { factoryRequest, runPath, sourcePath, summarizeRun } from '../../mcp/src/operations.mjs'
import { factoryIdPattern } from '../../mcp/src/routes.mjs'

export const factoryUsage = [
  '       processrig factory list',
  '       processrig factory show <factory-id>',
  '       processrig factory validate <factory-directory>',
  '       processrig factory import <factory-id> <factory-directory>',
  '       processrig factory update <factory-id> <factory-directory> --revision <source-revision>',
  '       processrig factory run <factory-id> --blueprint <id> --title <title> --prompt <request> [--project <id>]',
  '       processrig factory runs <factory-id>',
  '       processrig factory status <run-id>',
].join('\n')

async function readFiles(directory) {
  const { files, skipped } = await readFactorySource(resolve(directory))
  if (skipped.length) throw new Error('Unsupported behavior source files: ' + skipped.join(', '))
  return files
}

export async function factoryCommand(action, args, options) {
  const [id, directory, ...extra] = args
  if (action === 'list' && !args.length) return factoryRequest('/factories')
  if (action === 'validate' && id && !directory) {
    return factoryRequest('/factories/validate', { method: 'POST', body: { files: await readFiles(id) } })
  }
  if (action === 'status' && id && !directory) return factoryRequest(runPath(id))
  if (!id || !factoryIdPattern.test(id)) throw new Error(factoryUsage)
  const query = { factory: id }
  if (action === 'show' && !directory) return factoryRequest('/factory', { query })
  if (action === 'runs' && !directory) {
    const { threads } = await factoryRequest('/threads', { query })
    return { runs: threads.map(summarizeRun) }
  }
  if (action === 'import' && directory && !extra.length) {
    return factoryRequest('/factories', { method: 'POST', body: { id, files: await readFiles(directory) } })
  }
  if (action === 'update' && directory && !extra.length && /^[a-f0-9]{64}$/.test(options.revision ?? '')) {
    const result = await factoryRequest(sourcePath(id), {
      method: 'PUT', body: { files: await readFiles(directory), revision: options.revision },
    })
    return { id, revision: result.revision, paths: Object.keys(result.files).sort() }
  }
  if (action === 'run' && !directory && options.blueprint && options.title && options.prompt) {
    const result = await factoryRequest('/threads', { method: 'POST', query, body: {
      blueprintId: options.blueprint, title: options.title, prompt: options.prompt, managedProjectId: options.project,
    } })
    return summarizeRun(result)
  }
  throw new Error(factoryUsage)
}

import { hasSecretShape } from '../../workspaces/src/secret-shapes.mjs'

const localId = '[a-zA-Z0-9_-]+'
const name = '[a-zA-Z0-9_.-](?:[a-zA-Z0-9_. -]*[a-zA-Z0-9_.-])?'
const component = `(?:${localId}|@${localId}/${name})`
const markdown = `(?:${localId}/)*${localId}\\.md`
const schemaFile = `schemas/(?:${localId}/)*${localId}(?:\\.${localId})*\\.(?:json|ya?ml)`
const workerFile = `(?:worker\\.md|skills/${markdown}|tools/[a-z_]+\\.md)`
const paths = new RegExp(
  `^(?:factory\\.yaml|imports/${localId}\\.ya?ml|workers/${component}/${workerFile}|(?:skills|stages)/${markdown}|automations/${component}/automation\\.md|scorers/${component}/scorer\\.md|(?:runners|routers)/${component}\\.ya?ml|webhooks/${localId}\\.ya?ml|${schemaFile}|benchmarks/${localId}/(?:suite\\.yaml|tasks/${localId}\\.yaml))$`,
)

export const factorySourceFolders = new Set(['imports', 'workers', 'skills', 'stages', 'automations', 'runners', 'routers', 'webhooks', 'scorers', 'benchmarks', 'schemas', 'behaviors'])

// A factory's own behaviors: behaviors/<id>/ with behavior.yaml, the entry code, lib/ and fixtures/.
// Text files only, of these types, or a plain name with no extension (VERSION, a script such as prepare).
// No hidden folders or files (.git, .env) apart from .keep and .gitkeep placeholders, and the folder
// limit of six levels the behavior loader applies.
export const behaviorFileTypes = ['py', 'mjs', 'cjs', 'js', 'ts', 'sh', 'json', 'jsonl', 'ndjson', 'yaml', 'yml', 'toml',
  'md', 'txt', 'csv', 'tsv', 'html', 'xml', 'svg', 'sql', 'ipynb', 'ini', 'cfg', 'j2']
export const behaviorLimits = { files: 600, fileBytes: 256 * 1024, totalBytes: 4 * 1024 * 1024 }
const sourceLimits = { files: 120, fileBytes: 40_000, totalBytes: 512_000 }
const behaviorPath = /^behaviors\/[a-z][a-z0-9-]{0,63}\/((?:[\w-][\w.-]*\/){0,6})([\w.-]+)$/
const behaviorType = new RegExp(`^(?:[\\w-]+|[\\w-][\\w.-]*\\.(?:${behaviorFileTypes.join('|')})|\\.keep|\\.gitkeep)$`)

export function isBehaviorSourcePath(path) {
  const match = typeof path === 'string' && path.length <= 320 && behaviorPath.exec(path)
  return Boolean(match) && !path.split('/').some((segment) => segment === '.' || segment === '..') && behaviorType.test(match[2])
}

export function isFactorySourcePath(path) {
  return typeof path === 'string' && path.length <= 320 &&
    !path.split('/').some((segment) => segment === '.' || segment === '..') && (paths.test(path) || isBehaviorSourcePath(path))
}

const shown = (path) => JSON.stringify(path.length > 120 ? path.slice(0, 120) + '...' : path)

// The import rules, shared by the server, Studio and import clients. Returns null, or the refusal
// as { status, message }. Behavior files have their own count and size limits; the rest keep theirs.
export function factorySourceProblem(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files) || typeof files['factory.yaml'] !== 'string') {
    return { status: 400, message: 'Factory source must include factory.yaml' }
  }
  const entries = Object.entries(files)
  const behaviors = entries.filter(([path]) => typeof path === 'string' && path.startsWith('behaviors/'))
  const others = entries.filter(([path]) => !(typeof path === 'string' && path.startsWith('behaviors/')))
  for (const [path, text] of behaviors) {
    if (!isBehaviorSourcePath(path)) {
      return { status: 400, message: shown(path) + ': a behavior file must sit inside behaviors/<id>/ (no .., no absolute path, no hidden ' +
        'folders, up to six folders deep) and be a supported text type (' + behaviorFileTypes.map((type) => '.' + type).join(', ') +
        ', or a name with no extension)' }
    }
    if (typeof text !== 'string' || text.includes('\0')) return { status: 400, message: shown(path) + ': behavior files must be UTF-8 text' }
    if (new TextEncoder().encode(text).byteLength > behaviorLimits.fileBytes) {
      return { status: 400, message: shown(path) + ': a behavior file is limited to 256 KiB' }
    }
    if (hasSecretShape(text)) {
      return { status: 400, message: shown(path) + ' holds a secret shape (a key or token). Remove it; a behavior names host secrets in its secrets list.' }
    }
  }
  if (behaviors.length > behaviorLimits.files) return { status: 400, message: 'An import takes up to 600 behavior files' }
  const behaviorBytes = behaviors.reduce((sum, [, text]) => sum + new TextEncoder().encode(text).byteLength, 0)
  if (behaviorBytes > behaviorLimits.totalBytes) return { status: 413, message: 'The behavior files exceed 4 MiB' }
  if (others.length > sourceLimits.files || others.some(([path, text]) => !isFactorySourcePath(path) || typeof text !== 'string' ||
      new TextEncoder().encode(text).byteLength > sourceLimits.fileBytes)) {
    return { status: 400, message: 'Use supported factory paths with up to 120 text files of 40,000 bytes each' }
  }
  if (new TextEncoder().encode(JSON.stringify(Object.fromEntries(others))).byteLength > sourceLimits.totalBytes) {
    return { status: 413, message: 'The factory source exceeds 512 KB' }
  }
  // A path that is also the folder of another path cannot be written (behaviors/x/fixtures and behaviors/x/fixtures/a.json).
  const names = new Set(entries.map(([path]) => path))
  for (const path of names) {
    const parts = path.split('/')
    for (let index = 1; index < parts.length; index++) {
      const folder = parts.slice(0, index).join('/')
      if (names.has(folder)) return { status: 400, message: shown(folder) + ' is both a file and a folder' }
    }
  }
  return null
}

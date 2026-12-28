// Persistent workspaces: a host folder a factory reads across runs and writes back to.
// The host binds a name to a folder (BSF_WORKSPACES); a factory names the workspace, never a path.
// Each run gets its own copy (base and work); only the host's write-back touches the real folder.
import { homedir } from 'node:os'
import { isAbsolute, resolve, sep } from 'node:path'

export const workspaceId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/
export const modes = ['read', 'gate', 'auto']
export const modeRank = (mode) => modes.indexOf(mode)
export const fileLimit = 4000
export const byteLimit = 64 * 1024 * 1024
const bindingKeys = new Set(['path', 'include', 'write', 'history', 'backupDir', 'private', 'providers', 'content', 'merge'])

const inside = (path, folder) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep)

function checkFolder(value, label) {
  if (typeof value !== 'string' || !isAbsolute(value)) throw new Error(label + ' must be an absolute path')
  if (resolve(value) !== value) throw new Error(label + ' must be canonical (no .., no trailing slash)')
  return value
}

// A home folder root is /home/<name>, /Users/<name> or the service user's own home.
function isHomeRoot(path) {
  return path === homedir() || /^\/(?:home|Users)\/[^/]+$/.test(path) || path === '/root'
}

export function checkGlob(glob) {
  return typeof glob === 'string' && glob.length > 0 && glob.length <= 200 && !isAbsolute(glob) &&
    !/[\\\x00-\x1f]/.test(glob) && !glob.split('/').some((part) => !part || part === '.' || part === '..' || /^\.git$/i.test(part))
}

// Globs: * matches within one path segment, ** matches any number of segments, ? matches one character.
export function globPattern(glob) {
  let source = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]
    if (char === '*' && glob[index + 1] === '*') {
      const slash = glob[index + 2] === '/'
      source += slash ? '(?:.*/)?' : '.*'
      index += slash ? 2 : 1
    } else if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp('^' + source + '$')
}

export function includes(binding, path) {
  binding.patterns ??= binding.include.map(globPattern)
  return binding.patterns.some((pattern) => pattern.test(path))
}

export function readWorkspaces(env = {}, projects = {}, dataDir = resolve(env.BSF_DATA_DIR || '.blackarc')) {
  const raw = JSON.parse(env.BSF_WORKSPACES || '{}')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('BSF_WORKSPACES must be a JSON map of workspace IDs to bindings')
  const bindings = new Map()
  for (const [id, entry] of Object.entries(raw)) {
    const label = 'BSF_WORKSPACES ' + id
    if (!workspaceId.test(id)) throw new Error('BSF_WORKSPACES: invalid workspace ID ' + id)
    if (Object.hasOwn(projects, id)) throw new Error(label + ': the ID is also a project ID in BSF_PROJECTS')
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(label + ' must be an object')
    const unknown = Object.keys(entry).filter((key) => !bindingKeys.has(key))
    if (unknown.length) throw new Error(label + ': unknown keys ' + unknown.join(', '))
    const path = checkFolder(entry.path, label + ' path')
    if (path === '/') throw new Error(label + ': path cannot be the root folder')
    if (isHomeRoot(path)) throw new Error(label + ': path cannot be a home folder root')
    if (inside(path, dataDir) || inside(dataDir, path)) throw new Error(label + ': path cannot be inside or contain BSF_DATA_DIR')
    if (!Array.isArray(entry.include) || !entry.include.length || entry.include.length > 32 || !entry.include.every(checkGlob)) {
      throw new Error(label + ': include must list 1 to 32 relative globs without ..')
    }
    const content = entry.content ?? true
    if (typeof content !== 'boolean') throw new Error(label + ': content must be true or false')
    const write = entry.write ?? 'read'
    if (!modes.includes(write)) throw new Error(label + ': write must be read, gate or auto')
    if (!content && write !== 'read') throw new Error(label + ': a content: false workspace is always read-only')
    const history = entry.history
    if (write !== 'read' && !['backup', 'git'].includes(history)) throw new Error(label + ': history must be backup or git for a writable workspace')
    if (history !== undefined && !['backup', 'git'].includes(history)) throw new Error(label + ': history must be backup or git')
    let backupDir
    if (history === 'backup') {
      if (entry.backupDir === undefined) throw new Error(label + ': backupDir is required for history: backup')
      backupDir = checkFolder(entry.backupDir, label + ' backupDir')
      if (inside(backupDir, path)) throw new Error(label + ': backupDir cannot be inside path')
    }
    const isPrivate = entry.private ?? true
    if (typeof isPrivate !== 'boolean') throw new Error(label + ': private must be true or false')
    const providers = entry.providers
    if (providers !== undefined && (!Array.isArray(providers) || !providers.length || providers.length > 16 ||
        providers.some((item) => typeof item !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(item)))) {
      throw new Error(label + ': providers must list model profile IDs')
    }
    const merge = entry.merge ?? 'key'
    if (!['key', 'file'].includes(merge)) throw new Error(label + ': merge must be key or file')
    bindings.set(id, { id, path, include: [...entry.include], write, history, backupDir, private: isPrivate,
      providers: providers && [...providers], content, merge })
  }
  return bindings
}

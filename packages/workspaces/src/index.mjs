// Persistent workspaces: a host folder a factory reads across runs and writes back to.
// The host binds a name to a folder (BSF_WORKSPACES); a factory names the workspace, never a path.
// Each run gets its own copy (base and work); only the host's write-back touches the real folder.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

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

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

// The version of a set of files: SHA-256 of the sorted lines "<path>\0<file sha256>\n".
export function treeVersion(files) {
  const lines = files.map(({ path, sha256: hash, bytes }) => path + '\0' + (hash ?? 'size:' + bytes) + '\n').sort()
  return 'sha256:' + sha256(lines.join(''))
}

// Walk a folder: regular files only, no links, no .git. Paths are relative with forward slashes.
export async function walkFolder(root, prefix = '', found = []) {
  const entries = await readdir(prefix ? join(root, prefix) : root, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT' && !prefix) return []
    throw error
  })
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (/^\.git$/i.test(entry.name)) continue
    const path = prefix ? prefix + '/' + entry.name : entry.name
    if (entry.isDirectory()) await walkFolder(root, path, found)
    else if (entry.isFile()) found.push(path)
  }
  return found
}

// The files of a bound folder that match its include list, with digests (or sizes only for content: false).
export async function scanBinding(binding, limits = {}) {
  const maxFiles = limits.files ?? fileLimit
  const maxBytes = limits.bytes ?? byteLimit
  const files = []
  let total = 0
  for (const path of await walkFolder(binding.path)) {
    if (!includes(binding, path)) continue
    const info = await lstat(join(binding.path, path))
    if (!info.isFile()) continue
    total += info.size
    if (files.length + 1 > maxFiles) throw new Error('Workspace ' + binding.id + ' has more than ' + maxFiles + ' matching files')
    if (binding.content && total > maxBytes) throw new Error('Workspace ' + binding.id + ' is over its ' + Math.round(maxBytes / 1048576) + ' MiB limit')
    files.push(binding.content ? { path, sha256: sha256(await readFile(join(binding.path, path))), bytes: info.size } : { path, bytes: info.size })
  }
  return files
}

async function gitState(folder, paths) {
  try {
    const run = (args) => execute('git', ['-C', folder, ...args], { timeout: 10_000, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' } })
    if ((await run(['rev-parse', '--is-inside-work-tree'])).stdout.trim() !== 'true') return {}
    const commit = (await run(['rev-parse', 'HEAD'])).stdout.trim()
    const dirty = paths.length ? Boolean((await run(['status', '--porcelain', '--', ...paths])).stdout.trim()) : false
    return { commit, dirty }
  } catch { return {} }
}

// Copy the matching files into <root>/base and <root>/work. base never changes; work is the run's copy.
export async function pinWorkspace({ binding, root, pin = 1, stage = null, limits }) {
  const files = await scanBinding(binding, limits)
  await rm(root, { recursive: true, force: true })
  await mkdir(join(root, 'base'), { recursive: true, mode: 0o700 })
  await mkdir(join(root, 'work'), { recursive: true, mode: 0o700 })
  if (binding.content) {
    for (const { path } of files) {
      for (const copy of ['base', 'work']) {
        await mkdir(dirname(join(root, copy, path)), { recursive: true, mode: 0o700 })
        await copyFile(join(binding.path, path), join(root, copy, path), constants.COPYFILE_FICLONE)
      }
    }
  }
  return { id: binding.id, pin, version: treeVersion(files), ...await gitState(binding.path, files.map(({ path }) => path)),
    files, pinnedAt: new Date().toISOString(), stage }
}

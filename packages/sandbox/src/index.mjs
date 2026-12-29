import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const maxFile = 128 * 1024
const maxSource = 100 * 1024 * 1024 // GitHub's own limit for one file
const maxMatches = 200
const maxPatch = 8 * 1024 * 1024

// Background maintenance leaves short-lived lock files that would break a workspace checkpoint.
async function git(args, cwd, signal, indexFile) {
  return execute('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], {
    cwd, signal, maxBuffer: maxPatch, timeout: args[0] === 'clone' ? 0 : 45_000, encoding: 'buffer',
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ATTR_NOSYSTEM: '1',
      GIT_LFS_SKIP_SMUDGE: '1',
      ...(indexFile && { GIT_INDEX_FILE: indexFile }),
    },
  })
}

export async function prepareWorkspace(dataDir, id, project, signal, commit) {
  if (commit && (!project || !/^[a-fA-F0-9]{40}$/.test(commit))) throw new Error('Expected an exact repository commit')
  const directory = join(dataDir, 'workspaces', id)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const repo = join(directory, 'repo')
  if (project) {
    await git(['clone', '--no-local', '--no-recurse-submodules', '--no-tags', ...(commit ? ['--no-checkout'] : []), '--', project, repo], directory, signal)
    if (commit) await git(['checkout', '--detach', commit], repo, signal)
  } else {
    await mkdir(repo, { mode: 0o755 })
    await git(['init', '--template='], repo, signal)
    await git(['-c', 'user.name=BlackArc', '-c', 'user.email=factory@localhost', 'commit', '--allow-empty', '-m', 'Initialize factory workspace'], repo, signal)
  }
  return repo
}

export async function prepareAttachedWorkspace(dataDir, id, projectId, source, signal, commit) {
  const repo = attachmentPath(dataDir, id, projectId)
  await mkdir(join(dataDir, 'workspaces', id, 'attached'), { recursive: true, mode: 0o700 })
  await git(['clone', '--no-local', '--no-recurse-submodules', '--no-tags', ...(commit ? ['--no-checkout'] : []), '--', source, repo],
    join(dataDir, 'workspaces', id), signal)
  if (commit) await git(['checkout', '--detach', commit], repo, signal)
  return repo
}

// The run's own copy of a persistent workspace: <dataDir>/workspaces/<thread>/pinned/<id>/{base,work}
export function pinnedPath(dataDir, id, workspaceId) {
  return join(dataDir, 'workspaces', id, 'pinned', workspaceId)
}

export function attachmentPath(dataDir, id, projectId) {
  return join(dataDir, 'workspaces', id, 'attached', projectId)
}

export async function readTrackedFile(repo, path, signal) {
  const { stdout } = await git(['show', 'HEAD:' + path], repo, signal)
  if (stdout.length > 64 * 1024) throw new Error('Repository hook configuration exceeds 64 KiB')
  return new TextDecoder('utf-8', { fatal: true }).decode(stdout)
}

export function workspacePath(dataDir, id) {
  return join(dataDir, 'workspaces', id, 'repo')
}

export async function exportPatch(repo, signal, indexFile, base = 'HEAD') {
  await git(['add', '-A', '--', '.'], repo, signal, indexFile)
  const { stdout } = await git(['diff', '--cached', '--no-ext-diff', '--no-textconv', '--binary', '--full-index', base, '--'], repo, signal, indexFile)
  return stdout
}

// A parallel copy commits the pending work as its own baseline. This ref keeps the commit the run started from.
const runBase = 'refs/processrig/run-base'

async function runBaseCommit(repo, signal) {
  const { stdout } = await git(['for-each-ref', '--format=%(objectname)', runBase], repo, signal)
  return stdout.toString().trim() || (await git(['rev-parse', 'HEAD'], repo, signal)).stdout.toString().trim()
}

export async function inspectWorkspacePatch(repo, signal) {
  const scratch = await mkdtemp(join(tmpdir(), 'processrig-patch-'))
  const index = join(scratch, 'index')
  try {
    await git(['read-tree', 'HEAD'], repo, signal, index)
    return await exportPatch(repo, signal, index, await runBaseCommit(repo, signal))
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

// run.git for behavior inputs: HEAD and every path that differs from it (changed, deleted or new).
// Uses a scratch index, so the workspace's own index is untouched.
export async function workspaceGit(repo, signal) {
  const scratch = await mkdtemp(join(tmpdir(), 'processrig-git-'))
  const index = join(scratch, 'index')
  try {
    const head = (await git(['rev-parse', 'HEAD'], repo, signal)).stdout.toString().trim()
    await git(['read-tree', 'HEAD'], repo, signal, index)
    await git(['add', '-A', '--', '.'], repo, signal, index)
    const { stdout } = await git(['diff', '--cached', '--no-renames', '--name-only', '-z', 'HEAD', '--'], repo, signal, index)
    return { head, changed: stdout.toString().split('\0').filter(Boolean).sort() }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export async function applyWorkspacePatch(repo, patch, path, signal) {
  if (!patch.length) return
  await writeFile(path, patch, { mode: 0o600 })
  try { await git(['apply', '--index', '--binary', '--', path], repo, signal) }
  finally { await unlink(path).catch(() => {}) }
}

export async function parallelBaseline(repo, original, pending, path, signal) {
  await git(['clone', '--no-local', '--no-recurse-submodules', '--no-tags', '--', original, repo], original, signal)
  await git(['update-ref', runBase, await runBaseCommit(original, signal)], repo, signal)
  await applyWorkspacePatch(repo, pending, path, signal)
  await git(['-c', 'user.name=BlackArc', '-c', 'user.email=factory@localhost',
    'commit', '--allow-empty', '-m', 'Parallel workspace baseline'], repo, signal)
}

export async function changedPaths(repo, signal) {
  const { stdout } = await git(['diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD', '--'], repo, signal)
  return stdout.toString('utf8').split('\0').filter(Boolean)
}

export async function listDeliverables(repo, signal) {
  const { stdout } = await git(['diff', '--cached', '--name-only', '-z', '--diff-filter=AMR',
    '--no-ext-diff', 'HEAD', '--', 'deliverables/'], repo, signal)
  const paths = []
  for (const path of stdout.toString('utf8').split('\0').filter(Boolean).slice(0, 80)) {
    try {
      const inspected = await inspectPath(repo, pathParts(path))
      const stat = await lstat(inspected)
      if (stat.isFile()) paths.push({ path, size: stat.size })
    } catch {
      // Non-regular files and files without portable paths remain in the patch.
    }
  }
  return paths
}

export function pathParts(input, allowRoot = false) {
  if (allowRoot && (input === '.' || input === undefined)) return []
  if (typeof input !== 'string' || !input || input.length > 512 || isAbsolute(input) || /[\\\x00-\x1f]/.test(input)) {
    throw new Error('Use a relative repository path')
  }
  const parts = input.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || /^\.git$/i.test(part))) {
    throw new Error('Path contains a protected segment')
  }
  return parts
}

export async function inspectPath(repo, parts, createParents = false) {
  let path = repo
  for (const [index, part] of parts.entries()) {
    path = resolve(path, part)
    if (!path.startsWith(repo + sep)) throw new Error('Path escapes the workspace')
    let info = await lstat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    const isLast = index === parts.length - 1
    if (!info && !isLast && createParents) {
      await mkdir(path)
      info = await lstat(path)
    }
    if (info && (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()))) {
      throw new Error('Special files and symbolic links cannot be accessed')
    }
    if (!isLast && !info?.isDirectory()) throw new Error('Parent directory is unavailable')
  }
  return path
}

// Line paging: offset is the first line (from 1), limit the most lines (up to 4000), and each part stays under 128 KiB.
export function textPart(text, offset = 1, limit = 4000) {
  if (!Number.isInteger(offset) || offset < 1) throw new Error('offset is a line number from 1')
  if (!Number.isInteger(limit) || limit < 1 || limit > 4000) throw new Error('limit is 1 to 4000 lines')
  const lines = splitLines(text)
  let size = 0
  let end = offset - 1
  while (end < lines.length && end < offset - 1 + limit) {
    const next = Buffer.byteLength(lines[end])
    if (size + next > maxFile && end > offset - 1) break
    if (next > maxFile) {
      return { totalLines: lines.length, nextOffset: end + 1 < lines.length ? end + 2 : null, cutLine: end + 1, text: lines[end].slice(0, maxFile / 4) }
    }
    size += next
    end++
  }
  return { totalLines: lines.length, nextOffset: end < lines.length ? end + 1 : null, text: lines.slice(offset - 1, end).join('') }
}

const splitLines = (text) => text.split(/(?<=\n)/)

export function replaceOnce(text, old, replacement) {
  const first = text.indexOf(old)
  if (first < 0) throw new Error('The text to replace was not found')
  if (text.indexOf(old, first + 1) >= 0) throw new Error('The text to replace is in the file more than once. Include more of the lines around it')
  return text.slice(0, first) + replacement + text.slice(first + old.length)
}

async function readSource(repo, parts) {
  const path = await inspectPath(repo, parts)
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('Expected a file')
    if (info.size > maxSource) throw new Error('The file is too large to read')
    return { size: info.size, bytes: await handle.readFile() }
  } finally {
    await handle.close()
  }
}

export async function readWorkspaceFile(repo, path) {
  return new TextDecoder('utf-8', { fatal: true }).decode((await readSource(repo, pathParts(path))).bytes)
}

// Exact text only. --no-index searches the folder as it is, without links and .git, also when it is not a repository.
async function searchFiles(repo, { query, path, ignoreCase }) {
  if (typeof query !== 'string' || !query || query.length > 500 || /[\n\0]/.test(query)) throw new Error('query is one line of text, up to 500 characters')
  await inspectPath(repo, pathParts(path, true))
  let output, truncated = false
  try {
    ({ stdout: output } = await git(['--literal-pathspecs', 'grep', '--no-index', '--no-color', '--full-name', '-I', '-n', '-z', '-F',
      ...(ignoreCase === true ? ['-i'] : []), '-e', query, '--', path ?? '.'], repo))
  } catch (error) {
    if (error.code === 1) return { matches: [], truncated: false }
    if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('The search failed')
    output = error.stdout
    truncated = true
  }
  const rows = output.toString('utf8').split('\n').map((row) => row.split('\0')).filter((row) => row.length >= 3)
  return { matches: rows.slice(0, maxMatches).map(([file, line, ...text]) => ({ path: file, line: Number(line), text: text.join('').slice(0, 300) })),
    truncated: truncated || rows.length > maxMatches }
}

export async function useWorkspaceTool(repo, name, args, canWrite) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected tool arguments')
  if (name === 'list_files') {
    const path = await inspectPath(repo, pathParts(args.path, true))
    const entries = await readdir(path, { withFileTypes: true })
    return JSON.stringify(entries
      .filter((entry) => !/^\.git$/i.test(entry.name) && (entry.isDirectory() || entry.isFile()))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 300)
      .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file' })))
  }
  if (name === 'search_files') return JSON.stringify(await searchFiles(repo, args))
  const parts = pathParts(args.path)
  if (name === 'read_file') {
    const { size, bytes } = await readSource(repo, parts)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return size > maxFile || args.offset !== undefined || args.limit !== undefined ? JSON.stringify(textPart(text, args.offset, args.limit)) : text
  }
  if (!canWrite) throw new Error('This worker has read-only workspace access')
  if (name === 'edit_file') {
    if (!Array.isArray(args.edits) || !args.edits.length || args.edits.some((edit) => typeof edit?.oldText !== 'string' || !edit.oldText || typeof edit.newText !== 'string')) {
      throw new Error('edits is a list of oldText and newText')
    }
    const { bytes } = await readSource(repo, parts)
    let content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    for (const { oldText } of args.edits) replaceOnce(content, oldText, '')
    for (const { oldText, newText } of args.edits) content = replaceOnce(content, oldText, newText)
    return useWorkspaceTool(repo, 'write_file', { path: args.path, content }, canWrite)
  }
  if (name === 'write_file') {
    if (typeof args.content !== 'string') throw new Error('Expected UTF-8 content')
    let content = args.content
    if (args.replaces !== undefined) {
      if (typeof args.replaces !== 'string' || !args.replaces) throw new Error('replaces is the exact text to replace')
      const { bytes } = await readSource(repo, parts)
      content = replaceOnce(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), args.replaces, content)
    }
    const path = await inspectPath(repo, parts, true)
    const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644)
    try {
      await handle.writeFile(content)
    } finally {
      await handle.close()
    }
    return 'File written'
  }
  if (name === 'delete_file') {
    const path = await inspectPath(repo, parts)
    await unlink(path)
    return 'File deleted'
  }
  throw new Error('Unknown tool')
}

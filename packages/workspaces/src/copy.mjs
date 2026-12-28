// Reads and edits of a run's work copy. None of these touch the live folder.
// Paths go through the same checks as the run workspace: no links, no escape, .git protected.
import { constants } from 'node:fs'
import { appendFile, lstat, open, readdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { inspectPath, pathParts } from '../../sandbox/src/index.mjs'
import { includes, sha256, walkFolder } from './index.mjs'
import { applyOps, checkState, getAt, openState, serializeState } from './state.mjs'

export const partLimit = 128 * 1024
const decoder = () => new TextDecoder('utf-8', { fatal: true })

async function readBytes(work, path) {
  const target = await inspectPath(work, pathParts(path))
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('Expected a file')
    if (info.size > 64 * 1024 * 1024) throw new Error('The file is too large to read')
    return await handle.readFile()
  } finally { await handle.close() }
}

export async function readText(work, path) {
  const bytes = await readBytes(work, path)
  return { text: decoder().decode(bytes), sha256: sha256(bytes), bytes: bytes.length }
}

export async function listCopy(work, path) {
  const target = await inspectPath(work, pathParts(path, true))
  const entries = (await readdir(target, { withFileTypes: true }))
    .filter((entry) => !/^\.git$/i.test(entry.name) && (entry.isDirectory() || entry.isFile()))
    .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 300)
  return { entries: await Promise.all(entries.map(async (entry) => ({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file',
    ...(entry.isFile() && { bytes: (await lstat(join(target, entry.name))).size }) }))) }
}

// Line paging: offset is the first line (from 1), limit the most lines (up to 4000), and each part stays under 128 KiB.
export async function readPart(work, path, offset = 1, limit = 4000) {
  if (!Number.isInteger(offset) || offset < 1) throw new Error('offset is a line number from 1')
  if (!Number.isInteger(limit) || limit < 1 || limit > 4000) throw new Error('limit is 1 to 4000 lines')
  const { text, sha256: digest } = await readText(work, path)
  const lines = text.split(/(?<=\n)/)
  const totalLines = lines.length
  let size = 0
  let end = offset - 1
  while (end < lines.length && end < offset - 1 + limit) {
    const next = Buffer.byteLength(lines[end])
    if (size + next > partLimit && end > offset - 1) break
    if (next > partLimit) throw new Error('Line ' + (end + 1) + ' is longer than 128 KiB')
    size += next
    end++
  }
  return { path, sha256: digest, totalLines, nextOffset: end < lines.length ? end + 1 : null, text: lines.slice(offset - 1, end).join('') }
}

// Exact text only: a model-written regular expression could hang the host.
export async function searchCopy(work, query, { ignoreCase = false, path, maxResults = 50 } = {}) {
  if (typeof query !== 'string' || query.length < 2 || query.length > 200) throw new Error('query is exact text of 2 to 200 characters')
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 50) throw new Error('maxResults is 1 to 50')
  const folder = path ? (await inspectPath(work, pathParts(path)), path) : ''
  const needle = ignoreCase ? query.toLowerCase() : query
  const matches = []
  for (const file of await walkFolder(work, folder)) {
    let text
    try { text = (await readText(work, file)).text } catch { continue }
    for (const [index, line] of text.split('\n').entries()) {
      if ((ignoreCase ? line.toLowerCase() : line).includes(needle)) {
        if (matches.length === maxResults) return { matches, truncated: true }
        matches.push({ path: file, line: index + 1, text: line.slice(0, 300) })
      }
    }
  }
  return { matches, truncated: false }
}

const stateEntry = (declaration, path) => declaration?.state?.find(({ file }) => file === path)

function checkEditable(binding, declaration, path, label) {
  pathParts(path)
  if (!includes(binding, path)) throw new Error(path + ' is outside the include list of workspace ' + binding.id)
  if (stateEntry(declaration, path)) throw new Error(path + ' is a state file; use state_update')
}

async function writeAtomic(work, path, content) {
  const target = await inspectPath(work, pathParts(path), true)
  const temp = target + '.processrig-' + process.pid + '-' + Date.now()
  const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { await handle.writeFile(content) } finally { await handle.close() }
  await rename(temp, target)
  return sha256(Buffer.from(content))
}

export async function writeCopy({ work, binding, declaration, path, content }) {
  if (typeof content !== 'string' || Buffer.byteLength(content) > partLimit) throw new Error('content is UTF-8 text up to 128 KiB')
  checkEditable(binding, declaration, path)
  await inspectPath(work, pathParts(path), true)
  return { path, sha256: await writeAtomic(work, path, content), bytes: Buffer.byteLength(content) }
}

export async function patchCopy({ work, binding, declaration, path, old, new: replacement, replaceAll = false }) {
  if (typeof old !== 'string' || !old || typeof replacement !== 'string') throw new Error('old and new are text')
  checkEditable(binding, declaration, path)
  const { text } = await readText(work, path)
  const count = text.split(old).length - 1
  if (!count) throw new Error('old text was not found')
  if (count > 1 && !replaceAll) throw new Error('old text was found more than once; pass replaceAll or a longer old text')
  const next = replaceAll ? text.split(old).join(replacement) : text.replace(old, () => replacement)
  if (Buffer.byteLength(next) > 1024 * 1024) throw new Error('The patched file would be over 1 MiB')
  return { path, sha256: await writeAtomic(work, path, next), replaced: replaceAll ? count : 1 }
}

export async function openStateFile(work, declaration, file) {
  const entry = stateEntry(declaration, file)
  if (!entry) throw new Error(file + ' is not a state file of workspace ' + declaration.id)
  const { text, sha256: digest } = await readText(work, file)
  return { entry, state: openState(text, entry.format), sha256: digest }
}

export async function readStateFile({ work, declaration, file, path = '' }) {
  const { state, sha256: digest } = await openStateFile(work, declaration, file)
  const value = getAt(state, path)
  if (value === undefined) throw new Error(file + ' has no value at ' + (path || '/'))
  if (Buffer.byteLength(JSON.stringify(value)) > partLimit) throw new Error('The value is over 128 KiB; ask for a deeper path')
  return { file, path, value, sha256: digest }
}

export async function appendOpsLog(root, entry) {
  await appendFile(join(root, 'ops.jsonl'), JSON.stringify({ ...entry, at: new Date().toISOString() }) + '\n', { mode: 0o600 })
}

export async function readOpsLog(root) {
  const text = await readFile(join(root, 'ops.jsonl'), 'utf8').catch((error) => { if (error.code === 'ENOENT') return ''; throw error })
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

// Apply operations to a state file in the work copy, all or nothing, then check the whole file against its schema.
export async function updateStateFile({ root, work, binding, declaration, file, ops, stage }) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 50) throw new Error('ops lists 1 to 50 operations')
  if (!includes(binding, file)) throw new Error(file + ' is outside the include list of workspace ' + binding.id)
  const { entry, state } = await openStateFile(work, declaration, file)
  const changed = applyOps(state, ops)
  const failure = checkState(state, entry.schema)
  if (failure) throw new Error(file + ' does not match its schema after the change: ' + failure)
  const digest = await writeAtomic(work, file, serializeState(state))
  await appendOpsLog(root, { stage, file, ops })
  return { file, changed, sha256: digest }
}

export async function writeStateText(work, file, text) {
  return writeAtomic(work, file, text)
}


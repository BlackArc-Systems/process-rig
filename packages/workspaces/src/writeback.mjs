// Write-back: freeze the difference between a run's base and work copies as one changeset, merge it
// against the live folder (per file, and per key for state files), and apply it whole or not at all,
// with a backup or a Git commit first, a journal so a retry never applies twice, and one audit row.
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { inspectPath, pathParts } from '../../sandbox/src/index.mjs'
import { includes, sha256, walkFolder } from './index.mjs'
import { readOpsLog } from './copy.mjs'
import { hasSecretShape } from './secret-shapes.mjs'
import { applyOps, checkState, deriveOps, getAt, openState, replayOps, serializeState } from './state.mjs'

const execute = promisify(execFile)
export const changesetFileLimit = 64
export const changesetByteLimit = 1024 * 1024

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  return JSON.stringify(value)
}

const readMaybe = (path) => readFile(path).catch((error) => { if (error.code === 'ENOENT') return null; throw error })
const digest = (bytes) => bytes === null ? null : sha256(bytes)

async function textDiff(before, after) {
  if (before === null) return (await readFile(after)).toString('utf8').split('\n').filter((line, index, lines) => index < lines.length - 1 || line).map((line) => '+' + line).join('\n')
  try {
    await execute('git', ['diff', '--no-index', '--no-color', '--', before, after], { maxBuffer: 4 * 1024 * 1024 })
    return ''
  } catch (error) {
    if (error.code !== 1) throw error
    return error.stdout.split('\n').slice(4).join('\n').trimEnd()
  }
}

// Per-key view of a state change: path, value before, value after. Values stay in the run's folder.
function keyChanges(base, work) {
  return deriveOps(base, work).map(({ path }) => {
    const before = getAt(base, path)
    const after = getAt(work, path)
    return { path, ...(before !== undefined && { before }), ...(after !== undefined && { after }) }
  })
}

export async function freezeChangeset({ binding, declaration, root, pin, threadId, stageId }) {
  const base = join(root, 'base')
  const work = join(root, 'work')
  const log = await readOpsLog(root)
  const paths = [...new Set([...await walkFolder(base), ...await walkFolder(work)])].sort()
  const files = []
  for (const path of paths) {
    const before = await readMaybe(join(base, path))
    const after = await readMaybe(join(work, path))
    if (before !== null && after !== null && before.equals(after)) continue
    if (after === null) throw new Error(path + ' was deleted in the run copy; deleting files is not supported')
    const entry = declaration.state?.find(({ file }) => file === path)
    if (entry) {
      const baseValue = before === null ? {} : openState(before.toString('utf8'), entry.format).value
      const workValue = openState(after.toString('utf8'), entry.format).value
      let ops = log.filter(({ file }) => file === path).flatMap(({ ops: list }) => list)
      try { if (!isDeepStrictEqual(replayOps(baseValue, ops), workValue)) ops = deriveOps(baseValue, workValue) }
      catch { ops = deriveOps(baseValue, workValue) }
      files.push({ path, kind: 'state', before: digest(before), after: digest(after), ops, keys: keyChanges(baseValue, workValue) })
    } else {
      files.push({ path, kind: 'file', change: before === null ? 'add' : 'modify', before: digest(before), after: digest(after),
        diff: await textDiff(before === null ? null : join(base, path), join(work, path)) })
    }
  }
  const id = 'cs_sha256:' + sha256(canonical({ baseVersion: pin.version, files: files.map(({ path, kind, before, after, ops }) => ({ path, kind, before, after, ops })) }))
  const changeset = { id, workspace: binding.id, baseVersion: pin.version, thread: threadId, stage: stageId, files }
  await writeFile(join(root, 'changeset.json'), JSON.stringify(changeset, null, 2) + '\n', { mode: 0o600 })
  return changeset
}

// The record kept in stage data and the thread: digests and key paths, no values.
export function changesetSummary(changeset) {
  return { id: changeset.id, workspace: changeset.workspace, baseVersion: changeset.baseVersion, stage: changeset.stage,
    files: changeset.files.map(({ path, kind, change, before, after, keys }) => ({ path, kind, ...(change && { change }), before, after,
      ...(keys && { keys: keys.map(({ path: key }) => key) }) })) }
}

const overlaps = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
const expand = (ops) => ops.flatMap((op) => op.op === 'merge'
  ? Object.keys(op.value).map((key) => ({ op: 'set', path: op.path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'), value: op.value[key] })) : [op])

// True when a parent folder of the path is not in the live folder yet. A link or a file on the way gives false,
// so inspectPath still refuses it.
async function parentMissing(root, parts) {
  let folder = root
  for (const part of parts.slice(0, -1)) {
    folder = join(folder, part)
    const info = await lstat(folder).catch((error) => { if (error.code === 'ENOENT') return null; throw error })
    if (!info) return true
    if (info.isSymbolicLink() || !info.isDirectory()) return false
  }
  return false
}

// Reads never create folders. createParents makes the missing ones, one checked step at a time, just before a write.
async function liveBytes(binding, path, createParents = false) {
  const parts = pathParts(path)
  if (!createParents && await parentMissing(binding.path, parts)) return { target: null, bytes: null }
  const target = await inspectPath(binding.path, parts, createParents)
  const info = await lstat(target).catch((error) => { if (error.code === 'ENOENT') return null; throw error })
  if (!info) return { target, bytes: null }
  if (!info.isFile()) throw new Error(path + ' in the live folder is not a regular file')
  return { target, bytes: await readFile(target), mode: info.mode & 0o777 }
}

// Section 7: compare base, the run's change and the live file. Returns the exact bytes to write, or conflicts.
export async function mergeAgainstLive({ binding, declaration, root, changeset }) {
  const conflicts = []
  const writes = []
  let merged = false
  for (const file of changeset.files) {
    const live = await liveBytes(binding, file.path)
    const now = digest(live.bytes)
    const work = await readFile(join(root, 'work', file.path))
    const conflict = (extra = {}) => conflicts.push({ path: file.path, base: file.before, live: now, run: file.after, ...extra })
    if (now === file.before) { writes.push({ path: file.path, now, bytes: work, target: sha256(work), mode: live.mode }); continue }
    if (file.kind === 'file' || file.before === null || binding.merge === 'file') { conflict(); continue }
    const entry = declaration.state.find(({ file: name }) => name === file.path)
    const base = openState((await readFile(join(root, 'base', file.path))).toString('utf8'), entry.format).value
    const workValue = openState(work.toString('utf8'), entry.format).value
    let liveState
    try { liveState = openState(live.bytes.toString('utf8'), entry.format) } catch { conflict({ key: '/', reason: 'the live file does not parse' }); continue }
    const liveChanges = deriveOps(base, liveState.value)
    const replay = []
    let clean = true
    for (const op of expand(file.ops)) {
      const touching = liveChanges.filter(({ path }) => overlaps(path, op.path))
      if (!touching.length) { replay.push(op); continue }
      if (op.op === 'increment' && touching.every(({ path, op: kind }) => path === op.path && kind === 'set') &&
          typeof getAt(liveState, op.path) === 'number') { replay.push(op); continue }
      if (op.op === 'append' && touching.every(({ path, op: kind }) => path === op.path && kind === 'append')) { replay.push(op); continue }
      if (['set', 'remove'].includes(op.op) && isDeepStrictEqual(getAt(workValue, op.path), getAt(liveState, op.path))) continue
      conflict({ key: op.path })
      clean = false
    }
    if (!clean) continue
    try { if (replay.length) applyOps(liveState, replay) }
    catch { conflict({ key: '/', reason: 'the change does not apply to the live file' }); continue }
    const failure = checkState(liveState, entry.schema)
    if (failure) { conflict({ key: '/', reason: 'the merged file breaks its schema' }); continue }
    const bytes = Buffer.from(serializeState(liveState))
    writes.push({ path: file.path, now, bytes, target: sha256(bytes), mode: live.mode })
    merged = true
  }
  return { conflicts, writes, merged }
}

// One write-back at a time per workspace on this host. The data dir lease keeps one service per host.
const locks = new Map()
async function withLock(id, work) {
  const previous = locks.get(id) ?? Promise.resolve()
  let release
  const current = new Promise((done) => { release = done })
  const chain = previous.then(() => current)
  locks.set(id, chain)
  await previous
  try { return await work() } finally {
    release()
    if (locks.get(id) === chain) locks.delete(id)
  }
}

export { hasSecretShape }

async function writeAtomic(target, bytes, mode) {
  await mkdir(dirname(target), { recursive: true })
  const temp = target + '.processrig-' + process.pid + '-' + Date.now()
  const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode ?? 0o644)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally { await handle.close() }
  await rename(temp, target)
}

const gitEnv = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }
const gitRun = (folder, args) => execute('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=ProcessRig', '-c', 'user.email=processrig@localhost',
  '-C', folder, ...args], { timeout: 30_000, env: gitEnv })

async function gitCommit(folder, paths, message) {
  await gitRun(folder, ['add', '--', ...paths])
  const staged = (await gitRun(folder, ['diff', '--cached', '--name-only', '--', ...paths])).stdout.trim()
  if (!staged) return null
  await gitRun(folder, ['commit', '-q', '--no-verify', '-m', message, '--', ...paths])
  return (await gitRun(folder, ['rev-parse', 'HEAD'])).stdout.trim()
}

function checkScope({ binding, declaration, changeset, mode }) {
  if (changeset.files.length > changesetFileLimit) return 'the changeset has more than 64 files'
  for (const file of changeset.files) {
    try { pathParts(file.path) } catch { return file.path + ' is not a safe relative path' }
    if (!includes(binding, file.path)) return file.path + ' is outside the include list of the host binding'
    if (mode === 'auto' && file.kind === 'file' && file.change !== 'add' && !declaration.overwrite) {
      return file.path + ' exists; auto mode creates files but does not replace them'
    }
  }
  return null
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')

// Section 6.3. journal: { read(): entry | null, write(entry) }. audit(type, message, data).
export async function applyChangeset({ binding, declaration, root, changeset, mode, approval, journal, audit, threadId, factoryId,
  stageId, gateId, onAfterWrite }) {
  const base = { workspace: binding.id, mode, threadId, stageId, ...(gateId && { gateId }), changeset: changeset.id, baseVersion: changeset.baseVersion }
  const finish = (result, entry) => {
    audit('workspace.writeback', 'Workspace ' + binding.id + ' write-back ' + result.status, { ...base, status: result.status,
      merged: Boolean(result.merged), ...(result.conflicts?.length && { conflicts: result.conflicts }),
      files: (entry?.files ?? []).map(({ path, now, target }) => ({ path, before: now, after: target,
        keys: changeset.files.find((file) => file.path === path)?.keys?.map(({ path: key }) => key) })),
      ...(result.backup && { backup: result.backup }), ...(result.commit && { commit: result.commit }), ...(result.reason && { reason: result.reason }) })
    journal.write({ changeset: changeset.id, status: 'done', files: entry?.files ?? [], result })
    return result
  }
  if (mode === 'gate' && approval?.changeset !== changeset.id) {
    return { status: 'refused', changeset: changeset.id, reason: 'the approved gate decision does not name this changeset', files: 0, keys: 0, conflicts: [] }
  }
  const previous = journal.read()
  if (previous?.changeset === changeset.id && previous.status === 'done') return previous.result
  if (!changeset.files.length) return finish({ status: 'nothing', changeset: changeset.id, files: 0, keys: 0, merged: false, conflicts: [] })
  const scope = checkScope({ binding, declaration, changeset, mode })
  if (scope) return finish({ status: 'refused', changeset: changeset.id, reason: scope, files: 0, keys: 0, conflicts: [] })
  return withLock(binding.id, async () => {
    let writes
    let merged = false
    const pending = previous?.changeset === changeset.id && previous.status === 'intent' ? previous : null
    if (pending) {
      writes = []
      for (const item of pending.files) {
        const live = await liveBytes(binding, item.path)
        const now = digest(live.bytes)
        if (now === item.target) writes.push({ ...item, done: true })
        else if (now === item.now) writes.push({ ...item, bytes: await readFile(join(root, 'targets', item.path)), mode: live.mode })
        else {
          return finish({ status: 'conflict', changeset: changeset.id, files: 0, keys: 0, merged: false,
            conflicts: [{ path: item.path, base: item.now, live: now, run: item.target, reason: 'the file changed while a write-back was in progress' }] })
        }
      }
      merged = pending.merged
    } else {
      const result = await mergeAgainstLive({ binding, declaration, root, changeset })
      if (result.conflicts.length) {
        return finish({ status: 'conflict', changeset: changeset.id, files: 0, keys: 0, merged: false, conflicts: result.conflicts })
      }
      writes = result.writes
      merged = result.merged
      for (const write of writes) {
        if (write.bytes.length > changesetByteLimit) {
          return finish({ status: 'refused', changeset: changeset.id, reason: write.path + ' is over 1 MiB', files: 0, keys: 0, conflicts: [] })
        }
        const kind = changeset.files.find(({ path }) => path === write.path).kind
        if (declaration.scan === 'secrets' && kind === 'file' && hasSecretShape(write.bytes.toString('utf8'))) {
          return finish({ status: 'refused', changeset: changeset.id, reason: write.path + ' holds a secret shape', files: 0, keys: 0, conflicts: [] })
        }
        await writeAtomic(join(root, 'targets', write.path), write.bytes, 0o600)
      }
    }
    const entry = { changeset: changeset.id, status: 'intent', merged, files: writes.map(({ path, now, target }) => ({ path, now, target })) }
    if (!pending) journal.write(entry)
    const todo = writes.filter(({ done }) => !done)
    const paths = writes.map(({ path }) => path)
    let backup
    let commit
    if (binding.history === 'backup' && todo.some(({ now }) => now !== null)) {
      backup = pending?.backup ?? join(binding.backupDir, stamp() + '-' + threadId)
      for (const { path, now } of todo) {
        if (now === null) continue
        await mkdir(dirname(join(backup, path)), { recursive: true, mode: 0o700 })
        await copyFile(join(binding.path, path), join(backup, path))
      }
      journal.write({ ...entry, backup })
    }
    if (binding.history === 'git' && todo.length) {
      const dirty = (await gitRun(binding.path, ['status', '--porcelain', '--', ...paths]).catch(() => ({ stdout: '' }))).stdout.trim()
      if (dirty) await gitCommit(binding.path, paths, 'processrig: before ' + factoryId + ' ' + threadId)
    }
    for (const write of todo) {
      const { target } = await liveBytes(binding, write.path, true)
      await writeAtomic(target, write.bytes, write.mode)
    }
    await onAfterWrite?.()
    if (binding.history === 'git') {
      commit = await gitCommit(binding.path, paths, 'processrig: ' + factoryId + ' ' + threadId + ' ' + stageId + ' ' + changeset.id.slice(0, 23))
    }
    const keys = changeset.files.reduce((sum, file) => sum + (file.keys?.length ?? 0), 0)
    const result = { status: 'applied', changeset: changeset.id, files: writes.length, keys, merged, conflicts: [],
      ...(backup && { backup: backup + '/' }), ...(commit && { commit }) }
    const done = finish(result, entry)
    await rm(join(root, 'targets'), { recursive: true, force: true })
    return done
  })
}


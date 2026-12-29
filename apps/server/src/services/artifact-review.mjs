import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { readWorkspaceFile } from '../../../../packages/sandbox/src/index.mjs'
import { matchesReviewFile } from '../../../../packages/ofs-loader/src/review-files.mjs'

const execute = promisify(execFile)
const specPath = /^openspec\/changes\/[^/]+\/(?:proposal\.md|design\.md|tasks\.md|specs\/[^/]+\/spec\.md)$/
const maxFileBytes = 2 * 1024 * 1024
const maxDeliverableBytes = 2 * 1024 * 1024
const maxRevisionBytes = 2 * 1024 * 1024
const maxReviewBytes = 8 * 1024 * 1024
const maxFiles = 40
const maxVersions = 20
const maxOutput = 24_000

export class ArtifactReviewError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function failure(status, message) {
  return new ArtifactReviewError(status, message)
}

// reviewFiles are the patterns a gate stage declares. Without them a review holds deliverables.
function reviewPath(path, reviewFiles) {
  return typeof path === 'string' && path.length > 0 && path.length <= 512 &&
    !/[\\\x00-\x1f\x7f]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..' && !/^\.git$/i.test(part)) &&
    (specPath.test(path) || (reviewFiles ? reviewFiles.some((pattern) => matchesReviewFile(pattern, path)) : path.startsWith('deliverables/')))
}

function reviewText(text) {
  return typeof text === 'string' && text.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) &&
    Buffer.byteLength(text) <= maxFileBytes
}

function assertSpecContent(path, text) {
  if (!specPath.test(path)) return
  if (!text.trim() || text.length > 24_000) throw failure(422, `${path} must contain 1 to 24,000 characters`)
  if (path.endsWith('/tasks.md') && !/^\s*- \[[ xX]\]/m.test(text)) {
    throw failure(422, 'tasks.md needs a task checklist')
  }
  if (path.endsWith('/spec.md') && !/^## (ADDED|MODIFIED|REMOVED|RENAMED) Requirements\s*$/m.test(text)) {
    throw failure(422, `${path} needs an OpenSpec requirement delta`)
  }
}

function assertFiles(files, reviewFiles) {
  if (!Array.isArray(files) || files.length > maxFiles) throw failure(422, `Expected up to ${maxFiles} review files`)
  const paths = new Set()
  let bytes = 0
  return files.map((file) => {
    const { path, text } = file ?? {}
    if (!reviewPath(path, reviewFiles) || paths.has(path)) throw failure(422, 'Invalid or duplicate review file path')
    if (!reviewText(text)) throw failure(422, 'Expected plain UTF-8 review content up to 2 MiB per file')
    assertSpecContent(path, text)
    paths.add(path)
    bytes += Buffer.byteLength(text)
    if (bytes > maxRevisionBytes) throw failure(413, 'Review files exceed the revision size limit')
    return { path, text }
  })
}

async function gitPaths(repo, args, signal) {
  const { stdout } = await execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repo, signal, timeout: 10_000, maxBuffer: 2 * 1024 * 1024, encoding: 'buffer',
    env: {
      PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1',
      GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    },
  })
  return stdout.toString('utf8').split('\0').filter((path) => path && !path.includes('\uFFFD'))
}

// Changed files in the order of the patterns. A run's workspace starts as a clean clone, so a file that Git ignores is the run's own work.
async function changedPaths(repo, reviewFiles, signal) {
  const scope = reviewFiles?.map((pattern) => ':(glob)' + pattern.replace(/[?[\]]/g, '\\$&')) ?? ['deliverables/']
  const paths = await Promise.all([
    gitPaths(repo, ['diff', '--name-only', '--diff-filter=AMT', '--no-renames', '--no-ext-diff',
      '--no-textconv', '-z', 'HEAD', '--', ...scope], signal),
    gitPaths(repo, ['ls-files', '--others', ...(reviewFiles ? [] : ['--exclude-standard']), '-z', '--', ...scope], signal),
  ])
  const changed = [...new Set(paths.flat())].sort()
  return reviewFiles ? [...new Set(reviewFiles.flatMap((pattern) => changed.filter((path) => matchesReviewFile(pattern, path))))] : changed
}

export async function collectReviewFiles({ repo, specDocuments = [], reviewFiles, signal } = {}) {
  const files = assertFiles(specDocuments)
  if (!repo) return files
  const seen = new Set(files.map(({ path }) => path))
  let bytes = 0
  for (const path of (await changedPaths(repo, reviewFiles, signal)).slice(0, 150)) {
    signal?.throwIfAborted()
    if (files.length >= maxFiles || bytes >= maxDeliverableBytes) break
    if (!reviewPath(path, reviewFiles) || seen.has(path)) continue
    let text
    try { text = await readWorkspaceFile(repo, path) }
    catch { continue }
    if (!reviewText(text)) continue
    const size = Buffer.byteLength(text)
    if (size + bytes > maxDeliverableBytes) continue
    files.push({ path, text })
    bytes += size
  }
  return assertFiles(files, reviewFiles)
}

function buildRevision(revision, { source, note = '', files, output }, reviewFiles) {
  if (!['worker', 'operator'].includes(source)) throw failure(422, 'Invalid review revision source')
  if (typeof note !== 'string' || !note.isWellFormed() || note.length > 4_000) {
    throw failure(422, 'Review note must contain at most 4,000 characters')
  }
  return {
    revision, source, note: note.trim(), time: new Date().toISOString(), files: assertFiles(files, reviewFiles),
    ...(typeof output === 'string' && { output: output.slice(0, maxOutput).toWellFormed() }),
  }
}

export function createArtifactReview({ id = 'review_' + randomUUID(), gateId, stageId, gateIndex, files = [], output, reviewFiles }) {
  return { id, gateId, stageId, gateIndex, ...(reviewFiles && { reviewFiles }),
    versions: [buildRevision(1, { source: 'worker', files, output }, reviewFiles)] }
}

export function appendArtifactRevision(review, { source, note, files, revision, output } = {}) {
  const latest = review.versions.at(-1)
  if ((source === 'operator' || revision !== undefined) && revision !== latest.revision) {
    throw failure(409, 'The review has changed. Reload its latest revision and try again.')
  }
  if (review.versions.length >= maxVersions) throw failure(409, 'This review has reached its revision limit')
  if (source === 'operator') {
    const edits = assertFiles(files, review.reviewFiles)
    if (!edits.length) throw failure(422, 'Select at least one review file to save')
    const byPath = new Map(latest.files.map(({ path, text }) => [path, text]))
    for (const { path, text } of edits) {
      if (!byPath.has(path)) throw failure(422, 'Only existing review files can be edited')
      byPath.set(path, text)
    }
    files = [...byPath].map(([path, text]) => ({ path, text }))
    output = latest.output
  }
  const version = buildRevision(latest.revision + 1, { source, note, files, output }, review.reviewFiles)
  const versions = [...review.versions, version]
  let bytes = 0
  for (const item of versions) {
    bytes += Buffer.byteLength(item.output ?? '') + Buffer.byteLength(item.note)
    for (const { path, text } of item.files) bytes += Buffer.byteLength(path) + Buffer.byteLength(text)
  }
  if (bytes > maxReviewBytes) throw failure(413, 'This review has reached its total size limit')
  return { ...review, versions }
}

export function summarizeArtifactReview(review, { canEdit = false, canRequestChanges = false } = {}) {
  const latest = review.versions.at(-1)
  return {
    id: review.id, gateId: review.gateId, stageId: review.stageId, gateIndex: review.gateIndex,
    revision: latest.revision, latestRevision: latest.revision, fileCount: latest.files.length,
    versions: review.versions.map(({ revision, source, note, time }) => ({ revision, source, note, time })),
    canEdit: Boolean(canEdit && latest.files.length && review.versions.length < maxVersions),
    canRequestChanges: Boolean(canRequestChanges && review.versions.length < maxVersions),
  }
}

export function readArtifactReview(review, { revision, canEdit = false, canRequestChanges = false } = {}) {
  const summary = summarizeArtifactReview(review, { canEdit, canRequestChanges })
  const selected = revision === undefined ? review.versions.at(-1) : review.versions.find((item) => item.revision === revision)
  if (!selected) throw failure(404, 'Review revision not found')
  return {
    ...summary, revision: selected.revision, files: selected.files.map(({ path, text }) => ({ path, text })),
    output: selected.output,
  }
}

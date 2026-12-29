import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { readWorkspaceFile } from '../../../../packages/sandbox/src/index.mjs'
import { matchesFilePattern } from '../../../../packages/ofs-loader/src/review-files.mjs'

const execute = promisify(execFile)
const specPath = /^openspec\/changes\/[^/]+\/(?:proposal\.md|design\.md|tasks\.md|specs\/[^/]+\/spec\.md)$/
const markdown = /\.(?:md|markdown)$/i
const maxFileBytes = 2 * 1024 * 1024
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

// reviewFiles are the patterns a gate stage can declare. Without them a review holds deliverables and other Markdown.
function reviewPath(path, reviewFiles) {
  return typeof path === 'string' && path.length > 0 && path.length <= 512 &&
    !/[\\\x00-\x1f\x7f]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..' && !/^\.git$/i.test(part)) &&
    (specPath.test(path) || (reviewFiles ? reviewFiles.some((pattern) => matchesFilePattern(pattern, path))
      : path.startsWith('deliverables/') || markdown.test(path)))
}

const plainText = (text) => typeof text === 'string' && text.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)

function specProblem(path, text) {
  if (!specPath.test(path)) return null
  if (!text.trim() || text.length > 24_000) return `${path} must contain 1 to 24,000 characters`
  if (path.endsWith('/tasks.md') && !/^\s*- \[[ xX]\]/m.test(text)) return 'tasks.md needs a task checklist'
  if (path.endsWith('/spec.md') && !/^## (ADDED|MODIFIED|REMOVED|RENAMED) Requirements\s*$/m.test(text)) {
    return `${path} needs an OpenSpec requirement delta`
  }
  return null
}

function assertSpecContent({ path, text }) {
  const problem = specProblem(path, text)
  if (problem) throw failure(422, problem)
}

function assertFiles(files, reviewFiles) {
  if (!Array.isArray(files) || files.length > maxFiles) throw failure(422, `Expected up to ${maxFiles} review files`)
  const paths = new Set()
  let bytes = 0
  return files.map((file) => {
    const { path, text } = file ?? {}
    if (!reviewPath(path, reviewFiles) || paths.has(path)) throw failure(422, 'Invalid or duplicate review file path')
    if (!plainText(text) || Buffer.byteLength(text) > maxFileBytes) throw failure(422, 'Expected plain UTF-8 review content up to 2 MiB per file')
    paths.add(path)
    bytes += Buffer.byteLength(text)
    if (bytes > maxRevisionBytes) throw failure(413, 'Review files exceed the revision size limit')
    return { path, text }
  })
}

async function gitPaths(repo, args, signal) {
  const { stdout } = await execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repo, signal, timeout: 10_000, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer',
    env: {
      PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1',
      GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    },
  })
  return stdout.toString('utf8').split('\0').filter((path) => path && !path.includes('\uFFFD'))
}

async function changedPaths(repo, scope, withIgnored, signal) {
  const paths = await Promise.all([
    gitPaths(repo, ['diff', '--name-only', '--diff-filter=AMT', '--no-renames', '--no-ext-diff',
      '--no-textconv', '-z', 'HEAD', '--', ...scope], signal),
    gitPaths(repo, ['ls-files', '--others', ...(withIgnored ? [] : ['--exclude-standard']), '-z', '--', ...scope], signal),
  ])
  return [...new Set(paths.flat())].sort()
}

// Installed packages and tool caches, which Git ignores in most projects.
const installed = /(^|\/)(node_modules|bower_components|site-packages|\.?venv|\.[^/]*cache)\//

// Files in review order. A workspace starts as a clean clone, so a Markdown file that Git ignores is the run's own work.
// hidden paths and folders stay out: files that governance protects and an approved OpenSpec change.
async function reviewPaths(repo, reviewFiles, hidden, signal) {
  const shown = (path) => !hidden.some((item) => path === item || path.startsWith(item + '/'))
  if (reviewFiles) {
    const changed = await changedPaths(repo, reviewFiles.map((pattern) => ':(glob)' + pattern.replace(/[?[\]]/g, '\\$&')), true, signal)
    return [...new Set(reviewFiles.flatMap((pattern) => changed.filter((path) => matchesFilePattern(pattern, path))))].filter(shown)
  }
  const [deliverables, documents] = await Promise.all([changedPaths(repo, ['deliverables/'], false, signal),
    changedPaths(repo, [':(glob,icase)**/*.md', ':(glob,icase)**/*.markdown'], true, signal)])
  return [...deliverables, ...documents.filter((path) => !path.startsWith('deliverables/') && !installed.test(path) && shown(path))]
}

/** The files for a new review, and the changed files that its limits left out. */
export async function collectReviewFiles({ repo, specDocuments = [], reviewFiles, hidden = [], signal } = {}) {
  const files = assertFiles(specDocuments)
  files.forEach(assertSpecContent)
  if (!repo) return { files }
  const seen = new Set(files.map(({ path }) => path))
  const omitted = []
  let bytes = files.reduce((sum, { text }) => sum + Buffer.byteLength(text), 0)
  for (const path of await reviewPaths(repo, reviewFiles, hidden, signal)) {
    signal?.throwIfAborted()
    if (!reviewPath(path, reviewFiles) || seen.has(path)) continue
    if (files.length >= maxFiles || bytes >= maxRevisionBytes) { omitted.push(path); continue }
    let text
    try { text = await readWorkspaceFile(repo, path) }
    catch { continue }
    if (!plainText(text)) continue
    const size = Buffer.byteLength(text)
    if (size + bytes > maxRevisionBytes) { omitted.push(path); continue }
    files.push({ path, text })
    bytes += size
  }
  return { files: assertFiles(files, reviewFiles), ...(omitted.length && { omitted: { count: omitted.length, paths: omitted.slice(0, 5) } }) }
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

export function createArtifactReview({ id = 'review_' + randomUUID(), gateId, stageId, gateIndex, files = [], output, reviewFiles, omitted }) {
  return { id, gateId, stageId, gateIndex, ...(reviewFiles && { reviewFiles }), ...(omitted && { omitted }),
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
      // An OpenSpec document that was valid must stay valid.
      if (!specProblem(path, byPath.get(path))) assertSpecContent({ path, text })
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
    output: selected.output, omitted: review.omitted,
  }
}

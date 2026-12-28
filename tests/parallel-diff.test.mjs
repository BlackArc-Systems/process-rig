import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { exportPatch, inspectWorkspacePatch, parallelBaseline } from '../packages/sandbox/src/index.mjs'

const run = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { cwd }).toString()

test('a parallel copy reads the diff of the whole run, and exports only its own changes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'parallel-diff-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const [repo, copy, nested] = ['repo', 'copy', 'nested'].map((name) => join(directory, name))
  const signal = AbortSignal.timeout(30_000)
  run(directory, 'init', '-q', repo)
  await writeFile(join(repo, 'price.txt'), 'one\n')
  run(repo, 'add', 'price.txt')
  run(repo, 'commit', '-qm', 'base')
  await writeFile(join(repo, 'price.txt'), 'two\n')

  await parallelBaseline(copy, repo, await exportPatch(repo, signal), copy + '.patch', signal)
  assert.match((await inspectWorkspacePatch(copy, signal)).toString(), /-one\n\+two/)
  assert.equal((await exportPatch(copy, signal)).length, 0)

  await writeFile(join(copy, 'note.txt'), 'mine\n')
  assert.match((await inspectWorkspacePatch(copy, signal)).toString(), /\+mine/)
  const own = (await exportPatch(copy, signal)).toString()
  assert.match(own, /\+mine/)
  assert.doesNotMatch(own, /\+two/)

  await parallelBaseline(nested, copy, Buffer.from(own), nested + '.patch', signal)
  const whole = (await inspectWorkspacePatch(nested, signal)).toString()
  assert.match(whole, /-one\n\+two/)
  assert.match(whole, /\+mine/)
})

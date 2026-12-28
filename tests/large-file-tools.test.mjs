import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readableMatches } from '../packages/harness-api/src/index.mjs'
import { readWorkspaceFile, useWorkspaceTool } from '../packages/sandbox/src/index.mjs'

async function folder(t) {
  const repo = await mkdtemp(join(tmpdir(), 'large-file-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  return repo
}
const big = Array.from({ length: 9_000 }, (_, index) => 'line ' + (index + 1) + ' of the log').join('\n') + '\n'

test('a worker reads a large file in parts', async (t) => {
  const repo = await folder(t)
  await writeFile(join(repo, 'log.md'), big)
  const first = JSON.parse(await useWorkspaceTool(repo, 'read_file', { path: 'log.md' }, false))
  assert.match(first.text, /^line 1 of the log\n/)
  assert.ok(first.nextOffset > 1)
  assert.equal(await readWorkspaceFile(repo, 'log.md'), big)
  let text = '', offset = 1, parts = 0
  while (offset) {
    const part = JSON.parse(await useWorkspaceTool(repo, 'read_file', { path: 'log.md', offset }, false))
    text += part.text; offset = part.nextOffset; parts++
    assert.equal(part.totalLines, 9_000)
  }
  assert.equal(text, big)
  assert.ok(parts > 1)
  const last = JSON.parse(await useWorkspaceTool(repo, 'read_file', { path: 'log.md', offset: 9_000, limit: 1 }, false))
  assert.equal(last.text, 'line 9000 of the log\n')
  await assert.rejects(useWorkspaceTool(repo, 'read_file', { path: 'log.md', offset: 0 }, false), /offset/)
})

test('a small file still comes back whole and unchanged', async (t) => {
  const repo = await folder(t)
  await writeFile(join(repo, 'a.md'), 'one\ntwo\n')
  assert.equal(await useWorkspaceTool(repo, 'read_file', { path: 'a.md' }, false), 'one\ntwo\n')
})

test('a worker replaces one piece of a large file and leaves the rest alone', async (t) => {
  const repo = await folder(t)
  const path = join(repo, 'log.md')
  await writeFile(path, '\ufeff' + big); await chmod(path, 0o755)
  const old = 'line 9000 of the log\n'
  await useWorkspaceTool(repo, 'write_file', { path: 'log.md', replaces: old, content: old + 'costs $& and $1\n' }, true)
  assert.equal(await readFile(path, 'utf8'), '\ufeff' + big + 'costs $& and $1\n')
  assert.equal((await stat(path)).mode & 0o777, 0o755)
})

test('an unclear replacement changes nothing', async (t) => {
  const repo = await folder(t)
  await writeFile(join(repo, 'a.md'), 'same\nsame\n')
  const edit = (args, canWrite = true) => useWorkspaceTool(repo, 'write_file', { path: 'a.md', content: 'x', ...args }, canWrite)
  await assert.rejects(edit({ replaces: 'same' }), /more than once/)
  await assert.rejects(edit({ replaces: 'other' }), /not found/)
  await assert.rejects(edit({ replaces: '' }), /replaces/)
  await assert.rejects(edit({ replaces: 'same\nsame' }, false), /read-only/)
  await assert.rejects(edit({ path: 'none.md', replaces: 'same' }), /ENOENT/)
  await symlink(join(repo, 'a.md'), join(repo, 'link.md'))
  await assert.rejects(edit({ path: 'link.md', replaces: 'same\nsame' }), /symbolic links/)
  assert.equal(await readFile(join(repo, 'a.md'), 'utf8'), 'same\nsame\n')
})

test('one very long line is cut, not refused', async (t) => {
  const repo = await folder(t)
  await writeFile(join(repo, 'one.json'), 'x'.repeat(300_000))
  const part = JSON.parse(await useWorkspaceTool(repo, 'read_file', { path: 'one.json' }, false))
  assert.equal(part.cutLine, 1)
  assert.ok(part.text.length > 1_000 && part.text.length < 200_000)
})

test('a worker can write a file over 128 KiB', async (t) => {
  const repo = await folder(t)
  await useWorkspaceTool(repo, 'write_file', { path: 'log.md', content: big }, true)
  assert.equal(await readFile(join(repo, 'log.md'), 'utf8'), big)
})

test('a worker searches every file for exact text', async (t) => {
  const repo = await folder(t)
  await mkdir(join(repo, 'src')); await mkdir(join(repo, '.git'))
  await writeFile(join(repo, 'log.md'), big)
  await writeFile(join(repo, 'src/a: b.py'), 'price = 1\n-e Price(\n')
  await writeFile(join(repo, '.git/config'), 'price\n')
  await writeFile(join(tmpdir(), 'large-file-outside.txt'), 'price outside\n')
  await symlink(join(tmpdir(), 'large-file-outside.txt'), join(repo, 'link.txt'))
  const search = async (args) => JSON.parse(await useWorkspaceTool(repo, 'search_files', args, false))
  assert.deepEqual(await search({ query: 'line 8999 of' }), { matches: [{ path: 'log.md', line: 8999, text: 'line 8999 of the log' }], truncated: false })
  assert.deepEqual((await search({ query: 'price' })).matches.map(({ path, line }) => [path, line]), [['src/a: b.py', 1]])
  assert.equal((await search({ query: 'price', ignoreCase: true })).matches.length, 2)
  assert.equal((await search({ query: '-e Price(', path: 'src' })).matches.length, 1)
  assert.deepEqual(await search({ query: 'nowhere at all' }), { matches: [], truncated: false })
  const many = await search({ query: 'of the log' })
  assert.equal(many.matches.length, 200)
  assert.equal(many.truncated, true)
  await assert.rejects(search({ query: 'price', path: '../' }), /protected segment|relative/)
  await assert.rejects(search({ query: '' }), /query/)
})

test('search leaves out files that a hook rule keeps a worker from reading', () => {
  const found = JSON.stringify({ matches: [{ path: 'private/a.md' }, { path: 'src/b.py' }], truncated: false })
  const rules = (rule) => [{ onAsk: 'deny', rules: [{ tool: 'read_file', effect: 'deny', ...rule }] }]
  assert.deepEqual(JSON.parse(readableMatches(rules({ pathPrefix: 'private' }), found)).matches, [{ path: 'src/b.py' }])
  assert.deepEqual(JSON.parse(readableMatches(rules({}), found)).matches, [])
  assert.equal(readableMatches([], found), found)
})

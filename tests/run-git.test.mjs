// run.git: the host fills the changed paths and HEAD of the run's workspace for behavior inputs.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { workspaceGit } from '../packages/sandbox/src/index.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { behaviorFactoryYaml, sampleManifest, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'

const run = promisify(execFile)
const image = await behaviorTestImage()
const git = (cwd, ...args) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd })

test('workspaceGit lists changed, deleted and untracked paths against HEAD, and HEAD itself', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'processrig-run-git-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  await git(repo, 'init', '-q')
  await writeFile(join(repo, 'a.txt'), 'a\n')
  await writeFile(join(repo, 'b.txt'), 'b\n')
  await writeFile(join(repo, 'same.txt'), 'same\n')
  await git(repo, 'add', '.')
  await git(repo, 'commit', '-q', '-m', 'base')
  const head = (await git(repo, 'rev-parse', 'HEAD')).stdout.trim()
  await writeFile(join(repo, 'a.txt'), 'changed\n')
  await unlink(join(repo, 'b.txt'))
  await writeFile(join(repo, 'c.txt'), 'new\n')
  await mkdir(join(repo, 'dir'))
  await writeFile(join(repo, 'dir', 'd.txt'), 'new\n')
  const result = await workspaceGit(repo)
  assert.deepEqual(result, { head, changed: ['a.txt', 'b.txt', 'c.txt', 'dir/d.txt'] })
  assert.deepEqual((await git(repo, 'status', '--porcelain')).stdout.split('\n').filter(Boolean).length, 4, 'the real index is untouched')
})

const changesScript = `import json, os
source = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")))
result = {"status": "ok", "value": len(source["changed"]), "summary": "Changed: " + ", ".join(source["changed"])}
with open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w") as handle:
    json.dump(result, handle, sort_keys=True)
`

test('a behavior stage reads run.git from the workspace after a worker wrote a file',
  { skip: image ? false : 'Docker or a python3 runner image is not available' }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'processrig-run-git-stage-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const manifest = sampleManifest({ id: 'changes', inputs: { type: 'object', required: ['changed', 'head'], additionalProperties: false,
      properties: { changed: { type: 'array', items: { type: 'string' } }, head: { type: 'string' } } } })
    await writeBehaviorFactory(dir, behaviorFactoryYaml({ use: 'changes@1',
      withValue: '{ changed: { from: run.git, path: /changed }, head: { from: run.git, path: /head } }' }))
    await writeBehavior(join(dir, 'behaviors'), { manifest, script: changesScript, fixtures: {
      none: [{ changed: [], head: '0'.repeat(40) }, { status: 'ok', summary: 'Changed: ', value: 0 }],
      some: [{ changed: ['a.txt'], head: '0'.repeat(40) }, { status: 'ok', summary: 'Changed: a.txt', value: 1 }],
    } })
    const model = createServer(async (request, response) => {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const { messages } = JSON.parse(Buffer.concat(chunks))
      const first = messages[0].content.includes('Read the request.') && !messages.some(({ role }) => role === 'tool')
      const message = first ? { tool_calls: [{ id: 'w1', function: { name: 'write_file', arguments: JSON.stringify({ path: 'notes.txt', content: 'hi\n' }) } }] }
        : { content: 'Done.' }
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
    }).listen(0, '127.0.0.1')
    await once(model, 'listening')
    t.after(() => { model.closeAllConnections(); return new Promise((done) => model.close(done)) })
    const app = await startServer(readConfig({ BSF_DATA_DIR: join(dir, '.data'), BSF_FACTORY_DIR: dir, BSF_PORT: '0',
      BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', baseUrl: 'http://127.0.0.1:' + model.address().port, defaultModel: 'fixture' } }),
      BSF_BEHAVIOR_RUNNERS: JSON.stringify({ 'behaviors-python': image }), BSF_RUNNER_IMAGES: JSON.stringify([image]) }))
    t.after(() => app.close())
    const request = async (path, body) => (await fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()
    const { id } = await request('/threads', { title: 'Changes', prompt: 'List the changes.' })
    let thread
    for (let attempt = 0; attempt < 400; attempt++) {
      thread = await request('/threads/' + id)
      if (['completed', 'failed', 'waiting'].includes(thread.status)) break
      await delay(25)
    }
    assert.equal(thread.status, 'completed', thread.events.at(-1).message)
    const input = JSON.parse(thread.events.find(({ type }) => type === 'behavior.finished').data.input)
    assert.deepEqual(input.changed, ['notes.txt'])
    assert.match(input.head, /^[0-9a-f]{40}$/)
    assert.equal(thread.data.find(({ name }) => name === 'compute.result').value.summary, 'Changed: notes.txt')
  })

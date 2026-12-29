import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { runWorker } from '../packages/harness-api/src/index.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { behaviorFactoryYaml, writeBehavior, writeBehaviorFactory } from './helpers/behaviors.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { modelConfig } from './helpers/model-stub.mjs'

const image = await behaviorTestImage()
const needsDocker = { skip: image ? false : 'Docker is not available' }
const engines = ['processrig', 'pi']
const call = (name, args, id = name) => ({ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } })
const calls = (...list) => ({ content: null, tool_calls: list })
const say = (content) => ({ content })

async function project(t, files = {}) {
  const repo = await mkdtemp(join(tmpdir(), 'processrig-pi-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  for (const [path, text] of Object.entries({ '.gitignore': 'build/\n', 'src/app.txt': 'one\ntwo\n', ...files })) {
    await mkdir(join(repo, path, '..'), { recursive: true })
    await writeFile(join(repo, path), text)
  }
  execFileSync('git', ['init', '-q', repo])
  execFileSync('git', ['-C', repo, 'add', '.'])
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-qm', 'start'])
  return repo
}

// Runs one worker against a script of model replies. A reply can be a function of the request.
async function run(t, engine, script, { worker, definition, profile, ...options } = {}) {
  const requests = []
  const traces = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    const step = script[Math.min(requests.length, script.length) - 1]
    const { usage, ...message } = typeof step === 'function' ? step(body) : step
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message }], usage }), { headers: { 'Content-Type': 'application/json' } })
  }
  t.after(() => { globalThis.fetch = original })
  const stub = { ...modelConfig.profiles.get('stub'), ...profile }
  const output = runWorker({
    config: { ...modelConfig, profiles: new Map([['stub', stub]]) }, signal: AbortSignal.timeout(60_000), runnerImage: image,
    worker: { id: 'lead', name: 'Lead', model: 'auto', automationLevel: 4, prompt: 'You build.', engine, ...worker },
    stage: { id: 'work', name: 'Work', prompt: 'Do the work.' },
    thread: { title: 'Job', prompt: 'Run it.', definition: { blueprints: [], ...definition }, state: { history: [] }, messages: [] },
    onTrace: (type, data) => traces.push({ type, ...data }), onLifecycle() {}, ...options,
  })
  return { output: await output.catch((error) => error), requests, traces }
}

for (const engine of engines) {
  test(engine + ': a worker uses its tools and ends with text', async (t) => {
    const repo = await project(t)
    const { output, requests, traces } = await run(t, engine, [
      calls(call('read_file', { path: 'src/app.txt' })),
      calls(call('edit_file', { path: 'src/app.txt', edits: [{ oldText: 'one', newText: 'ONE' }, { oldText: 'two', newText: 'TWO' }] }), call('nope', {})),
      say('All done.'),
    ], { repo, definition: { tools: ['read_file', 'edit_file'] } })
    assert.equal(output, 'All done.')
    assert.equal(await readFile(join(repo, 'src/app.txt'), 'utf8'), 'ONE\nTWO\n')
    assert.deepEqual(requests[0].tools.map(({ function: { name } }) => name), ['read_file', 'edit_file'])
    assert.deepEqual(requests[1].messages.at(-1), { role: 'tool', tool_call_id: 'read_file', content: 'one\ntwo\n' })
    assert.deepEqual(traces.map(({ type, name, ok }) => [type, name, ok].filter((item) => item !== undefined).join(' ')),
      ['model true', 'tool read_file true', 'model true', 'tool edit_file true', 'tool unknown false', 'model true'])
  })

  test(engine + ': a typed stage gets one reminder, and a second failure stops it', async (t) => {
    const produces = { name: 'Sum', data: 'sum', schema: { type: 'object', required: ['total'], additionalProperties: false, properties: { total: { type: 'integer' } } } }
    let saved
    const good = await run(t, engine, [say('It is 3.'), calls(call('submit_result', { total: 3 }))], { produces, onTypedResult: (value) => { saved = value } })
    assert.equal(good.output, '{"total":3}')
    assert.deepEqual(saved, { total: 3 })
    assert.match(good.requests[1].messages.at(-1).content, /Call submit_result/)
    const bad = await run(t, engine, [calls(call('submit_result', { total: 'x' }))], { produces, onTypedResult() {} })
    assert.match(bad.output.message, /invalid typed result twice/)
    assert.equal(bad.requests.length, 2)
  })

  test(engine + ': a question is answered in the same conversation, or pauses the stage', async (t) => {
    const ask = calls(call('request_input', { question: 'Which color?', reason: 'Two exist' }))
    const answered = await run(t, engine, [ask, say('Used blue.')], { canRequestInput: true, answerInput: async () => ({ answer: { answer: 'blue' } }) })
    assert.equal(answered.output, 'Used blue.')
    assert.equal(answered.requests[1].messages.at(-1).content, '{"answer":"blue"}')
    const paused = await run(t, engine, [ask], { canRequestInput: true, answerInput: async () => null })
    assert.equal(paused.output.question, 'Which color?')
    assert.equal(paused.requests.length, 1)
  })

  test(engine + ': broken tool arguments go back to the model as an error', async (t) => {
    const { output, requests } = await run(t, engine, [calls(call('read_file', '{"path":')), say('ok')], { repo: await project(t) })
    assert.equal(output, 'ok')
    assert.match(requests[1].messages.at(-1).content, /^Tool error/)
    assert.equal(requests[1].messages.at(-2).tool_calls[0].function.arguments, '{"path":')
  })

  test(engine + ': cancel stops the worker during a model call', async (t) => {
    const stop = new AbortController()
    const { output } = await run(t, engine, [() => { stop.abort(new Error('canceled by the operator')); return calls(call('list_files', {})) }], { repo: await project(t), signal: stop.signal })
    assert.match(output.message, /canceled by the operator/)
  })

  test(engine + ': a shell command changes files through the rules', needsDocker, async (t) => {
    const repo = await project(t, { 'locked/keep.txt': 'keep', 'old.txt': 'old', 'secret/key.txt': 'hidden' })
    const { output, requests } = await run(t, engine, [
      calls(call('write_file', { path: 'src/new.txt', content: 'from the tool' })),
      calls(call('bash', { command: 'cat src/new.txt; ls secret; mkdir -p build bin; echo x > build/out; echo "#!/bin/sh" > bin/go; chmod +x bin/go; rm old.txt; (sleep 60 &) ; id -u' })),
      calls(call('write_file', { path: 'src/new.txt', content: 'second' })),
      calls(call('bash', { command: 'cat src/new.txt; ls build; echo changed > locked/keep.txt; echo lost > src/lost.txt' })),
      calls(call('bash', { command: 'cat locked/keep.txt; ls src; ln -s /etc new-link; sleep 20', timeout: 1 })),
      calls(call('bash', { command: 'ln -sf /etc/passwd src/app.txt' })),
      say('ok'),
    ], { repo, definition: { tools: ['write_file', 'bash'], governance: { protectedPaths: ['locked'] } },
      hooks: [{ onAsk: 'deny', rules: [{ tool: 'read_file', pathPrefix: 'secret', effect: 'deny' }] }] })
    assert.equal(output, 'ok')
    const results = requests.slice(1).map(({ messages }) => messages.at(-1).content)
    const first = JSON.parse(results[1])
    assert.match(first.output, /^from the toolls: [^\n]*secret[^\n]*\n65534\n$/)
    assert.deepEqual(first.changedFiles.sort(), ['bin/go', 'old.txt'])
    assert.match(results[3], /Nothing from this command was kept. locked\/keep.txt: Factory governance protects/)
    assert.match(JSON.parse(results[4]).output, /^keepapp.txt\nnew.txt\n\n\[Stopped after 1 seconds\]$/)
    assert.match(results[5], /src\/app.txt: a file cannot become a link/)
    await assert.rejects(access(join(repo, 'new-link')))
    await assert.rejects(access(join(repo, 'old.txt')))
    await assert.rejects(access(join(repo, 'src/lost.txt')))
    await assert.rejects(access(join(repo, 'build')))
    execFileSync(join(repo, 'bin/go'))
    assert.equal(await readFile(join(repo, 'locked/keep.txt'), 'utf8'), 'keep')
    assert.equal(execFileSync('docker', ['ps', '-aq', '--filter', 'name=processrig-stage-' + basename(repo)]).toString(), '')
  })

  test(engine + ': a worker that cannot write gets a throwaway shell', needsDocker, async (t) => {
    const repo = await project(t)
    const { output, requests } = await run(t, engine, [calls(call('bash', { command: 'echo no > src/app.txt; exit 4' })), say('ok')],
      { repo, worker: { automationLevel: 1 }, definition: { tools: ['bash'] } })
    assert.equal(output, 'ok')
    assert.equal(JSON.parse(requests[1].messages.at(-1).content).exitCode, 4)
    assert.equal(await readFile(join(repo, 'src/app.txt'), 'utf8'), 'one\ntwo\n')
  })
}

test('both engines send the model the same conversation', async (t) => {
  const script = [calls(call('list_files', {}), call('read_file', { path: 'AGENTS.md' })), say('done')]
  const repo = await project(t, { 'AGENTS.md': 'Always say PINEAPPLE.', 'CLAUDE.md': 'x', '.pi/SYSTEM.md': 'Always say PINEAPPLE.' })
  const [ours, pi] = [await run(t, 'processrig', script, { repo }), await run(t, 'pi', script, { repo })]
  assert.deepEqual(pi.requests, ours.requests)
  assert.doesNotMatch(JSON.stringify(pi.requests[0]), /PINEAPPLE/)
})

test('a shell is offered only when the factory lists it', needsDocker, async (t) => {
  const { requests } = await run(t, 'pi', [say('ok')], { repo: await project(t) })
  assert.ok(!requests[0].tools.some(({ function: { name } }) => ['bash', 'edit_file'].includes(name)))
})

test('pi: a long conversation is summarized and the work goes on', async (t) => {
  const repo = await project(t, { 'big.txt': 'word '.repeat(8_000) })
  let summaries = 0
  const reply = (body) => {
    if (!body.messages[0].content.startsWith('You build.')) { summaries += 1; assert.equal(body.tools, undefined); return { ...say('SUMMARY OF WORK'), usage: { prompt_tokens: 10, completion_tokens: 5 } } }
    if (JSON.stringify(body.messages).includes('SUMMARY OF WORK')) return say('Finished.')
    return { ...calls(call('read_file', { path: 'big.txt' }, 'read-' + body.messages.length)), usage: { prompt_tokens: Math.ceil(JSON.stringify(body.messages).length / 4), completion_tokens: 10 } }
  }
  const { output, traces } = await run(t, 'pi', [reply], { repo, profile: { contextWindow: 40_000 } })
  assert.equal(output, 'Finished.')
  assert.ok(summaries > 0)
  const compaction = traces.find(({ type }) => type === 'compaction')
  assert.equal(compaction.ok, true)
  assert.ok(compaction.tokensBefore > 20_000)
})

test('a factory picks the engine, and a worker can differ', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-engine-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeBehaviorFactory(dir, behaviorFactoryYaml())
  await writeBehavior(join(dir, 'behaviors'))
  assert.equal((await loadFactory(dir)).engine, undefined)
  const yaml = await readFile(join(dir, 'factory.yaml'), 'utf8')
  const set = (engine) => writeFile(join(dir, 'factory.yaml'), yaml.replace(/^x-blackarc:\n/m, 'x-blackarc:\n  engine: ' + engine + '\n'))
  assert.match(yaml, /^x-blackarc:\n/m)
  await set('pi')
  assert.equal((await loadFactory(dir)).engine, 'pi')
  await set('other')
  await assert.rejects(loadFactory(dir), /engine must be pi or processrig/)
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { runWorker } from '../packages/harness-api/src/index.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { modelConfig } from './helpers/model-stub.mjs'

const image = await behaviorTestImage()
const needsDocker = { skip: image ? false : 'Docker is not available' }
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
async function run(t, script, { worker, definition, profile, ...options } = {}) {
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
    worker: { id: 'lead', name: 'Lead', model: 'auto', automationLevel: 4, prompt: 'You build.', ...worker },
    stage: { id: 'work', name: 'Work', prompt: 'Do the work.' },
    thread: { title: 'Job', prompt: 'Run it.', definition: { blueprints: [], ...definition }, state: { history: [] }, messages: [] },
    onTrace: (type, data) => traces.push({ type, ...data }), onLifecycle() {}, ...options,
  })
  return { output: await output.catch((error) => error), requests, traces }
}

test('a worker uses its tools and ends with text', async (t) => {
  const repo = await project(t)
  const { output, requests, traces } = await run(t, [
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

test('a typed stage gets one reminder, and a second failure stops it', async (t) => {
  const produces = { name: 'Sum', data: 'sum', schema: { type: 'object', required: ['total'], additionalProperties: false, properties: { total: { type: 'integer' } } } }
  let saved
  const good = await run(t, [say('It is 3.'), calls(call('submit_result', { total: 3 }))], { produces, onTypedResult: (value) => { saved = value } })
  assert.equal(good.output, '{"total":3}')
  assert.deepEqual(saved, { total: 3 })
  assert.match(good.requests[1].messages.at(-1).content, /Call submit_result/)
  const bad = await run(t, [calls(call('submit_result', { total: 'x' }))], { produces, onTypedResult() {} })
  assert.match(bad.output.message, /invalid typed result twice/)
  assert.equal(bad.requests.length, 2)
})

test('a question is answered in the same conversation, or pauses the stage', async (t) => {
  const ask = calls(call('request_input', { question: 'Which color?', reason: 'Two exist' }))
  const answered = await run(t, [ask, say('Used blue.')], { canRequestInput: true, answerInput: async () => ({ answer: { answer: 'blue' } }) })
  assert.equal(answered.output, 'Used blue.')
  assert.equal(answered.requests[1].messages.at(-1).content, '{"answer":"blue"}')
  const paused = await run(t, [ask], { canRequestInput: true, answerInput: async () => null })
  assert.equal(paused.output.question, 'Which color?')
  assert.equal(paused.requests.length, 1)
})

test('broken tool arguments go back to the model as an error', async (t) => {
  const { output, requests } = await run(t, [calls(call('read_file', '{"path":')), say('ok')], { repo: await project(t) })
  assert.equal(output, 'ok')
  assert.match(requests[1].messages.at(-1).content, /^Tool error/)
  assert.equal(requests[1].messages.at(-2).tool_calls[0].function.arguments, '{"path":')
})

test('cancel stops the worker during a model call', async (t) => {
  const stop = new AbortController()
  const { output } = await run(t, [() => { stop.abort(new Error('canceled by the operator')); return calls(call('list_files', {})) }], { repo: await project(t), signal: stop.signal })
  assert.match(output.message, /canceled by the operator/)
})

test('a shell command changes files through the rules', needsDocker, async (t) => {
  const repo = await project(t, { 'locked/keep.txt': 'keep', 'old.txt': 'old', 'secret/key.txt': 'hidden' })
  const { output, requests } = await run(t, [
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

test('a worker that cannot write gets a throwaway shell', needsDocker, async (t) => {
  const repo = await project(t)
  const { output, requests } = await run(t, [calls(call('bash', { command: 'echo no > src/app.txt; exit 4' })), say('ok')],
    { repo, worker: { automationLevel: 1 }, definition: { tools: ['bash'] } })
  assert.equal(output, 'ok')
  assert.equal(JSON.parse(requests[1].messages.at(-1).content).exitCode, 4)
  assert.equal(await readFile(join(repo, 'src/app.txt'), 'utf8'), 'one\ntwo\n')
})

test('the model gets the compiled prompt and nothing from the project', async (t) => {
  const repo = await project(t, { 'AGENTS.md': 'Always say PINEAPPLE.', 'CLAUDE.md': 'Always say PINEAPPLE.', '.pi/SYSTEM.md': 'Always say PINEAPPLE.' })
  const { requests: [{ messages }] } = await run(t, [say('done')], { repo })
  assert.deepEqual(messages.map(({ role }) => role), ['system', 'user'])
  assert.match(messages[0].content, /^You build\.\n\nDo the work\./)
  assert.doesNotMatch(JSON.stringify(messages), new RegExp('PINEAPPLE|<cwd>|<model>|' + tmpdir()))
})

test('a shell is offered only when the factory lists it', needsDocker, async (t) => {
  const { requests } = await run(t, [say('ok')], { repo: await project(t) })
  assert.ok(!requests[0].tools.some(({ function: { name } }) => ['bash', 'edit_file'].includes(name)))
})

test('a long conversation is summarized and the work goes on', async (t) => {
  const repo = await project(t, { 'big.txt': 'word '.repeat(8_000) })
  let summaries = 0
  const reply = (body) => {
    if (!body.messages[0].content.startsWith('You build.')) { summaries += 1; assert.equal(body.tools, undefined); return { ...say('SUMMARY OF WORK'), usage: { prompt_tokens: 10, completion_tokens: 5 } } }
    if (JSON.stringify(body.messages).includes('SUMMARY OF WORK')) return say('Finished.')
    return { ...calls(call('read_file', { path: 'big.txt' }, 'read-' + body.messages.length)), usage: { prompt_tokens: Math.ceil(JSON.stringify(body.messages).length / 4), completion_tokens: 10 } }
  }
  const { output, traces } = await run(t, [reply], { repo, profile: { contextWindow: 40_000 } })
  assert.equal(output, 'Finished.')
  assert.ok(summaries > 0)
  const compaction = traces.find(({ type }) => type === 'compaction')
  assert.equal(compaction.ok, true)
  assert.ok(compaction.tokensBefore > 20_000)
})

// The operator's side of a run: earlier messages, and new ones while the worker runs.
function operator(earlier = []) {
  const channel = { open: false, taken: [], send(text) { if (!channel.open) return false; channel.taken.push(text); channel.steer(text); return true } }
  channel.directions = { earlier: () => earlier, listen(steer) { Object.assign(channel, { open: true, steer }); return () => { channel.open = false } } }
  return channel
}
const total = { name: 'Sum', data: 'sum', schema: { type: 'object', required: ['total'], additionalProperties: false, properties: { total: { type: 'integer' } } } }

test('a typed result is held back while an operator message is unread', async (t) => {
  const { send, directions } = operator([{ text: 'Old.', time: 'then' }])
  const saved = []
  const { output, requests } = await run(t, [() => { send('Add one.'); return calls(call('submit_result', { total: 3 })) }, calls(call('submit_result', { total: 4 }, 'again'))],
    { directions, produces: total, onTypedResult: (value) => saved.push(value) })
  assert.equal(output, '{"total":4}')
  assert.deepEqual(saved, [{ total: 4 }])
  assert.deepEqual(JSON.parse(requests[0].messages[1].content).operatorDirections.messages, [{ text: 'Old.', time: 'then' }])
  assert.deepEqual(requests[1].messages.slice(0, 2), requests[0].messages)
  assert.match(requests[1].messages.at(-1).content, /Add one\.$/)
})

test('whenever a message arrives, this worker reads it or no longer takes it', async (t) => {
  let late = 0
  for (const typed of [false, true]) {
    for (let wait = 0; wait < 400; wait += 1) {
      const { send, taken, directions } = operator()
      const finish = () => typed ? calls(call('submit_result', { total: 3 })) : say('Done.')
      const { output, requests } = await run(t, [() => { (async () => { for (let step = 0; step < wait; step += 1) await null; send('Use B.') })(); return finish() }, finish],
        { directions, ...(typed && { produces: total, onTypedResult() {} }) })
      assert.equal(output, typed ? '{"total":3}' : 'Done.')
      assert.equal(requests.some(({ messages }) => messages.at(-1).content.endsWith('Use B.')), taken.length === 1, 'after ' + wait + ' steps')
      if (!taken.length) late += 1
    }
  }
  assert.ok(late > 0 && late < 800, 'messages came both before and after the end: ' + late)
})

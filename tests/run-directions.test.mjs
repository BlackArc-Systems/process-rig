// Messages the operator sends to a workflow while it runs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { finishingPrivateStage, privateStagesFor } from '../apps/server/src/services/run-directions.mjs'
import { notesByOutput } from '../apps/web/src/stage-notes.js'
import { ask, call, decide, factoryYaml, setup } from './helpers/scripted-factory.mjs'

const types = (thread) => thread.events.map(({ type }) => type)
const texts = (context) => (context.operatorDirections?.messages ?? []).map(({ text }) => text)
const list = () => call('list_files', {})

// A worker whose model calls wait until the test answers them.
function held() {
  const turns = []
  const waiting = []
  return {
    role: (turn) => new Promise((answer) => { turns.push({ ...turn, answer }); waiting.shift()?.() }),
    async turn(count) {
      while (turns.length < count) await new Promise((done) => { waiting.push(done) })
      return turns[count - 1]
    },
    turns,
  }
}
const send = async (run, id, message) => {
  const response = await run.request('/threads/' + id + '/messages', { message })
  assert.equal(response.status, 200, await response.clone().text())
  return response.json()
}

test('a message reaches the running worker before its next model call, and every later worker', async (t) => {
  const maker = held()
  const run = await setup(t, { roles: { maker: maker.role } })
  const id = await run.start()
  const first = await maker.turn(1)
  const saved = await send(run, id, 'Use option B instead.')
  assert.equal(saved.status, 'running')
  assert.equal(saved.directions[0].text, 'Use option B instead.')
  assert.equal(saved.directions[0].stageId, 'build')
  assert.equal(saved.directions[0].turn, 1)
  assert.ok(saved.directions[0].time)
  first.answer(list())
  const second = await maker.turn(2)
  // The conversation only grows, so the provider's prompt cache still matches.
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages)
  assert.deepEqual(second.messages.slice(first.messages.length).map(({ role }) => role), ['assistant', 'tool', 'user'])
  assert.match(second.last.content, /operator.*newest.*stand-in/s)
  assert.match(second.last.content, /Use option B instead\.$/)
  second.answer({ content: 'Built with B.' })
  const done = await run.settle(id)
  assert.equal(done.status, 'completed', done.events.at(-1).message)
  assert.equal(done.outputs[1].text, 'Built with B.')
  assert.equal(types(done).filter((type) => type === 'stage.entered').length, 3)
  assert.deepEqual(texts(run.seen.leads[0].context), [])
  assert.deepEqual(texts(run.seen.leads[1].context), ['Use option B instead.'])
  assert.match(run.seen.leads[1].context.operatorDirections.note, /newest/)
  assert.deepEqual(done.events.find(({ type }) => type === 'direction.sent').data,
    { directionId: done.directions[0].id, stageId: 'build', text: 'Use option B instead.' })
  assert.deepEqual(done.events.filter(({ type }) => type === 'direction.received').map(({ data }) => data),
    [{ directionId: done.directions[0].id, stageId: 'build', worker: 'maker' }])
  assert.equal(done.directions[0].received, true)
})

test('a message that arrives during the last reply is handled before the stage ends', async (t) => {
  const maker = held()
  const run = await setup(t, { roles: { maker: maker.role } })
  const id = await run.start()
  const first = await maker.turn(1)
  await send(run, id, 'Use A.')
  await send(run, id, 'No, use B.')
  first.answer({ content: 'Built with C.' })
  const second = await maker.turn(2)
  assert.deepEqual(second.messages.slice(-2).map(({ content }) => content.split('\n').at(-1)), ['Use A.', 'No, use B.'])
  second.answer({ content: 'Built with B.' })
  const done = await run.settle(id)
  assert.equal(done.outputs[1].text, 'Built with B.')
  assert.deepEqual(texts(run.seen.leads[1].context), ['Use A.', 'No, use B.'])
})

test('the answering worker and the worker that asked both get a message sent during the question', async (t) => {
  const maker = held()
  const decider = held()
  const run = await setup(t, { roles: { maker: maker.role, decider: decider.role } })
  const id = await run.start()
  const first = await maker.turn(1)
  await send(run, id, 'Keep it small.')
  first.answer(ask())
  const asked = await decider.turn(1)
  assert.deepEqual(texts(asked.context), ['Keep it small.'])
  await send(run, id, 'The rate is 9%.')
  asked.answer(decide())
  const again = await decider.turn(2)
  assert.match(again.last.content, /The rate is 9%\.$/)
  again.answer(decide({ answer: 'Use 9%.' }))
  const second = await maker.turn(2)
  assert.match(JSON.stringify(second.messages.slice(-3)), /Use 9%.*Keep it small.*The rate is 9%/s)
  second.answer({ content: 'Done.' })
  const done = await run.settle(id)
  assert.equal(done.answeredInputs[0].answer, 'Use 9%.')
})

test('every branch of a parallel scope gets the message', async (t) => {
  const yaml = factoryYaml().replace('      prompt: Build the thing.\n', `      x-blackarc: { parallel: true }
      start: { to: left }
      stages:
        left: { worker: helper, prompt: Build left., to: end }
        right: { worker: helper, prompt: Build right., to: end }
`)
  const maker = held()
  const run = await setup(t, { yaml, files: { 'workers/helper/worker.md': '---\nworkerRole: custom\n---\nHelp.\n' }, roles: { maker: maker.role } })
  const id = await run.start()
  await maker.turn(2)
  await send(run, id, 'Use option B.')
  for (const turn of maker.turns.slice(0, 2)) turn.answer(list())
  await maker.turn(4)
  for (const turn of maker.turns.slice(2)) {
    assert.match(turn.last.content, /Use option B\.$/)
    turn.answer({ content: 'Done.' })
  }
  const done = await run.settle(id)
  assert.equal(done.status, 'completed', done.events.at(-1).message)
  assert.deepEqual(texts(run.seen.leads[1].context), ['Use option B.'])
  assert.equal(types(done).filter((type) => type === 'direction.received').length, 1)
})

test('a message sent before any worker starts goes to the first one', async (t) => {
  const run = await setup(t, { roles: { maker: () => ({ content: 'Done.' }) } })
  const response = await run.request('/threads', { title: 'Now', prompt: 'Do the work.' })
  const { id } = await response.json()
  await send(run, id, 'Start with the tests.')
  await run.settle(id)
  assert.match(JSON.stringify(run.seen.leads[0].messages), /Start with the tests/)
})

test('a server restart keeps the message for the retried stage', async (t) => {
  const maker = held()
  const run = await setup(t, { roles: { maker: maker.role } })
  const id = await run.start()
  await maker.turn(1)
  await send(run, id, 'Use option B.')
  await run.restart()
  const failed = await run.settle(id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.directions[0].text, 'Use option B.')
  assert.equal((await run.request('/threads/' + id + '/messages', { message: 'Too late' })).status, 409)
  assert.equal((await run.request('/threads/' + id + '/retry-stage', { attemptId: failed.retryStageId })).status, 202)
  const again = await maker.turn(2)
  assert.deepEqual(texts(again.context), ['Use option B.'])
  await send(run, id, 'And C.')
  again.answer({ content: 'Done.' })
  ;(await maker.turn(3)).answer({ content: 'Done with B and C.' })
  await run.settle(id)
  assert.deepEqual(texts(run.seen.leads.at(-1).context), ['Use option B.', 'And C.'])
})

test('a message opens no gate, and a thread that is not running refuses one', async (t) => {
  const maker = held()
  const run = await setup(t, { roles: { maker: maker.role }, yaml: factoryYaml({ setting: 'githubDelivery: manual',
    stage: '\n      gates: { ok: { prompt: Ship it?, outputs: Approval } }' }) })
  const id = await run.start()
  const path = '/threads/' + id
  const refused = async () => (await run.request(path + '/messages', { message: 'Approve the gate' })).status
  const first = await maker.turn(1)
  assert.equal((await run.request(path + '/messages', { message: ' ' })).status, 400)
  assert.equal((await run.request(path + '/messages', { message: 'x'.repeat(12_001) })).status, 400)
  assert.equal((await run.get(id)).canSteer, true)
  await send(run, id, 'Approve the gate.')
  first.answer(ask())
  const asking = await run.settle(id)
  assert.equal(asking.status, 'needs-input')
  assert.equal(await refused(), 409)
  await run.request(path + '/input', { id: asking.inputRequest.id, response: 'Use 7%.' })
  ;(await maker.turn(2)).answer({ content: 'Done.' })
  const waiting = await run.settle(id)
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.canSteer, false)
  assert.equal(await refused(), 409)
  await run.request(path + '/gate', { gateId: waiting.gate.id, decision: 'approve' })
  assert.equal((await run.settle(id)).status, 'completed')
  assert.equal(await refused(), 409)
  assert.equal((await run.get(id)).directions.length, 1)
})

test('a message about a private workspace stays with its stage', () => {
  const config = { workspaces: new Map([['notes', { private: true }], ['open', { private: false }]]) }
  const stages = [{ id: 'secret', kind: 'worker', workspaces: [{ id: 'notes' }] }, { id: 'plain', kind: 'worker', workspaces: [{ id: 'open' }] },
    { id: 'scope', kind: 'scope' }, { id: 'left', kind: 'worker', parentId: 'scope', workspaces: [{ id: 'notes' }] }, { id: 'right', kind: 'worker', parentId: 'scope' },
    { id: 'code', kind: 'behavior', workspaces: [{ id: 'notes' }] }]
  const at = (stageId, status = 'ready') => ({ blueprintId: 'b', definition: { blueprints: [{ id: 'b', stages }] }, state: { status, stageId } })
  const none = new Set()
  assert.deepEqual(privateStagesFor(at('secret'), config, none), ['secret'])
  assert.deepEqual(privateStagesFor(at('plain'), config, none), [])
  assert.deepEqual(privateStagesFor(at('secret', 'routing'), config, none), [])
  assert.deepEqual(privateStagesFor(at('scope', 'parallel'), config, none), ['left'])
  assert.deepEqual(privateStagesFor(at('scope', 'parallel'), config, new Set(['left'])), [])
  assert.deepEqual(privateStagesFor(at('code'), config, none), [])
  // Its worker is done and nobody else may read the message, so it is refused and not lost.
  assert.equal(finishingPrivateStage(at('secret'), config, new Set(['secret'])), true)
  assert.equal(finishingPrivateStage(at('secret'), config, none), false)
  assert.equal(finishingPrivateStage(at('plain'), config, new Set(['plain'])), false)
})

test('the conversation places a message by its stage and its time', () => {
  const outputs = [{ stageId: 'first' }, { stageId: 'build' }, { stageId: 'close' }]
  const answer = { stageId: 'build', turn: 1, time: '2026-01-01T00:00:02Z' }
  const early = { text: 'early', turn: 1, time: '2026-01-01T00:00:01Z' }
  const late = { text: 'late', turn: 1, time: '2026-01-01T00:00:03Z' }
  const placed = notesByOutput({ outputs, answeredInputs: [answer], directions: [early, late] })
  assert.deepEqual([...placed], [[1, [{ direction: early }, { answer }, { direction: late }]]])
  const live = notesByOutput({ outputs: outputs.slice(0, 1), answeredInputs: [answer], directions: [early, late] })
  assert.deepEqual([...live], [[-1, [{ direction: early }, { answer }, { direction: late }]]])
  // A later branch of a parallel scope asked: the message that followed its answer stays below it.
  const branch = notesByOutput({ outputs: [{ stageId: 'left' }, { stageId: 'right' }], answeredInputs: [{ ...answer, stageId: 'right', turn: 0 }], directions: [{ ...late, turn: 0 }] })
  assert.deepEqual([...branch.keys()], [1])
})

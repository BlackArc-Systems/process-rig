import assert from 'node:assert/strict'
import { test } from 'node:test'
import { behaviorInput } from '../apps/server/src/services/behavior-stage.mjs'

const thread = (eventContext) => ({ title: 'Add upload', prompt: 'Build it', eventContext, state: { history: [] }, answeredInputs: [] })
const stage = (required) => ({ name: 'Check the card', behavior: {
  with: { request: { from: 'run.request' }, event: { from: 'run.event' } },
  manifest: { inputs: { type: 'object', required, properties: { request: {}, event: {} } } },
} })

test('an input the behavior does not require is left out when the run has no value for it', () => {
  assert.deepEqual(Object.keys(behaviorInput(stage(['request']), thread(undefined))), ['request'])
  assert.deepEqual(behaviorInput(stage(['request']), thread({ id: '1' })).event, { id: '1' })
})

test('a required input with no value still stops the stage', () => {
  assert.throws(() => behaviorInput(stage(['request', 'event']), thread(undefined)), /input event is unavailable/)
})

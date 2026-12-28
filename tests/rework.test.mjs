import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyGateDecision, settleState } from '../packages/engine/src/index.mjs'
import { reworkOf } from '../apps/web/src/rework.js'

const stage = (id, to, extra) => ({ id, name: id.toUpperCase(), worker: 'writer', prompt: id, gates: [], to, ...extra })
const stages = [stage('draft', 'ask'), stage('ask', 'end', { gates: [{ id: 'ok', prompt: 'Approve?' }], rejectTo: 'draft' })]
const output = (stageId, ...decisions) => ({ stageId, worker: 'writer', output: stageId, decisions })

test('a person can return work as often as needed: each decision restarts the step limit', async () => {
  const definition = { blueprints: [{ id: 'main', start: 'draft', stages }] }
  const waiting = { status: 'waiting', stageId: 'ask', gate: stages[1].gates[0], gateIndex: 0, history: [output('ask')], scopes: [], steps: 150 }
  const returned = applyGateDecision(definition, 'main', waiting, { approved: false, response: 'Again.' })
  const next = await settleState(definition, 'main', returned, async () => 0)
  assert.equal(next.stageId, 'draft')
  assert.equal(next.status, 'ready')
})

test('the page knows which approval opens again, until that stage has run again', () => {
  const no = { gateId: 'ok', approved: false, response: 'Again.' }
  assert.equal(reworkOf([output('draft'), output('ask', no)], stages)?.id, 'ask')
  assert.equal(reworkOf([output('draft'), output('ask', no), output('draft')], stages)?.id, 'ask')
  assert.equal(reworkOf([output('ask', no), output('draft'), output('ask')], stages), undefined)
  assert.equal(reworkOf([output('ask', { ...no, approved: true })], stages), undefined)
  assert.equal(reworkOf([output('ask', no)], [stages[0], { ...stages[1], rejectTo: undefined }]), undefined)
})

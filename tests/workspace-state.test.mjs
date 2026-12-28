import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyOps, checkState, deriveOps, getAt, openState, replayOps, serializeState } from '../packages/workspaces/src/state.mjs'

const commented = `# Written by the health plan factory. Do not edit counters by hand.
last_run:
  date: 2026-12-14
  thread: thr_1f0c
  status: applied     # the last outcome
  plan_window: 2026-12-15..2026-12-28
counters:
  runs: 11        # every completed run
  applied: 9
  conflicts: 0
defaults: &base
  week: 1
copy: *base
zeta: last
alpha: first
history:
  - one
`

test('each operation on JSON keeps key order, indent and the final newline', () => {
  const state = openState('{\n    "b": 1,\n    "a": { "n": 2, "list": [1] }\n}\n', 'json')
  const changed = applyOps(state, [
    { op: 'set', path: '/b', value: 5 },
    { op: 'merge', path: '/a', value: { m: 'x' } },
    { op: 'append', path: '/a/list', value: 2 },
    { op: 'increment', path: '/a/n', by: 3 },
    { op: 'remove', path: '/b' },
  ])
  assert.deepEqual(changed, ['/b', '/a/m', '/a/list', '/a/n'])
  assert.equal(serializeState(state), '{\n    "a": {\n        "n": 5,\n        "list": [\n            1,\n            2\n        ],\n        "m": "x"\n    }\n}\n')
  assert.deepEqual(getAt(state, '/a/list'), [1, 2])
  assert.deepEqual(getAt(state, ''), state.value)
  assert.equal(serializeState(openState('{"a":1}', 'json')), '{"a":1}', 'no final newline stays no final newline')
})

test('operations refuse bad paths and kinds and change nothing', () => {
  const state = openState('{"a":{"n":1},"list":[]}\n', 'json')
  const before = serializeState(state)
  assert.throws(() => applyOps(state, [{ op: 'set', path: '/a/n', value: 2 }, { op: 'set', path: '/missing/x', value: 1 }]), /parent/)
  assert.throws(() => applyOps(state, [{ op: 'increment', path: '/list' }]), /number/)
  assert.throws(() => applyOps(state, [{ op: 'append', path: '/a' }]), /list/)
  assert.throws(() => applyOps(state, [{ op: 'merge', path: '/a', value: 3 }]), /object/)
  assert.throws(() => applyOps(state, [{ op: 'remove', path: '/nothing' }]), /no value/)
  assert.throws(() => applyOps(state, [{ op: 'set', path: 'a', value: 1 }]), /pointer/)
  assert.throws(() => applyOps(state, [{ op: 'drop', path: '/a' }]), /operation/)
  assert.equal(serializeState(state), before, 'all or nothing')
})

test('YAML edits keep comments, anchors and key order outside the changed nodes', () => {
  const state = openState(commented, 'yaml')
  applyOps(state, [
    { op: 'increment', path: '/counters/runs' },
    { op: 'set', path: '/last_run/status', value: 'conflict' },
    { op: 'append', path: '/history', value: 'two' },
  ])
  const text = serializeState(state)
  const expected = commented.replace('runs: 11        # every completed run', 'runs: 12        # every completed run')
    .replace('status: applied     # the last outcome', 'status: conflict     # the last outcome')
    .replace('  - one\n', '  - one\n  - two\n')
  assert.equal(text, expected)
  assert.equal(getAt(openState(text, 'yaml'), '/copy/week'), 1)
  assert.equal(serializeState(openState(commented, 'yaml')), commented, 'an untouched file round-trips byte for byte')
})

test('the schema check reports the path and the rule, never the value', () => {
  const schema = { type: 'object', properties: { secret: { type: 'integer' } } }
  const state = openState('{"secret":"canary-7781"}', 'json')
  const message = checkState(state, schema)
  assert.match(message, /\/secret/)
  assert.doesNotMatch(message, /canary-7781/)
  assert.equal(checkState(openState('{"secret":3}', 'json'), schema), null)
})

test('deriveOps turns a whole new file into per-leaf set and remove, and tail append', () => {
  const before = { week: 2, nested: { keep: 1, drop: 2, change: 'a' }, list: [1, 2], swap: [1, 2] }
  const after = { week: 3, nested: { keep: 1, change: 'b', add: true }, list: [1, 2, 3, 4], swap: [2, 1] }
  const ops = deriveOps(before, after)
  assert.deepEqual(ops, [
    { op: 'set', path: '/week', value: 3 },
    { op: 'remove', path: '/nested/drop' },
    { op: 'set', path: '/nested/change', value: 'b' },
    { op: 'set', path: '/nested/add', value: true },
    { op: 'append', path: '/list', value: 3 },
    { op: 'append', path: '/list', value: 4 },
    { op: 'set', path: '/swap', value: [2, 1] },
  ])
  assert.deepEqual(replayOps(before, ops), after)
  assert.deepEqual(deriveOps({ a: 1 }, { a: 1 }), [])
})

// The canary test: a unique string in a private state file must not spread beyond the five allowed places.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { sampleManifest } from './helpers/behaviors.mjs'
import { behaviorTestImage } from './helpers/docker.mjs'
import { scriptedModel, startWorkspaceApp, tempFolder, writeFiles } from './helpers/workspace-app.mjs'
import { behaviorConfirm, writeWorkspaceFactory } from './helpers/workspace-factory.mjs'

const image = await behaviorTestImage()
const docker = { skip: image ? false : 'Docker or a python3 runner image is not available' }
const canary = 'canary-' + Math.random().toString(36).slice(2, 12)

// mark: reads the note from the state, sets /note to a new value that still holds the canary, and can print it and fail.
const markScript = `import json, os, sys
mounts = os.environ["BEHAVIOR_MOUNTS"]
source = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")))
state = json.load(open(os.path.join(mounts, "state", "state.json")))
if source.get("fail"):
    sys.stderr.write("the note was " + state["note"] + "\\n")
    sys.exit(4)
json.dump([{"mount": "state", "file": "state.json", "ops": [{"op": "set", "path": "/note", "value": state["note"] + " seen"}, {"op": "increment", "path": "/counters/runs"}]}],
  open(os.path.join(os.environ["BEHAVIOR_OUT"], "state.json"), "w"))
json.dump({"status": "ok", "runs": state["counters"]["runs"] + 1}, open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"))
`
const markManifest = sampleManifest({ id: 'tally', description: 'Mark the note.', mounts: { state: { edit: ['state.json'] } },
  inputs: { type: 'object', required: ['by'], additionalProperties: false, properties: { by: { type: 'integer' }, fail: { type: 'boolean' } } },
  outputs: { type: 'object', required: ['status', 'runs'], properties: { status: { enum: ['ok'] }, runs: { type: 'integer' } } } })
const fixtures = { one: [{ by: 1 }, { status: 'ok', runs: 1 }], two: [{ by: 2 }, { status: 'ok', runs: 1 }] }
const schema = `{ type: object, required: [counters], properties: { note: { type: string }, counters: { type: object, additionalProperties: { type: integer } } } }`
const declare = `    - id: notes
      purpose: Notes.
      write: read
      readers: all
    - id: tally
      purpose: The counters.
      write: gate
      readers: code
      editors: code
      state:
        - file: state.json
          schema: ${schema}`

async function rig(t, { fail = false, providers } = {}) {
  const root = await tempFolder(t)
  const tally = join(root, 'tally')
  await writeFiles(join(root, 'notes'), { 'a.md': 'x\n' })
  await writeFiles(tally, { 'state.json': JSON.stringify({ note: canary, counters: { runs: 1 } }, null, 2) + '\n' })
  const factoryDir = await writeWorkspaceFactory(t, { declare, confirm: behaviorConfirm, countExtra: '' }, { manifest: markManifest, script: markScript, fixtures })
  if (fail) {
    const path = join(factoryDir, 'factory.yaml')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path, (await readFile(path, 'utf8')).replace('with: { by: 1 }', 'with: { by: 1, fail: true }'))
  }
  const app = await startWorkspaceApp(t, { factoryDir, dataDir: join(root, 'data'), image, model: await scriptedModel(t), workspaces: {
    notes: { path: join(root, 'notes'), include: ['*.md'], write: 'read', ...(providers && { providers }) },
    tally: { path: tally, include: ['state.json'], write: 'gate', history: 'backup', backupDir: join(root, 'b') } } })
  return { ...app, root, tally }
}

function rows(root, sql) {
  const db = new DatabaseSync(join(root, 'data', 'runtime.sqlite'), { readOnly: true })
  try { return db.prepare(sql).all() } finally { db.close() }
}

test('after a full gated run the canary is in no event, no audit row, and the thread only through the gate view', docker, async (t) => {
  const run = await rig(t)
  const id = await run.start()
  const waiting = await run.waitFor(id, 'waiting')
  const view = await run.get('/threads/' + id + '/workspaces/tally/changeset')
  assert.deepEqual(view.files[0].keys.find(({ path }) => path === '/note'), { path: '/note', before: canary, after: canary + ' seen' },
    'the gate view reads the values from the run folder')
  await run.approve(id, waiting)
  await run.waitFor(id, 'completed')
  assert.equal(JSON.parse(await readFile(join(run.tally, 'state.json'), 'utf8')).note, canary + ' seen')
  const events = rows(run.root, 'SELECT document FROM events').filter(({ document }) => document.includes(canary))
  const audits = rows(run.root, 'SELECT document FROM factory_audit').filter(({ document }) => document.includes(canary))
  const threads = rows(run.root, 'SELECT document FROM threads').filter(({ document }) => document.includes(canary))
  const data = rows(run.root, 'SELECT value FROM stage_data').filter(({ value }) => value.includes(canary))
  console.log('canary rows: events', events.length, 'factory_audit', audits.length, 'threads', threads.length, 'stage_data', data.length)
  assert.equal(events.length, 0)
  assert.equal(audits.length, 0)
  assert.equal(threads.length, 0)
  assert.equal(data.length, 0)
  assert.ok(!JSON.stringify(await run.get('/threads/' + id)).includes(canary))
})

test('a behavior that prints the canary to stderr and fails: the event has no canary', docker, async (t) => {
  const run = await rig(t, { fail: true })
  const id = await run.start()
  const failed = await run.waitFor(id, 'failed')
  assert.match(failed.events.at(-1).message, /exited with code 4/)
  assert.equal(rows(run.root, 'SELECT document FROM events').filter(({ document }) => document.includes(canary)).length, 0)
})

test('a worker stage on a model profile outside the workspace providers is refused at create', async (t) => {
  const run = await rig(t, { providers: ['local'] })
  const response = await run.post('/threads', { title: 'Run', prompt: 'Go.' })
  assert.equal(response.status, 422)
  assert.match((await response.json()).error, /notes.*local/)
})

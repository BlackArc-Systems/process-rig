// A sample workspace factory for tests: notes (read), tally (gate) with a state file, a behavior that counts.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sampleManifest, writeBehavior, writeBehaviorFactory } from './behaviors.mjs'

export const stateSchema = `{ type: object, required: [counters], properties: { counters: { type: object, additionalProperties: { type: integer } } } }`

// A sample factory: intake reads notes, count edits the state in code, confirm writes it back behind a gate.
export function workspaceFactory({ declare, intakeWorkspaces = '[notes]', countExtra = '', confirm, governance = 'allowAutomaticDelivery: false',
  stagesExtra = '', countTo = 'to: confirm' } = {}) {
  return `schemaVersion: '0.2.0'
name: Workspace sample
repositories: []
workerDefaults: { model: auto }
x-blackarc:
  governance: { ${governance} }
  workspaces:
${declare ?? `    - id: notes
      purpose: Notes a worker may read.
      write: read
      readers: all
    - id: tally
      purpose: The counters this factory keeps.
      write: gate
      readers: code
      editors: code
      state:
        - file: state.json
          schema: ${stateSchema}`}
blueprint:
  worker: lead
  start: { to: intake }
  stages:
    intake:
      worker: lead
      prompt: Read the request and the notes.
      x-blackarc:
        workspaces: ${intakeWorkspaces}
      to: count
    count:
      worker: helper
      prompt: Count in code. This text documents the step.
      x-blackarc:
        behavior:
          use: tally@1
          mounts: { state: tally }
          with: { by: 1 }${countExtra}
      ${countTo}
${confirm ?? `    confirm:
      worker: lead
      prompt: Show the changes.
      gates:
        apply: { prompt: Write the counters?, outputs: Approval }
      x-blackarc:
        writeBack: [tally]
        rejectTo: intake
      to: end`}
${stagesExtra}`
}

export const tallyScript = `import json, os
mounts = os.environ["BEHAVIOR_MOUNTS"]
source = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")))
state = json.load(open(os.path.join(mounts, "state", "state.json")))
runs = state["counters"].get("runs", 0)
json.dump([{"mount": "state", "file": "state.json", "ops": [{"op": "increment", "path": "/counters/runs", "by": source["by"]}]}],
  open(os.path.join(os.environ["BEHAVIOR_OUT"], "state.json"), "w"))
json.dump({"status": "ok", "runs": runs + source["by"], "summary": "Counted %d runs." % (runs + source["by"])},
  open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"), sort_keys=True)
`

export const tallyManifest = sampleManifest({
  id: 'tally', description: 'Add to the run counter.', mounts: { state: { edit: ['state.json'] } },
  inputs: { type: 'object', required: ['by'], additionalProperties: false, properties: { by: { type: 'integer' } } },
  outputs: { type: 'object', required: ['status', 'runs'], properties: { status: { enum: ['ok'] }, runs: { type: 'integer' }, summary: { type: 'string' } } },
})

export const tallyFixtures = {
  first: [{ by: 1 }, { runs: 1, status: 'ok', summary: 'Counted 1 runs.' }],
  later: [{ by: 2 }, { runs: 2, status: 'ok', summary: 'Counted 2 runs.' }],
}

export async function writeWorkspaceFactory(t, options, { manifest = tallyManifest, script = tallyScript, fixtures = tallyFixtures, extra = [] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-ws-loader-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeBehaviorFactory(dir, workspaceFactory(options))
  await writeBehavior(join(dir, 'behaviors'), { manifest, script, fixtures })
  for (const behavior of [showBehavior, ...extra]) await writeBehavior(join(dir, 'behaviors'), behavior)
  return dir
}

// A behavior with no mounts that a write-back stage can run before its gate.
export const showBehavior = {
  manifest: sampleManifest({ id: 'show', description: 'Say the changes are ready.', inputs: { type: 'object', additionalProperties: false, properties: {} },
    outputs: { type: 'object', required: ['status'], properties: { status: { enum: ['ok'] }, summary: { type: 'string' } } } }),
  script: `import json, os
json.dump({"status": "ok", "summary": "The changes are ready to review."}, open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w"))
`,
  fixtures: { one: [{}, { status: 'ok', summary: 'The changes are ready to review.' }], two: [{}, { status: 'ok', summary: 'The changes are ready to review.' }] },
}

// confirm as a behavior stage with the apply gate, routing on run.writeback to done or clash.
export const behaviorConfirm = `    confirm:
      worker: helper
      prompt: Show the changes. This text documents the step.
      gates:
        apply: { prompt: Write the counters?, outputs: Approval }
      x-blackarc:
        behavior: { use: show@1 }
        writeBack: [tally]
        rejectTo: intake
      to:
        - stage: done
          when: The state was written.
          x-blackarc: { if: { data: run.writeback, path: /tally/status, in: [applied, nothing] } }
        - stage: clash
          when: The live state changed in the same place.
          x-blackarc: { if: { data: run.writeback, path: /tally/status, equals: conflict } }
    done:
      worker: helper
      prompt: Say it is done.
      to: end
    clash:
      worker: helper
      prompt: Tell the person which key changed.
      to: end`


// Shared fixtures for behavior tests: a small sample behavior and factory writers.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stringify } from 'yaml'

export const doubleScript = `import json, os
source = json.load(open(os.path.join(os.environ["BEHAVIOR_IN"], "input.json")))
value = source["value"] * 2
result = {"status": "ok" if value < 100 else "too_big", "value": value, "summary": "Doubled %d to %d." % (source["value"], value)}
with open(os.path.join(os.environ["BEHAVIOR_OUT"], "output.json"), "w") as handle:
    json.dump(result, handle, sort_keys=True)
`

export function sampleManifest(overrides = {}) {
  return {
    id: 'double', version: '1.0.0', description: 'Double a whole number.',
    guidance: { when: 'Use when a test needs a deterministic behavior.' },
    runner: 'behaviors-python', entry: ['python3', 'run.py'], timeoutSeconds: 30, workspace: 'none',
    inputs: { type: 'object', required: ['value'], additionalProperties: false,
      properties: { value: { type: 'integer' } } },
    outputs: { type: 'object', required: ['status', 'value'], additionalProperties: false,
      properties: { status: { enum: ['ok', 'too_big'] }, value: { type: 'integer' }, summary: { type: 'string' } } },
    connections: [], secrets: [], effects: 'none',
    ...overrides,
  }
}

export async function writeBehavior(root, { manifest = sampleManifest(), script = doubleScript, fixtures } = {}) {
  const directory = join(root, manifest.id)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'behavior.yaml'), stringify(manifest))
  await writeFile(join(directory, 'run.py'), script)
  const cases = fixtures ?? {
    small: [{ value: 2 }, { status: 'ok', summary: 'Doubled 2 to 4.', value: 4 }],
    large: [{ value: 60 }, { status: 'too_big', summary: 'Doubled 60 to 120.', value: 120 }],
  }
  for (const [name, [input, expected, extra = {}]] of Object.entries(cases)) {
    await mkdir(join(directory, 'fixtures', name), { recursive: true })
    await writeFile(join(directory, 'fixtures', name, 'input.json'), JSON.stringify(input) + '\n')
    await writeFile(join(directory, 'fixtures', name, 'expected.json'), JSON.stringify(expected) + '\n')
    for (const [file, value] of Object.entries(extra)) {
      await writeFile(join(directory, 'fixtures', name, file), JSON.stringify(value) + '\n')
    }
  }
  return directory
}

// A worker, then a behavior, then a worker. The behavior doubles a literal.
export function behaviorFactoryYaml({ use = 'double@1', withValue = '{ value: 21 }', extraStage = '', behaviorExtras = '',
  sources = '', priceEdges = 'to: report' } = {}) {
  return `schemaVersion: '0.2.0'
name: Behavior sample
repositories: []
workerDefaults: { model: auto }
x-blackarc:
  standaloneWorkers: [lead]${sources}
blueprint:
  worker: lead
  start: { to: intake }
  stages:
    intake:
      worker: lead
      prompt: Read the request.
      to: compute
    compute:
      displayName: Compute in code
      worker: helper
      prompt: Double the value. This text documents the step.
      x-blackarc:
        behavior:
          use: ${use}
          with: ${withValue}${behaviorExtras}
      ${priceEdges}
    report:
      worker: helper
      prompt: Report the result.
      to: end
${extraStage}`
}

export async function writeBehaviorFactory(root, yaml) {
  await mkdir(join(root, 'workers', 'lead'), { recursive: true })
  await mkdir(join(root, 'workers', 'helper'), { recursive: true })
  await writeFile(join(root, 'workers', 'lead', 'worker.md'), '---\nworkerRole: foreman\n---\nLead the work.\n')
  await writeFile(join(root, 'workers', 'helper', 'worker.md'), '---\nworkerRole: custom\n---\nHelp with the work.\n')
  await writeFile(join(root, 'factory.yaml'), yaml)
  return root
}

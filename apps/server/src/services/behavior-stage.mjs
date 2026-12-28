// Run one behavior stage of a thread: build the input from data, pre-flight on the host,
// reuse a cached result for the same code and input, run in the locked container, save the record.
import { builtinData, folderDigest, isDataRef, isStateRef } from '../../../../packages/behaviors/src/manifest.mjs'
import { answerRecords } from './input-answers.mjs'
import { workspaceRunData } from './workspace-runtime.mjs'
import { pointerGet } from '../../../../packages/run-data/src/index.mjs'
import { checkHookPolicies } from '../../../../packages/factory-policy/src/hooks.mjs'
import { checkBehaviorInput, inputsDigest, runBehavior } from '../../../../packages/sandbox/src/behavior.mjs'
import { useWorkspaceTool, workspaceGit } from '../../../../packages/sandbox/src/index.mjs'

export function builtinRunData(thread) {
  return {
    'run.request': { title: thread.title, prompt: thread.prompt, attachments: thread.attachments ?? [],
      followUps: (thread.messages ?? []).map(({ text }) => text) },
    'run.event': thread.eventContext ?? null,
    'run.gates': thread.state.history.flatMap(({ stageId, decisions }) => decisions.map((decision) => ({ stageId, ...decision }))),
    'run.answers': answerRecords(thread),
    'run.git': thread.runGit ?? null,
    ...workspaceRunData(thread),
  }
}

export function readDataValue(data, thread, reference) {
  if (builtinData.has(reference.from)) {
    const value = pointerGet(builtinRunData(thread)[reference.from], reference.path ?? '')
    if (value === undefined || value === null) throw new Error(reference.from + ' has no value at ' + (reference.path || '/'))
    return value
  }
  return data.resolve(thread.id, reference)
}

export function behaviorInput(stage, thread, data, stateValues = {}) {
  const input = {}
  for (const [key, value] of Object.entries(stage.behavior.with)) {
    // A run started by hand has no event. Leave out an input the behavior does not require.
    if (isDataRef(value) && !value.path && builtinData.has(value.from) && (builtinRunData(thread)[value.from] ?? null) === null &&
        !stage.behavior.manifest.inputs.required?.includes(key)) continue
    try { input[key] = isStateRef(value) ? stateValues[key] : isDataRef(value) ? readDataValue(data, thread, value) : value }
    catch (error) { throw new Error(stage.name + ': input ' + key + ' is unavailable. ' + error.message) }
  }
  return input
}

export function behaviorImage(config, runner) {
  const image = config.behaviorRunners?.get(runner)
  return image && config.runnerImages?.has(image) ? image : null
}

export async function executeBehaviorStage({ stage, thread, repo, signal, config, data, hooks, trace, connect, workspaces, isPrivate = false }) {
  const { manifest, data: name } = stage.behavior
  if (folderDigest(manifest.code) !== manifest.digest) throw new Error(stage.name + ': the behavior code does not match its recorded digest')
  checkHookPolicies(hooks, 'behavior:' + manifest.id, undefined)
  // run.git is read from the workspace when this stage asks for it, so it is current at this point in the run.
  if (repo && Object.values(stage.behavior.with).some((value) => isDataRef(value) && value.from === 'run.git')) {
    thread = { ...thread, runGit: await workspaceGit(repo, signal) }
  }
  const usesWorkspaces = Boolean(workspaces) && thread.mode !== 'demo' && (Object.keys(stage.behavior.mounts ?? {}).length > 0 ||
    Object.values(stage.behavior.with).some(isStateRef))
  // A demo run takes no copy, so a state value comes from the behavior's first fixture.
  const stateValues = usesWorkspaces ? await workspaces.stateValues(thread, stage)
    : Object.fromEntries(Object.entries(stage.behavior.with).filter(([, value]) => isStateRef(value)).map(([key]) => [key, manifest.fixtures[0].input[key]]))
  const input = behaviorInput(stage, thread, data, stateValues)
  checkBehaviorInput(manifest, input)
  const mounts = usesWorkspaces ? workspaces.mounts(thread, stage) : undefined
  const mountDigests = usesWorkspaces && mounts && Object.keys(mounts).length ? await workspaces.mountDigests(thread, stage) : undefined
  const edits = Object.values(manifest.mounts ?? {}).some(({ edit }) => edit?.length)
  const missingSecret = manifest.secrets.find((secret) => !config.hostSecret?.(secret))
  if (missingSecret) throw new Error(stage.name + ': add the secret ' + missingSecret + ' in Settings, or set it on the host, before this behavior runs')
  const image = behaviorImage(config, manifest.runner)
  const demo = !image && thread.mode === 'demo'
  if (!image && !demo) throw new Error(stage.name + ': approve a runner image for ' + manifest.runner + ' (BSF_BEHAVIOR_RUNNERS and BSF_RUNNER_IMAGES)')
  // A behavior with connections asks the outside world first, so the cache key covers the answers too:
  // a retry after the ERP changed runs again instead of reusing stale results.
  let responses, calls = 0
  if (manifest.connections.length && !demo) {
    const writes = manifest.effects !== 'write' ? null : writeJournal({ stage, thread, data, input, trace })
    const planned = await runBehavior({ behavior: manifest, input, phase: 'plan', image, workspace: repo, mounts, mountDigests, signal })
    ;({ responses, calls } = await connect(manifest, planned.plan, signal, writes ?? {}))
    writes?.finish(calls)
  }
  const key = inputsDigest(input, responses, mountDigests)
  // A short copy of the input for the trace view. The full input is reproducible from its digest's sources.
  // A stage on a private workspace keeps the input digest only.
  const shown = JSON.stringify(input)
  const base = { stageId: stage.id, worker: stage.worker, behavior: manifest.id, version: manifest.version, digest: manifest.digest, dataName: name,
    ...(isPrivate ? { inputDigest: key } : { input: shown.length > 4000 ? shown.slice(0, 4000) + '…' : shown }),
    ...(mountDigests && { mounts: mountDigests }) }
  // A stage that edits a mount always runs: its edits live in the run copy, not in a saved record.
  const cached = edits && mounts ? null : data.cached(thread.id, name, manifest.digest, key)
  if (cached && cached.demo === demo) {
    await copyFiles(repo, cached.files)
    trace('behavior.finished', manifest.id + '@' + manifest.version + ' reused its saved result',
      { ...base, exitCode: 0, durationMs: 0, cached: true, demo, dataVersion: cached.version })
    return summary(manifest, cached)
  }
  let output, files = [], exitCode = 0, durationMs = 0, mountFiles = [], stateOps = []
  if (demo) {
    output = manifest.fixtures[0].expected
  } else {
    const result = await runBehavior({ behavior: manifest, input, responses, image, workspace: repo, mounts, mountDigests, signal })
    ;({ output, files, exitCode, durationMs, mountFiles, stateOps } = result)
  }
  // The returned mount files and state operations go into the work copy, checked against each schema.
  const changed = usesWorkspaces && (mountFiles.length || stateOps.length)
    ? await workspaces.applyBehaviorChanges(thread, stage, { files: mountFiles, ops: stateOps }) : []
  const record = data.save(thread.id, name, output, {
    producer: 'behavior', behavior: manifest.id, behaviorVersion: manifest.version, digest: manifest.digest,
    sourceCommit: manifest.sourceCommit, inputsDigest: key, attempt: (data.find(thread.id, name)?.version ?? 0) + 1,
    demo, files, schema: manifest.outputs, ...(isPrivate && { private: true }),
  })
  await copyFiles(repo, files)
  trace('behavior.finished', manifest.id + '@' + manifest.version + (demo ? ' returned its demo fixture' : ' finished'),
    { ...base, exitCode, durationMs, cached: false, demo, dataVersion: record.version, files: files.map(({ path }) => path),
      ...(changed.length && { workspaceChanges: changed }), ...(manifest.connections.length && { calls }) })
  return summary(manifest, record)
}

// Writes run once per thread, behavior digest and input. Each answer is saved as it arrives
// (data <stage>.<save>.writes), so a stage retry sends only the calls that never went out.
function writeJournal({ stage, thread, data, input, trace }) {
  const { manifest, data: name } = stage.behavior
  const last = thread.state.history.at(-1)
  if (!last?.decisions?.length || !last.decisions.every(({ approved }) => approved)) {
    throw new Error(stage.name + ': a write behavior runs only right after an approved gate')
  }
  const journal = name + '.writes'
  const key = inputsDigest(input)
  const sent = data.cached(thread.id, journal, manifest.digest, key)?.value.responses ?? {}
  const meta = { producer: 'behavior', behavior: manifest.id, behaviorVersion: manifest.version, digest: manifest.digest, inputsDigest: key }
  const base = { stageId: stage.id, behavior: manifest.id, dataName: journal }
  return {
    sent,
    onResponse: (_key, _response, responses) => data.save(thread.id, journal, { responses: { ...sent, ...responses } }, meta),
    finish(calls) {
      const replayed = Object.keys(sent).length
      trace('behavior.writes', manifest.id + ' sent ' + calls + ' write' + (calls === 1 ? '' : 's') +
        (replayed ? ' and reused ' + replayed + ' already sent' : ''), { ...base, calls, replayed: replayed > 0 })
    },
  }
}

async function copyFiles(repo, files = []) {
  if (!repo) return
  for (const { path, text } of files) await useWorkspaceTool(repo, 'write_file', { path, content: text }, true)
}

function summary(manifest, record) {
  const text = typeof record.value?.summary === 'string' && record.value.summary.trim()
  return (text || manifest.id + '@' + manifest.version + ' saved ' + record.name + ' version ' + record.version).slice(0, 4000)
}

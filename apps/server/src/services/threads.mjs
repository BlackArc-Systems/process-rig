import { joinEvents, lifecycleEvents } from '../../../../packages/automation/src/lifecycle.mjs'
import { matchLifecycleJobs } from './lifecycle-hooks.mjs'
import { runParallel } from './parallel.mjs'
import { pinModel, resolveModel } from '../../../../packages/model-providers/src/config.mjs'
import { networkAllows, runtimeDenial } from '../../../../packages/factory-policy/src/index.mjs'
import { repositoryPlan } from '../../../../packages/factory-policy/src/repositories.mjs'
import { loadHookPolicies } from '../../../../packages/factory-policy/src/hooks.mjs'
import { deliverPullRequest, startFromGitHub } from '../../../../packages/github-delivery/src/index.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { applyGateDecision, applyParallelResult, applyWorkerResult, initialState, settleState } from '../../../../packages/engine/src/index.mjs'
import { hasOptedOut } from '../../../../packages/composio/src/index.mjs'
import { changeDirectory, demoSpec, readSpec } from '../../../../packages/engine/src/openspec.mjs'
import { judgeWorkflow, runWorker, WorkerInputRequired } from '../../../../packages/harness-api/src/index.mjs'
import { StageTimeLimitError } from '../../../../packages/harness-api/src/time-limit.mjs'
import { attachmentPath, exportPatch, inspectWorkspacePatch, listDeliverables, prepareAttachedWorkspace, prepareWorkspace, readTrackedFile, readWorkspaceFile, useWorkspaceTool, workspacePath } from '../../../../packages/sandbox/src/index.mjs'
import { appendArtifactRevision, collectReviewFiles, createArtifactReview, readArtifactReview, summarizeArtifactReview } from './artifact-review.mjs'
import { checkpointWorkspace, exists, restoreWorkspace } from './stage-workspace.mjs'
import { createRunData } from '../../../../packages/run-data/src/index.mjs'
import { executeBehaviorStage, readDataValue } from './behavior-stage.mjs'
import { callConnections } from '../../../../packages/behaviors/src/connections.mjs'
import { answererFor, answerResult, escalationCause, keepAnswer, readAnswer, stageInputLimit } from './input-answers.mjs'
import { approvalDirection, canSteer, carriedDirections, directionsFor, finishingPrivateStage, privateStagesFor } from './run-directions.mjs'
import { describeRun } from './run-record.mjs'
import { checkWorkspaceBindings, createWorkspaceRuntime, stageIsPrivate, stageProviders } from './workspace-runtime.mjs'
import { attachmentCountLimit, attachmentFormats, attachmentTextLimit, validAttachmentName } from '../../../attachment-formats.mjs'

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function inputText(value, name, max, optional = false) {
  if (optional && (value === undefined || value === '')) return ''
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new HttpError(400, `${name} must contain 1 to ${max} characters`)
  }
  return value.trim()
}

function inputAttachments(attachments = []) {
  const names = new Set()
  let size = 0
  if (!Array.isArray(attachments) || attachments.length > attachmentCountLimit) throw new HttpError(400, 'Attach up to six files')
  for (const file of attachments) {
    if (!file || !validAttachmentName(file.name) || typeof file.text !== 'string' || names.has(file.name)) {
      throw new HttpError(400, 'Use uniquely named files. Supported formats are ' + attachmentFormats + '.')
    }
    names.add(file.name)
    size += Buffer.byteLength(file.text)
  }
  if (size > attachmentTextLimit) throw new HttpError(413, 'Attachment text exceeds the 48 KiB total limit')
  return attachments.map(({ name, text }) => ({ name, text }))
}

function gateKey(state) {
  return state.gate && [state.stageId, state.history.length, state.gateIndex ?? 0].join(':')
}

function activeReview(thread) {
  return thread.artifactReviews?.findLast((review) => review.gateKey === gateKey(thread.state))
}

function specApproved(thread, blueprint) {
  const stageId = blueprint.specStage ?? blueprint.start
  const gate = blueprint.stages.find(({ id }) => id === stageId)?.gates.find(({ when }) => !when)
  return thread.state.history.some((entry) => entry.stageId === stageId &&
    entry.decisions.some(({ approved, gateId }) => approved && gateId === gate?.id))
}

function reviewAccess(thread, review) {
  const current = thread.status === 'waiting' && activeReview(thread)?.id === review.id
  return { canEdit: current && Boolean(review.versions.at(-1).files.length), canRequestChanges: current }
}

const canRunAgain = (thread, conversational) => !conversational && !thread.benchmark && !thread.hookParent && !thread.hookHold &&
  ['completed', 'failed', 'canceled', 'rejected'].includes(thread.status)

function publicThread(thread, detail = false) {
  const { state, definition, specDocuments, modelSelection, automationKey, eventContext,
    artifactReviews, reviewRequest, reviewToApply, hookHold, hookLineage, hookRootId, hookResults,
    stageAttempt, stageInputs, restoreAttempt, failedAttempts, answeredInputs = [], directions = [], attachments = [], ...result } = thread
  const blueprint = definition.blueprints.find((item) => item.id === thread.blueprintId)
  result.conversational = blueprint?.conversational ?? definition.workers.some((worker) => worker.id === thread.blueprintId)
  if (hookHold) {
    result.gate = null
    result.artifact = null
    result.hookWait = { pending: hookHold.pending.length, children: hookHold.children }
  }
  result.canRunAgain = canRunAgain(thread, result.conversational)
  result.canSteer = canSteer(thread, result.conversational)
  result.hasSpec = Boolean(specDocuments?.length)
  result.retryStageId = thread.status === 'failed' && !thread.benchmark ? stageAttempt?.id : undefined
  if (!detail) return result
  const review = activeReview(thread) ?? artifactReviews?.at(-1)
  return {
    ...result,
    review: review && { ...summarizeArtifactReview(review, reviewAccess(thread, review)), pending: Boolean(reviewRequest) },
    reviewHistory: artifactReviews?.map(({ id, stageId, gateId, versions }) => ({
      id, stageId, gateId, revision: versions.at(-1).revision,
    })),
    blueprint,
    models: Object.fromEntries(Object.entries(modelSelection ?? {}).map(([worker, { provider, model }]) => [worker, { provider, model }])),
    attachments: attachments.map(({ name, text }) => ({ name, size: Buffer.byteLength(text) })),
    intake: eventContext?.reference,
    failedAttempts: failedAttempts ?? [],
    answeredInputs,
    directions,
    outputs: state.history.map(({ stageId, worker, output, decisions }) => ({ stageId, worker, text: output, decisions })),
  }
}

export function createThreads(config, factories, store) {
  const changes = new EventEmitter()
  changes.setMaxListeners(0)
  const runData = createRunData(store)
  const workspaces = createWorkspaceRuntime({ config, runData })
  const active = new Map() // thread id -> { controller, directions, listeners, finished, closing }
  const tasks = new Set()
  let stopping = false
  let deliveryController
  let pumpScheduled = false

  function requestPump() {
    if (stopping || pumpScheduled) return
    pumpScheduled = true
    setImmediate(() => {
      pumpScheduled = false
      pump()
    })
  }

  function save(thread, type, message, data, finishedJob) {
    // A stage saves its own copy of the thread, which can be older than the operator's last message.
    const directions = active.get(thread.id)?.directions
    if (directions) thread = { ...thread, directions }
    const jobs = Object.hasOwn(lifecycleEvents, type) && thread.definition.automations?.some(({ enabled, hooks }) => enabled && hooks?.length)
      ? matchLifecycleJobs(thread, type, data, store.jobCount(thread.id)) : []
    const blocking = jobs.filter(({ rule }) => rule.waitForCompletion)
    const next = blocking.length && joinEvents.includes(type) ? {
      ...thread, status: 'hook-wait', hookHold: { status: thread.status, pending: blocking.map(({ rule }) => rule.id), children: [] },
    } : thread
    const saved = store.save(next, type, message, data, jobs, finishedJob)
    changes.emit('change', { id: saved.id, status: saved.status })
    if (jobs.length || saved.hookParent && ['completed', 'failed', 'canceled', 'rejected'].includes(saved.status)) requestPump()
    return saved
  }

  function announceState(thread) {
    if (thread.status === 'waiting') {
      const worker = thread.state.history.at(-1)?.worker
      save(thread, 'gate.opened', thread.gate.prompt, { gateId: thread.gate.id, worker })
    }
    if (thread.status === 'completed') save(thread, 'thread.completed', 'Workflow completed')
  }

  function failStage(thread, event, detail) {
    const attempt = thread.stageAttempt
    const failedAttempts = (thread.failedAttempts ?? []).filter(({ id }) => id !== attempt?.id)
    if (attempt) failedAttempts.push(attempt)
    const blueprint = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)
    const worker = blueprint.stages.find(({ id }) => id === thread.stageId)?.worker
    save({ ...thread, status: 'failed', gate: null, failedAttempts }, event, detail, { stageId: thread.stageId, worker })
  }

  function processHooks() {
    const jobs = store.pendingJobs()
    for (const job of jobs) {
      const { id, parentId, rule, event, output, lineage, fence } = job
      const parent = store.get(parentId)
      const rootId = parent.hookRootId ?? parent.id
      const factoryId = rule.targetFactory ?? parent.factoryId
      const data = { automationId: rule.id, context: event, factoryId }
      let child
      let reason
      const canceled = rule.waitForCompletion && parent.status !== 'hook-wait'
      try {
        if (canceled) throw new HttpError(409, 'The parent is no longer waiting for this hook.')
        child = store.byAutomation(id)
        if (!child) {
          if (fence || store.hookTreeSize(rootId) >= 64) throw new HttpError(429, 'The run reached its hook dispatch limit.')
          const definition = factoryId === parent.factoryId ? parent.definition : factories.get(factoryId).definition
          child = create({ title: rule.name.slice(0, 180), prompt: rule.prompt, projectId: rule.projectId, managedProjectId: rule.managedProjectId, blueprintId: rule.blueprintId },
            factoryId, id, { context: { ...event, runId: parentId, factoryId: parent.factoryId, output } },
            { definition, automation: true, workerOverride: rule.workerOverride, hookLineage: lineage,
              hookRootId: rootId, hookParent: { id: parentId, factoryId: parent.factoryId } })
        }
      } catch (error) {
        if (error.code?.startsWith?.('ERR_SQLITE')) throw error
        if (!(error instanceof HttpError)) console.error('Could not start lifecycle hook:', error.message)
        reason = error instanceof HttpError ? error.message : 'Child dispatch failed.'
      }
      const hold = parent.hookHold
      const updated = !canceled && rule.waitForCompletion ? { ...parent, hookHold: {
        ...hold, pending: hold.pending.filter((ruleId) => ruleId !== rule.id),
        children: child ? [...hold.children, { id: child.id, name: rule.name }] : hold.children,
        failure: hold.failure ?? reason,
      } } : parent
      save(updated, child ? 'hook.dispatched' : 'hook.dispatch_failed', child ? `${rule.name} started` : `${rule.name} could not start`,
        { ...data, childId: child?.id, reason }, id)
    }
    if (jobs.length === 100) requestPump()

    for (const parent of store.byStatus('hook-wait')) {
      const hold = parent.hookHold
      if (hold.pending.length) continue
      const children = hold.children.map(({ id }) => store.get(id))
      const failure = hold.failure ?? children.find(({ status }) => ['failed', 'canceled', 'rejected'].includes(status))?.title
      if (failure) {
        save({ ...parent, hookHold: null, gate: null, artifact: null, status: 'failed' }, 'hook.failed',
          'Required hook did not complete. ' + failure)
        cancelRequiredChildren(hold)
      } else if (children.every(({ status }) => status === 'completed')) {
        const results = children.map((child) => ({ id: child.id, title: child.title, output: child.state.history.at(-1)?.output?.slice(0, 2_000) }))
        const resumed = save({ ...parent, hookHold: null, status: hold.status,
          hookResults: [...(parent.hookResults ?? []), ...results].slice(-6),
        }, 'hook.resumed', 'Required hooks completed')
        announceState(resumed)
      }
    }
  }

  for (const thread of store.byStatus('running')) {
    if (thread.reviewRequest) {
      save(fromState({ ...thread, reviewRequest: null }, thread.state), 'review.failed', 'Revision interrupted. The previous draft is still awaiting approval.')
      continue
    }
    failStage(thread, 'thread.interrupted', 'The server stopped during this stage.')
  }

  function fromState(thread, state) {
    const active = activeReview({ ...thread, state })
    return {
      ...thread, state,
      status: ['ready', 'routing', 'parallel'].includes(state.status) ? 'queued' : state.status,
      stageId: state.stageId,
      gate: state.gate && {
        ...state.gate, stageId: state.stageId,
        instance: state.history.length + '-' + (state.gateIndex ?? 0) + (active && active.versions.length > 1 ? '-r' + active.versions.at(-1).revision : ''),
      },
    }
  }

  async function withArtifactReview(thread, repo, signal) {
    if (thread.status !== 'waiting' || activeReview(thread)) return thread
    const blueprint = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)
    const spec = blueprint.specDriven && thread.stageId === (blueprint.specStage ?? blueprint.start) &&
      !(thread.artifactReviews ?? []).some((item) => item.spec) &&
      !specApproved(thread, blueprint)
    const { reviewFiles } = blueprint.stages.find(({ id }) => id === thread.stageId)
    const { files, omitted } = await collectReviewFiles({ repo, specDocuments: spec ? thread.specDocuments : undefined, reviewFiles, signal,
      hidden: [...(thread.definition.governance?.protectedPaths ?? []), changeDirectory(thread.id)] })
    const review = createArtifactReview({ id: 'rev_' + randomUUID(), gateId: thread.gate.id, stageId: thread.stageId,
      gateIndex: thread.state.gateIndex, files, omitted, reviewFiles, output: thread.state.history.at(-1)?.output })
    return fromState({ ...thread,
      artifactReviews: [...(thread.artifactReviews ?? []), { ...review, spec, gateKey: gateKey(thread.state) }],
    }, thread.state)
  }

  function changedReview(thread, old, updated) {
    return fromState({ ...thread, reviewRequest: null,
      ...(updated.spec && { specDocuments: updated.versions.at(-1).files.filter(({ path }) => path.startsWith(changeDirectory(thread.id) + '/')) }),
      artifactReviews: thread.artifactReviews.map((item) => item.id === old.id ? updated : item),
    }, thread.state)
  }

  async function applyReviewFiles(repo, files) {
    for (const { path, text } of files) await useWorkspaceTool(repo, 'write_file', { path, content: text }, true)
  }

  function find(id) {
    const thread = store.get(id)
    if (!thread) throw new HttpError(404, 'Thread not found')
    return thread
  }

  // A record from a stage on a private workspace shows its keys, size and digest unless the operator asks for values.
  function shownData(record, reveal) {
    if (!record.private || reveal) return record
    const text = JSON.stringify(record.value)
    const keys = record.value && typeof record.value === 'object' && !Array.isArray(record.value) ? Object.keys(record.value) : []
    return { ...record, value: undefined, files: undefined, hidden: { keys, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') } }
  }

  // Who reads a note that goes out with an approval of the pending gate.
  function noteReaders(thread) {
    if (thread.status !== 'waiting') return undefined
    const direction = approvalDirection(thread, thread.gate.id, 'note', config)
    return !direction ? 'none' : direction.stages ? 'stage' : 'workers'
  }

  function get(id, { reveal = false } = {}) {
    const thread = find(id)
    const events = store.events(id)
    return { ...publicThread(thread, true), noteReaders: noteReaders(thread), earlierMessages: carriedDirections(thread, events, config).length, events, data: runData.list(id).map((record) => shownData(record, reveal)) }
  }

  function patchPath(id) {
    return join(config.dataDir, 'workspaces', id, 'changes.patch')
  }

  function attemptPath(id, attemptId) {
    return join(config.dataDir, 'workspaces', id, 'attempt-' + attemptId)
  }

  async function beginAttempt(thread, state, repo, signal) {
    if (thread.stageAttempt) return thread
    const running = { ...fromState(thread, state), status: 'running' }
    if (thread.benchmark) return save(running, 'stage.started', 'Worker started')
    const attempt = { id: randomUUID(), stageId: state.stageId, hasWorkspace: Boolean(repo) }
    if (repo) {
      await checkpointWorkspace(repo, attemptPath(thread.id, attempt.id))
      if (signal.aborted) await discardCheckpoint(thread, attempt)
    }
    signal.throwIfAborted()
    return save({ ...running, stageAttempt: attempt }, 'stage.checkpointed', 'Stage checkpoint ready')
  }

  async function discardCheckpoint(thread, attempt, keepEvidence = false) {
    if (attempt?.hasWorkspace) {
      const directory = attemptPath(thread.id, attempt.id)
      await rm(keepEvidence ? join(directory, 'checkpoint') : directory, { recursive: true, force: true }).catch(() => {})
    }
  }

  function admittedWorkers(definition, blueprint) {
    if (definition.governance?.requireSpecApproval && !blueprint.specDriven) {
      throw new HttpError(422, 'Factory governance requires an OpenSpec approval workflow')
    }
    const ids = new Set([blueprint.worker, ...blueprint.stages.flatMap(({ worker, answerInputWith }) =>
      [worker, answerInputWith?.worker])].filter(Boolean))
    return [...ids].map((id) => {
      const worker = definition.workers.find((item) => item.id === id)
      const denial = runtimeDenial(definition, worker, config)
      if (denial) throw new HttpError(422, denial)
      return worker
    })
  }

  async function completePatch(thread, repo, signal) {
    const patch = await exportPatch(repo, signal)
    if (patch.length) await writeFile(patchPath(thread.id), patch, { mode: 0o600 })
    const destination = config.github?.destinations.get(thread.projectId)
    const blueprint = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)
    const eligible = patch.length && destination && networkAllows([thread.definition.governance?.networkPolicy], 'https://api.github.com') &&
      !thread.benchmark && !blueprint?.conversational && thread.state.history.some((item) =>
      item.decisions.some(({ approved }) => approved))
    return { changed: patch.length > 0, files: patch.length ? await listDeliverables(repo, signal) : [], delivery: eligible ? { status: thread.definition.githubDelivery === 'automatic' ? 'queued' : 'available', ...destination } : undefined }
  }

  function pinned(thread, pin) {
    return save(thread, 'workspace.pinned', 'Workspace ' + pin.id + ' pinned (' + pin.files.length + ' files)',
      { id: pin.id, pin: pin.pin, version: pin.version, files: pin.files.length, bytes: pin.files.reduce((sum, file) => sum + file.bytes, 0) })
  }

  function recordWriteback(thread, id, result) {
    const closedWorkspaces = ['applied', 'nothing'].includes(result.status) ? [...new Set([...(thread.closedWorkspaces ?? []), id])] : thread.closedWorkspaces
    const pendingWriteback = Object.fromEntries(Object.entries(thread.pendingWriteback ?? {}).filter(([key]) => key !== id))
    const next = { ...thread, writebackResults: { ...(thread.writebackResults ?? {}), [id]: result }, closedWorkspaces, pendingWriteback }
    return save(next, 'workspace.writeback', 'Workspace ' + id + ' write-back: ' + result.status,
      { id, status: result.status, changeset: result.changeset, files: result.files, keys: result.keys, merged: result.merged,
        conflicts: result.conflicts?.map(({ path, key }) => ({ path, key })) })
  }

  async function applyWriteback(thread, id, options) {
    const result = await workspaces.apply(thread, id, { ...options, factoryId: thread.factoryId ?? 'default',
      audit: (type, message, data) => store.recordAudit(thread.factoryId ?? 'default', type, message, data) })
    return recordWriteback(thread, id, result)
  }

  // A write-back stage finished: freeze each diff. Auto workspaces apply now; gate workspaces wait for the gate.
  async function afterWriteBackStage(thread, stage) {
    const frozen = await workspaces.freeze(thread, stage)
    for (const entry of stage.writeBack) {
      const workspace = thread.definition.workspaces.find(({ id }) => id === entry.id)
      if (workspace.write === 'gate') {
        thread = { ...thread, pendingWriteback: { ...(thread.pendingWriteback ?? {}), [entry.id]: { stageId: stage.id, changeset: frozen[entry.id] } } }
        continue
      }
      const read = (reference) => { try { return readDataValue(runData, thread, reference) } catch { return undefined } }
      if (!workspaces.allows(entry, read)) {
        thread = recordWriteback(thread, entry.id, { status: 'skipped', changeset: frozen[entry.id].id, files: 0, keys: 0, conflicts: [] })
        continue
      }
      thread = await applyWriteback(thread, entry.id, { stage: stage.id })
    }
    return thread
  }

  // The run completed: auto workspaces that write back at the end.
  async function writebackAtEnd(thread) {
    if (thread.mode !== 'model') return thread
    for (const workspace of thread.definition.workspaces ?? []) {
      if (workspace.write !== 'auto' || workspace.writeBack.at !== 'end' || thread.writebackResults?.[workspace.id]) continue
      await workspaces.freeze(thread, { id: 'end', writeBack: [{ id: workspace.id }] })
      thread = await applyWriteback(thread, workspace.id, { stage: 'end' })
      if (thread.writebackResults[workspace.id].status === 'conflict') {
        thread = save(thread, 'workspace.writeback_warning', 'Workspace ' + workspace.id + ' changed in the same place; nothing was written',
          { id: workspace.id })
      }
    }
    return thread
  }

  // A project with a GitHub destination starts from GitHub, not from the copy on this host. A benchmark keeps its commit.
  async function updateFromGitHub(thread, projectId, repo, signal) {
    if (thread.benchmark || !networkAllows([thread.definition.governance?.networkPolicy], 'https://github.com')) return thread
    const start = await startFromGitHub({ config: config.github, projectId, repo, signal, remoteFor: config.githubRemote })
    if (!start) return thread
    return save(projectId === thread.projectId ? { ...thread, startedFrom: start } : thread, 'workspace.updated',
      'Started from the newest ' + start.base + ' on GitHub (' + start.commit.slice(0, 12) + ')', { projectId, ...start })
  }

  async function execute(thread, run) {
    const { signal } = run.controller
    const modelConfig = thread.mode === 'model' ? config.model : null
    const blueprint = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)
    try {
      const workers = admittedWorkers(thread.definition, blueprint)
      if (thread.restoreAttempt) {
        const attempt = thread.stageAttempt
        if (attempt.hasWorkspace) {
          await restoreWorkspace(workspacePath(config.dataDir, thread.id), attemptPath(thread.id, attempt.id))
        }
        signal.throwIfAborted()
        thread = save({ ...thread, stageAttempt: null, restoreAttempt: false }, 'stage.restored', 'Stage checkpoint restored')
        await discardCheckpoint(thread, attempt, true)
      }
      if (thread.reviewToApply && thread.mode === 'model') {
        const review = thread.artifactReviews.find(({ id }) => id === thread.reviewToApply)
        const returned = thread.state.history.flatMap(({ decisions }) => decisions).findLast(({ reviewId }) => reviewId === review.id)?.approved === false
        const before = new Map(review.versions[0].files.map(({ path, text }) => [path, text]))
        await applyReviewFiles(workspacePath(config.dataDir, thread.id), review.versions.at(-1).files.filter(({ path, text }) => before.get(path) !== text))
        signal.throwIfAborted()
        thread = save({ ...thread, reviewToApply: null }, 'review.applied', returned ? 'Saved edits applied to the workspace' : 'Approved artifact revision applied')
      }
      if (thread.writebackToApply) {
        const { stageId, gateId } = thread.writebackToApply
        for (const [id, pending] of Object.entries(thread.pendingWriteback ?? {})) {
          if (pending.stageId !== stageId) continue
          thread = await applyWriteback(thread, id, { stage: stageId, gateId, approval: { changeset: pending.changeset.id } })
        }
        signal.throwIfAborted()
        thread = save({ ...thread, writebackToApply: null }, 'workspace.writeback_done', 'Approved write-back finished', { stageId })
      }
      if (thread.finalizing) {
        thread = await writebackAtEnd(thread)
        const artifact = await completePatch(thread, workspacePath(config.dataDir, thread.id), signal)
        signal.throwIfAborted()
        save({ ...thread, artifact, finalizing: false, status: 'completed' }, 'thread.completed', 'Workflow completed')
        return
      }
      if (thread.mode === 'model' && !modelConfig) throw new Error('Restore the original model provider or start a new thread.')
      function trace(type, data, stageId = thread.stageId, worker = null) {
        if (signal.aborted) return
        const label = { model: 'Model request', routing: 'Routing decision', compaction: 'Conversation summary' }[type] ?? data.name
        save(thread, type + '.finished', label + (data.ok ? ' completed' : ' failed'), { ...data, stageId, worker })
      }
      const settle = (state) => settleState(thread.definition, thread.blueprintId, state, (decision) => judgeWorkflow({
        config: modelConfig, worker: thread.definition.workers.find(({ id }) => id === decision.worker),
        thread, signal, decision,
        onTrace: (type, data) => trace(type, {
          ...data, condition: data.selected == null ? undefined : decision.conditions[data.selected],
        }, decision.stageId, decision.worker),
      }), (event, scope) => {
        if (!signal.aborted) save(thread, event, scope.name + (event === 'scope.started' ? ' starting' : ' completed'),
          { stageId: scope.id, worker: scope.worker })
      }, (reference) => {
        try { return readDataValue(runData, thread, reference) } catch { return undefined }
      })
      let repo
      if (thread.mode === 'model') {
        if (!thread.state.history.length && !thread.workspaceReady) {
          const project = thread.projectId && config.projects[thread.projectId]
          if (thread.projectId && !project) throw new Error('The selected repository is no longer registered')
          try {
            repo = await prepareWorkspace(config.dataDir, thread.id, project, signal, thread.benchmark?.commit)
            for (const checkout of thread.repositoryCheckouts ?? []) {
              if (checkout.id === thread.projectId) continue
              const path = config.projects[checkout.id]
              if (!path) throw new Error('A required repository is no longer registered')
              await prepareAttachedWorkspace(config.dataDir, thread.id, checkout.id, path, signal, checkout.commit)
            }
          } catch {
            signal.throwIfAborted()
            throw new Error(thread.benchmark?.commit
              ? 'Unable to prepare the benchmark workspace at its pinned commit.'
              : 'Unable to clone or initialize the Git workspace. Verify the configured repository and Git installation.')
          }
          thread = await updateFromGitHub(thread, thread.projectId, repo, signal)
          for (const { id } of thread.repositoryCheckouts ?? []) {
            if (id !== thread.projectId) thread = await updateFromGitHub(thread, id, attachmentPath(config.dataDir, thread.id, id), signal)
          }
          thread = { ...thread, workspaceReady: true }
          if (thread.definition.workspaces?.length) {
            const pinnedThread = await workspaces.pinAll(thread, () => {})
            thread = pinnedThread
            for (const pin of pinnedThread.workspacePins) thread = pinned(thread, pin)
          }
        } else {
          repo = workspacePath(config.dataDir, thread.id)
        }
      }
      const attached = new Map((thread.repositoryCheckouts ?? []).filter(({ id }) => id !== thread.projectId)
        .map(({ id }) => [id, attachmentPath(config.dataDir, thread.id, id)]))
      function operatorDirections(stage, worker, runSignal, last = true) {
        return directionsFor(run, stage, {
          onReceived({ id }) {
            if (runSignal.aborted || run.directions.find((item) => item.id === id).received) return
            run.directions = run.directions.map((item) => item.id === id ? { ...item, received: true } : item)
            save(thread, 'direction.received', worker.name + ' received your message', { directionId: id, stageId: stage.id, worker: worker.id })
          },
          onFinished() { if (last) run.finished.add(stage.id) },
        })
      }
      const startEvents = new Set(thread.benchmark ? [] : (thread.definition.automations ?? []).filter(({ enabled }) => enabled)
        .flatMap(({ hooks }) => (hooks ?? []).map(({ event }) => event)))
      function lifecycleTrace(stage, worker, runSignal) {
        return (event, data) => {
          if (startEvents.has(event) && !runSignal.aborted) {
            save(thread, event, event === 'tool.started' ? 'Tool starting' : 'Model request starting',
              { ...data, stageId: stage.id, worker: worker.id })
          }
        }
      }
      const policies = new Map()
      async function hooksFor(worker, hookSignal = signal) {
        if (policies.has(worker.id)) return policies.get(worker.id)
        const loaded = await loadHookPolicies(worker.hooks,
          (key, path) => {
            const checkout = thread.repositoryCheckouts?.find((item) => item.key === key)
            const directory = checkout && (checkout.id === thread.projectId ? repo : attached.get(checkout.id))
            if (!directory || !repo) throw new Error('The hook repository is unavailable')
            return readTrackedFile(directory, path, hookSignal)
          },
          (message) => save(thread, 'hook.diagnostic', message, { worker: worker.id }))
        policies.set(worker.id, loaded)
        return loaded
      }
      for (const worker of workers) await hooksFor(worker)
      if (thread.reviewRequest) {
        const review = activeReview(thread)
        const stage = blueprint.stages.find(({ id }) => id === thread.stageId)
        const worker = thread.definition.workers.find(({ id }) => id === stage.worker)
        const current = review.versions.at(-1)
        const note = thread.reviewRequest.note
        let files = current.files
        let output
        if (repo) {
          const scratch = await mkdtemp(join(config.dataDir, 'workspaces', thread.id, 'review-'))
          try {
            await applyReviewFiles(scratch, files)
            const context = new Map([...attached, ['review-source', repo]])
            output = await runWorker({
              config: modelConfig, worker, stage, thread, repo: scratch, attachedRepositories: context,
              hooks: await hooksFor(worker), signal, directions: operatorDirections(stage, worker, signal),
              artifactRevision: { note, paths: new Set(files.map(({ path }) => path)) },
              defaultTimeoutMinutes: config.workerTimeoutMinutes, modelIdleMs: config.modelIdleTimeoutMs,
              onTrace: (type, data) => trace(type, data, stage.id, worker.id),
              onLifecycle: lifecycleTrace(stage, worker, signal),
            })
            if (review.spec) await readSpec(scratch, thread.id)
            files = await Promise.all(files.map(async ({ path }) => ({
              path, text: await readWorkspaceFile(scratch, path),
            })))
          } finally { await rm(scratch, { recursive: true, force: true }) }
        } else {
          output = 'Demo revision recorded the requested changes:\n\n' + note
          if (review.spec) files = files.map((file) => file.path.endsWith('/design.md') ? {
            ...file, text: file.text + '\n\n## Review feedback (demo)\n\n' + note,
          } : file)
        }
        signal.throwIfAborted()
        const updated = appendArtifactRevision(review, { source: 'worker', note, files, output })
        const history = [...thread.state.history.slice(0, -1), { ...thread.state.history.at(-1), output }]
        const next = changedReview({ ...thread, state: { ...thread.state, history } }, review, updated)
        save(next, 'review.revised', 'Worker submitted a new artifact revision', { reviewId: review.id, revision: updated.versions.at(-1).revision })
        return
      }
      const ready = await settle(thread.state)
      signal.throwIfAborted()
      const specPath = blueprint.specDriven ? changeDirectory(thread.id) : undefined
      // Typed results (x-blackarc.produces) and data inputs (x-blackarc.reads) for a worker stage.
      function typedStage(stage) {
        const stageData = (stage.reads ?? []).map((name) => {
          if (name.startsWith('run.')) return { name, value: readDataValue(runData, thread, { from: name }) }
          const { version, producer, value } = runData.read(thread.id, name)
          return { name, version, producer, value }
        })
        return {
          stageData, produces: stage.produces,
          onTypedResult: (value, { demo }) => runData.save(thread.id, stage.produces.data, value, {
            producer: 'worker', demo, schema: stage.produces.schema, attempt: (runData.find(thread.id, stage.produces.data)?.version ?? 0) + 1,
          }),
        }
      }
      let openQuestions = 0
      // Runs the answering worker for one question. Returns the answer for the worker that asked, or the request for
      // the operator. A place is reserved first, because parallel branches can ask at the same time.
      async function answerQuestion({ stage, asker, question, reason, repo, history, runSignal, askSignal }) {
        if ((thread.stageInputs?.length ?? 0) + openQuestions >= stageInputLimit) {
          throw new Error('This stage has used its ' + stageInputLimit + ' questions. Make a reasonable choice and record it in your output')
        }
        const answerer = answererFor(stage, thread, config)
        if (!answerer) return null
        const id = randomUUID()
        const base = { inputId: id, stageId: stage.id, worker: asker.id, answeredBy: answerer.id }
        openQuestions += 1
        try {
          save(thread, 'input.answering', answerer.name + ' is answering a question', { ...base, question, reason })
          let answer
          let failure
          try {
            await runWorker({
              config: modelConfig, worker: answerer, stage: { id: stage.id, parentId: stage.parentId }, repo, attachedRepositories: attached,
              thread: { ...thread, state: { ...thread.state, history } }, hooks: await hooksFor(answerer, runSignal), signal: askSignal,
              answering: { question, reason, askingStage: { name: stage.name, worker: asker.name, prompt: stage.prompt, outputs: stage.outputs } },
              operatorInputs: earlierInputs(stage), directions: operatorDirections(stage, answerer, runSignal, false),
              produces: answerResult, onTypedResult: (value) => { answer = readAnswer(value) },
              defaultTimeoutMinutes: config.workerTimeoutMinutes, modelIdleMs: config.modelIdleTimeoutMs,
              onTrace: (type, data) => trace(type, data, stage.id, answerer.id),
              onLifecycle: lifecycleTrace(stage, answerer, runSignal),
            })
          } catch (error) { failure = error.message.slice(0, 400) }
          runSignal.throwIfAborted()
          const cause = escalationCause(answer, stage.answerInputWith)
          if (cause) {
            save(thread, 'input.escalated', 'The question goes to the operator', { ...base, cause, ...(failure && { failure }) })
            const { declined, ...unused } = answer ?? {}
            return { request: { id, ...(unused.answer && { suggestion: { ...unused, answeredBy: answerer.id } }) } }
          }
          const { declined, ...given } = answer
          thread = save({ ...thread,
            stageInputs: [...(thread.stageInputs ?? []), { id, stageId: stage.id, worker: asker.id, question, reason,
              response: given.answer, attachments: [], answeredBy: answerer.id }],
            answeredInputs: keepAnswer(thread, { stageId: stage.id, worker: asker.id, answeredBy: answerer.id, question, ...given }),
          }, 'input.answered', answerer.name + ' answered a question', { ...base, ...given })
          return { answer: { ...given, answeredBy: answerer.id, note: 'This worker answers in place of the operator. Treat the answer as the decision.' } }
        } finally { openQuestions -= 1 }
      }
      const earlierInputs = (stage) => thread.stageInputs?.filter(({ stageId }) => stageId === stage.id)
        .map(({ question, reason, response, attachments, answeredBy }) => ({ question, reason, response, attachments, answeredBy }))
      async function runStage(stage, repo, history, stageSignal, preparingSpec = false) {
        const worker = thread.definition.workers.find(({ id }) => id === stage.worker)
        save(thread, 'stage.entered', stage.name + ' starting', { stageId: stage.id, worker: worker.id })
        if (stage.repin?.length && thread.mode === 'model') {
          const repinned = await workspaces.repin(thread, stage, () => {})
          const fresh = repinned.workspacePins.slice((thread.workspacePins ?? []).length)
          thread = repinned
          for (const pin of fresh) thread = pinned(thread, pin)
        }
        if (stage.kind === 'behavior') {
          return executeBehaviorStage({ stage, thread: { ...thread, state: { ...thread.state, history } }, repo, signal: stageSignal,
            config, data: runData, hooks: await hooksFor(worker, stageSignal),
            workspaces: thread.definition.workspaces?.length ? workspaces : null, isPrivate: stageIsPrivate(thread, stage, config),
            connect: (behavior, plan, callSignal, { sent, onResponse } = {}) => callConnections({ behavior, plan, httpTools: config.httpTools,
              network: [thread.definition.governance?.networkPolicy, worker.networkPolicy], signal: callSignal, sent, onResponse }),
            trace: (type, message, data) => { if (!stageSignal.aborted) save(thread, type, message, data) } })
        }
        let remaining = 6
        function reserveWrite({ slug, approval }, key, args) {
          stageSignal.throwIfAborted()
          if (slug === 'TWILIO_SEND_SMS' && hasOptedOut(store.inboundEvents(thread.factoryId ?? 'default'), args.to_number)) {
            throw new Error('This person opted out of texts. Do not contact them again')
          }
          if (thread.writes?.some((write) => write.key === key)) throw new Error('This run already made that exact change')
          if (approval.type === 'preapproved' && thread.writes?.some((write) => write.tool === slug)) {
            throw new Error('This run already sent its one preapproved text')
          }
          thread = save({ ...thread, writes: [...(thread.writes ?? []), { tool: slug, key }] }, 'connector.write', slug + ' started',
            { tool: slug, approval: approval.gate ?? approval.type, key: key.slice(0, 12), stageId: stage.id, worker: worker.id })
        }
        function releaseWrite({ slug }, key) {
          if (stageSignal.aborted) return
          thread = save({ ...thread, writes: thread.writes.filter((write) => write.key !== key) }, 'connector.write_failed', slug + ' was not accepted',
            { tool: slug, key: key.slice(0, 12), stageId: stage.id, worker: worker.id })
        }
        async function dispatch(current, request, runSignal, chain) {
          const delegates = thread.definition.dynamicWorkers && chain.length < 3
            ? thread.definition.workers.filter((candidate) => !chain.includes(candidate.id) && candidate.spawnableBy?.includes(current.id))
              .map(({ id }) => id) : []
          return runWorker({
            config: modelConfig, worker: current, stage, thread: {
              ...thread, ...(request && { prompt: request, messages: [] }), state: { ...thread.state, history },
            },
            repo, attachedRepositories: attached, hooks: await hooksFor(current, runSignal),
            signal: runSignal, preparingSpec, specPath, delegates,
            defaultTimeoutMinutes: config.workerTimeoutMinutes, modelIdleMs: config.modelIdleTimeoutMs,
            requiresSpecApproval: blueprint.specDriven && !specApproved(thread, blueprint),
            canRequestInput: chain.length === 1 && !thread.benchmark && (thread.stageInputs?.length ?? 0) < stageInputLimit,
            answerInput: (question, reason, askSignal) => answerQuestion({ stage, asker: current, question, reason, repo, history,
              runSignal: stageSignal, askSignal }),
            operatorInputs: earlierInputs(stage),
            directions: operatorDirections(stage, current, runSignal, chain.length === 1),
            reserveWrite, releaseWrite, webProviders: stageProviders(stage, config),
            delegate: async (args, childSignal) => {
              if (!delegates.includes(args?.worker)) throw new Error('This worker cannot spawn the requested delegate')
              if (remaining <= 0) throw new Error('The task has reached its delegation limit')
              const assignment = inputText(args?.request, 'Delegated request', 4_000)
              const child = thread.definition.workers.find(({ id }) => id === args.worker)
              const denial = runtimeDenial(thread.definition, child, config)
              if (denial) throw new Error(denial)
              if (!thread.modelSelection?.[child.id]) throw new Error('The delegated worker has no pinned model')
              const childRepositories = repositoryPlan(thread.definition, [child], thread.projectId, config, thread.benchmark)
              for (const checkout of childRepositories.checkouts) {
                if (thread.repositoryCheckouts?.some(({ key }) => key === checkout.key)) continue
                const directory = await prepareAttachedWorkspace(config.dataDir, thread.id, checkout.id,
                  config.projects[checkout.id], childSignal, checkout.commit)
                thread = await updateFromGitHub(thread, checkout.id, directory, childSignal)
                thread = { ...thread, repositoryCheckouts: [...(thread.repositoryCheckouts ?? []), checkout] }
                attached.set(checkout.id, directory)
              }
              remaining -= 1
              const childId = 'child_' + randomUUID()
              save(thread, 'child.started', 'Delegated worker started', { childId, stageId: stage.id, worker: child.id, parent: current.id })
              try {
                const output = await dispatch(child, assignment, childSignal, [...chain, child.id])
                save(thread, 'child.completed', 'Delegated worker finished', { childId, stageId: stage.id, worker: child.id })
                return output
              } catch (error) {
                save(thread, 'child.failed', 'Delegated worker failed', { childId, stageId: stage.id, worker: child.id })
                throw error
              }
            },
            ...(chain.length === 1 && typedStage(stage)),
            stageTools: chain.length === 1 && thread.mode === 'model' ? workspaces.tools(thread, stage) : [],
            runnerImage: config.runnerImage, remoteRunner: config.remoteRunner, mcpConfig: config.mcp,
            composioConfig: config.composio, httpToolConfig: config.httpTools,
            onTrace: (type, data) => trace(type, data, stage.id, current.id),
            onLifecycle: lifecycleTrace(stage, current, runSignal),
          })
        }
        return dispatch(worker, null, stageSignal, [worker.id])
      }
      if (ready.status === 'parallel') {
        const stage = blueprint.stages.find(({ id }) => id === ready.stageId)
        thread = await beginAttempt(thread, ready, repo, signal)
        thread = save({ ...fromState(thread, ready), status: 'running' }, 'parallel.started', 'Parallel scope started')
        const children = blueprint.stages.filter(({ parentId }) => parentId === stage.id)
        const outputs = await runParallel({
          branches: children, repo, signal, directory: join(config.dataDir, 'workspaces', thread.id),
          limit: config.parallelism ?? 3,
          retainFailedLayer: async (root, layer) => {
            if (!thread.stageAttempt) return
            const branches = []
            for (const [index, child] of layer.entries()) {
              if (await exists(join(root, String(index), '.git'))) branches.push({ stageId: child.id, index })
            }
            if (!branches.length) return
            await rename(root, join(attemptPath(thread.id, thread.stageAttempt.id), 'branches'))
            thread = { ...thread, stageAttempt: { ...thread.stageAttempt, branches } }
          },
          work: async (child, workspace, previous, childSignal) => {
            const output = await runStage(child, workspace, [...ready.history, ...previous], childSignal)
            childSignal.throwIfAborted()
            save(thread, 'branch.completed', child.name + ' completed', { stageId: child.id, worker: child.worker })
            return output
          },
        })
        signal.throwIfAborted()
        const state = applyParallelResult(thread.definition, thread.blueprintId, ready, outputs)
        save(fromState({ ...thread, stageAttempt: null, stageInputs: [] }, state), 'parallel.completed', stage.name + ' joined',
          { stageId: stage.id, worker: stage.worker, branches: outputs.map(({ stageId }) => stageId) })
        await discardCheckpoint(thread, thread.stageAttempt)
        return
      }
      if (ready.status !== 'ready') {
        if (ready.status === 'completed' && blueprint.specDriven && !specApproved(thread, blueprint)) {
          throw new Error('The workflow reached the end before its specification was approved')
        }
        run.closing = ready.status === 'completed'
        if (run.closing) thread = await writebackAtEnd(thread)
        const next = await withArtifactReview(fromState(thread, ready), repo, signal)
        if (next.status === 'completed' && repo) next.artifact = await completePatch(next, repo, signal)
        signal.throwIfAborted()
        announceState(next)
        return
      }
      const stage = blueprint.stages.find(({ id }) => id === ready.stageId)
      const worker = thread.definition.workers.find(({ id }) => id === stage.worker)
      thread = await beginAttempt(thread, ready, repo, signal)
      const preparingSpec = blueprint.specDriven && stage.id === (blueprint.specStage ?? blueprint.start) && !thread.specDocuments
      const output = await runStage(stage, repo, thread.state.history, signal, preparingSpec)
      signal.throwIfAborted()
      if (preparingSpec) thread = { ...thread, specDocuments: repo ? await readSpec(repo, thread.id) : demoSpec(thread) }
      if (stage.writeBack?.length && thread.mode === 'model') thread = await afterWriteBackStage(thread, stage)
      signal.throwIfAborted()
      let state = applyWorkerResult(thread.definition, thread.blueprintId, thread.state, { output })
      // An empty diff needs no approval: code made that fact, so only then is the write-back gate skipped.
      const gated = Object.entries(thread.pendingWriteback ?? {}).filter(([, pending]) => pending.stageId === stage.id)
      if (state.status === 'waiting' && state.stageId === stage.id && gated.length && gated.every(([, pending]) => !pending.changeset.files.length)) {
        for (const [id, pending] of gated) {
          thread = await applyWriteback(thread, id, { stage: stage.id, gateId: state.gate.id, approval: { changeset: pending.changeset.id } })
        }
        const gateId = state.gate.id
        state = applyGateDecision(thread.definition, thread.blueprintId, state, { approved: true, response: 'No changes to write back.' })
        thread = save(thread, 'gate.skipped', 'Nothing to write back; the gate was skipped', { stageId: stage.id, gateId })
      }
      save(fromState({ ...thread, stageAttempt: null, stageInputs: [] }, state), 'stage.completed', `${stage.name} completed`,
        { stageId: stage.id, worker: worker.id })
      await discardCheckpoint(thread, thread.stageAttempt)
    } catch (error) {
      if (store.get(thread.id)?.status !== 'running') return
      if (thread.reviewRequest) {
        save(fromState({ ...thread, reviewRequest: null }, thread.state), 'review.failed',
          'The revision could not be completed. The previous draft is still awaiting approval.',
          { reviewId: thread.reviewRequest.id, reason: signal.aborted ? 'The service stopped.' : error.message.slice(0, 400) })
        return
      }
      if (error instanceof WorkerInputRequired && !signal.aborted) {
        const inputRequest = { id: error.id ?? randomUUID(), stageId: error.stageId, worker: error.worker,
          question: error.question, reason: error.reason, ...(error.suggestion && { suggestion: error.suggestion }) }
        save({ ...thread, status: 'needs-input', inputRequest }, 'input.requested', 'Worker requested operator input', inputRequest)
        return
      }
      const detail = signal.aborted ? 'The server stopped during this stage.'
        : error instanceof StageTimeLimitError ? error.message
          : error.name === 'TimeoutError' ? 'A request in this stage timed out.'
          : error.code ? `Stage failed (${error.code})` : error.message
      failStage(thread, 'stage.failed', detail)
    }
  }

  function pumpDelivery() {
    if (stopping || deliveryController) return
    const thread = store.pendingDelivery()
    if (!thread) return
    const controller = new AbortController()
    deliveryController = controller
    const delivery = thread.artifact.delivery
    function update(status, message, extra = {}) {
      save({ ...thread, artifact: { ...thread.artifact, delivery: { ...delivery, ...extra, status } } }, 'delivery.' + status, message)
    }
    const task = (async () => {
      try {
        const destination = config.github?.destinations.get(thread.projectId)
        if (!networkAllows([thread.definition.governance?.networkPolicy], 'https://api.github.com')) {
          throw new Error('Factory governance denies GitHub delivery')
        }
        if (!destination || destination.repo !== delivery.repo || destination.base !== delivery.base) {
          throw new Error('The GitHub destination has changed since the run completed')
        }
        update('running', 'Publishing draft pull request')
        const pull = await deliverPullRequest({
          config: config.github, projectId: thread.projectId, threadId: thread.id, title: thread.title,
          ...describeRun(thread, config), pullRequestFile: thread.definition.pullRequestFile, repo: workspacePath(config.dataDir, thread.id), patchPath: patchPath(thread.id), signal: controller.signal,
        })
        if (!controller.signal.aborted) update('completed', 'Draft pull request is ready', { pull })
      } catch (error) {
        if (!controller.signal.aborted) update('failed', 'GitHub delivery failed', { error: error.message })
      }
    })().finally(() => {
      tasks.delete(task)
      deliveryController = null
      pumpDelivery()
    })
    tasks.add(task)
    task.catch((error) => console.error('Delivery persistence failure:', error.message))
  }

  function retryDelivery(id) {
    const thread = find(id)
    const delivery = thread.artifact?.delivery
    if (thread.status !== 'completed' || !['available','failed'].includes(delivery?.status)) throw new HttpError(409, 'This thread has no draft delivery ready to queue')
    save({ ...thread, artifact: { ...thread.artifact, delivery: { ...delivery, status: 'queued', error: undefined } } },
      'delivery.queued', 'Draft pull request delivery queued')
    queueMicrotask(pumpDelivery)
    return get(id)
  }

  function pump() {
    if (stopping) return
    processHooks()
    pumpDelivery()
    if (active.size >= config.concurrency) return
    const pending = store.byStatus('queued')
    for (const thread of pending) {
      if (active.size >= config.concurrency) break
      if (active.has(thread.id)) continue
      const run = { controller: new AbortController(), directions: thread.directions, listeners: new Set(), finished: new Set() }
      active.set(thread.id, run)
      const running = save({ ...thread, status: 'running' }, thread.state.status === 'routing' ? 'routing.started' : 'stage.started', thread.finalizing ? 'Exporting patch' : thread.state.status === 'routing' ? 'Resolving workflow' : 'Worker started')
      const task = execute(running, run).finally(() => {
        active.delete(thread.id)
        tasks.delete(task)
        pump()
      })
      tasks.add(task)
      task.catch((error) => console.error('Worker persistence failure:', error.message))
    }
  }

  function create(body, factoryId = 'default', automationKey, eventContext, options) {
    let definition = options?.definition ?? factories.get(factoryId).definition
    if (automationKey) {
      const existing = store.byAutomation(automationKey)
      if (existing) return get(existing.id)
    }
    const attachments = inputAttachments(body.attachments ?? [])
    const title = inputText(body.title, 'Title', 180)
    const prompt = inputText(body.prompt, 'Request', 12_000)
    const blueprintId = inputText(body.blueprintId ?? definition.blueprints[0]?.id, 'Blueprint', 100)
    const blueprint = definition.blueprints.find(({ id }) => id === blueprintId)
    if (!blueprint || (blueprint.internal && !options?.automation)) throw new HttpError(400, 'Unknown blueprint')
    if (options?.workerOverride && blueprint.worker) {
      definition = { ...definition, workers: definition.workers.map((worker) => worker.id === blueprint.worker
        ? { ...worker, ...options.workerOverride } : worker) }
    }
    const workers = admittedWorkers(definition, blueprint)
    const managedProjectId = inputText(body.managedProjectId ?? '', 'Project', 80, true) || null
    const project = managedProjectId ? store.project(managedProjectId) : null
    if (managedProjectId && !project) throw new HttpError(400, 'Unknown project')
    const legacyProjectId = inputText(body.projectId ?? '', 'Repository', 80, true) || null
    if (managedProjectId && legacyProjectId) throw new HttpError(400, 'Select either a project or a repository')
    const requestedProject = project ? project.repositoryId : legacyProjectId
    if (requestedProject && (!Object.hasOwn(config.projects, requestedProject) ||
        (definition.projects && !definition.projects.includes(requestedProject)))) throw new HttpError(400, 'Unknown project')
    let repositories
    try { repositories = repositoryPlan(definition, workers, requestedProject, config, options?.benchmark) }
    catch (error) { throw new HttpError(422, error.message) }
    if (project && !project.repositoryId && repositories.primary) {
      throw new HttpError(422, 'This workflow requires a repository. Select a repository-backed project.')
    }
    const modelSelection = {}
    if (config.model) {
      if (definition.composio?.length && !config.composio) throw new HttpError(422, 'Configure BSF_COMPOSIO_API_KEY for this factory')
      const missing = definition.customTools?.find((id) => !config.httpTools?.has(id))
      if (missing) throw new HttpError(422, 'Register the configured HTTP tool: ' + missing)
      for (const worker of workers) {
        let selected
        try { selected = resolveModel(config.model, worker) }
        catch (error) { throw new HttpError(422, error.message) }
        if (!selected) throw new HttpError(422, 'No model configured for ' + worker.name)
        if (!selected.profile.configured) throw new HttpError(422, 'Set the credentials for model provider ' + selected.profile.id)
        modelSelection[worker.id] = pinModel(selected)
      }
      if (definition.dynamicWorkers) {
        for (const worker of definition.workers) {
          if (modelSelection[worker.id]) continue
          try {
            const selected = resolveModel(config.model, worker)
            if (selected?.profile.configured) modelSelection[worker.id] = pinModel(selected)
          } catch {
            // An optional delegate without a usable profile is rejected if called.
          }
        }
      }
    }
    try { checkWorkspaceBindings(definition, blueprint, config, modelSelection) }
    catch (error) { throw new HttpError(422, error.message) }
    const id = `thr_${randomUUID()}`
    const thread = fromState({
      id, title, prompt, blueprintId, projectId: repositories.primary, repositoryCheckouts: repositories.checkouts,
      ...(project && { project }),
      definition, factoryId, automationKey, eventContext, attachments, modelSelection,
      ...(options?.directions?.length && { directions: options.directions }),
      benchmark: options?.benchmark, hookParent: options?.hookParent, hookLineage: options?.hookLineage, hookRootId: options?.hookRootId,
      mode: config.model ? 'model' : 'demo',
      definitionDigest: definition.digest, createdAt: new Date().toISOString(),
    }, initialState(definition, blueprintId))
    save(thread, 'thread.created', 'Thread queued')
    requestPump()
    return get(id)
  }

  function createBenchmark({ definition, blueprintId, title, prompt, projectId, commit, checkouts, batchId, trialId }, factoryId) {
    if (!config.model) throw new HttpError(422, 'Configure a model provider to run benchmarks')
    return create({ title, prompt, blueprintId, projectId }, factoryId, 'benchmark:' + trialId, undefined, {
      definition: { ...definition, githubDelivery: 'manual', composio: [], mcp: {}, customTools: [] },
      benchmark: { batchId, trialId, commit, checkouts },
    })
  }

  function gate(id, body) {
    const thread = find(id)
    const { gateId, decision, instance } = body
    const review = activeReview(thread)
    const revision = review?.versions.at(-1).revision
    const note = inputText(body.note, 'Note', 4_000, true)
    if (thread.status !== 'waiting' || thread.gate?.id !== gateId) throw new HttpError(409, 'This gate is no longer pending')
    if (instance !== undefined && instance !== thread.gate.instance) throw new HttpError(409, 'This approval has changed. Review the current gate.')
    if (revision > 1 && instance === undefined) throw new HttpError(409, 'Review the latest artifact revision before making a decision.')
    if (!['approve', 'reject'].includes(decision)) throw new HttpError(400, 'Decision must be approve or reject')
    const approved = decision === 'approve'
    const stage = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)?.stages.find(({ id }) => id === thread.stageId)
    if (!approved && stage?.rejectTo && !note) throw new HttpError(400, 'Describe the changes needed before returning this work')
    const nextState = applyGateDecision(thread.definition, thread.blueprintId, thread.state, {
      approved, response: note, ...(review && { reviewId: review.id, revision }),
    })
    const direction = approved ? approvalDirection(thread, gateId, note, config) : null
    const directions = direction ? [...(thread.directions ?? []), direction] : thread.directions
    // The run that opened this gate can still be closing, and its copy of the messages is the one that is saved.
    const run = active.get(id)
    if (run && direction) run.directions = directions
    // A gate on a write-back stage: approval applies the frozen diff in the queue; rejection drops it.
    const pendingHere = Object.entries(thread.pendingWriteback ?? {}).filter(([, pending]) => pending.stageId === thread.stageId)
    const leavesStage = !(nextState.status === 'waiting' && nextState.stageId === thread.stageId)
    const next = fromState({ ...thread, directions,
      // Work that goes back for rework starts from the saved edits too, but a returned revision is not an approved one.
      ...(nextState.status !== 'rejected' && thread.mode === 'model' && revision > 1 && { reviewToApply: review.id }),
      ...(approved && pendingHere.length && leavesStage && { writebackToApply: { stageId: thread.stageId, gateId } }),
      ...(!approved && pendingHere.length && {
        pendingWriteback: Object.fromEntries(Object.entries(thread.pendingWriteback).filter(([, pending]) => pending.stageId !== thread.stageId)),
        writebackResults: { ...(thread.writebackResults ?? {}), ...Object.fromEntries(pendingHere.map(([id, pending]) =>
          [id, { status: 'rejected', changeset: pending.changeset.id, files: 0, keys: 0, conflicts: [] }])) },
      }),
    }, nextState)
    if (next.writebackToApply && next.status === 'waiting') next.status = 'queued'
    // A final-stage gate can complete without another worker. Export its patch in the queue.
    if (next.status === 'completed' && thread.mode === 'model') {
      next.status = 'queued'
      next.finalizing = true
    }
    announceState(save(next, approved ? 'gate.approved' : 'gate.rejected', approved ? 'Gate approved' : 'Gate rejected',
      { gateId, note, stageId: thread.stageId, worker: stage?.worker, reviewId: review?.id, revision, directionId: direction?.id }))
    requestPump()
    return get(id)
  }

  async function getReview(id, { reviewId, revision }) {
    let thread = find(id)
    if (!reviewId && thread.status === 'waiting' && !activeReview(thread)) {
      const instance = thread.gate.instance
      const repo = thread.mode === 'model' ? workspacePath(config.dataDir, id) : null
      const prepared = await withArtifactReview(thread, repo, AbortSignal.timeout(15_000))
      thread = find(id)
      if (!activeReview(thread) && thread.status === 'waiting' && thread.gate.instance === instance) {
        thread = save(prepared, 'review.opened', 'Artifact review opened')
      }
    }
    const review = reviewId ? thread.artifactReviews?.find((item) => item.id === reviewId)
      : activeReview(thread) ?? thread.artifactReviews?.at(-1)
    if (!review) throw new HttpError(404, 'This run has no artifact review')
    return readArtifactReview(review, { revision, ...reviewAccess(thread, review) })
  }

  function checkReview(id, body) {
    const thread = find(id)
    const review = activeReview(thread)
    if (thread.status !== 'waiting' || !review || review.id !== body.id || review.versions.at(-1).revision !== body.revision) {
      throw new HttpError(409, 'The review has changed. Reload the current draft before continuing.')
    }
    return { thread, review }
  }

  function editReview(id, body) {
    const { thread, review } = checkReview(id, body)
    const protectedPaths = thread.definition.governance?.protectedPaths ?? []
    if (typeof body.path === 'string' && protectedPaths.some((path) => body.path === path || body.path.startsWith(path + '/'))) {
      throw new HttpError(403, 'Factory governance protects this path from changes')
    }
    const updated = appendArtifactRevision(review, { source: 'operator', revision: body.revision, files: [{ path: body.path, text: body.text }] })
    const next = save(changedReview(thread, review, updated), 'review.edited', 'Operator saved a new artifact revision',
      { reviewId: review.id, revision: updated.versions.at(-1).revision, path: body.path })
    return readArtifactReview(updated, reviewAccess(next, updated))
  }

  function requestReviewChanges(id, body) {
    const { thread, review } = checkReview(id, body)
    const note = inputText(body.note, 'Feedback', 4_000)
    if (!summarizeArtifactReview(review, reviewAccess(thread, review)).canRequestChanges) {
      throw new HttpError(409, 'This gate has reached its revision limit')
    }
    save({ ...thread, status: 'queued', gate: null, reviewRequest: { id: review.id, note } },
      'review.changes_requested', 'Operator requested changes before approval', { reviewId: review.id, revision: body.revision, note })
    requestPump()
    return get(id)
  }

  function canCancel(thread) {
    return ['queued', 'running', 'waiting', 'hook-wait', 'needs-input'].includes(thread.status)
  }

  function cancelRequiredChildren(hold) {
    for (const { id } of hold?.children ?? []) {
      const child = store.get(id)
      if (canCancel(child)) cancelRun(child)
    }
  }

  function cancelRun(thread) {
    save({ ...thread, status: 'canceled', gate: null, hookHold: null, inputRequest: null }, 'thread.canceled', 'Thread canceled')
    active.get(thread.id)?.controller.abort()
    cancelRequiredChildren(thread.hookHold)
  }

  function cancel(id) {
    const thread = find(id)
    if (!canCancel(thread)) throw new HttpError(409, 'This thread has already ended')
    cancelRun(thread)
    return get(id)
  }

  // A message to a running workflow. It is on the thread before any worker reads it.
  function steer(thread, body) {
    const text = inputText(body.message, 'Message', 12_000)
    const run = active.get(thread.id)
    const finished = run?.finished ?? new Set()
    if (!canSteer(thread, false)) throw new HttpError(409, 'A workflow takes messages while it is queued or running')
    if (run?.closing) throw new HttpError(409, 'The run is finishing and has no worker left to read a message')
    if (finishingPrivateStage(thread, config, finished)) throw new HttpError(409, 'A stage with a private workspace is finishing. Send the message again in a moment')
    const stages = privateStagesFor(thread, config, finished)
    const direction = { id: randomUUID(), text, time: new Date().toISOString(), stageId: thread.stageId,
      turn: thread.state.history.length, ...(stages.length && { stages }) }
    const directions = [...(thread.directions ?? []), direction]
    if (run) run.directions = directions
    save({ ...thread, directions }, 'direction.sent', 'You sent a message', { directionId: direction.id, stageId: thread.stageId, text })
    for (const listener of run?.listeners ?? []) listener(direction)
    return get(thread.id)
  }

  function message(id, body) {
    const thread = find(id)
    if (!publicThread(thread).conversational) return steer(thread, body)
    if (thread.status !== 'completed') throw new HttpError(409, 'Wait for the current turn to finish')
    if (thread.mode === 'model' && !config.model) throw new HttpError(409, 'Restore the original model provider to continue this conversation')
    const previous = thread.messages ?? []
    if (previous.length >= 24) throw new HttpError(409, 'This conversation reached its turn limit')
    const text = inputText(body.message, 'Message', 12_000)
    const state = { ...initialState(thread.definition, thread.blueprintId), history: thread.state.history }
    const messages = [...previous, { text, time: new Date().toISOString() }]
    save(fromState({ ...thread, messages, artifact: null }, state), 'thread.message', 'Follow-up queued')
    requestPump()
    return get(id)
  }

  function respondToInput(id, body) {
    const thread = find(id)
    const input = thread.inputRequest
    if (thread.status !== 'needs-input' || !input || input.id !== body.id) {
      throw new HttpError(409, 'This input request is no longer pending')
    }
    const response = inputText(body.response ?? '', 'Response', 4_000, true)
    const attachments = inputAttachments(body.attachments ?? [])
    if (!response && !attachments.length) throw new HttpError(400, 'Provide a response or attach a file')
    const { suggestion, ...asked } = input
    const stage = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)?.stages.find(({ id }) => id === input.stageId)
    // Later stages can read run.answers, so an answer about a private workspace stays with its stage.
    const answeredInputs = stage && !stageIsPrivate(thread, stage, config) ? keepAnswer(thread, { stageId: input.stageId, worker: input.worker,
      answeredBy: 'operator', question: input.question, answer: response || 'Attached ' + attachments.map(({ name }) => name).join(', '),
      why: '', confidence: 'high', flag: false }) : thread.answeredInputs
    const next = { ...thread, status: 'queued', inputRequest: null, restoreAttempt: thread.state.status === 'parallel', answeredInputs,
      stageInputs: [...(thread.stageInputs ?? []), { ...asked, response, attachments }] }
    save(next, 'input.received', 'Operator input received', {
      inputId: input.id, stageId: input.stageId, response, files: attachments.map(({ name }) => name),
    })
    requestPump()
    return get(id)
  }

  // A new run of the same request or card, with the factory as it is now. It starts with what the operator said in this one.
  function runAgain(id, { messages = true } = {}) {
    const thread = find(id)
    if (!publicThread(thread).canRunAgain) throw new HttpError(409, 'Only a finished workflow run can start again')
    const { title, prompt, blueprintId, project, projectId, attachments, factoryId, eventContext } = thread
    return create({ title, prompt, blueprintId, ...(project ? { managedProjectId: project.id } : { projectId }), attachments },
      factoryId, undefined, eventContext,
      { automation: true, directions: messages === false ? undefined : carriedDirections(thread, store.events(id), config) })
  }

  function retryStage(id, body) {
    const thread = find(id)
    if (thread.status !== 'failed' || !thread.stageAttempt || thread.stageAttempt.id !== body.attemptId || thread.benchmark) {
      throw new HttpError(409, 'This stage attempt is no longer eligible for retry')
    }
    save({ ...thread, status: 'queued', restoreAttempt: true }, 'stage.retry_queued', 'Operator queued a stage retry',
      { attemptId: thread.stageAttempt.id })
    requestPump()
    return get(id)
  }

  async function failedPatch(id, attemptId, branch) {
    const thread = find(id)
    const attempt = thread.failedAttempts?.find((candidate) => candidate.id === attemptId)
    if (!attempt?.hasWorkspace) throw new HttpError(404, 'This attempt has no workspace patch')
    const directory = attemptPath(id, attempt.id)
    let repo = join(directory, 'partial')
    if (branch) {
      const selected = attempt.branches?.find(({ stageId }) => stageId === branch)
      if (!selected) throw new HttpError(404, 'This branch has no workspace patch')
      repo = join(directory, 'branches', String(selected.index))
    } else if (!await exists(repo)) {
      if (thread.status !== 'failed' || thread.stageAttempt?.id !== attempt.id) {
        throw new HttpError(409, 'The workspace is being restored. Try the download again shortly.')
      }
      repo = workspacePath(config.dataDir, id)
    }
    return inspectWorkspacePatch(repo, AbortSignal.timeout(45_000)).catch(() => {
      throw new HttpError(422, 'The attempt patch is unavailable or exceeds the patch size limit')
    })
  }

  function spec(id) {
    const thread = find(id)
    if (!thread.specDocuments) throw new HttpError(404, 'This thread has no OpenSpec package')
    return { changeId: changeDirectory(id).split('/').at(-1), documents: thread.specDocuments }
  }

  async function patch(id) {
    const thread = find(id)
    if (thread.status !== 'completed' || !thread.artifact?.changed) throw new HttpError(404, 'This thread has no patch')
    return readFile(patchPath(id))
  }

  async function deliverable(id, path) {
    const thread = find(id)
    if (thread.status !== 'completed' || !thread.artifact?.files?.some((file) => file.path === path)) {
      throw new HttpError(404, 'Deliverable not found')
    }
    try { return await readWorkspaceFile(workspacePath(config.dataDir, id), path) }
    catch { throw new HttpError(404, 'Deliverable is unavailable') }
  }

  async function workspaceChangeset(id, workspaceId) {
    const thread = find(id)
    if (!thread.definition.workspaces?.some((item) => item.id === workspaceId)) throw new HttpError(404, 'This run has no such workspace')
    try { return await workspaces.changeset(thread, workspaceId) }
    catch { throw new HttpError(404, 'This workspace has no changeset yet') }
  }

  requestPump()
  return {
    workspaceChangeset, record: save,
    changes, create, createBenchmark, gate, cancel, get, message, patch, spec, retryDelivery, deliverable,
    respondToInput, retryStage, runAgain, failedPatch,
    getReview, editReview, requestReviewChanges,
    evaluationDefinition: (id) => find(id).definition,
    list: (factoryId) => store.list(factoryId).map((thread) => publicThread(thread)),
    async close() {
      stopping = true
      deliveryController?.abort()
      for (const { controller } of active.values()) controller.abort()
      await Promise.allSettled(tasks)
    },
  }
}

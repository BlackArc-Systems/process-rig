// Messages the operator sends to a workflow while it runs. Each one stays on the thread as a direction, and every
// worker of the run reads it: the running one through its open conversation, a later one in its first prompt.
import { randomUUID } from 'node:crypto'
import { stageIsPrivate } from './workspace-runtime.mjs'

export const canSteer = (thread, conversational) => !conversational && !thread.benchmark && !thread.finalizing &&
  ['queued', 'running'].includes(thread.status)

function currentPrivateStages(thread, config) {
  const { status, stageId } = thread.state
  if (status === 'routing') return []
  return thread.definition.blueprints.find(({ id }) => id === thread.blueprintId).stages
    .filter((stage) => (status === 'parallel' ? stage.parentId === stageId : stage.id === stageId) &&
      stage.kind !== 'behavior' && stageIsPrivate(thread, stage, config)).map(({ id }) => id)
}

/** The stages a new message stays with, because it can be about their private workspace. Empty: the whole run reads it. */
export const privateStagesFor = (thread, config, finished) => currentPrivateStages(thread, config).filter((id) => !finished.has(id))

/** True when the private stage has no worker left to read a message, and a later stage must not see it. */
export const finishingPrivateStage = (thread, config, finished) => thread.state.status !== 'parallel' &&
  currentPrivateStages(thread, config).some((id) => finished.has(id))

const onlyEnds = (to) => to === 'end' || (Array.isArray(to) && to.every(({ stage }) => stage === 'end'))

/** True when the pending gate is the last step: no gate, stage or enclosing scope follows it. */
function endsRun({ definition, blueprintId, state }) {
  const { stages } = definition.blueprints.find(({ id }) => id === blueprintId)
  let stage = stages.find(({ id }) => id === state.stageId)
  let gates = stage.gates.slice((state.gateIndex ?? 0) + 1)
  while (!gates.length && onlyEnds(stage.to)) {
    if (!stage.parentId) return true
    stage = stages.find(({ id }) => id === stage.parentId)
    gates = stage.gates
  }
  return false
}

/** The note of an approval as a message to the workers that follow, or null when there is no note or no later worker. */
export function approvalDirection(thread, gateId, text, config) {
  if (!text || thread.benchmark || endsRun(thread)) return null
  const stages = privateStagesFor(thread, config, new Set())
  return { id: randomUUID(), text, time: new Date().toISOString(), stageId: thread.state.stageId, turn: thread.state.history.length,
    gateId, ...(stages.length && { stages }) }
}

/** What the operator said in a run, for a new run of the same request: messages and gate notes, oldest first. */
export function carriedDirections(thread, events, config) {
  const stages = thread.definition.blueprints.find(({ id }) => id === thread.blueprintId)?.stages
  const notes = events.filter(({ type, data }) => ['gate.approved', 'gate.rejected'].includes(type) && data?.note).map(({ time, data }) => {
    const stage = stages.find(({ id }) => id === data.stageId)
    return { text: data.note, time, stageId: data.stageId, ...(stageIsPrivate(thread, stage, config) && { stages: [stage.id] }) }
  })
  return [...(thread.directions ?? []).filter(({ gateId }) => !gateId), ...notes].sort((left, right) => left.time.localeCompare(right.time))
    .map(({ text, time, stageId, stages: only, earlierRun = thread.id }) =>
      ({ id: randomUUID(), text, time, stageId, turn: 0, earlierRun, ...(only && { stages: only }) }))
}

/**
 * What one worker needs to read the operator's messages.
 * onReceived(direction) runs when a worker takes a message; onFinished() when this worker takes no more.
 */
export function directionsFor(run, stage, { onReceived, onFinished }) {
  const readable = ({ stages }) => !stages || stages.includes(stage.id)
  return {
    earlier() {
      const directions = (run.directions ?? []).filter(readable)
      directions.forEach(onReceived)
      return directions.map(({ text, time }) => ({ text, time }))
    },
    listen(steer) {
      const listener = (direction) => {
        if (!readable(direction)) return
        steer(direction.text)
        onReceived(direction)
      }
      run.listeners.add(listener)
      return () => { if (run.listeners.delete(listener)) onFinished() }
    },
  }
}

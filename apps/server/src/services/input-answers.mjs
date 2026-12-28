// A named worker answers another worker's question (x-blackarc.answerInputWith).
import { stageIsPrivate, stageProviders } from './workspace-runtime.mjs'

export const stageInputLimit = 6
const answersKept = 100

export const answerResult = { name: 'answer', data: 'input.answer', schema: {
  type: 'object', additionalProperties: false, required: ['answer', 'why', 'confidence', 'flag', 'declined'],
  properties: {
    answer: { type: 'string', maxLength: 4_000, description: 'The decision. Empty when declined' },
    why: { type: 'string', maxLength: 1_000, description: 'The rule or fact behind it' },
    confidence: { enum: ['high', 'medium', 'low'], description: 'How sure you are' },
    flag: { type: 'boolean', description: 'True when the operator should look at this' },
    declined: { type: 'boolean', description: 'True when only the operator can answer this' },
  },
} }

/** The worker that may answer for this stage, or null when the question belongs to the operator. */
export function answererFor(stage, thread, config) {
  const id = stage.answerInputWith?.worker
  if (!id || id === stage.worker || stageIsPrivate(thread, stage, config)) return null
  // A question can quote a workspace, so the answer must come from a model profile the workspace allows.
  const providers = stageProviders(stage, config)
  if (providers && !providers.includes(thread.modelSelection?.[id]?.provider)) return null
  return thread.definition.workers.find((worker) => worker.id === id) ?? null
}

export function readAnswer(value) {
  const answer = value.answer.trim()
  return { answer, why: value.why.trim(), confidence: value.confidence,
    flag: value.flag || value.confidence === 'low', declined: value.declined || !answer }
}

/** Why an answer cannot be used, or null when the stage may continue with it. */
export function escalationCause(answer, { pauseWhenFlagged }) {
  if (!answer) return 'failed'
  if (answer.declined) return 'declined'
  return answer.flag && pauseWhenFlagged ? 'flagged' : null
}

/** One entry of run.answers. `turn` places it in the conversation and is not part of the record. */
export function keepAnswer(thread, entry) {
  return [...(thread.answeredInputs ?? []), { ...entry, time: new Date().toISOString(), turn: thread.state.history.length }].slice(-answersKept)
}

export const answerRecords = (thread) => (thread.answeredInputs ?? []).map(({ turn, ...entry }) => entry)

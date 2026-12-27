// Worker stage time limits. A stage has no limit unless one is set. Most specific wins:
// x-blackarc.timeoutMinutes on the stage, then on the worker, then the host default (BSF_WORKER_TIMEOUT_MINUTES).
// 0 at any level means no limit and overrides a less specific value.

export const maxTimeoutMinutes = 10_080 // one week

export const validTimeoutMinutes = (value) => Number.isInteger(value) && value >= 0 && value <= maxTimeoutMinutes

export function stageTimeLimit(stage, worker, hostDefault) {
  const minutes = stage?.timeoutMinutes ?? worker?.timeoutMinutes ?? hostDefault ?? 0
  return minutes > 0 ? minutes : null
}

export class StageTimeLimitError extends Error {
  constructor(minutes) {
    super('The worker reached its time limit of ' + minutes + (minutes === 1 ? ' minute.' : ' minutes.'))
    this.name = 'TimeoutError'
    this.minutes = minutes
  }
}

// The stage signal: the caller's cancel signal plus an optional time limit. Cancel still aborts at once.
// Uses setTimeout (not AbortSignal.timeout) so the clock can be faked in tests.
export function stageDeadline(signal, minutes) {
  if (!minutes) return { signal, clear() {} }
  const limit = new AbortController()
  const timer = setTimeout(() => limit.abort(new StageTimeLimitError(minutes)), minutes * 60_000)
  timer.unref?.()
  return { signal: AbortSignal.any([signal, limit.signal]), clear: () => clearTimeout(timer) }
}

// BSF_WORKER_TIMEOUT_MINUTES: unset or 0 means no host default.
export function readWorkerTimeout(env) {
  const raw = env.BSF_WORKER_TIMEOUT_MINUTES
  if (raw === undefined || raw === '') return null
  const minutes = Number(raw)
  if (!/^\d+$/.test(raw) || !validTimeoutMinutes(minutes)) {
    throw new Error('BSF_WORKER_TIMEOUT_MINUTES must be 0 (no limit) or a whole number of minutes up to ' + maxTimeoutMinutes)
  }
  return minutes || null
}

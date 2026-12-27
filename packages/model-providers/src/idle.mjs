// Idle timeout for one model request. It is not a cap on total time: the timer restarts whenever the
// provider sends bytes, so a long streaming answer is never cut. It only ends a request that has gone silent.

export const defaultModelIdleMinutes = 10
const maxModelIdleMinutes = 1440

// BSF_MODEL_IDLE_TIMEOUT_MINUTES: 1 to 1440, default 10. It cannot be turned off, so a hung connection cannot hang a stage forever.
export function readModelIdleTimeout(env) {
  const raw = env.BSF_MODEL_IDLE_TIMEOUT_MINUTES
  if (raw === undefined || raw === '') return defaultModelIdleMinutes * 60_000
  const minutes = Number(raw)
  if (!/^\d+$/.test(raw) || minutes < 1 || minutes > maxModelIdleMinutes) {
    throw new Error('BSF_MODEL_IDLE_TIMEOUT_MINUTES must be a whole number of minutes from 1 to ' + maxModelIdleMinutes)
  }
  return minutes * 60_000
}

export class ModelIdleError extends Error {
  constructor(provider, ms) {
    const minutes = Math.round(ms / 60_000)
    super('Model provider ' + provider + ' sent no data for ' +
      (ms >= 60_000 ? minutes + (minutes === 1 ? ' minute' : ' minutes') : Math.round(ms / 1000) + ' seconds'))
    this.name = 'ModelIdleError'
  }
}

// Returns a signal that aborts when the caller's signal does or when touch() has not been called for ms.
// Uses setTimeout so tests can fake the clock.
export function idleWatch(signal, ms, provider) {
  const idle = new AbortController()
  let timer
  const touch = () => {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(new ModelIdleError(provider, ms)), ms)
    timer.unref?.()
  }
  touch()
  const combined = signal ? AbortSignal.any([signal, idle.signal]) : idle.signal
  return { signal: combined, touch, clear: () => clearTimeout(timer) }
}

// Reads a response body chunk by chunk, restarting the idle timer on each one. Throws the abort reason on abort.
export async function* watchedBody(body, watch) {
  try {
    for await (const chunk of body) {
      watch.touch()
      yield chunk
    }
  } catch (error) {
    watch.signal.throwIfAborted()
    throw error
  }
}

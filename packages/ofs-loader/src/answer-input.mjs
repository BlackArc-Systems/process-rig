// x-blackarc.answerInputWith: the worker that answers request_input, on the factory or on one worker stage.
const invalid = (location) => new Error(location + ': x-blackarc.answerInputWith must be a worker ID, operator, or { worker, pauseWhenFlagged }')

/** { worker, pauseWhenFlagged }, or undefined when questions go to the operator. */
export function readAnswerSetting(value, location, workers) {
  if (value === undefined || value === 'operator') return undefined
  const setting = typeof value === 'string' ? { worker: value } : value
  if (!setting || typeof setting !== 'object' || Array.isArray(setting) || typeof setting.worker !== 'string' || !setting.worker ||
      Object.keys(setting).some((key) => !['worker', 'pauseWhenFlagged'].includes(key)) ||
      !['undefined', 'boolean'].includes(typeof setting.pauseWhenFlagged)) throw invalid(location)
  if (!workers.has(setting.worker)) throw new Error(location + ': x-blackarc.answerInputWith names unknown worker ' + setting.worker)
  return { worker: setting.worker, pauseWhenFlagged: setting.pauseWhenFlagged !== false }
}

/** Shared factories rename their workers, so the name in the setting is renamed the same way. */
export function renameAnswerWorker(extension, rename) {
  const setting = extension?.answerInputWith
  const worker = typeof setting === 'string' ? setting : setting?.worker
  if (typeof worker !== 'string' || setting === 'operator') return extension
  const renamed = rename(worker)
  return { ...extension, answerInputWith: typeof setting === 'string' ? renamed : { ...setting, worker: renamed } }
}

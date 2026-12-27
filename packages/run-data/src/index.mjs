// Run data: the typed records stages pass to each other. Never updated: a second save is version 2.
import { compileSchema, schemaErrors } from '../../behaviors/src/manifest.mjs'

export const recordLimit = 1024 * 1024

export class RunDataMissing extends Error {
  constructor(message) {
    super(message)
    this.name = 'RunDataMissing'
  }
}

export function pointerGet(value, path = '') {
  if (!path) return value
  let current = value
  for (const raw of path.slice(1).split('/')) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~')
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return undefined
    current = current[key]
  }
  return current
}

const compiled = new WeakMap()
function checker(schema) {
  if (!compiled.has(schema)) compiled.set(schema, compileSchema(schema, 'Stage data schema'))
  return compiled.get(schema)
}

export function createRunData(store) {
  function read(threadId, name, { version } = {}) {
    const record = store.data(threadId, name, version)
    if (!record) throw new RunDataMissing('No stage data ' + name + (version ? ' version ' + version : '') + ' in this thread')
    return record
  }
  return {
    save(threadId, name, value, { schema, ...meta } = {}) {
      const text = JSON.stringify(value)
      if (text === undefined) throw new Error(name + ': stage data must be JSON')
      if (Buffer.byteLength(text) > recordLimit) throw new Error(name + ': stage data exceeds 1 MiB')
      if (schema) {
        const check = checker(schema)
        if (!check(value)) throw new Error(name + ' does not match its schema: ' + schemaErrors(check))
      }
      const version = store.insertData({ ...meta, threadId, name, text, producer: meta.producer ?? 'behavior' })
      return read(threadId, name, { version })
    },
    read,
    find: (threadId, name, version) => store.data(threadId, name, version),
    // Resolve a { from, path, version } reference to a value. Missing data or a missing path throws.
    resolve(threadId, reference) {
      const record = read(threadId, reference.from, { version: reference.version })
      const value = pointerGet(record.value, reference.path ?? '')
      if (value === undefined) throw new RunDataMissing(reference.from + ' has no value at ' + reference.path)
      return value
    },
    cached: (threadId, name, digest, inputsDigest) => store.cachedData(threadId, name, digest, inputsDigest),
    list: (threadId) => store.listData(threadId),
  }
}

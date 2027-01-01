import { readdir } from 'node:fs/promises'
import { openCredentialFile } from './credential-file.mjs'
import { ProviderCredentialError } from './provider-credentials.mjs'

const directory = new URL('../connection-adapters/', import.meta.url)

function isObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export async function openIntegrationSettings(config) {
  const files = await readdir(directory, { withFileTypes: true })
  const modules = await Promise.all(files
    .filter((file) => file.isFile() && /^[a-z][a-z0-9-]*\.mjs$/.test(file.name))
    .map(async ({ name }) => [name.slice(0, -4), (await import(new URL(name, directory))).default(config)]))
  const adapters = new Map(modules)
  const file = await openCredentialFile(config.dataDir, 'integration-credentials.json', 'BlackArc integration credentials v1')
  let saved = file.value ?? {}
  if (!isObject(saved)) throw new Error('Integration credential vault has invalid records')
  for (const adapter of adapters.values()) adapter.validate?.(saved)

  function activate() {
    for (const adapter of adapters.values()) adapter.activate(saved)
  }

  function list() {
    return Object.fromEntries([...adapters].map(([id, adapter]) => [id, adapter.list(saved)]))
  }

  let pending = Promise.resolve()
  function update(kind, operation) {
    const adapter = adapters.get(kind)
    if (!adapter) throw new ProviderCredentialError(404, 'Connection adapter not found')
    const task = pending.then(async () => {
      const next = { ...saved }
      await operation(adapter, next)
      const secrets = [...adapters.values()].flatMap((entry) => entry.credentials?.(next) ?? []).filter(Boolean)
      for (const entry of adapters.values()) entry.checkUpdate?.(next, secrets)
      try {
        await file.save(next)
      } catch {
        throw new ProviderCredentialError(503, 'Could not save integration settings')
      }
      saved = next
      activate()
      return list()
    })
    pending = task.catch(() => {})
    return task
  }

  function put(kind, body) {
    return update(kind, (adapter, next) => {
      if (!isObject(body)) throw new ProviderCredentialError(400, 'Provide integration settings')
      return adapter.put(next, body)
    })
  }

  activate()
  return { list, put, remove: (kind) => update(kind, (adapter, next) => adapter.remove(next)) }
}

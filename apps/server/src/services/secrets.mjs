import { secretName } from '../../../../packages/secrets/src/index.mjs'
import { openCredentialFile, validKey } from './credential-file.mjs'
import { ProviderCredentialError } from './provider-credentials.mjs'

const maxSecrets = 200

// The Settings side of the shared secrets: an encrypted file, loaded into the live lookup every factory uses.
export async function openSecrets(dataDir, secrets) {
  const file = await openCredentialFile(dataDir, 'secrets.json', 'BlackArc shared secrets v1')
  for (const [name, value] of Object.entries(file.value ?? {})) {
    if (!secretName.test(name) || !validKey(value)) throw new Error('The secrets file has invalid records')
    secrets.managed.set(name, value)
  }

  let queue = Promise.resolve()
  function change(edit) {
    const task = queue.then(async () => {
      const next = new Map(secrets.managed)
      edit(next)
      try { await file.save(Object.fromEntries(next)) }
      catch { throw new ProviderCredentialError(503, 'Could not save the secret') }
      secrets.managed.clear()
      for (const [name, value] of next) secrets.managed.set(name, value)
      return list()
    })
    queue = task.catch(() => {})
    return task
  }
  function list() {
    return { secrets: [...secrets.managed.keys()].sort().map((name) => ({ name })) }
  }

  return {
    list,
    put(name, value) {
      if (!secretName.test(name) || name.startsWith('BSF_')) {
        throw new ProviderCredentialError(400, 'Use capital letters, numbers and underscores for the key. BSF_ names are reserved.')
      }
      if (!validKey(value)) throw new ProviderCredentialError(400, 'Enter a value of up to 4,096 characters with no spaces')
      return change((next) => {
        if (!next.has(name) && next.size >= maxSecrets) throw new ProviderCredentialError(409, 'The secrets list is full')
        next.set(name, value)
      })
    },
    remove(name) {
      return change((next) => {
        if (!next.delete(name)) throw new ProviderCredentialError(404, 'Secret not found')
      })
    },
  }
}

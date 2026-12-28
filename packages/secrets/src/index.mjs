// One place to look up a secret by name. Values saved in Settings win over the host environment, and every
// lookup is live, so a saved or removed secret takes effect on the next call without a restart.
export const secretName = /^[A-Z][A-Z0-9_]{0,63}$/
const reference = /\{\{secrets\.([A-Z][A-Z0-9_]{0,63})\}\}/g

export function createSecrets(env = {}) {
  const managed = new Map()
  const get = (name) => managed.get(name) ?? (typeof env[name] === 'string' && env[name] ? env[name] : undefined)
  return {
    managed,
    get,
    require(name) {
      const value = get(name)
      if (!value?.trim()) throw new Error('Add the secret ' + name + ' in Settings, or set it on the host')
      if (/[^\x20-\x7e]/.test(value)) throw new Error('The secret ' + name + ' has characters that cannot be sent')
      return value
    },
  }
}

/** True when every {{ }} in the text is a well-formed {{secrets.NAME}} reference. */
export function validSecretTemplate(text) {
  return !/\{\{|\}\}/.test(text.replace(reference, ''))
}

/** Replaces each {{secrets.NAME}} and returns the values used, so the caller can redact them from what comes back. */
export function fillSecrets(text, secrets) {
  const used = []
  const filled = text.replace(reference, (_match, name) => {
    const value = secrets.require(name)
    used.push(value)
    return value
  })
  return { text: filled, used }
}

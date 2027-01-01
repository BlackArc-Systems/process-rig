import { validKey } from '../services/credential-file.mjs'
import { ProviderCredentialError } from '../services/provider-credentials.mjs'

export default function composioAdapter(config) {
  const environment = config.composio
  return {
    validate(saved) {
      if (saved.composio !== undefined && !validKey(saved.composio)) throw new Error('Invalid stored Composio key')
    },
    activate(saved) {
      config.composio = saved.composio ? { ...environment, apiKey: saved.composio } : environment
    },
    credentials(saved) { return [saved.composio, environment?.apiKey] },
    list(saved) {
      return {
        configured: Boolean(config.composio?.apiKey),
        credential: saved.composio ? 'managed' : environment?.apiKey ? 'environment' : null,
      }
    },
    put(next, body) {
      if (Object.keys(body).length !== 1 || !Object.hasOwn(body, 'apiKey') || !validKey(body.apiKey)) {
        throw new ProviderCredentialError(400, 'Enter a valid Composio API key')
      }
      next.composio = body.apiKey
    },
    remove(next) { delete next.composio },
  }
}

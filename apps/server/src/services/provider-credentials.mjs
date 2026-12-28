import { openCredentialFile, validKey } from './credential-file.mjs'
import { plainHttpAllowed } from '../../../../packages/model-providers/src/address.mjs'
import { builtinCredentialTemplates, providerId, validModelId } from '../../../../packages/model-providers/src/config.mjs'

const maxAliases = 32
const accountIds = new Set(['claude-account', 'chatgpt-account'])

export class ProviderCredentialError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function canUseTemplate(profile) {
  if (profile.type === 'chatgpt-plan') return false
  try {
    const url = new URL(profile.baseUrl)
    return !url.username && !url.password && !url.search && !url.hash &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  } catch {
    return false
  }
}

// An address typed in Settings. A bare host gets /v1, which LiteLLM, Ollama and vLLM all serve.
function customAddress(value) {
  let url
  try { url = new URL(String(value).trim()) } catch { url = null }
  if (!url || url.username || url.password || url.search || url.hash || url.href.length > 500 ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && plainHttpAllowed(url.hostname)))) {
    throw new ProviderCredentialError(400, 'Enter the server address, such as http://my-server:4000. Public servers need https.')
  }
  return (url.pathname === '/' ? url.origin + '/v1' : url.href).replace(/\/+$/, '')
}

function validLabel(value) {
  return typeof value === 'string' && value.trim() && value.length <= 80 && !/[\x00-\x1f\x7f]/.test(value)
}

function readRecords(records = []) {
  if (!Array.isArray(records) || records.length > maxAliases || records.some((record) =>
    !record || typeof record.id !== 'string' || !providerId.test(record.id) ||
    typeof record.template !== 'string' || !providerId.test(record.template) || !validLabel(record.label) ||
    typeof record.baseUrl !== 'string' || typeof record.type !== 'string' ||
    (record.template === 'builtin-compatible' && record.apiKey === undefined ? false : !validKey(record.apiKey)) ||
    (record.defaultModel !== undefined && !validModelId(record.defaultModel)))) {
    throw new Error('Provider credential vault has invalid records')
  }
  const result = new Map(records.map((record) => [record.id, record]))
  if (result.size !== records.length) throw new Error('Provider credential vault has duplicate records')
  return result
}

export async function openProviderCredentials(dataDir, modelConfig, onChanged = () => {}, accounts = null) {
  modelConfig ??= { profiles: new Map(), roleModels: {}, roleProviders: {} }
  const profiles = modelConfig.profiles
  const baseProfiles = new Map(profiles)
  const baseDefault = modelConfig.defaultProvider
  const templates = new Map([
    ...builtinCredentialTemplates().filter(({ id }) => !baseProfiles.has(id)).map((profile) => [profile.id, profile]),
    ...[...baseProfiles].filter(([, profile]) => canUseTemplate(profile)),
  ])
  const file = await openCredentialFile(dataDir, 'provider-credentials.json', 'BlackArc provider credentials v1')
  let records = readRecords(file.value)

  const managed = new Set()
  function activeTemplate(record) {
    const template = templates.get(record.template)
    return !baseProfiles.has(record.id) && (template?.custom || template?.baseUrl === record.baseUrl) && template?.type === record.type
      ? template
      : null
  }
  function activate() {
    for (const id of managed) profiles.delete(id)
    managed.clear()
    for (const record of records.values()) {
      const template = activeTemplate(record)
      if (!template) continue
      const defaultModel = record.defaultModel ?? template.defaultModel
      const models = [...new Set([...(defaultModel ? [defaultModel] : []), ...template.models])]
      profiles.set(record.id, { ...template, id: record.id, label: record.label, baseUrl: record.baseUrl, apiKey: record.apiKey, configured: true, defaultModel, models })
      managed.add(record.id)
    }
    for (const profile of accounts?.profiles() ?? []) {
      if (baseProfiles.has(profile.id)) continue
      profiles.set(profile.id, profile)
      managed.add(profile.id)
    }
    // The host setting wins, then the remembered choice, so adding a provider never moves workers to it.
    const remembered = accounts?.defaultProvider()
    modelConfig.defaultProvider = baseDefault ?? (profiles.has(remembered) ? remembered : profiles.keys().next().value)
    onChanged(profiles.size ? modelConfig : null)
  }
  function publicConnection(record) {
    return {
      id: record.id,
      template: record.template,
      label: record.label,
      type: record.type,
      configured: Boolean(activeTemplate(record)),
      ...(templates.get(record.template)?.custom && { baseUrl: record.baseUrl }),
    }
  }
  function list() {
    return {
      templates: [...templates.values()].map(({ id, label, type, defaultModel, custom }) => ({ id, label, type, defaultModel, ...(custom && { custom }) })),
      connections: [...records.values()].map(publicConnection),
    }
  }

  let queue = Promise.resolve()
  function schedule(operation) {
    const task = queue.then(operation)
    queue = task.catch(() => {})
    return task
  }
  async function persist(next) {
    try {
      await file.save([...next.values()])
    } catch {
      throw new ProviderCredentialError(503, 'Could not save provider credentials')
    }
    records = next
    activate()
    await accounts?.rememberDefault(modelConfig.defaultProvider)
  }
  function setDefault(id) {
    return schedule(async () => {
      if (baseDefault) throw new ProviderCredentialError(409, 'The default provider is set on the host')
      if (typeof id !== 'string' || !profiles.has(id)) throw new ProviderCredentialError(404, 'Model provider not found')
      await accounts?.rememberDefault(id)
      activate()
    })
  }

  function put(input) {
    return schedule(async () => {
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).some((field) => !['id', 'template', 'label', 'apiKey', 'baseUrl', 'defaultModel'].includes(field))) {
        throw new ProviderCredentialError(400, 'Provide a connection name, a provider template, and an API key')
      }
      const { id, apiKey } = input
      const custom = templates.get(input.template ?? records.get(id)?.template)?.custom
      if (typeof id !== 'string' || !providerId.test(id) || !(validKey(apiKey) || (custom && apiKey === undefined))) {
        throw new ProviderCredentialError(400, 'Invalid connection name or API key')
      }
      if (baseProfiles.has(id) || templates.has(id) || accountIds.has(id)) throw new ProviderCredentialError(409, 'A provider template already has this name')
      const prior = records.get(id)
      if (!prior && records.size >= maxAliases) throw new ProviderCredentialError(409, 'The provider vault has reached its connection limit')
      const templateId = input.template ?? prior?.template
      if (prior && templateId !== prior.template) throw new ProviderCredentialError(409, 'A connection cannot change provider templates')
      const template = typeof templateId === 'string' && templates.get(templateId)
      if (!template) throw new ProviderCredentialError(400, 'Select a server-configured provider template')
      if (input.baseUrl !== undefined && !custom) throw new ProviderCredentialError(400, 'This provider has a fixed address')
      const baseUrl = custom ? input.baseUrl === undefined && prior ? prior.baseUrl : customAddress(input.baseUrl) : template.baseUrl
      const label = input.label ?? prior?.label ?? id
      const secrets = [apiKey, ...[...profiles.values()].map((profile) => profile.apiKey)].filter(Boolean)
      if (!validLabel(label) || secrets.some((secret) => id.includes(secret) || label.includes(secret))) {
        throw new ProviderCredentialError(400, 'Invalid provider connection label')
      }
      const defaultModel = input.defaultModel ?? prior?.defaultModel ?? template.defaultModel
      if (defaultModel !== undefined && (!validModelId(defaultModel) || defaultModel === 'auto' ||
          secrets.some((secret) => defaultModel.includes(secret)))) throw new ProviderCredentialError(400, 'Enter a valid default model ID')
      const record = { id, template: template.id, label: label.trim(), type: template.type, baseUrl, apiKey, defaultModel }
      const next = new Map(records)
      next.set(id, record)
      await persist(next)
      return publicConnection(record)
    })
  }

  function remove(id) {
    return schedule(async () => {
      const record = records.get(id)
      if (!record) throw new ProviderCredentialError(404, 'Managed provider connection not found')
      const next = new Map(records)
      next.delete(id)
      await persist(next)
      return { ...publicConnection(record), configured: false }
    })
  }

  activate()
  return { put, remove, list, setDefault,
    async refresh() { activate(); await accounts?.rememberDefault(modelConfig.defaultProvider) } }
}

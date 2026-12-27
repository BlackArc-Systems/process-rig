import Ajv from 'ajv'
import { normalizeStages, normalizeWriteBinding, writeKey, writeTools } from './writes.mjs'

const endpoint = 'https://backend.composio.dev/api/v3.1/'
const accountIdPattern = /^ca_[a-zA-Z0-9_-]{2,128}$/
const maxResponseBytes = 256 * 1024
const maxOutputBytes = 32 * 1024
const jsonSchema = new Ajv({ strict: false, ownProperties: true, validateFormats: false, addUsedSchema: false })
const secrets = /^(?:authorization|(?:access|refresh|oauth|oauth_access|bearer|link|id)[_-]?token|(?:client|api)[_-]?secret|api[_-]?key|password|credentials?)$/i

const readTools = Object.freeze({
  GITHUB_GET_A_PULL_REQUEST: 'github',
  GITHUB_GET_A_REPOSITORY: 'github',
  GITHUB_GET_A_REPOSITORY_README: 'github',
  GITHUB_LIST_PULL_REQUESTS: 'github',
  GITHUB_LIST_REPOSITORY_ISSUES: 'github',
  JIRA_GET_ISSUE: 'jira',
  JIRA_GET_PROJECT: 'jira',
  GMAIL_FETCH_EMAILS: 'gmail',
  GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID: 'gmail',
  GOOGLECALENDAR_FIND_FREE_SLOTS: 'googlecalendar',
  GOOGLESHEETS_BATCH_GET: 'googlesheets',
  LINEAR_LIST_ISSUES_BY_TEAM_ID: 'linear',
  LINEAR_LIST_LINEAR_ISSUES: 'linear',
  SLACK_FETCH_CONVERSATION_HISTORY: 'slack',
  SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION: 'slack',
  SLACK_LIST_CONVERSATIONS: 'slack',
  TWILIO_LIST_MESSAGE: 'twilio',
})

export { composioWriteTools, hasOptedOut, writeApproval } from './writes.mjs'
export const composioReadTools = Object.freeze(Object.keys(readTools))

const isObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const validUser = (value) => typeof value === 'string' && /^[\w.@:-]{1,128}$/.test(value)
const validVersion = (value) => typeof value === 'string' && /^[\w.-]{1,64}$/.test(value)

function abortAfter(signal) {
  const timeout = AbortSignal.timeout(15_000)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function request(config, path, signal, body) {
  if (typeof config?.apiKey !== 'string' || !config.apiKey.trim()) {
    throw new Error('Set BSF_COMPOSIO_API_KEY before using Composio')
  }
  const deadline = abortAfter(signal)
  let response
  try {
    const fetchImpl = config.fetchImpl ?? fetch
    response = await fetchImpl(new URL(path, endpoint), {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        'x-api-key': config.apiKey,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
      signal: deadline,
      redirect: 'error',
    })
  } catch {
    deadline.throwIfAborted()
    throw new Error('Could not connect to Composio')
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw Object.assign(new Error('Composio returned HTTP ' + response.status), { notSent: response.status < 500 })
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > maxResponseBytes) throw new Error('Composio response exceeded its size limit')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('Composio returned an invalid JSON response')
  }
}

function redact(value, apiKey, depth = 0) {
  if (depth > 20) return '[maximum depth]'
  if (typeof value === 'string') {
    return value.replaceAll(apiKey, '[redacted]')
      .replace(/\bBearer +[^\s"'<>]+/gi, 'Bearer [redacted]')
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, apiKey, depth + 1))
  if (isObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [
      key.replaceAll(apiKey, '[redacted]'),
      secrets.test(key) ? '[redacted]' : redact(child, apiKey, depth + 1),
    ]))
  }
  return value
}

function accountId(id) {
  if (typeof id !== 'string' || !accountIdPattern.test(id)) throw new Error('Invalid Composio connected account ID')
  return id
}

async function getAccount(config, id, signal) {
  const account = await request(config, 'connected_accounts/' + accountId(id), signal)
  if (account?.id !== id || typeof account?.toolkit?.slug !== 'string' || typeof account.status !== 'string') {
    throw new Error('Composio returned unexpected connected account details')
  }
  return account
}

export async function listComposioAccounts(config, ids, signal) {
  if (!Array.isArray(ids) || ids.length > 24) throw new Error('Provide up to 24 bound Composio account IDs')
  return Promise.all([...new Set(ids)].map(async (id) => {
    const account = await getAccount(config, id, signal)
    return {
      id: account.id,
      toolkit: account.toolkit.slug,
      status: account.auth_config?.is_disabled ? 'DISABLED' : account.status,
      alias: typeof account.alias === 'string' ? redact(account.alias.slice(0, 160), config.apiKey) : null,
    }
  }))
}

export async function createComposioAuthLink(config, { authConfigId, userId }, signal) {
  if (typeof authConfigId !== 'string' || !/^ac_[a-zA-Z0-9_-]{2,128}$/.test(authConfigId) || !validUser(userId)) {
    throw new Error('Provide a valid Composio auth configuration ID and user ID')
  }
  const link = await request(config, 'connected_accounts/link', signal, {
    auth_config_id: authConfigId,
    user_id: userId,
  })
  let redirect
  try {
    redirect = new URL(link?.redirect_url)
  } catch {
    throw new Error('Composio returned an invalid authentication link')
  }
  if (redirect.protocol !== 'https:' || redirect.username || redirect.password ||
      !Number.isFinite(Date.parse(link.expires_at))) {
    throw new Error('Composio returned an invalid authentication link')
  }
  return { url: redirect.href, expiresAt: link.expires_at, connectedAccountId: accountId(link.connected_account_id) }
}

export function normalizeComposioBindings(bindings) {
  if (!Array.isArray(bindings) || bindings.length > 24) throw new Error('A factory can bind up to 24 Composio tools')
  const seen = new Set()
  return bindings.map((binding) => {
    const write = binding?.access === 'write'
    const keys = ['slug', 'connectedAccountId', 'userId', 'version', 'access', 'stages', ...(write ? ['fields', 'fixed', 'approval'] : [])]
    if (!isObject(binding) || ![undefined, 'read', 'write'].includes(binding.access) ||
        Object.keys(binding).some((key) => !keys.includes(key)) ||
        typeof binding.slug !== 'string' || !Object.hasOwn(write ? writeTools : readTools, binding.slug)) {
      throw new Error('A Composio binding must use an approved ' + (write ? 'write' : 'read-only') + ' tool slug and connected account')
    }
    const policy = write ? normalizeWriteBinding(binding) : { access: 'read', stages: normalizeStages(binding.stages) }
    const scopes = (policy.stages ?? ['*']).map((stage) => binding.slug + ' ' + stage)
    if (scopes.some((scope) => seen.has(scope)) || seen.has(binding.slug + ' *') ||
        (!policy.stages && [...seen].some((scope) => scope.startsWith(binding.slug + ' ')))) {
      throw new Error('A Composio tool can only be bound once per stage')
    }
    for (const scope of scopes) seen.add(scope)
    if ((binding.userId !== undefined && !validUser(binding.userId)) ||
        (binding.version !== undefined && !validVersion(binding.version))) {
      throw new Error('A Composio binding has an invalid user ID or tool version')
    }
    return { slug: binding.slug, connectedAccountId: accountId(binding.connectedAccountId),
      userId: binding.userId, version: binding.version ?? 'latest', ...policy }
  })
}

/** Bindings a stage can use. Definitions saved before access levels existed hold read bindings only. */
export function composioBindingsFor(bindings = [], stage) {
  return bindings.filter(({ stages }) => !stages || stages.includes(stage))
}

function writeParameters(slug, parameters, { fields, fixed }) {
  if ([...fields, ...Object.keys(fixed)].some((name) => !Object.hasOwn(parameters.properties, name))) {
    throw new Error('The ' + slug + ' binding names an argument this tool version does not accept')
  }
  return {
    ...parameters, additionalProperties: false,
    properties: Object.fromEntries(fields.map((name) => [name, parameters.properties[name]])),
    required: (parameters.required ?? []).filter((name) => fields.includes(name)),
  }
}

/**
 * Loads normalized bindings. Write bindings need `writes`, which supplies `check(binding)` for the standing
 * approval and `reserve`/`release` to keep each write from running twice.
 */
export async function loadComposioTools(config, bindings = [], signal, writes) {
  const accounts = new Map()
  return Promise.all(bindings.map(async (binding) => {
    const { slug, connectedAccountId, userId, version = 'latest', access, fixed } = binding
    const write = access === 'write'
    const check = write ? writes?.check(binding) : null
    if (write && !check) throw new Error('This Composio write has no approval in this run')
    if (!accounts.has(connectedAccountId)) accounts.set(connectedAccountId, getAccount(config, connectedAccountId, signal))
    const account = await accounts.get(connectedAccountId)
    const toolkit = write ? writeTools[slug].toolkit : readTools[slug]
    if (account.status !== 'ACTIVE' || account.auth_config?.is_disabled || account.toolkit.slug !== toolkit ||
        (userId && account.user_id && userId !== account.user_id)) {
      throw new Error('Bound Composio account must be active and match its tool and configured user')
    }
    const metadata = await request(config, 'tools/' + slug + '?version=' + encodeURIComponent(version), signal)
    const parameters = metadata?.input_parameters
    if (metadata?.slug !== slug || metadata.toolkit?.slug !== toolkit || !validVersion(metadata.version) ||
        !isObject(parameters) || parameters.type !== 'object' || !isObject(parameters.properties) ||
        typeof metadata.description !== 'string') {
      throw new Error('Composio returned an incompatible tool definition')
    }
    const offered = write ? writeParameters(slug, parameters, binding) : parameters
    let validate
    let validateOffered
    try {
      validate = jsonSchema.compile(parameters)
      validateOffered = write ? jsonSchema.compile(offered) : validate
    } catch {
      throw new Error('Composio returned an incompatible tool schema')
    }
    return {
      access: write ? 'write' : 'read',
      definition: { type: 'function', function: {
        name: slug, description: redact(metadata.description.slice(0, 1_000), config.apiKey), parameters: offered,
      } },
      async execute(args, executionSignal = signal) {
        const sent = write ? { ...args, ...fixed } : args
        if (!isObject(args) || Buffer.byteLength(JSON.stringify(sent)) > 24 * 1024 || !validateOffered(args) || !validate(sent)) {
          throw new Error('Arguments did not match the Composio tool schema')
        }
        const key = write && writeKey(slug, sent)
        if (write) {
          check(args)
          writes.reserve(binding, key, sent)
        }
        let result
        try {
          result = await request(config, 'tools/execute/' + slug, executionSignal, {
            connected_account_id: connectedAccountId,
            user_id: userId,
            version: metadata.version,
            arguments: sent,
          })
          if (result?.successful !== true) {
            throw Object.assign(new Error('The Composio tool reported an unsuccessful execution'), { notSent: result?.successful === false })
          }
        } catch (error) {
          if (!write) throw error
          if (error.notSent) {
            writes.release(binding, key)
            throw error
          }
          throw new Error('The write may have gone through. Do not repeat it. Ask the operator to check the connected account')
        }
        const output = JSON.stringify(redact(result.data ?? null, config.apiKey))
        if (Buffer.byteLength(output) > maxOutputBytes) {
          if (write) return JSON.stringify({ completed: true, note: 'The response was too large to show.' })
          throw new Error('Composio tool output exceeded the model context limit')
        }
        return output
      },
    }
  }))
}

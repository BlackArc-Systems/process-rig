import Ajv from 'ajv'
import { createSecrets, fillSecrets, validSecretTemplate } from '../../secrets/src/index.mjs'

const keyPattern = /^[a-z][a-z0-9_]{0,47}$/
const maximumResponse = 64 * 1024
const reservedHeaders = /^(?:host|connection|content-type|content-length|transfer-encoding)$/i

// System error codes for a call that never got an answer, by plain reason.
const noAnswerCodes = {
  timeout: ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'],
  refused: ['ECONNREFUSED'],
  dns: ['ENOTFOUND', 'EAI_AGAIN', 'EAI_NODATA', 'EAI_NONAME'],
  unreachable: ['EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ENETDOWN', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'],
}

/** Why a call got no answer (timeout, refused, dns, unreachable), or null when the tool answered or the error is something else. */
export function noAnswerReason(error) {
  if (error?.name === 'TimeoutError') return 'timeout'
  const code = error?.cause?.code ?? error?.code
  for (const [reason, codes] of Object.entries(noAnswerCodes)) if (codes.includes(code)) return reason
  return null
}

export function normalizeHttpToolIds(ids = []) {
  if (!Array.isArray(ids) || ids.length > 16 || new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== 'string' || !keyPattern.test(id))) {
    throw new Error('customTools must list up to 16 unique HTTP tool IDs')
  }
  return ids
}

function readHeaders(id, headers = {}) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers) || Object.keys(headers).length > 8 ||
      Object.entries(headers).some(([name, value]) => !/^[A-Za-z0-9-]{1,64}$/.test(name) || reservedHeaders.test(name) ||
        typeof value !== 'string' || !/^[\x20-\x7e]{1,1000}$/.test(value) || !validSecretTemplate(value))) {
    throw new Error('HTTP tool ' + id + ': headers must be plain text, with secrets written as {{secrets.NAME}}')
  }
  return Object.entries(headers)
}

// Without a live secrets lookup, a missing token fails here. With one, it fails on the call that needs it.
export function readHttpTools(env, secrets) {
  const raw = JSON.parse(env.BSF_HTTP_TOOLS || '{}')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('BSF_HTTP_TOOLS must be a JSON object')
  const ajv = new Ajv({ strict: false, validateFormats: false })
  const tools = new Map()
  for (const id of normalizeHttpToolIds(Object.keys(raw))) {
    const { url: address, description, parameters, tokenEnv, headers, automationSafe } = raw[id] ?? {}
    const url = new URL(address)
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) ||
      url.username || url.password || url.hash || url.search) {
      throw new Error('HTTP tool ' + id + ' requires a fixed HTTPS or loopback HTTP endpoint')
    }
    if (typeof description !== 'string' || !description.trim() || description.length > 1000 ||
        !parameters || parameters.type !== 'object' || typeof parameters.properties !== 'object') {
      throw new Error('HTTP tool ' + id + ' needs a description and an object parameters schema')
    }
    if (tokenEnv !== undefined && (typeof tokenEnv !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(tokenEnv) || (!secrets && !env[tokenEnv]))) {
      throw new Error('Set the token environment variable for HTTP tool ' + id)
    }
    tools.set(id, { url, description, parameters, automationSafe: automationSafe === true, tokenEnv,
      headers: readHeaders(id, headers), secrets: secrets ?? createSecrets(env), valid: ajv.compile(parameters) })
  }
  return tools
}

function requestHeaders(tool) {
  const token = tool.tokenEnv ? tool.secrets.require(tool.tokenEnv) : null
  const filled = tool.headers.map(([name, value]) => [name, fillSecrets(value, tool.secrets)])
  return {
    headers: { ...Object.fromEntries(filled.map(([name, { text }]) => [name, text])), ...(token && { Authorization: 'Bearer ' + token }) },
    credentials: [token, ...filled.flatMap(([, { used }]) => used)].filter(Boolean),
  }
}

export function bindHttpTools(registry, ids = []) {
  return ids.map((id) => {
    const tool = registry?.get(id)
    if (!tool) throw new Error('HTTP tool is not registered: ' + id)
    return {
      definition: { type: 'function', function: { name: 'http_' + id, description: tool.description, parameters: tool.parameters } },
      async execute(args, signal) {
        if (!tool.valid(args) || Buffer.byteLength(JSON.stringify(args)) > 24 * 1024) {
          throw new Error('The HTTP tool arguments do not match its configured schema')
        }
        const { headers, credentials } = requestHeaders(tool)
        const response = await fetch(tool.url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(args),
        }).catch((error) => {
          // No response came back at all. Mark why, so a caller that allows no answer can tell it from an answer.
          const reason = signal?.aborted ? null : noAnswerReason(error)
          if (reason) error.noAnswer = reason
          throw error
        })
        if (!response.ok) {
          await response.body?.cancel()
          throw new Error('The HTTP tool returned status ' + response.status)
        }
        const chunks = []
        let size = 0
        for await (const chunk of response.body) {
          size += chunk.byteLength
          if (size > maximumResponse) throw new Error('The HTTP tool exceeded its response limit')
          chunks.push(chunk)
        }
        const text = JSON.stringify(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        return credentials.reduce((result, credential) => result.replaceAll(credential, '[redacted]'), text)
      },
    }
  })
}

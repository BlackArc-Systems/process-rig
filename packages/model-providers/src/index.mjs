import { chat, responses } from './openai.mjs'
import { anthropic } from './anthropic.mjs'
import { gemini } from './gemini.mjs'
import { claudeCode } from './claude-code.mjs'
import { chatgptPlan, discoverChatgptPlan } from './chatgpt-plan.mjs'
import { defaultModelIdleMinutes, idleWatch, watchedBody } from './idle.mjs'

const adapters = { openai: chat, 'openai-responses': responses, 'chatgpt-plan': chatgptPlan, 'claude-code': claudeCode, anthropic, gemini }

// idleMs ends a request that sends nothing for that long. It restarts on every chunk, so it never caps total time.
export async function send({ url, headers, body, signal, provider, limit = 512 * 1024, idleMs = defaultModelIdleMinutes * 60_000 }) {
  const payload = body && JSON.stringify(body)
  if (payload && Buffer.byteLength(payload) > 2 * 1024 * 1024) throw new Error('Model request exceeded its size limit')
  const watch = idleWatch(signal, idleMs, provider)
  try {
    let response
    try {
      response = await fetch(url, {
        method: body ? 'POST' : 'GET', signal: watch.signal, redirect: 'error',
        headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }), ...headers },
        body: payload,
      })
    } catch {
      watch.signal.throwIfAborted()
      throw new Error('Could not connect to model provider ' + provider)
    }
    watch.touch()
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Model provider ' + provider + ' returned HTTP ' + response.status)
    }
    const chunks = []
    let size = 0
    for await (const chunk of watchedBody(response.body, watch)) {
      size += chunk.byteLength
      if (size > limit) throw new Error('Model provider response exceeded its size limit')
      chunks.push(chunk)
    }
    try { return JSON.parse(Buffer.concat(chunks)) }
    catch { throw new Error('Model provider returned an invalid JSON response') }
  } finally { watch.clear() }
}

export async function requestModel({ profile, model }, messages, tools, signal, { idleMs } = {}) {
  if (!profile.configured) throw new Error('Set the credentials for model provider ' + profile.id)
  await profile.authorize?.()
  const sendWithIdle = idleMs ? (options) => send({ ...options, idleMs }) : send
  return adapters[profile.type]({ profile, model, messages, tools, signal, send: sendWithIdle, idleMs })
}

export async function discoverModels(profile, signal) {
  if (!profile.configured) throw new Error('Set the credentials for model provider ' + profile.id)
  await profile.authorize?.()
  if (profile.type === 'claude-code') return profile.models
  if (profile.type === 'chatgpt-plan') return discoverChatgptPlan(profile, signal)
  const headers = {}
  if (profile.type === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01'
    if (profile.apiKey) headers['x-api-key'] = profile.apiKey
  } else if (profile.type === 'gemini') {
    if (profile.apiKey) headers['x-goog-api-key'] = profile.apiKey
  } else if (profile.apiKey) headers.Authorization = 'Bearer ' + profile.apiKey

  const results = new Set(profile.models)
  let cursor
  for (let page = 0; page < 5 && results.size < 500; page += 1) {
    const url = new URL(profile.baseUrl + '/models')
    if (profile.type === 'anthropic') {
      url.searchParams.set('limit', '100')
      if (cursor) url.searchParams.set('after_id', cursor)
    } else if (profile.type === 'gemini') {
      url.searchParams.set('pageSize', '100')
      if (cursor) url.searchParams.set('pageToken', cursor)
    }
    const data = await send({ url, headers, signal, provider: profile.id, limit: 4 * 1024 * 1024 })
    const models = profile.type === 'gemini' ? data.models : data.data
    if (!Array.isArray(models)) throw new Error('Model provider returned an unsupported catalog')
    for (const model of models) {
      const id = profile.type === 'gemini' ? model.name?.replace(/^models\//, '') : model.id
      if (profile.type === 'gemini' && !model.supportedGenerationMethods?.includes('generateContent')) continue
      if (typeof id === 'string' && id.length <= 240 && /^[^\s\x00-\x1f]+$/.test(id) &&
          (!profile.apiKey || !id.includes(profile.apiKey))) results.add(id)
    }
    const next = profile.type === 'gemini' ? data.nextPageToken : profile.type === 'anthropic' && data.has_more ? data.last_id : null
    if (typeof next !== 'string' || !next || next === cursor || next.length > 1000) break
    cursor = next
  }
  return [...results].slice(0, 500).sort((a,b) => a.localeCompare(b))
}

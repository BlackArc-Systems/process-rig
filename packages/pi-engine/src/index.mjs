// One worker as a Pi agent. Pi runs the conversation: the loop, retries, and summaries when it grows long.
// Everything a worker is told and can do comes from the caller. Pi reads no file, setting, extension or prompt of its
// own, makes no network request, and runs no tool of its own.
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { createAgentSession, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import { createAssistantMessageEventStream, getCurrentSystemPrompt, InMemoryCredentialStore } from '@earendil-works/pi-ai'

export const defaultContextWindow = 200_000
const noCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const plainText = (content) => typeof content === 'string' ? content
  : content.filter(({ type }) => type === 'text').map(({ text }) => text).join('')
const textResult = (text) => ({ content: [{ type: 'text', text }], details: {} })

// A resource loader that has the compiled prompt and nothing else.
function onlyPrompt(system) {
  const none = (key) => () => ({ [key]: [], diagnostics: [] })
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: none('skills'), getPrompts: none('prompts'), getThemes: none('themes'), getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => system, getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources() {}, async reload() {},
  }
}

// callModel(messages, tools) returns { message, usage }. runTool(call, batchSize, accept) returns { content } or { result }.
// Before it takes a result it calls accept(), which is false while an operator message waits for the worker.
// finish(text) judges a turn that ends in text and returns { result } or { remind }. A thrown error ends the stage.
// listen(steer) connects the operator: steer(text) puts a message before the next model call, and the returned function
// disconnects. user() gives the first message at the moment of connecting, so no operator message falls between the two.
export async function runPiWorker({ system, user, tools, callModel, runTool, finish, onCompaction, onUnknownTool, listen, signal, contextWindow = defaultContextWindow }) {
  let outcome // { result } or { error }: the stage is over
  let modelError
  let batchSize = 0
  let stopListening = () => {}
  const known = new Set(tools.map(({ function: { name } }) => name))
  // Provider data that must go back unchanged, such as reasoning. It is only valid while the conversation before it is unchanged.
  const originals = new Map()

  function toProvider(messages) {
    const prompt = getCurrentSystemPrompt(messages) ?? ''
    // Pi adds the model name and the host folder after a supplied prompt. The worker gets the compiled prompt only.
    const converted = [{ role: 'system', content: prompt.startsWith(system) ? system : prompt }]
    for (const item of messages) {
      if (item.role === 'user') converted.push({ role: 'user', content: plainText(item.content) })
      else if (item.role === 'toolResult') converted.push({ role: 'tool', tool_call_id: item.toolCallId, content: known.has(item.toolName) ? plainText(item.content) : 'Tool error: Tool is unavailable to this worker' })
      else if (item.role === 'assistant') {
        if (item.stopReason === 'error' || item.stopReason === 'aborted') continue
        const calls = item.content.filter(({ type }) => type === 'toolCall')
        converted.push(originals.get(item.responseId) ?? { role: 'assistant', content: plainText(item.content) || (calls.length ? null : ''),
          ...(calls.length && { tool_calls: calls.map(({ id, name, arguments: args }) => ({ id, type: 'function', function: { name, arguments: args.json } })) }) })
      }
    }
    return converted
  }

  function streamSimple(model, context) {
    const stream = createAssistantMessageEventStream()
    const message = { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id, responseId: randomUUID(),
      timestamp: Date.now(), stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...noCost, total: 0 } } }
    const add = (content, kind, delta) => {
      const contentIndex = message.content.push(content) - 1
      stream.push({ type: kind + '_start', contentIndex, partial: message })
      stream.push({ type: kind + '_delta', contentIndex, delta, partial: message })
      stream.push({ type: kind + '_end', contentIndex, ...(kind === 'text' ? { content: delta } : { toolCall: content }), partial: message })
    }
    const respond = async () => {
      stream.push({ type: 'start', partial: message })
      if (outcome) return add({ type: 'text', text: 'Done' }, 'text', 'Done')
      const messages = toProvider(context.messages)
      const working = messages[0].content === system
      const { message: reply, usage } = await callModel(messages, working ? tools : [])
      modelError = undefined
      if (reply.content) add({ type: 'text', text: reply.content }, 'text', reply.content)
      if (reply.tool_calls?.length) {
        // The arguments stay as the model wrote them, so ProcessRig checks them and not Pi.
        for (const { id, function: call } of reply.tool_calls) {
          add({ type: 'toolCall', id, name: call.name, arguments: { json: call.arguments } }, 'toolcall', call.arguments)
        }
        batchSize = reply.tool_calls.length
        message.stopReason = 'toolUse'
        originals.set(message.responseId, reply)
      }
      const input = usage?.prompt_tokens ?? 0
      const output = usage?.completion_tokens ?? 0
      const cacheRead = usage?.cached_tokens ?? 0
      const cacheWrite = usage?.cache_write_tokens ?? 0
      Object.assign(message.usage, { input: Math.max(0, input - cacheRead - cacheWrite), output, cacheRead, cacheWrite, totalTokens: input + output })
    }
    respond().then(() => stream.push({ type: 'done', reason: message.stopReason, message }), (error) => {
      modelError = error
      const overflow = /context window limit|HTTP 413/.test(error.message)
      Object.assign(message, { stopReason: signal.aborted ? 'aborted' : 'error',
        errorMessage: overflow ? 'context window exceeded' : error.message })
      stream.push({ type: 'error', reason: message.stopReason, error: message })
    }).finally(() => stream.end())
    return stream
  }

  // Taking the result and closing the door to new messages is one step, so no message falls between the two.
  function accept() {
    if (session.agent.hasQueuedMessages()) return false
    stopListening()
    return true
  }

  const customTools = tools.map(({ function: { name, description } }) => ({
    name, label: name, description, executionMode: 'sequential', parameters: { type: 'object' },
    async execute(id, { json }) {
      if (!outcome) {
        try {
          const done = await runTool({ id, function: { name, arguments: json } }, batchSize, accept)
          if (!('result' in done)) return textResult(done.content)
          outcome = done
        } catch (error) { outcome = { error } }
        stopListening()
      }
      return { ...textResult('The stage is over'), terminate: true }
    },
  }))

  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false })
  modelRuntime.registerProvider('processrig', { name: 'ProcessRig', baseUrl: 'http://processrig.invalid', apiKey: 'unused', api: 'processrig', streamSimple,
    models: [{ id: 'worker', name: 'worker', reasoning: false, input: ['text'], cost: noCost, contextWindow, maxTokens: Math.min(32_000, Math.floor(contextWindow / 4)) }] })
  const { session } = await createAgentSession({
    cwd: tmpdir(), agentDir: tmpdir(), modelRuntime, model: modelRuntime.getModel('processrig', 'worker'), thinkingLevel: 'off',
    resourceLoader: onlyPrompt(system), customTools, tools: [...known], sessionManager: SessionManager.inMemory(tmpdir()),
    // A quarter of the window stays free, because one turn can bring back several large files.
    settingsManager: SettingsManager.inMemory({ steeringMode: 'all', compaction: { enabled: true, reserveTokens: Math.floor(contextWindow / 4), keepRecentTokens: Math.floor(contextWindow / 10) } }),
  })
  const stop = () => { session.abortCompaction(); session.agent.abort() }
  signal.addEventListener('abort', stop, { once: true })
  session.subscribe((event) => {
    if (event.type === 'tool_execution_end' && !known.has(event.toolName)) onUnknownTool()
    if (event.type === 'compaction_end') {
      if (event.result) originals.clear()
      if (!outcome && !signal.aborted) onCompaction({ ok: Boolean(event.result), reason: event.reason, tokensBefore: event.result?.tokensBefore })
    }
  })
  try {
    stopListening = listen?.((text) => session.agent.steer({ role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() })) ?? stopListening
    let request = user()
    for (;;) {
      signal.throwIfAborted()
      await session.prompt(request, { expandPromptTemplates: false })
      signal.throwIfAborted()
      if (outcome?.error) throw outcome.error
      if (outcome) return outcome.result
      const last = session.messages.findLast(({ role }) => role === 'assistant')
      if (!last || last.stopReason === 'error') throw modelError ?? new Error(last?.errorMessage ?? 'The worker stopped without an answer')
      // A message that came after Pi's last look at its queue starts one more turn.
      if (session.agent.hasQueuedMessages()) {
        request = session.agent.peekQueuedMessages().map(({ content }) => plainText(content)).join('\n\n')
        session.agent.clearAllQueues()
        continue
      }
      const done = finish(plainText(last.content))
      if ('result' in done) return done.result
      request = done.remind
    }
  } finally {
    stopListening()
    signal.removeEventListener('abort', stop)
    session.dispose()
  }
}

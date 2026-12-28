import { conversationKey, tokenUsage } from './cache.mjs'

export const providerTurn = Symbol.for('blackarc.providerTurn')

function authorization(profile) {
  return profile.apiKey ? { Authorization: 'Bearer ' + profile.apiKey } : {}
}

// Compatible servers can refuse fields they do not know, so only the services that document these get them.
function cacheFields({ baseUrl }, model, messages) {
  const host = URL.canParse(baseUrl) ? new URL(baseUrl).hostname : ''
  if (host === 'api.openai.com') return { prompt_cache_key: conversationKey(messages) }
  if (host !== 'openrouter.ai') return {}
  return { session_id: conversationKey(messages), ...(/^~?anthropic\//.test(model) && { cache_control: { type: 'ephemeral' } }) }
}

export async function chat({ profile, model, messages, tools, signal, send }) {
  const requestMessages = messages.map((message) => {
    const replay = message[providerTurn]
    return replay?.reasoningContent ? { ...message, reasoning_content: replay.reasoningContent } : message
  })
  const { choices, usage } = await send({
    url: profile.baseUrl + '/chat/completions', headers: authorization(profile), signal, provider: profile.id,
    body: { model, messages: requestMessages, ...cacheFields(profile, model, messages), ...(tools.length && { tools }), [profile.tokenField]: profile.maxOutputTokens,
      ...(profile.thinking !== undefined && { chat_template_kwargs: { enable_thinking: profile.thinking } }) },
  })
  const choice = choices?.[0]
  if (choice?.finish_reason === 'length') throw new Error('Model output reached its token limit')
  if (choice?.finish_reason === 'content_filter') throw new Error('The model provider filtered this response')
  if (!choice?.message) throw new Error('Model did not return a message')
  const { content, tool_calls, reasoning_content } = choice.message
  const message = { content, tool_calls }
  if (tool_calls?.length && typeof reasoning_content === 'string' && reasoning_content) {
    message[providerTurn] = { reasoningContent: reasoning_content }
  }
  return { message, usage: usage && tokenUsage({ input: usage.prompt_tokens, output: usage.completion_tokens,
    cached: usage.prompt_tokens_details?.cached_tokens, written: usage.prompt_tokens_details?.cache_write_tokens }) }
}

export const responsesUsage = (usage) => usage && tokenUsage({ input: usage.input_tokens, output: usage.output_tokens,
  cached: usage.input_tokens_details?.cached_tokens, written: usage.input_tokens_details?.cache_write_tokens })

export async function responses({ profile, model, messages, tools, signal, send }) {
  const instructions = []
  const input = []
  for (const message of messages) {
    if (message.role === 'system') {
      instructions.push(message.content)
    } else if (message.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: message.content })
    } else if (message[providerTurn]?.items) {
      input.push(...message[providerTurn].items)
    } else {
      if (message.content) input.push({ role: message.role, content: message.content })
      for (const call of message.tool_calls ?? []) {
        input.push({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments })
      }
    }
  }

  const result = await send({
    url: profile.baseUrl + '/responses', headers: authorization(profile), signal, provider: profile.id,
    body: {
      model, input, instructions: instructions.join('\n\n'), store: false, prompt_cache_key: conversationKey(messages), max_output_tokens: profile.maxOutputTokens,
      include: ['reasoning.encrypted_content'],
      ...(tools.length && { tools: tools.map(({ function: schema }) => ({ type: 'function', ...schema, strict: false })) }),
    },
  })
  if (result.status === 'incomplete') {
    throw new Error(result.incomplete_details?.reason === 'max_output_tokens' ? 'Model output reached its token limit' : 'Model response was incomplete')
  }
  if (result.status && result.status !== 'completed') throw new Error('Model did not complete its response')
  if (!Array.isArray(result.output)) throw new Error('Model did not return output')
  const items = result.output
  const content = items.flatMap((item) => item.type === 'message' ? item.content ?? [] : [])
    .filter((part) => part.type === 'output_text').map(({ text }) => text).join('\n')
  const tool_calls = items.filter(({ type }) => type === 'function_call').map(({ call_id, name, arguments: args }) => ({
    id: call_id, type: 'function', function: { name, arguments: args },
  }))
  const message = { content, tool_calls }
  if (tool_calls.length) message[providerTurn] = { items }
  return { message, usage: responsesUsage(result.usage) }
}

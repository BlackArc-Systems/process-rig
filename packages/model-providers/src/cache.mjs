// Prompt caching. Providers charge far less for the start of a request they have just read, so every connection
// sends a conversation the same way each turn, only adds to its end, and reports what came from the cache.
import { createHash } from 'node:crypto'

/** The same for every turn of one conversation: its instructions and first request never change. */
export function conversationKey(messages) {
  const first = messages.findIndex(({ role }) => role === 'user')
  const opening = messages.slice(0, first + 1).map(({ role, content }) => [role, content])
  return createHash('sha256').update(JSON.stringify(opening)).digest('hex').slice(0, 32)
}

/** cached and written are parts of input. They are left out when the provider does not report them. */
export function tokenUsage({ input, output, cached, written }) {
  return { prompt_tokens: input, completion_tokens: output,
    ...(Number.isSafeInteger(cached) && { cached_tokens: cached }),
    ...(Number.isSafeInteger(written) && { cache_write_tokens: written }) }
}

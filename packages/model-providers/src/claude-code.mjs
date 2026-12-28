// Runs a model turn through the official, unmodified Claude Code program, signed in by the operator on this
// host. ProcessRig never sees or stores the Claude sign-in. The program's own tools and customizations are
// off, so a worker's tool requests come back as data and pass through the same checks as any other model's.
import { randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { tokenUsage } from './cache.mjs'
import { defaultModelIdleMinutes, idleWatch } from './idle.mjs'

const passedOn = ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']
const signInHelp = 'Sign in to Claude on this host: run "claude auth login"'
// The guard is on one line. The stream repeats the answer in small events, so its total grows far past the answer.
const maxLine = 16 * 1024 * 1024

export const claudeModels = ['sonnet', 'opus', 'haiku', 'fable']

/** Services often start without ~/.local/bin on the path, which is where the installer puts the program. */
export function claudeCommand(env = process.env) {
  if (env.BSF_CLAUDE_PATH) return env.BSF_CLAUDE_PATH
  const installed = join(homedir(), '.local/bin/claude')
  return existsSync(installed) ? installed : 'claude'
}

// API keys are left out, so the program uses the account that is signed in and never bills a key by surprise.
const environment = () => Object.fromEntries(passedOn.flatMap((name) => process.env[name] ? [[name, process.env[name]]] : []))

export function claudeStatus(command) {
  return new Promise((resolve) => {
    execFile(command, ['auth', 'status'], { env: environment(), timeout: 10_000 }, (error, stdout) => {
      if (error?.code === 'ENOENT') return resolve({ installed: false, signedIn: false, plan: null })
      try {
        const { loggedIn, subscriptionType } = JSON.parse(stdout)
        resolve({ installed: true, signedIn: loggedIn === true, plan: typeof subscriptionType === 'string' ? subscriptionType.slice(0, 40) : null })
      } catch { resolve({ installed: true, signedIn: false, plan: null }) }
    })
  })
}

/** One run of the program. The input is text, or a list of content blocks. Returns its final result record and the names of any of its own tools it used. */
export async function runClaude({ command, model, system, input, schema, tools = [], allowed = tools, signal, idleMs = defaultModelIdleMinutes * 60_000, provider = 'claude-account' }) {
  const directory = await mkdtemp(join(tmpdir(), 'processrig-claude-'))
  const watch = idleWatch(signal, idleMs, provider)
  try {
    const systemFile = join(directory, 'system.txt')
    await writeFile(systemFile, system, { mode: 0o600 })
    const blocks = Array.isArray(input)
    const args = ['-p', '--model', model, '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands',
      '--permission-prompts', 'none', '--tools', tools.join(','), ...(allowed.length ? ['--allowedTools', allowed.join(',')] : []),
      '--system-prompt-file', systemFile, '--output-format', 'stream-json', ...(blocks ? ['--input-format', 'stream-json'] : []), '--verbose', '--include-partial-messages',
      ...(schema ? ['--json-schema', JSON.stringify(schema)] : [])]
    let result
    const used = []
    await new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd: directory, env: environment(), stdio: ['pipe', 'pipe', 'ignore'], signal: watch.signal })
      let buffer = ''
      child.on('error', (error) => reject(error.code === 'ENOENT' ? new Error('Install Claude Code on this host to use the Claude account') : error))
      child.stdin.on('error', () => {})
      child.stdin.end(blocks ? JSON.stringify({ type: 'user', message: { role: 'user', content: input } }) + '\n' : input)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        watch.touch()
        if (buffer.length + chunk.length > maxLine) { child.kill(); return reject(new Error('The Claude response exceeded its size limit')) }
        const lines = (buffer + chunk).split('\n')
        buffer = lines.pop()
        for (const line of lines) {
          let event
          try { event = JSON.parse(line) } catch { continue }
          if (event?.type === 'result') result = event
          if (event?.type === 'assistant') {
            for (const part of event.message?.content ?? []) if (part?.type === 'tool_use') used.push(part.name)
          }
        }
      })
      child.on('close', resolve)
    }).catch((error) => { watch.signal.throwIfAborted(); throw error })
    watch.signal.throwIfAborted()
    if (!result) throw new Error('Claude Code did not return a result. ' + signInHelp + ' if you have not yet.')
    if (result.is_error) {
      const text = String(result.result ?? '')
      if (/log ?in|authenticat|oauth/i.test(text)) throw new Error(signInHelp)
      if (/too long|context (?:window|length)/i.test(text)) throw new Error("The conversation is longer than the model's context window")
      if (/limit/i.test(text)) throw new Error('The Claude account reached its usage limit')
      throw new Error('Claude Code did not complete the request')
    }
    return { result, used, usage: usageOf(result.usage) }
  } finally {
    watch.clear()
    await rm(directory, { recursive: true, force: true })
  }
}

function usageOf(usage) {
  return usage && tokenUsage({ cached: usage.cache_read_input_tokens, written: usage.cache_creation_input_tokens, output: usage.output_tokens,
    input: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) })
}

/**
 * The conversation as one block per worker turn: each model answer with the tool results that follow it. A new turn
 * adds one block and leaves the others as they were, so the cache serves them. One long text would be read again in
 * full every turn, and one block per message can put more blocks in a turn than the cache looks back over.
 */
export function conversationBlocks(messages) {
  const turns = []
  for (const message of messages) {
    if (message.role === 'assistant' || !turns.length) turns.push([message])
    else turns.at(-1).push(message)
  }
  return turns.map((turn) => ({ type: 'text', text: JSON.stringify(turn) }))
}

function turnSchema(names) {
  return { type: 'object', additionalProperties: false, required: ['content', ...(names.length ? ['tool_calls'] : [])], properties: {
    content: { type: 'string' },
    ...(names.length && { tool_calls: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'arguments'],
      properties: { name: { type: 'string', enum: names }, arguments: { type: 'string', description: 'The arguments as a JSON object, in text form' } } } } }),
  } }
}

function turnInstructions(tools) {
  return ['The user message holds the conversation so far, in order, as JSON lists of messages. Write the next assistant turn.',
    tools.length
      ? 'StructuredOutput is the only function you can call here, and you call it once. The outside tools below are not functions: you request one by adding an entry to the tool_calls list of StructuredOutput, with its name and with its arguments as JSON text. The host runs the requests after your turn, and the results come back in the conversation as messages with role "tool". How to finish: if your instructions say to finish by calling an outside tool, such as submit_result, your last turn must request that tool in tool_calls, because an answer in content does not count. Otherwise leave tool_calls empty and put the full answer in content. Never mention this format in content.\n\nOutside tools:\n' +
        tools.map(({ function: tool }) => JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters })).join('\n')
      : 'Put the full answer in content.'].join('\n\n')
}

export async function claudeCode({ profile, model, messages, tools = [], signal, idleMs }) {
  const system = messages.filter(({ role }) => role === 'system' || role === 'developer').map(({ content }) => content)
  const turns = messages.filter(({ role }) => role !== 'system' && role !== 'developer')
  const names = tools.map(({ function: tool }) => tool.name)
  const { result, usage } = await runClaude({
    command: profile.command, provider: profile.id, model, signal, idleMs, schema: turnSchema(names),
    system: [...system, turnInstructions(tools)].join('\n\n'), input: conversationBlocks(turns),
  })
  const output = result.structured_output
  if (!output || typeof output.content !== 'string') throw new Error('Model did not return a message')
  const calls = output.tool_calls ?? []
  if (!Array.isArray(calls) || calls.some((call) => !names.includes(call?.name) || typeof call.arguments !== 'string')) {
    throw new Error('Model returned an invalid tool call')
  }
  const message = { content: output.content || null }
  if (calls.length) {
    message.tool_calls = calls.map((call) => ({ id: 'call_' + randomUUID(), type: 'function', function: { name: call.name, arguments: call.arguments } }))
  }
  return { message, usage }
}

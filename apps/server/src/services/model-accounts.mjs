// The operator's own Claude and ChatGPT accounts, connected as model providers. Claude's sign-in stays inside
// the official Claude Code program. ChatGPT's tokens are kept in an encrypted file and renewed here.
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { claudeCommand, claudeModels, claudeStatus } from '../../../../packages/model-providers/src/claude-code.mjs'
import { discoverChatgptPlan } from '../../../../packages/model-providers/src/chatgpt-plan.mjs'
import { finishSignIn, refreshSignIn, revokeSignIn, SignInEnded, startSignIn } from '../../../../packages/model-providers/src/chatgpt-sign-in.mjs'
import { openCredentialFile } from './credential-file.mjs'
import { ProviderCredentialError } from './provider-credentials.mjs'

const callbackPath = '/auth/callback'
const attemptMs = 10 * 60_000
const renewBeforeMs = 5 * 60_000

export async function openModelAccounts({ dataDir, claudePath, onChanged }) {
  const file = await openCredentialFile(dataDir, 'model-accounts.json', 'BlackArc model accounts v1')
  let record = { hostId: 'urn:uuid:' + randomUUID(), claude: false, chatgpt: null, ...file.value }
  const command = claudePath ?? claudeCommand()
  let pending = null
  let renewing = null

  let writing = Promise.resolve()
  function write(change) {
    const task = writing.then(async () => {
      const next = { ...record, ...change }
      try { await file.save(next) }
      catch { throw new ProviderCredentialError(503, 'Could not save the account connection') }
      record = next
    })
    writing = task.catch(() => {})
    return task
  }
  async function save(change) {
    await write(change)
    await onChanged()
  }

  // Renews the ChatGPT token when it is near its end. Refresh tokens work once, so callers share one renewal.
  async function authorize() {
    const account = record.chatgpt
    if (!account?.accessToken) throw new Error('Sign in with ChatGPT in Settings')
    if (account.expiresAt - Date.now() > renewBeforeMs) return
    renewing ??= (async () => {
      try {
        const renewed = await refreshSignIn(account)
        if (record.chatgpt?.refreshToken === account.refreshToken) await save({ chatgpt: { ...account, ...renewed } })
      } catch (error) {
        if (error instanceof SignInEnded) await save({ chatgpt: signedOut(account) })
        else if (account.expiresAt > Date.now()) return
        throw error
      }
    })().finally(() => { renewing = null })
    return renewing
  }

  const signedOut = ({ clientId, subject, email }) => ({ clientId, subject, email })

  const chatgptProfile = () => ({
    id: 'chatgpt-account', type: 'chatgpt-plan', label: 'ChatGPT account', baseUrl: 'https://api.openai.com/v1', configured: true,
    get apiKey() { return record.chatgpt?.accessToken }, authorize,
    models: record.chatgpt.models ?? [], defaultModel: record.chatgpt.models?.[0],
  })

  function profiles() {
    return [
      ...(record.claude ? [{ id: 'claude-account', type: 'claude-code', label: 'Claude account', baseUrl: 'claude-code:', configured: true,
        command, models: claudeModels, defaultModel: claudeModels[0] }] : []),
      ...(record.chatgpt?.accessToken ? [chatgptProfile()] : []),
    ]
  }

  async function status() {
    return {
      claude: { connected: record.claude, ...await claudeStatus(command) },
      chatgpt: { connected: Boolean(record.chatgpt?.accessToken), email: record.chatgpt?.email ?? null, pending: Boolean(pending) },
    }
  }

  function stopAttempt() {
    clearTimeout(pending?.timer)
    pending?.listener.close()
    pending = null
  }

  async function complete(params) {
    if (!pending) throw new ProviderCredentialError(409, 'Start the ChatGPT sign-in again')
    if (params.get('state') !== pending.attempt.state) throw new ProviderCredentialError(400, 'This address does not match the current sign-in')
    const { attempt } = pending
    stopAttempt()
    let signedIn
    try { signedIn = await finishSignIn(attempt, params) }
    catch (error) { throw new ProviderCredentialError(422, error.message) }
    const known = record.chatgpt
    if (known?.clientId === signedIn.clientId && known.subject !== signedIn.subject) {
      throw new ProviderCredentialError(422, 'You signed in with a different account than before. Use the first account.')
    }
    await save({ chatgpt: signedIn })
    try {
      await authorize()
      const models = await discoverChatgptPlan({ apiKey: record.chatgpt.accessToken })
      await save({ chatgpt: { ...record.chatgpt, models } })
    } catch {
      // The account is connected. Its models can still be found from Worker models.
    }
  }

  async function startChatgpt() {
    stopAttempt()
    const listener = createServer((request, response) => {
      const url = new URL(request.url, 'http://127.0.0.1')
      const answer = (code, text) => {
        response.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close' })
        response.end('<!doctype html><title>ProcessRig</title><p>' + text + '</p>')
      }
      if (request.method !== 'GET' || url.pathname !== callbackPath) return answer(404, 'Not found.')
      complete(url.searchParams).then(() => answer(200, 'ChatGPT is connected. Close this tab and go back to ProcessRig.'),
        () => answer(400, 'The sign-in did not finish. Go back to ProcessRig and start again.'))
    })
    await new Promise((done, fail) => { listener.once('error', fail); listener.listen(0, '127.0.0.1', done) })
    const redirectUri = 'http://127.0.0.1:' + listener.address().port + callbackPath
    const { attempt, url } = startSignIn({ clientId: record.chatgpt?.clientId, hostId: record.hostId, email: record.chatgpt?.email, redirectUri })
    const timer = setTimeout(stopAttempt, attemptMs)
    timer.unref()
    listener.unref()
    pending = { attempt, listener, timer }
    // The host ID must stay the same from the first sign-in on.
    await save({})
    return { url }
  }

  return {
    profiles, status, startChatgpt, close: stopAttempt,
    defaultProvider: () => record.defaultProvider,
    async rememberDefault(id) {
      if (id !== record.defaultProvider) await write({ defaultProvider: id })
    },
    async finishChatgpt(callbackUrl) {
      let params
      try { params = new URL(String(callbackUrl).trim()).searchParams }
      catch { throw new ProviderCredentialError(400, 'Paste the full address from the browser') }
      await complete(params)
      return status()
    },
    async connectClaude() {
      const { installed, signedIn } = await claudeStatus(command)
      if (!installed) throw new ProviderCredentialError(422, 'Install Claude Code on this host first')
      if (!signedIn) throw new ProviderCredentialError(422, 'Run "claude auth login" on this host, then try again')
      await save({ claude: true })
      return status()
    },
    async disconnect(kind) {
      if (kind === 'claude') await save({ claude: false })
      else if (record.chatgpt) {
        const account = record.chatgpt
        await save({ chatgpt: signedOut(account) })
        const revoked = await revokeSignIn(account).then(() => true, () => false)
        if (!revoked) return { ...await status(), notice: 'Signed out here. OpenAI did not confirm it, so also disconnect ProcessRig in ChatGPT Settings.' }
      }
      return status()
    },
  }
}

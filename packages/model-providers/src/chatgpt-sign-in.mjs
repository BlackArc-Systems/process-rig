// Sign in with ChatGPT for an app that runs on the operator's own machine.
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
import { createHash, createPublicKey, createVerify, randomBytes } from 'node:crypto'

const issuer = 'https://auth.openai.com'
const accounts = issuer + '/api/accounts'
const resource = 'https://api.openai.com/v1'
const planScope = 'chatgpt.tokens.use.direct'
const scope = 'openid profile email offline_access resource.invoke ' + planScope
const endedSession = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
  'refresh_token_invalidated', 'refresh_token_reused'])
const random = () => randomBytes(32).toString('base64url')

export class SignInEnded extends Error {}

async function post(path, form) {
  let response
  try {
    response = await fetch(accounts + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(form).toString() })
  } catch { throw new Error('Could not reach the ChatGPT sign-in service') }
  const text = await response.text()
  let data
  try { data = JSON.parse(text) } catch { data = null }
  if (!response.ok) {
    const code = typeof data?.error === 'string' ? data.error : data?.error?.code
    if (endedSession.has(code)) throw new SignInEnded('The ChatGPT sign-in has ended. Sign in again in Settings.')
    throw new Error('The ChatGPT sign-in service returned HTTP ' + response.status)
  }
  return data
}

export function startSignIn({ clientId, hostId, email, redirectUri }) {
  const attempt = { state: random(), nonce: random(), verifier: random() + random(), redirectUri, clientId }
  const url = new URL(accounts + '/authorize')
  url.search = new URLSearchParams({
    client_id: clientId ?? 'dynamic_agent_client', ...(!clientId && { agent_name_hint: 'ProcessRig' }), ext_agent_host_id: hostId,
    ...(clientId && email && { login_hint: email }), response_type: 'code', redirect_uri: redirectUri, scope, resource,
    state: attempt.state, nonce: attempt.nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
  }).toString()
  return { attempt, url: url.href }
}

function tokens(data, previous = {}) {
  if (typeof data?.access_token !== 'string' || !data.access_token) throw new Error('ChatGPT sign-in returned no access token')
  const seconds = Number(data.expires_in)
  return {
    accessToken: data.access_token, refreshToken: data.refresh_token ?? previous.refreshToken,
    expiresAt: Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 600) * 1000,
  }
}

async function verifiedIdentity(token, clientId, nonce) {
  const invalid = () => new Error('ChatGPT returned an identity that could not be verified')
  const parts = typeof token === 'string' ? token.split('.') : []
  if (parts.length !== 3) throw invalid()
  let header, claims
  try { [header, claims] = parts.slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))) }
  catch { throw invalid() }
  let keys
  try {
    const response = await fetch(issuer + '/.well-known/jwks.json', { redirect: 'error', signal: AbortSignal.timeout(20_000) })
    ;({ keys } = await response.json())
  } catch { throw new Error('Could not reach the ChatGPT sign-in service') }
  const key = Array.isArray(keys) && keys.find(({ kid, kty }) => kid === header.kid && kty === 'RSA')
  const signed = key && header.alg === 'RS256' && createVerify('RSA-SHA256').update(parts[0] + '.' + parts[1])
    .verify(createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))
  if (!signed || claims.iss !== issuer || ![claims.aud].flat().includes(clientId) || !(claims.exp * 1000 > Date.now()) ||
      claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub) throw invalid()
  return { subject: claims.sub, email: typeof claims.email === 'string' ? claims.email.slice(0, 254) : null }
}

export async function finishSignIn(attempt, params) {
  if (params.get('error')) throw new Error('ChatGPT sign-in was not approved')
  if (params.has('iss') && params.get('iss') !== issuer) throw new Error('The sign-in answer came from an unexpected service')
  const issued = params.get('client_id')
  if (attempt.clientId && issued && issued !== attempt.clientId) throw new Error('ChatGPT returned a different app registration')
  const clientId = attempt.clientId ?? issued
  if (!clientId || clientId === 'dynamic_agent_client' || clientId.length > 200) throw new Error('ChatGPT did not finish registering this app')
  const code = params.get('code')
  if (!code) throw new Error('The sign-in answer has no code')
  const data = await post('/oauth/token', { grant_type: 'authorization_code', client_id: clientId, code,
    code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri, resource })
  const identity = await verifiedIdentity(data?.id_token, clientId, attempt.nonce)
  if (!String(data.scope ?? '').split(' ').includes(planScope)) throw new Error('The ChatGPT account did not allow this app to use its plan')
  return { clientId, ...identity, ...tokens(data) }
}

export async function refreshSignIn(record) {
  if (!record.refreshToken) throw new SignInEnded('The ChatGPT sign-in has ended. Sign in again in Settings.')
  return tokens(await post('/oauth/token', { grant_type: 'refresh_token', client_id: record.clientId, refresh_token: record.refreshToken, resource }), record)
}

export async function revokeSignIn(record) {
  if (record.refreshToken) await post('/oauth/revoke', { token: record.refreshToken, token_type_hint: 'refresh_token', client_id: record.clientId })
}

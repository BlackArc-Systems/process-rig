import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { permitsMcpRequest, connectionFileName, factoryIdPattern, runIdPattern } from './routes.mjs'

async function connection(env) {
  if (env.PROCESSRIG_URL || (!env.PROCESSRIG_DESKTOP_ONLY && !env.PROCESSRIG_MCP_CONNECTION_FILE)) {
    return {
      url: env.PROCESSRIG_URL || 'http://127.0.0.1:7310',
      token: env.PROCESSRIG_MCP_TOKEN,
    }
  }
  const path = env.PROCESSRIG_MCP_CONNECTION_FILE ||
    join(homedir(), 'Library', 'Application Support', 'ProcessRig', connectionFileName)
  try {
    const { url, token } = JSON.parse(await readFile(path, 'utf8'))
    if (typeof url !== 'string' || typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw new Error('Invalid connection file')
    return { url, token }
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Open ProcessRig before calling its MCP tools.')
    throw new Error('Could not read the ProcessRig desktop connection. Reopen ProcessRig.')
  }
}

function apiOrigin(url) {
  const parsed = new URL(url)
  if (!['http:', 'https:'].includes(parsed.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
      parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('PROCESSRIG_URL must be a loopback HTTP(S) origin, such as http://127.0.0.1:7310.')
  }
  return parsed.origin
}

export async function factoryRequest(path, { method = 'GET', query = {}, body } = {}, env = process.env) {
  const params = new URLSearchParams(query)
  const pathname = '/api/v1' + path
  if (!permitsMcpRequest(method, pathname, params)) throw new Error('This operation is outside the ProcessRig MCP scope.')
  const { url, token } = await connection(env)
  const address = new URL(pathname, apiOrigin(url))
  address.search = params.toString()
  const payload = body === undefined ? undefined : JSON.stringify(body)
  if (payload && Buffer.byteLength(payload) > 6 * 1024 * 1024) throw new Error('The factory request exceeds 6 MiB.')
  let response
  try {
    response = await fetch(address, {
      method, body: payload, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: {
        ...(payload !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: 'Bearer ' + token }),
      },
    })
  } catch {
    throw new Error('Could not reach the local ProcessRig API. Check that ProcessRig is open. Check the run or revision list before retrying a write.')
  }
  const type = response.headers.get('content-type')
  if (type?.startsWith('application/json')) {
    const result = await response.json()
    if (response.ok) return result
    throw new Error('ProcessRig (' + response.status + '): ' + (result.error || response.statusText))
  }
  if (response.ok && type?.startsWith('text/plain') && path.endsWith('/file')) return { text: await response.text() }
  throw new Error('Unexpected response from ProcessRig (' + response.status + '). Check the local API address.')
}

export function sourcePath(factoryId) {
  if (!factoryIdPattern.test(factoryId)) throw new Error('Invalid factory ID.')
  return '/factories/' + factoryId + '/source'
}

export function runPath(runId) {
  if (!runIdPattern.test(runId)) throw new Error('Invalid run ID.')
  return '/threads/' + runId
}

export function summarizeRun(run) {
  const { id, title, factoryId, blueprintId, status, stageId, mode, gate, inputRequest, deliverables,
    createdAt, updatedAt } = run
  return { id, title, factoryId, blueprintId, status, stageId, mode, gate, inputRequest, deliverables, createdAt, updatedAt }
}

import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { packWorkspace } from './container.mjs'
import { runCheck } from './runner.mjs'

const outputLimit = 128 * 1024
const loopback = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const imagePattern = /^[a-zA-Z0-9][a-zA-Z0-9/_.:@-]{0,254}$/
const digest = (value) => createHash('sha256').update(value).digest()

export function remoteRunnerConfig(env) {
  if (!env.BSF_RUNNER_URL) return null
  const url = new URL(env.BSF_RUNNER_URL)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback.has(url.hostname))) ||
    url.username || url.password || url.search || url.hash) {
    throw new Error('BSF_RUNNER_URL must use HTTPS or loopback HTTP')
  }
  const token = env.BSF_RUNNER_TOKEN
  if (!token || token.length < 24) throw new Error('BSF_RUNNER_TOKEN must contain at least 24 characters')
  return { url: url.href.replace(/\/+$/, '') + '/verify', token }
}

function validCommand(command) {
  return typeof command === 'string' && command.trim() && command.length <= 4000
}

export async function verifyRemotely(repo, config, command, signal) {
  if (!validCommand(command)) throw new Error('Verification command must contain 1 to 4,000 characters')
  const archive = packWorkspace(repo)
  let copyError
  archive.on('error', (error) => { copyError = error })
  // The check has 150 seconds from the end of the upload, however long the upload takes.
  const late = new AbortController()
  let timer
  archive.on('end', () => { timer = setTimeout(() => late.abort(new Error('The remote check reached its time limit')), 150_000) })
  try {
    return await requestCheck(archive, config, command, AbortSignal.any([signal, late.signal]))
  } catch (error) {
    throw copyError ?? error
  } finally {
    clearTimeout(timer)
    archive.destroy()
  }
}

async function requestCheck(archive, config, command, signal) {
  const response = await fetch(config.url, {
    method: 'POST', redirect: 'error', duplex: 'half', signal,
    headers: {
      Authorization: 'Bearer ' + config.token,
      'Content-Type': 'application/x-tar',
      'X-BlackArc-Command': Buffer.from(command).toString('base64url'),
    },
    body: archive,
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Remote verification runner returned HTTP ' + response.status)
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > outputLimit * 2) throw new Error('Remote verification output exceeded its limit')
    chunks.push(chunk)
  }
  const result = JSON.parse(Buffer.concat(chunks))
  if (!Number.isInteger(result.exitCode) || result.exitCode < 0 || result.exitCode > 255 ||
      typeof result.stdout !== 'string' || typeof result.stderr !== 'string') {
    throw new Error('Remote verification returned invalid output')
  }
  return result
}

export async function startRunner(env = process.env) {
  const token = env.BSF_RUNNER_TOKEN
  const image = env.BSF_RUNNER_IMAGE
  if (!token || token.length < 24) throw new Error('Set BSF_RUNNER_TOKEN to at least 24 characters')
  if (!imagePattern.test(image || '')) throw new Error('Set BSF_RUNNER_IMAGE to a locally available Docker image')
  const host = env.BSF_RUNNER_HOST || '127.0.0.1'
  const port = Number(env.BSF_RUNNER_PORT || 7311)
  const concurrent = Number(env.BSF_RUNNER_CONCURRENCY || 2)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid BSF_RUNNER_PORT')
  if (!Number.isInteger(concurrent) || concurrent < 1 || concurrent > 16) throw new Error('Invalid BSF_RUNNER_CONCURRENCY')
  const expected = digest('Bearer ' + token)
  let active = 0
  const controllers = new Set()
  const jobs = new Set()
  const server = createServer({ maxHeaderSize: 16384, requestTimeout: 0 }, (request, response) => {
    const fail = (status) => { response.writeHead(status, { Connection: 'close' }); response.end() }
    if (!timingSafeEqual(expected, digest(request.headers.authorization || ''))) return fail(401)
    if (request.method !== 'POST' || request.url !== '/verify') return fail(404)
    if (request.headers['content-type'] !== 'application/x-tar') return fail(415)
    const command = Buffer.from(request.headers['x-blackarc-command'] || '', 'base64url').toString('utf8')
    if (!validCommand(command)) return fail(400)
    if (active >= concurrent) return fail(503)
    active += 1
    const controller = new AbortController()
    controllers.add(controller)
    response.once('close', () => { if (!response.writableEnded) controller.abort() })
    const job = (async () => {
      try {
        const result = await runCheck({ archive: request, prefix: 'blackarc-remote', image, command, signal: controller.signal })
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify(result))
      } catch {
        if (!response.destroyed) fail(502)
      } finally {
        active -= 1
        controllers.delete(controller)
      }
    })()
    jobs.add(job)
    job.finally(() => jobs.delete(job))
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  return {
    server,
    async close() {
      const closed = new Promise((resolve) => server.close(resolve))
      for (const controller of controllers) controller.abort()
      server.closeAllConnections()
      await Promise.all([closed, ...jobs])
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const runner = await startRunner()
    console.log('BlackArc runner listening on port ' + runner.server.address().port)
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => runner.close())
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

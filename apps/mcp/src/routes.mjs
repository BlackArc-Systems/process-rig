export const connectionFileName = 'mcp-connection.json'
export const factoryIdPattern = /^[a-z][a-z0-9-]{0,39}$/
export const runIdPattern = /^thr_[a-f0-9-]{36}$/

const factorySource = /^\/api\/v1\/factories\/[a-z][a-z0-9-]{0,39}\/source$/
const runRead = /^\/api\/v1\/threads\/thr_[a-f0-9-]{36}(?:\/(?:review|file))?$/
const runWrite = /^\/api\/v1\/threads\/thr_[a-f0-9-]{36}\/(?:input|messages|cancel)$/

export function permitsMcpRequest(method, path, query) {
  if (query.has('reveal')) return false
  if (method === 'GET') {
    return ['/api/v1/factories', '/api/v1/factory', '/api/v1/threads'].includes(path) ||
      factorySource.test(path) || runRead.test(path)
  }
  if (method === 'POST') {
    return ['/api/v1/factories', '/api/v1/factories/validate', '/api/v1/threads'].includes(path) || runWrite.test(path)
  }
  return method === 'PUT' && factorySource.test(path)
}

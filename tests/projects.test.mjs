import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

test('named projects persist, bind to registered repositories, and work in runs and schedules', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'processrig-projects-'))
  const config = () => readConfig({
    BSF_DATA_DIR: dataDir, BSF_PORT: '0',
    BSF_TOKEN: 'fixture_project_operator_token',
    BSF_PROJECTS: JSON.stringify({ sample: join(dataDir, 'private-checkout') }),
  })
  let app
  t.after(async () => {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  app = await startServer(config())
  const origin = () => 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  async function call(path, body, method = body ? 'POST' : 'GET', status = body ? 201 : 200) {
    const response = await fetch(origin() + path, {
      method,
      headers: { Authorization: 'Bearer ' + config().token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  assert.equal((await fetch(origin() + '/projects')).status, 401)
  await call('/projects', { name: 'Invalid', repositoryId: '/tmp/unregistered' }, 'POST', 400)
  const folder = await call('/projects', { name: 'Monthly reporting', repositoryId: null })
  const repository = await call('/projects', { name: 'Product backlog', repositoryId: 'sample' })
  const { blueprints, managedProjects } = await call('/factory')
  assert.deepEqual(managedProjects, [{ ...folder, available: true }, { ...repository, available: true }])
  const blueprintId = blueprints[0].id
  const prompt = { title: 'Daily report', prompt: 'Summarize the current results', blueprintId }
  const folderRun = await call('/threads', { ...prompt, managedProjectId: folder.id })
  const repoRun = await call('/threads', { ...prompt, managedProjectId: repository.id })
  assert.deepEqual(folderRun.project, folder)
  assert.equal(folderRun.projectId, null)
  assert.deepEqual(repoRun.project, repository)
  assert.equal(repoRun.projectId, 'sample')
  await call('/threads', { ...prompt, managedProjectId: folder.id, projectId: 'sample' }, 'POST', 400)
  const legacy = await call('/threads', { ...prompt, projectId: 'sample' })
  assert.equal(legacy.projectId, 'sample')
  assert.equal(legacy.project, undefined)

  const updated = await call('/projects/' + folder.id, { name: 'Quarterly reporting', repositoryId: 'sample' }, 'PUT', 200)
  assert.deepEqual((await call('/threads/' + folderRun.id)).project, folder)
  await app.close()
  app = undefined
  app = await startServer(config())
  const saved = await call('/projects')
  assert.deepEqual(saved.projects, [repository, updated])
  assert.deepEqual(saved.repositories, [{ id: 'sample', name: 'private-checkout' }])

  const source = await call('/factories/default/source')
  await call('/factories', { id: 'reporting', files: source.files })
  const { revision } = await call('/factory?factory=reporting')
  await call('/factories/reporting/automations/report', {
    revision, name: 'Report', prompt: prompt.prompt, cron: '0 0 1 1 *', enabled: true, blueprintId, managedProjectId: updated.id,
  }, 'PUT', 200)
  const automation = await call('/factories/reporting/automations/report/run', {}, 'POST', 200)
  assert.deepEqual(automation.threads[0].project, updated)
  assert.equal(automation.threads[0].projectId, 'sample')
})

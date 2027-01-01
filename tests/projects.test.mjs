import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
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

test('operators can register a local checkout for projects and GitHub destinations', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'processrig-repositories-'))
  let app
  t.after(async () => {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  })
  const checkout = join(dataDir, 'local checkout')
  const nested = join(checkout, 'nested')
  await mkdir(nested, { recursive: true })
  const git = (...args) => execFileSync('git', args, { cwd: checkout, stdio: 'ignore' })
  git('init', '--template=')
  const config = () => readConfig({
    BSF_DATA_DIR: dataDir, BSF_PORT: '0', BSF_TOKEN: 'fixture_repository_operator_token',
    BSF_PROJECTS: JSON.stringify({ existing: join(dataDir, 'existing') }),
  })
  app = await startServer(config())
  const call = (path, { body, method = body ? 'POST' : 'GET', authenticated = true } = {}) =>
    fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, {
      method,
      headers: {
        ...(authenticated && { Authorization: 'Bearer ' + config().token }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    })
  const register = (id, path = checkout) => call('/repositories', { body: { id, path } })
  const target = { id: 'my-repo', name: 'local checkout' }
  assert.equal((await call('/repositories', { body: { id: target.id, path: checkout }, authenticated: false })).status, 401)
  assert.equal((await register(target.id)).status, 400)
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'Initial commit')
  assert.equal((await register(target.id, dataDir)).status, 400)
  assert.equal((await register(target.id, nested)).status, 400)
  assert.equal((await register(target.id, 'https://github.com/example/app')).status, 400)
  assert.equal((await register('existing')).status, 409)
  const registrations = await Promise.all([register(target.id), register(target.id)])
  assert.deepEqual(registrations.map(({ status }) => status).sort(), [201, 409])
  assert.deepEqual(await registrations.find(({ status }) => status === 201).json(), target)
  assert.ok((await (await call('/factory')).json()).projects.some(({ id }) => id === target.id))
  const project = await call('/projects', { body: { name: 'App development', repositoryId: target.id } })
  assert.equal(project.status, 201)
  const settings = await call('/integration-settings/github', { method: 'PUT', body: {
    destinations: { [target.id]: { repo: 'example/app', base: 'main' } },
  } })
  assert.equal(settings.status, 200)
  assert.deepEqual((await settings.json()).github.destinations, [{ projectId: target.id, repo: 'example/app', base: 'main' }])

  await app.close()
  app = undefined
  app = await startServer(config())
  assert.deepEqual((await (await call('/projects')).json()).repositories.find(({ id }) => id === target.id), target)
  assert.deepEqual((await (await call('/integration-settings')).json()).github.destinations,
    [{ projectId: target.id, repo: 'example/app', base: 'main' }])
})

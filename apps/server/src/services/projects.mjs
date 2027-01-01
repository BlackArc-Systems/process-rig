import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { HttpError } from './threads.mjs'

const execute = promisify(execFile)

export async function registerRepository(store, repositories, { id, path }) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(id)) {
    throw new HttpError(400, 'Enter a repository ID of up to 64 characters using letters, numbers, dots, underscores, or hyphens')
  }
  if (typeof path !== 'string' || !isAbsolute(path) || path.length > 4096 || /[\x00-\x1f\x7f]/.test(path)) {
    throw new HttpError(400, 'Enter the absolute path to a Git checkout on the ProcessRig host')
  }
  let checkout
  try {
    checkout = await realpath(path)
    const { stdout } = await execute('git', ['rev-parse', '--show-toplevel', 'HEAD^{commit}'], {
      cwd: checkout, timeout: 5000, maxBuffer: 16384,
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    })
    const [root, commit, end] = stdout.split('\n')
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) || end !== '' || await realpath(root) !== checkout) throw new Error()
  } catch {
    throw new HttpError(400, 'Choose a readable Git checkout root with at least one commit')
  }
  if (Object.hasOwn(repositories, id)) throw new HttpError(409, 'That repository ID is already registered')
  store.createRepository(id, checkout)
  repositories[id] = checkout
  return { id, name: basename(checkout) || id }
}

export function registeredRepositories(repositories) {
  return Object.entries(repositories).map(([id, path]) => ({ id, name: basename(path) || id }))
}

export function projectTargets(definition, config, managedProjects) {
  const projectRepositories = registeredRepositories(config.projects)
  const projects = projectRepositories.filter(({ id }) =>
    (definition.projects?.includes(id) ?? true) &&
    (!definition.repositories?.length || definition.repositories.some(({ key }) => config.repositoryBindings?.get(key) === id)))
  const availableRepositories = new Set(projects.map(({ id }) => id))
  const allowsEmpty = !definition.repositories?.some(({ deferred }) => !deferred)
  return {
    projects, projectRepositories,
    managedProjects: managedProjects.map((project) => ({
      ...project, available: project.repositoryId === null ? allowsEmpty : availableRepositories.has(project.repositoryId),
    })),
  }
}

export function saveProject(store, repositories, body, id) {
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new HttpError(400, 'Enter a project name of up to 100 characters')
  }
  const repositoryId = body.repositoryId
  if (repositoryId !== null && (typeof repositoryId !== 'string' || !Object.hasOwn(repositories, repositoryId))) {
    throw new HttpError(400, 'Select a registered repository or an empty workspace')
  }
  if (id && !store.project(id)) throw new HttpError(404, 'Project not found')
  const project = { id: id ?? 'prj_' + randomUUID(), name, repositoryId }
  if (id) store.updateProject(project)
  else store.createProject(project)
  return project
}

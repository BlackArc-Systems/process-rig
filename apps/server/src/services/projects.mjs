import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { HttpError } from './threads.mjs'

export function registeredRepositories(repositories) {
  return Object.entries(repositories).map(([id, path]) => ({ id, name: basename(path) || id }))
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

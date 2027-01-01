import { basename } from 'node:path'
import { normalizeGitHubDestinations, validGitHubToken } from '../../../../packages/github-delivery/src/index.mjs'
import { ProviderCredentialError } from '../services/provider-credentials.mjs'

function checkedDestinations(value, projects) {
  try {
    return normalizeGitHubDestinations(value, projects)
  } catch {
    throw new ProviderCredentialError(400, 'Map registered projects to GitHub owner/repository names and valid base branches')
  }
}

export default function githubAdapter(config) {
  const environment = config.githubDefaults ?? config.github

  function destinations(saved) {
    if (!saved.githubDestinations) return new Map(environment?.destinations)
    const registered = Object.fromEntries(Object.entries(saved.githubDestinations).filter(([id]) => Object.hasOwn(config.projects, id)))
    return checkedDestinations(registered, config.projects)
  }

  return {
    validate(saved) {
      if ((saved.githubToken !== undefined && !validGitHubToken(saved.githubToken)) ||
          (saved.githubDestinations !== undefined && (!saved.githubDestinations ||
            typeof saved.githubDestinations !== 'object' || Array.isArray(saved.githubDestinations)))) {
        throw new Error('Invalid stored GitHub settings')
      }
    },
    credentials(saved) { return [saved.githubToken, environment?.token] },
    checkUpdate(saved, secrets) {
      for (const [id, { repo, base }] of destinations(saved)) {
        if (secrets.some((secret) => [id, repo, base].some((value) => value.includes(secret)))) {
          throw new ProviderCredentialError(400, 'A GitHub destination cannot contain a credential')
        }
      }
    },
    activate(saved) {
      const mapping = destinations(saved)
      const token = saved.githubToken ?? environment?.token
      config.github = token && mapping.size ? { token, destinations: mapping } : null
    },
    list(saved) {
      return {
        configured: Boolean(config.github),
        credential: saved.githubToken ? 'managed' : environment?.token ? 'environment' : null,
        managedMappings: Boolean(saved.githubDestinations),
        destinations: [...destinations(saved)].map(([projectId, mapping]) => ({ projectId, ...mapping })),
        projects: Object.entries(config.projects).map(([id, path]) => ({ id, name: basename(path) || id })),
      }
    },
    put(next, body) {
      const fields = Object.keys(body)
      if (!fields.length || fields.some((field) => !['token', 'destinations'].includes(field))) {
        throw new ProviderCredentialError(400, 'Provide a GitHub token or project destinations')
      }
      if (body.token === null) delete next.githubToken
      else if (Object.hasOwn(body, 'token')) {
        if (!validGitHubToken(body.token)) throw new ProviderCredentialError(400, 'Enter a valid GitHub token')
        next.githubToken = body.token
      }
      if (body.destinations === null) delete next.githubDestinations
      else if (Object.hasOwn(body, 'destinations')) {
        next.githubDestinations = Object.fromEntries(checkedDestinations(body.destinations, config.projects))
      }
    },
    remove(next) {
      delete next.githubToken
      delete next.githubDestinations
    },
  }
}

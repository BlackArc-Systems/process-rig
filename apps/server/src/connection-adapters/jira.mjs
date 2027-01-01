import { validKey } from '../services/credential-file.mjs'
import { ProviderCredentialError } from '../services/provider-credentials.mjs'
import { pollEventSource, readEventSourceConfig } from '../../../../packages/event-sources/src/index.mjs'

const jiraId = 'jira-factory'

function jiraProfiles({ site, jql, email, token }) {
  let url
  try { url = new URL(site) } catch {}
  if (!url || url.protocol !== 'https:' || !/^[a-z0-9-]+\.atlassian\.net$/i.test(url.hostname) ||
      url.origin !== site || !/^[^\s:@]+@[^\s:@]+$/.test(email ?? '') || !validKey(token) ||
      [site, jql, email].some((value) => typeof value !== 'string' || value.includes(token))) {
    throw new ProviderCredentialError(400, 'Provide a Jira Cloud site, account email, API token, and JQL filter')
  }
  try {
    return readEventSourceConfig({
      BSF_EVENT_SOURCES: JSON.stringify({ [jiraId]: { type: 'jira', url: site, jql, emailEnv: 'EMAIL', tokenEnv: 'TOKEN' } }),
      EMAIL: email, TOKEN: token,
    })
  } catch {
    throw new ProviderCredentialError(400, 'Enter a valid Jira Cloud connection and a nonempty JQL query')
  }
}

export default function jiraAdapter(config) {
  const environment = new Map(config.eventSources)
  return {
    validate(saved) {
      if (saved.jira) jiraProfiles(saved.jira)
    },
    activate(saved) {
      config.eventSources = new Map([...environment, ...(saved.jira ? jiraProfiles(saved.jira) : [])])
    },
    list(saved) {
      return {
        id: jiraId, configured: Boolean(config.eventSources.get(jiraId)?.type === 'jira'), managed: Boolean(saved.jira),
        ...(saved.jira && { site: saved.jira.site, jql: saved.jira.jql, matched: saved.jira.matched }),
      }
    },
    async put(next, body) {
      const site = typeof body.site === 'string' ? body.site.trim().replace(/\/$/, '') : ''
      const jql = typeof body.jql === 'string' ? body.jql.trim() : ''
      const email = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : next.jira?.email
      const token = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : next.jira?.token
      const connection = { site, jql, email, token }
      const profiles = jiraProfiles(connection)
      try {
        const events = await pollEventSource(profiles, jiraId, AbortSignal.timeout(12_000))
        next.jira = { ...connection, matched: events.length }
      } catch {
        throw new ProviderCredentialError(422, 'Jira search failed. Check the site, token permissions, and JQL filter.')
      }

    },
    remove(next) { delete next.jira },
  }
}

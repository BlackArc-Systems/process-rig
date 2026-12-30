// Writes to one Jira ticket with the login of its event source. Error messages never hold a reply from Jira.
import { jiraPath } from './index.mjs'

const plain = (name) => name?.trim().toLowerCase()

/** The Jira connection that a ticket link came from, or undefined. */
export function ticketProfile(profiles, { url }) {
  return [...(profiles?.values() ?? [])].find((profile) => profile.type === 'jira' && new URL(profile.url).origin === new URL(url).origin)
}

export function openTicket({ profile, key, signal, fetchImpl = fetch }) {
  const issue = profile.url.slice(0, profile.url.lastIndexOf(jiraPath)) + '/rest/api/3/issue/' + encodeURIComponent(key)
  async function request(path, body) {
    let response
    try {
      response = await fetchImpl(issue + path, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal, body: body && JSON.stringify(body),
        headers: { Accept: 'application/json', Authorization: profile.authorization, ...(body && { 'Content-Type': 'application/json' }) },
      })
    } catch {
      signal?.throwIfAborted()
      throw new Error('Could not connect to Jira')
    }
    if (!response.ok || body) await response.body?.cancel()
    if (!response.ok) throw new Error('Jira returned HTTP ' + response.status)
    if (!body) return response.json().catch(() => { throw new Error('Jira returned an unreadable reply') })
  }

  return {
    /** Adds a comment with a link, unless one of the newest 100 comments has it. */
    async link(text, url) {
      const { comments } = await request('/comment?orderBy=-created&maxResults=100')
      if (JSON.stringify(comments ?? []).includes(url)) return
      await request('/comment', { body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [
        { type: 'text', text: text + ' ' }, { type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }] }] } })
    },
    /** Moves the ticket to the first of these statuses that it can have now. Returns the name of that status. */
    async move(statuses) {
      const { fields } = await request('?fields=status')
      const { transitions = [] } = await request('/transitions')
      for (const status of statuses) {
        if (plain(fields?.status?.name) === plain(status)) return fields.status.name
        const transition = transitions.find(({ to }) => plain(to?.name) === plain(status))
        if (!transition) continue
        await request('/transitions', { transition: { id: transition.id } })
        return transition.to.name
      }
      throw new Error('Jira has no move to ' + statuses.join(' or ') + '. It offers ' + (transitions.map(({ to }) => to?.name).join(', ') || 'none'))
    },
  }
}

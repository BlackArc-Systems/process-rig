// Keeps the Jira ticket of a run in step with its pull request, as the factory's x-blackarc.ticketUpdates says.
import { networkAllows } from '../../../../packages/factory-policy/src/index.mjs'
import { openTicket, ticketProfile } from '../../../../packages/event-sources/src/jira-ticket.mjs'
import { readPullRequest } from '../../../../packages/github-delivery/src/index.mjs'

export function createTicketUpdates({ config, factories, store, threads }) {
  const controller = new AbortController()
  const { fetchImpl = fetch, ticketPollMs = 5 * 60_000 } = config
  let running
  let again = false

  // The factory as it is now, so turning the setting off also stops runs that are already watched.
  function rulesOf({ factoryId = 'default' }) {
    try { return factories.get(factoryId).definition } catch { return undefined }
  }

  async function check(id) {
    const thread = store.get(id)
    const definition = rulesOf(thread)
    const rules = definition?.ticketUpdates
    if (!rules) return
    const { pull } = thread.artifact.delivery
    const { reference } = thread.eventContext
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)])
    const record = (ticket, type, message) => {
      const current = store.get(id)
      if (current) threads.record({ ...current, ticket: { ...current.ticket, ...ticket } }, type, message)
    }
    try {
      const profile = ticketProfile(config.eventSources, reference)
      if (!profile) throw new Error('No Jira connection for ' + new URL(reference.url).host)
      if (!config.github) throw new Error('GitHub is not connected')
      if (![profile.url, 'https://api.github.com'].every((url) => networkAllows([definition.governance?.networkPolicy], url))) {
        throw new Error('The factory network policy denies it')
      }
      const { merged, state } = await readPullRequest({ config: config.github, pull, signal, fetchImpl })
      const open = !merged && state === 'open'
      if (!thread.ticket && !open) return record({ finished: true }, 'ticket.finished', reference.key + ' was left as it is: the pull request was already closed')
      const ticket = openTicket({ profile, key: reference.key, signal, fetchImpl })
      if (!thread.ticket?.updated && rules.pullRequestCreated && (open || merged)) {
        await ticket.link('ProcessRig created a pull request:', pull.url)
        const status = open && await ticket.move(rules.pullRequestCreated)
        record({ updated: true, error: undefined }, 'ticket.updated', reference.key + ' has the pull request link' + (status ? ' and is in ' + status : ''))
      } else if (!thread.ticket) record({ updated: true }, 'ticket.updated', 'Watching the pull request for ' + reference.key)
      if (open) return
      const status = merged && rules.pullRequestMerged && await ticket.move(rules.pullRequestMerged)
      record({ finished: true, error: undefined }, 'ticket.finished', !merged ? reference.key + ' was left as it is: the pull request was closed without a merge'
        : 'The pull request was merged' + (status ? ' and ' + reference.key + ' is in ' + status : ''))
    } catch (error) {
      if (controller.signal.aborted) return
      const message = signal.aborted ? 'Jira or GitHub did not reply in time' : error.message
      // The same problem is written once. The next check tries again.
      if (store.get(id)?.ticket?.error !== message) record({ error: message }, 'ticket.failed', 'Could not update ' + reference.key + ': ' + message)
    }
  }

  function tick() {
    if (controller.signal.aborted) return
    if (running) { again = true; return }
    running = (async () => {
      for (const id of store.openTickets()) {
        if (controller.signal.aborted) return
        await check(id)
      }
    })().catch((error) => console.error('Ticket update failed:', error.message)).finally(() => {
      running = undefined
      if (again) { again = false; tick() }
    })
  }

  // A new pull request does not wait for the next check.
  const onChange = ({ id, status }) => {
    if (status !== 'completed') return
    const thread = store.get(id)
    if (thread?.artifact?.delivery?.status === 'completed' && !thread.ticket) tick()
  }
  threads.changes.on('change', onChange)
  const interval = setInterval(tick, ticketPollMs)
  interval.unref()
  tick()

  return {
    async close() {
      clearInterval(interval)
      threads.changes.off('change', onChange)
      controller.abort()
      await running
    },
  }
}

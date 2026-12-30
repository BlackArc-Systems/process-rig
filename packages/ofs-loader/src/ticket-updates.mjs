const moments = ['pullRequestCreated', 'pullRequestMerged']

/** x-blackarc.ticketUpdates: the Jira status for each moment, or a list where the first one that the board has is used. */
export function readTicketUpdates(value) {
  if (value === undefined) return undefined
  const entries = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value).map(([moment, statuses]) => [moment, [statuses].flat()]) : []
  if (!entries.length || entries.some(([moment, statuses]) => !moments.includes(moment) || !statuses.length || statuses.length > 10 ||
      statuses.some((status) => typeof status !== 'string' || !status.trim() || status.length > 100))) {
    throw new Error('factory.yaml: x-blackarc.ticketUpdates takes ' + moments.join(' and ') + ', each with one Jira status name or a list of up to 10')
  }
  return Object.fromEntries(entries)
}

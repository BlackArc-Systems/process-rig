import { createHash } from 'node:crypto'

// Outbound tools reach someone outside the factory, so they always need a human approval.
export const writeTools = Object.freeze({
  GMAIL_CREATE_EMAIL_DRAFT: { toolkit: 'gmail', outbound: false, fields: ['recipient_email', 'subject', 'body'] },
  GOOGLECALENDAR_CREATE_EVENT: { toolkit: 'googlecalendar', outbound: true, fields: ['summary', 'start_datetime', 'description'] },
  GOOGLESHEETS_SPREADSHEETS_VALUES_APPEND: { toolkit: 'googlesheets', outbound: false, fields: ['values'] },
  GOOGLESHEETS_UPSERT_ROWS: { toolkit: 'googlesheets', outbound: false, fields: ['rows'] },
  TWILIO_SEND_SMS: { toolkit: 'twilio', outbound: true, fields: ['to_number', 'body'] },
})

export const composioWriteTools = Object.freeze(Object.entries(writeTools)
  .map(([slug, { toolkit, outbound, fields }]) => Object.freeze({ slug, toolkit, outbound, fields })))

const stageId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
const argumentName = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const optOut = /^\W*(?:stop|stop ?all|unsubscribe|cancel|end|quit|revoke|opt ?out)\W*$/i
const isObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const onlyKeys = (value, keys) => Object.keys(value).every((key) => keys.includes(key))
const normalized = (value) => String(value).replace(/\r\n?/g, '\n').trim()

export function normalizeStages(stages, required) {
  if (stages === undefined && !required) return undefined
  if (!Array.isArray(stages) || !stages.length || stages.length > 24 || new Set(stages).size !== stages.length ||
      stages.some((id) => typeof id !== 'string' || !stageId.test(id))) {
    throw new Error('A Composio ' + (required ? 'write ' : '') + 'binding must list the unique stage IDs that can use it')
  }
  return [...stages]
}

function normalizeApproval(slug, approval, fields) {
  if (approval === 'none') {
    if (writeTools[slug].outbound) throw new Error(slug + ' reaches people outside the factory and needs a gate or preapproved texts')
    return { type: 'none' }
  }
  if (isObject(approval) && onlyKeys(approval, ['gate']) && typeof approval.gate === 'string' && stageId.test(approval.gate)) {
    return { type: 'gate', gate: approval.gate }
  }
  const rule = isObject(approval) && onlyKeys(approval, ['preapproved']) ? approval.preapproved : null
  if (isObject(rule) && onlyKeys(rule, ['field', 'replyTo', 'texts']) && rule.field !== rule.replyTo && fields.length === 2 &&
      fields.includes(rule.field) && fields.includes(rule.replyTo) && Array.isArray(rule.texts) && rule.texts.length &&
      rule.texts.length <= 40 && rule.texts.every((text) => typeof text === 'string' && text.trim() && text.length <= 1_600)) {
    return { type: 'preapproved', field: rule.field, replyTo: rule.replyTo, texts: rule.texts.map(normalized) }
  }
  throw new Error(slug + ' needs approval: {gate: <gate ID>}, {preapproved: {field, replyTo, texts}}, or none')
}

export function normalizeWriteBinding(binding) {
  const { slug, fixed = {}, fields = writeTools[slug].fields } = binding
  if (!Array.isArray(fields) || !fields.length || fields.length > 12 || new Set(fields).size !== fields.length ||
      fields.some((name) => typeof name !== 'string' || !argumentName.test(name))) {
    throw new Error(slug + ': fields must list the unique arguments a worker can fill')
  }
  if (!isObject(fixed) || Object.keys(fixed).some((name) => !argumentName.test(name) || fields.includes(name)) ||
      Buffer.byteLength(JSON.stringify(fixed)) > 8 * 1024) {
    throw new Error(slug + ': fixed must set arguments that are not in fields')
  }
  return { access: 'write', stages: normalizeStages(binding.stages, true), fields: [...fields], fixed,
    approval: normalizeApproval(slug, binding.approval, fields) }
}

// Each approved file is one unit, so a recipient cannot be paired with another file's text.
// A fenced block counts only as a whole, so approved text cannot be cut short.
function approvedValues(text) {
  const blocks = new Set()
  const lines = new Set()
  const labels = new Set()
  const outside = normalized(text).replace(/^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1[ \t]*$/gm, (_, fence, block) => {
    blocks.add(normalized(block))
    return ''
  })
  for (const line of outside.split('\n')) {
    const item = line.trim().replace(/^[-*] +/, '')
    lines.add(item)
    const labeled = /^([\w ./()-]{1,60}): +(.+)$/.exec(item.replace(/\*\*/g, ''))
    if (labeled) {
      lines.add(labeled[2].trim())
      labels.add(labeled[1].trim() + '\0' + labeled[2].trim())
    }
  }
  return (field, value) => typeof value === 'object'
    ? leaves(value).every((leaf) => blocks.has(leaf) || lines.has(leaf))
    : blocks.has(normalized(value)) || labels.has(field + '\0' + normalized(value))
}

function leaves(value) {
  if (value === null || value === undefined || value === '') return []
  if (typeof value === 'object') return Object.values(value).flatMap(leaves)
  return [normalized(value)]
}

function gateReview(thread, gate) {
  const decision = thread.state.history.flatMap(({ decisions }) => decisions ?? []).findLast(({ gateId }) => gateId === gate)
  if (!decision?.approved) return null
  const review = thread.artifactReviews?.find(({ id }) => id === decision.reviewId)
  const files = review?.versions.find(({ revision }) => revision === decision.revision)?.files ?? []
  // A review also shows other Markdown the run changed. It approves a value only when the factory names it for the gate.
  return review?.reviewFiles ? files : files.filter(({ path }) => !path || /^(?:deliverables|openspec\/changes)\//.test(path))
}

function eventSender(event) {
  try { return JSON.parse(event.context) } catch { return event.context }
}

/** Returns a check for a write binding, or null when the run has no standing approval for it. */
export function writeApproval({ approval, fields }, thread) {
  if (approval.type === 'none') return () => {}
  if (approval.type === 'gate') {
    const reviewed = gateReview(thread, approval.gate)
    if (!reviewed?.length) return null
    const files = reviewed.map(({ text }) => approvedValues(text))
    return (args) => {
      const complete = fields.every((field) => leaves(args[field]).length)
      if (!complete || !files.some((approved) => fields.every((field) => approved(field, args[field])))) {
        throw new Error('Send every field, and match one approved file exactly. Copy the values from the file approved at ' + approval.gate)
      }
    }
  }
  const event = thread.eventContext
  if (!event?.context || optOut.test(event.summary ?? '')) return null
  return (args) => {
    if (args[approval.replyTo] !== eventSender(event)) throw new Error('A preapproved text can only answer the sender of this event')
    if (!approval.texts.includes(normalized(args[approval.field]))) throw new Error('Use one of the preapproved texts exactly as written')
  }
}

const phoneDigits = (value) => String(value).replace(/\D/g, '').slice(-10)

/** True when any of these inbound events is an opt-out from the number a text is addressed to. */
export function hasOptedOut(events, number) {
  const recipient = phoneDigits(number)
  return events.some((event) => optOut.test(event.summary ?? '') && phoneDigits(eventSender(event)) === recipient)
}

export function writeKey(slug, args) {
  const stable = (value) => Array.isArray(value) ? value.map(stable)
    : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])])) : value
  return createHash('sha256').update(slug + '\0' + JSON.stringify(stable(args))).digest('hex')
}

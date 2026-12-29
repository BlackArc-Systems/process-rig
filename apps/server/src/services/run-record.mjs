// What a pull request says about the run behind it. Nothing from a stage with a private workspace goes in.
import { stageIsPrivate } from './workspace-runtime.mjs'

const quote = (text) => text.trim().split('\n').map((line) => ('> ' + line).trimEnd()).join('\n')
const section = (heading, parts) => parts.length ? heading + '\n\n' + parts.join('\n\n') : ''
const join = (parts) => parts.filter(Boolean).join('\n\n')

export function describeRun(thread, config) {
  const stages = new Map(thread.definition.blueprints.find(({ id }) => id === thread.blueprintId).stages.map((stage) => [stage.id, stage]))
  const open = ({ stageId }) => !stages.has(stageId) || !stageIsPrivate(thread, stages.get(stageId), config)
  const name = (stageId) => stages.get(stageId)?.name ?? stageId
  const history = thread.state.history.filter(open)
  const { reference } = thread.eventContext ?? {}
  const start = thread.startedFrom

  // For a factory that writes no text of its own: the last result of each stage.
  const results = [...new Map(history.map((item) => [item.stageId, item])).values()].filter(({ output }) => output?.trim())
  const answers = (thread.answeredInputs ?? []).filter(open)
  const description = join([
    section('## Request', [quote(thread.prompt)]),
    section('## What was done', results.map(({ stageId, output }) => '### ' + name(stageId) + '\n\n' + output.trim().slice(0, 3_000))),
    section('## Questions answered', answers.map(({ question, answeredBy, answer }) => quote(question) + '\n\n' + answeredBy + ': ' + answer)),
  ])

  const messages = (thread.directions ?? []).filter(({ gateId, stages: only }) => !gateId && !only)
  const decisions = history.flatMap(({ stageId, decisions: made = [] }) => made.map((decision) => ({ stageId, ...decision })))
  const record = join([
    '## Run record',
    ['- **Request:** ' + (reference?.url ? '[' + reference.key + '](' + reference.url + ') ' : '') + thread.title,
      start && '- **Started from:** `' + start.base + '` at `' + start.commit.slice(0, 12) + '`',
      '- **ProcessRig thread:** `' + thread.id + '`'].filter(Boolean).join('\n'),
    section('### Messages from the operator', messages.map(({ text }) => quote(text))),
    section('### Approvals', decisions.map(({ stageId, approved, revision, response }) =>
      '**' + name(stageId) + ':** ' + (approved ? 'approved' : 'sent back') + (revision > 1 ? ', revision ' + revision : '') +
      (response ? '\n\n' + quote(response) : ''))),
  ])
  return { description, record }
}

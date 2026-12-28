import assert from 'node:assert/strict'
import { test } from 'node:test'
import { questionsIn, typedMarkdown } from '../apps/web/src/typed-output.js'

const questions = JSON.stringify({ questions: [{ id: 'B1', category: 'API Design', question: 'Where is the check?', context: 'Two boxes.',
  options: [{ label: 'At release', tradeoff: 'One place.' }, { label: 'At upload', tradeoff: 'Earlier.' }] }], autoApplied: [], notApplicable: ['Audit'] })

test('questions read as headings, text and option lists', () => {
  assert.equal(typedMarkdown(questions), [
    '### B1 · API Design', '**Where is the check?**', 'Two boxes.', '- **At release:** One place.\n- **At upload:** Earlier.',
    '**Not applicable**', '- Audit'].join('\n\n'))
})

test('an answer shows its question, reason and confidence', () => {
  const answers = JSON.stringify({ answers: [{ id: 'B1', answer: 'At release', why: 'Simple.', confidence: 'low', flag: true }] })
  assert.equal(typedMarkdown(answers, questionsIn([{ text: 'Hello' }, { text: questions }])), [
    '### B1 · API Design', 'Where is the check?', '**Answer:** At release', '**Why:** Simple.', '*Low confidence · Flagged for you to check*'].join('\n\n'))
})

test('any other typed result reads as labelled fields', () => {
  assert.equal(typedMarkdown('{"next":"ok","pass":true,"tries":2,"testCommands":["a","b"],"score":{"total":5}}'),
    ['**Next:** ok', '**Pass:** yes', '**Tries:** 2', '**Test commands**', '- a\n- b', '**Score**', '**Total:** 5'].join('\n\n'))
  assert.equal(typedMarkdown('{"findings":[{"title":"Missing test","severity":"high"}]}'), '**Findings**\n\n### Missing test\n\n**Severity:** high')
})

test('rules applied without a question keep their name and source, and skipped topics their name', () => {
  const value = { autoApplied: [{ category: 'Security', name: 'Check the type', answer: 'Server checks it.', citation: 'OWASP' }],
    notApplicable: [{ category: 'Performance', reason: 'One file.' }] }
  assert.equal(typedMarkdown(JSON.stringify(value)), ['**Auto applied**', '### Check the type', '**Category:** Security', '**Answer:** Server checks it.',
    '**Citation:** OWASP', '**Not applicable**', '### Performance', '**Reason:** One file.'].join('\n\n'))
})

test('plain text and broken JSON stay as they are', () => {
  for (const text of ['Done.', '{"a":', '[1]', '5', '']) assert.equal(typedMarkdown(text), text)
})

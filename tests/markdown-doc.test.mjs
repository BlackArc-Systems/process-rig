// The rich editor must give back the same Markdown, because scripts parse the files a person edits at a gate.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { extensions, openForEditing } from '../apps/web/src/editor-schema.js'
import { openMarkdown } from '../apps/web/src/markdown-doc.js'
import { getSchema } from '@tiptap/core'

const plan = `---
title: "Export button"
status: draft   # not approved
---
<!-- card: T-1 | keep this line -->
# Plan: Export button

One line with REQ-001, snake_case_name, 2 * 3 * 4, List<T> and <T> in plain text.
A second line of the *same* paragraph with __strong__ and \`a|b\`.

## Tasks ##

- [ ] **T-1324**: (red) Write the failing test
  - domain: backend
  - files: \`src/export_file.js\`, tests/export_*.mjs
- [x] **T-1325**: (green) Make it pass
  - domain: backend
  - files: src/export.js

  More about this task.

- [ ] **T-1326**: Tidy up

* star one
* star two

    a loose paragraph

1. First
2. Second
   - inner
3. Third

| REQ | What it *does* | Done |
|:----|:--------------:|-----:|
| REQ-001 | Uses a_b_c and \`x \\| y\` | yes |
| REQ-002   |  Wide   cell  | no |

\`\`\`js title="x.js"
const a = "*not* _markup_"  // <T>
\`\`\`

> Quoted *text*
> on two lines

Setext heading
--------------

<details>
<summary>More</summary>
</details>

See [the docs][ref] and https://example.com/a_b, or [this](./SPEC.md "Spec").

[ref]: https://example.com/docs

***
- [ ] mixed
- plain

Last line &amp; no newline`

const clone = (doc) => structuredClone(doc)
const texts = (node, path = []) => node.type === 'text' ? [path] : (node.content ?? []).flatMap((child, index) => texts(child, [...path, index]))
const at = (doc, path) => path.reduce((node, index) => node.content[index], doc)
const find = (node, check) => check(node) ? node : (node.content ?? []).reduce((found, child) => found ?? find(child, check), undefined)
const has = (text) => (node) => node.type === 'text' && node.text.includes(text)
const words = (text) => [{ type: 'text', text }]
const paragraph = (text) => ({ type: 'paragraph', content: words(text) })

// The lines of the old and the new text that differ, after the common start and end.
function changed(before, after) {
  const [old, next] = [before.split('\n'), after.split('\n')]
  let start = 0
  while (start < old.length && old[start] === next[start]) start++
  let end = 0
  while (end < Math.min(old.length, next.length) - start && old.at(-1 - end) === next.at(-1 - end)) end++
  return { old: old.slice(start, old.length - end), next: next.slice(start, next.length - end) }
}

function edit(source, change) {
  const opened = openMarkdown(source)
  const doc = clone(opened.doc)
  change(doc)
  return opened.write(doc)
}

test('opening and saving with no change gives the same bytes', async () => {
  const awkward = ['', '\n', '\n\n# A\n\n\n\nB  \nC\\\nD\n\n\n', '- a\n\t- b\n\t\t- c\n', '1) x\n1) y\n', '+ a\n+\n+ c\n', '# \n\ntext', 'a\r\n\r\n- [ ] b\r\n  - c\r\n',
    '---\n\n# Rule first\n\n---\n', '<!-- open\n\nstill -->\n\ntext\n', '![image](a.png)\n\ntext[^1]\n\n[^1]: note\n', '    indented code\n\n~~~\ntilde\n~~~\n', '> - [ ] a\n>   b\nlazy\n']
  const files = (await readdir('docs')).filter((name) => name.endsWith('.md')).map((name) => 'docs/' + name)
  const real = await Promise.all([...files, 'README.md', 'reference/open-factory-spec/README.md'].map((path) => readFile(path, 'utf8').catch(() => '')))
  for (const source of [plan, ...awkward, ...real]) {
    const { doc, write } = openMarkdown(source)
    assert.equal(write(clone(doc)), source)
  }
})

test('one word added anywhere changes one line of the file and nothing else', async () => {
  for (const source of [plan, plan.replaceAll('\n', '\r\n'), await readFile('docs/operations.md', 'utf8')]) {
    const { doc, write } = openMarkdown(source)
    const places = texts(doc)
    assert.ok(places.length > 30)
    for (const path of places) {
      const next = clone(doc)
      const node = at(next, path)
      const middle = Math.ceil(node.text.length / 2)
      node.text = node.text.slice(0, middle) + 'zz' + node.text.slice(middle)
      const result = write(next)
      const lines = changed(source, result)
      assert.equal(lines.old.length, 1, node.text)
      assert.equal(lines.next.length, 1, node.text)
      assert.ok(lines.next[0].replace('zz', '').replace(/\r$/, '') === lines.old[0].replace(/\r$/, ''), lines.old[0] + '\n' + lines.next[0])
    }
  }
})

test('a checked box, a new task and a removed task keep every other line', () => {
  const tasks = (doc) => find(doc, ({ type }) => type === 'taskList')
  assert.deepEqual(changed(plan, edit(plan, (doc) => { tasks(doc).content[0].attrs.checked = true })), {
    old: ['- [ ] **T-1324**: (red) Write the failing test'], next: ['- [x] **T-1324**: (red) Write the failing test'] })
  assert.deepEqual(changed(plan, edit(plan, (doc) => {
    tasks(doc).content.splice(1, 0, { type: 'taskItem', attrs: { checked: false }, content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'T-1330', marks: [{ type: 'bold' }] }, ...words(': (red) New_task for <T>')] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('domain: web')] }] }] })
  })), { old: [], next: ['- [ ] **T-1330**: (red) New_task for <T>', '  - domain: web'] })
  assert.deepEqual(changed(plan, edit(plan, (doc) => { tasks(doc).content.splice(0, 1) })).next, [])
})

test('numbered lists count on after a new item', () => {
  assert.equal(edit('1. a\n2. b\n3. c\n', (doc) => { doc.content[0].content.splice(1, 0, { type: 'listItem', content: [paragraph('new')] }) }), '1. a\n2. new\n3. b\n4. c\n')
  assert.equal(edit('1. a\n1. b\n', (doc) => { doc.content[0].content.push({ type: 'listItem', content: [paragraph('new')] }) }), '1. a\n1. b\n1. new\n')
})

test('table cells, rows and columns change without touching the other rows', () => {
  const table = (doc) => find(doc, ({ type }) => type === 'table')
  assert.deepEqual(changed(plan, edit(plan, (doc) => { find(doc, has('Wide')).text = 'a | b' })), {
    old: ['| REQ-002   |  Wide   cell  | no |'], next: ['| REQ-002   |  a \\| b  | no |'] })
  const cell = (text) => ({ type: 'tableCell', content: [paragraph(text)] })
  assert.deepEqual(changed(plan, edit(plan, (doc) => { table(doc).content.push({ type: 'tableRow', content: ['REQ-003', 'New', ''].map(cell) }) })), {
    old: [], next: ['| REQ-003 | New |  |'] })
  const wide = edit('| a | b |\n|--|--|\n| 1 | 2 |\n', (doc) => { for (const row of doc.content[0].content) row.content.push(cell('x')) })
  assert.equal(wide, '| a | b | x |\n| --- | --- | --- |\n| 1 | 2 | x |\n')
})

test('new blocks and text that looks like markup keep their meaning', () => {
  const mark = (text, ...types) => ({ type: 'text', text, marks: types.map((type) => ({ type })) })
  const cases = [
    [[paragraph('REQ-001 a_b_c 2 * 3 <T> List<T> https://a.example/x_y')], 'REQ-001 a_b_c 2 * 3 <T> List<T> https://a.example/x_y'],
    [[paragraph('literal *stars* here')], 'literal \\*stars\\* here'],
    [[paragraph('# not a heading')], '\\# not a heading'], [[paragraph('1. not a list')], '1\\. not a list'], [[paragraph('- [ ] not a task')], '\\- \\[ \\] not a task'],
    [[{ type: 'paragraph', content: [mark('bold ', 'bold'), mark('both', 'bold', 'italic'), mark(' x', 'code')] }], '**bold *both***` x`'],
    [[{ type: 'heading', attrs: { level: 3 }, content: words('Title') }, paragraph('Text')], '### Title\n\nText'],
    [[{ type: 'paragraph', content: [{ type: 'text', text: 'docs', marks: [{ type: 'link', attrs: { href: './a b.md', target: '_blank' } }] }] }], '[docs](<./a b.md>)'],
    [[{ type: 'codeBlock', attrs: { language: null }, content: words('```\nx') }], '````\n```\nx\n````'],
    [[{ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [paragraph('Done')] }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('Plain')] }] }], '- [x] Done\n- Plain'],
    [[{ type: 'blockquote', content: [paragraph('a'), paragraph('b')] }], '> a\n>\n> b'],
    [[{ type: 'paragraph', content: [...words('one'), { type: 'hardBreak' }, ...words('two')] }, { type: 'paragraph' }], 'one\\\ntwo'],
  ]
  for (const [content, expected] of cases) {
    const output = edit('# Kept  \n', (doc) => { doc.content.push(...content) })
    assert.equal(output, '# Kept  \n\n' + expected + '\n')
    const again = openMarkdown(output)
    assert.equal(again.write({ type: 'doc', content: [again.doc.content[0], ...content] }), output, 'reads back as the same document')
  }
})

test('what the editor cannot show safely stays as its source text', () => {
  const { doc } = openMarkdown(plan)
  const sources = doc.content.filter(({ type }) => type === 'sourceBlock').map(({ content }) => content[0].text)
  assert.deepEqual(sources.map((text) => text.split('\n')[0]), ['---', '<!-- card: T-1 | keep this line -->', '<details>',
    'See [the docs][ref] and https://example.com/a_b, or [this](./SPEC.md "Spec").', '[ref]: https://example.com/docs'])
  assert.match(edit(plan, (next) => { find(next, has('card: T-1')).text = '<!-- card: T-2 -->' }), /^---\ntitle: "Export button"\nstatus: draft {3}# not approved\n---\n<!-- card: T-2 -->\n# Plan/)
})

test('the editor holds every document without loss, and falls back to source text', async () => {
  const schema = getSchema(extensions)
  for (const source of [plan, await readFile('docs/operations.md', 'utf8'), await readFile('README.md', 'utf8'), '']) {
    const { doc, write } = openForEditing(source)
    assert.ok(doc.content.length > 1 || !source, 'opens in its rich form')
    const node = schema.nodeFromJSON(doc)
    node.check()
    assert.equal(write(node.toJSON()), source)
  }
})

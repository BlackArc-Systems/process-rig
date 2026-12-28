// State files: JSON or YAML with a schema, changed only through typed operations
// (set, merge, append, increment, remove) on JSON pointer paths.
// JSON keeps key order, indent and the final newline. YAML is edited in its own text: a changed scalar,
// an appended list item, a new or removed key replace only their own bytes, so comments, anchors, quoting and
// key order stay. Every edit is checked by parsing the result again; if a text edit cannot be proven,
// the edit falls back to the yaml Document model, and if that cannot be proven either, it is refused.
import { isDeepStrictEqual } from 'node:util'
import { isCollection, isMap, isScalar, isSeq, parseDocument, stringify } from 'yaml'
import { compileSchema } from '../../behaviors/src/manifest.mjs'

export const operations = ['set', 'merge', 'append', 'increment', 'remove']
const pointerPattern = /^(?:\/(?:[^~/]|~[01])*)*$/
const yamlOptions = { uniqueKeys: true }
const toJs = (document) => document.toJS({ maxAliasCount: 100 })

export class StateError extends Error {}

export function formatOf(file) {
  return /\.json$/i.test(file) ? 'json' : /\.ya?ml$/i.test(file) ? 'yaml' : null
}

export function parsePointer(path) {
  if (typeof path !== 'string' || !pointerPattern.test(path)) throw new StateError('Paths are JSON pointers such as /counters/runs')
  return path ? path.slice(1).split('/').map((key) => key.replaceAll('~1', '/').replaceAll('~0', '~')) : []
}

export const pointerOf = (tokens) => tokens.map((key) => '/' + String(key).replaceAll('~', '~0').replaceAll('/', '~1')).join('')

function parseYaml(text) {
  const document = parseDocument(text, yamlOptions)
  if (document.errors.length) throw new StateError('The YAML state file does not parse: ' + document.errors[0].message.split('\n')[0])
  return document
}

export function openState(text, format) {
  if (format === 'json') {
    let value
    try { value = JSON.parse(text) } catch { throw new StateError('The JSON state file does not parse') }
    const indent = /^\{\s*\n([ \t]+)/.exec(text)?.[1] ?? /\n([ \t]+)\S/.exec(text)?.[1] ?? ''
    return { format, value, indent: indent.startsWith('\t') ? '\t' : indent.length, newline: text.endsWith('\n'), text }
  }
  if (format === 'yaml') return { format, value: toJs(parseYaml(text)), text }
  throw new StateError('State files are JSON or YAML')
}

export function serializeState(state) {
  if (state.format === 'json') {
    return (state.indent ? JSON.stringify(state.value, null, state.indent) : JSON.stringify(state.value)) + (state.newline ? '\n' : '')
  }
  return state.text
}

export function getAt(state, path = '') {
  let current = state.value ?? state
  for (const key of parsePointer(path)) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return undefined
    current = current[key]
  }
  return current
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function locate(root, tokens, label) {
  let parent = root
  for (const key of tokens.slice(0, -1)) {
    if (parent === null || typeof parent !== 'object' || !Object.hasOwn(parent, key)) throw new StateError(label + ': the parent of the path does not exist')
    parent = parent[key]
  }
  if (parent === null || typeof parent !== 'object') throw new StateError(label + ': the parent of the path does not exist')
  return parent
}

function valueAt(root, tokens) {
  let current = root
  for (const key of tokens) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return undefined
    current = current[key]
  }
  return current
}

// Apply one operation to a plain value. Returns the changed paths, in order.
function applyToValue(root, op) {
  if (!op || typeof op !== 'object' || !operations.includes(op.op)) throw new StateError('Unknown operation ' + String(op?.op))
  const tokens = parsePointer(op.path)
  const label = op.op + ' ' + op.path
  if (op.op === 'merge') {
    const target = tokens.length ? valueAt(root, tokens) : root
    if (!isObject(target)) throw new StateError(label + ': merge needs an object at the path')
    if (!isObject(op.value)) throw new StateError(label + ': merge takes an object value')
    return Object.keys(op.value).flatMap((key) => applyToValue(root, { op: 'set', path: pointerOf([...tokens, key]), value: op.value[key] }))
  }
  if (!tokens.length) throw new StateError(label + ': name a key path, not the whole file')
  const parent = locate(root, tokens, label)
  const key = tokens.at(-1)
  const exists = Object.hasOwn(parent, key)
  if (op.op === 'set') {
    if (op.value === undefined) throw new StateError(label + ': set needs a value')
    if (Array.isArray(parent) && !(/^\d+$/.test(key) && Number(key) <= parent.length)) throw new StateError(label + ': not a list index')
    parent[key] = structuredClone(op.value)
  } else if (op.op === 'remove') {
    if (!exists) throw new StateError(label + ': there is no value at the path')
    if (Array.isArray(parent)) parent.splice(Number(key), 1)
    else delete parent[key]
  } else if (op.op === 'append') {
    if (!Array.isArray(parent[key])) throw new StateError(label + ': append needs a list at the path')
    if (op.value === undefined) throw new StateError(label + ': append needs a value')
    parent[key].push(structuredClone(op.value))
  } else if (op.op === 'increment') {
    const by = op.by ?? 1
    if (typeof parent[key] !== 'number' || typeof by !== 'number' || !Number.isFinite(by)) throw new StateError(label + ': increment needs a number at the path')
    parent[key] += by
  }
  return [op.path]
}

export function replayOps(value, ops) {
  const copy = structuredClone(value)
  for (const op of ops) applyToValue(copy, op)
  return copy
}

// YAML text edits. Each returns new text or null when it cannot edit in place.
const lineStart = (text, offset) => text.lastIndexOf('\n', offset - 1) + 1
const lineEnd = (text, offset) => { const at = text.indexOf('\n', offset); return at < 0 ? text.length : at + 1 }
const flow = (node) => node?.flow || node?.srcToken?.type === 'flow-collection'

function render(value, indent) {
  const text = stringify(value, { lineWidth: 0 }).replace(/\n$/, '')
  return text.split('\n').map((line, index) => index ? ' '.repeat(indent) + line : line).join('\n')
}
const scalarText = (value) => value === null ? 'null' : stringify(value, { lineWidth: 0 }).replace(/\n$/, '')
const isScalarValue = (value) => value === null || ['string', 'number', 'boolean'].includes(typeof value)

function nodeAt(document, tokens) {
  return tokens.length ? document.getIn(tokens, true) : document.contents
}

function yamlTextEdit(text, op) {
  const document = parseDocument(text, { ...yamlOptions, keepSourceTokens: true })
  const tokens = parsePointer(op.path)
  if (op.op === 'increment' || (op.op === 'set' && isScalarValue(op.value))) {
    const node = nodeAt(document, tokens)
    if (isScalar(node) && node.range) {
      const value = op.op === 'increment' ? node.value + (op.by ?? 1) : op.value
      if (!['PLAIN', 'QUOTE_DOUBLE', 'QUOTE_SINGLE', undefined].includes(node.type)) return null
      return text.slice(0, node.range[0]) + scalarText(value) + text.slice(node.range[1])
    }
    if (op.op === 'increment' || node !== undefined) return null
  }
  if (op.op === 'append') {
    const seq = nodeAt(document, tokens)
    if (!isSeq(seq) || flow(seq) || !seq.items.length) return null
    const last = seq.items.at(-1)
    const start = last.range?.[0]
    if (start === undefined) return null
    const prefix = text.slice(lineStart(text, start), start)
    const match = /^(\s*)-\s+$/.exec(prefix)
    if (!match) return null
    const at = lineEnd(text, Math.max(start, (last.range[1] ?? start) - 1))
    const item = match[1] + '- ' + render(op.value, match[1].length + 2) + '\n'
    return text.slice(0, at) + (text.slice(0, at).endsWith('\n') ? '' : '\n') + item + text.slice(at)
  }
  const parentTokens = tokens.slice(0, -1)
  const map = parentTokens.length ? nodeAt(document, parentTokens) : document.contents
  if (!isMap(map) || flow(map) || !map.items.length) return null
  const key = tokens.at(-1)
  const pair = map.items.find((item) => String(item.key?.value ?? item.key) === key)
  if (op.op === 'set' && !pair) {
    const first = map.items[0].key
    const last = map.items.at(-1)
    if (!first?.range || !(last.value ?? last.key)?.range) return null
    const indent = first.range[0] - lineStart(text, first.range[0])
    const end = (last.value ?? last.key).range
    const at = lineEnd(text, Math.max(end[0], end[1] - 1))
    const body = isCollection(document.createNode(op.value)) && Object.keys(op.value).length
      ? '\n' + ' '.repeat(indent + 2) + render(op.value, indent + 2) : ' ' + render(op.value, indent + 2)
    const line = ' '.repeat(indent) + scalarText(key) + ':' + body + '\n'
    return text.slice(0, at) + (text.slice(0, at).endsWith('\n') ? '' : '\n') + line + text.slice(at)
  }
  if (op.op === 'remove' && pair?.key?.range) {
    const end = (pair.value ?? pair.key).range
    return text.slice(0, lineStart(text, pair.key.range[0])) + text.slice(lineEnd(text, Math.max(end[0], end[1] - 1)))
  }
  return null
}

function yamlDocumentEdit(text, op) {
  const document = parseYaml(text)
  const path = parsePointer(op.path)
  if (op.op === 'set') document.setIn(path, op.value)
  else if (op.op === 'remove') document.deleteIn(path)
  else if (op.op === 'append') document.addIn(path, op.value)
  else if (op.op === 'increment') document.setIn(path, document.getIn(path) + (op.by ?? 1))
  return document.toString()
}

// Apply operations in order; all or nothing. Returns the changed paths.
export function applyOps(state, ops) {
  if (!Array.isArray(ops) || !ops.length) throw new StateError('List at least one operation')
  const value = structuredClone(state.value)
  let text = state.text
  const changed = []
  for (const op of ops) {
    const singles = op?.op === 'merge' && isObject(op.value)
      ? Object.keys(op.value).map((key) => ({ op: 'set', path: pointerOf([...parsePointer(op.path), key]), value: op.value[key] })) : [op]
    const paths = applyToValue(value, op)
    for (const path of paths) if (!changed.includes(path)) changed.push(path)
    if (state.format !== 'yaml') continue
    for (const single of singles) {
      const expected = replayOps(toJs(parseYaml(text)), [single])
      const attempts = [() => yamlTextEdit(text, single), () => yamlDocumentEdit(text, single)]
      let next = null
      for (const attempt of attempts) {
        const candidate = attempt()
        if (candidate !== null && isDeepStrictEqual(toJs(parseDocument(candidate, yamlOptions)), expected)) { next = candidate; break }
      }
      if (next === null) throw new StateError(single.op + ' ' + single.path + ': this YAML node cannot be edited safely (an anchor or an unusual layout)')
      text = next
    }
  }
  if (state.format === 'yaml' && !isDeepStrictEqual(toJs(parseYaml(text)), value)) throw new StateError('The YAML edit did not give the expected value')
  state.value = value
  if (state.format === 'yaml') state.text = text
  return changed
}

const schemaChecks = new WeakMap()
// The schema check message keeps the path and the rule, never the value.
export function checkState(state, schema) {
  if (!schemaChecks.has(schema)) schemaChecks.set(schema, compileSchema(schema, 'State schema'))
  const check = schemaChecks.get(schema)
  if (check(state.value ?? state)) return null
  return (check.errors ?? []).slice(0, 5).map((error) => (error.instancePath || '/') + ' ' + error.message).join(', ')
}

// The per-leaf operations that turn one value into another: set and remove per changed leaf,
// append when a list only grew at the end.
export function deriveOps(before, after, path = '') {
  if (isDeepStrictEqual(before, after)) return []
  if (isObject(before) && isObject(after)) {
    const ops = []
    for (const key of Object.keys(before)) {
      const child = path + pointerOf([key])
      if (!Object.hasOwn(after, key)) ops.push({ op: 'remove', path: child })
      else ops.push(...deriveOps(before[key], after[key], child))
    }
    for (const key of Object.keys(after)) {
      if (!Object.hasOwn(before, key)) ops.push({ op: 'set', path: path + pointerOf([key]), value: after[key] })
    }
    return ops
  }
  if (path && Array.isArray(before) && Array.isArray(after) && after.length > before.length &&
      isDeepStrictEqual(before, after.slice(0, before.length))) {
    return after.slice(before.length).map((value) => ({ op: 'append', path, value }))
  }
  if (!path) throw new StateError('A state file must stay an object')
  return [{ op: 'set', path, value: after }]
}

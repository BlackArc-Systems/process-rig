import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { stringify } from 'yaml'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'

// A small exported stack, written the way `stack export --ofs` writes it. Folder names are
// deliberately out of rank order so the test proves the loader orders by layer.
const modules = {
  'c-register/SKILL.md': { layer: 'register', text: '---\nname: blackarc-voice\ndescription: Register.\n---\nLayer: register. Yields to proof.\n' },
  'a-voice/SKILL.md': { layer: 'voice', text: '---\nname: josh-voice\ndescription: Voice.\n---\nLayer: voice. Yields to register.\n' },
  'b-clean/SKILL.md': { layer: 'clean', text: '---\nname: humanize\ndescription: Clean.\n---\nLayer: clean. Yields to voice.\n' },
}
const sha = (text) => createHash('sha256').update(text).digest('hex')

function header({ stack = 'blackarc-runbook', phase = 'edit', files = modules } = {}) {
  const extension = { stackExport: { stack, version: '0.1.0', phase, source: sha('stack source'),
    files: Object.entries(files).map(([path, { layer, text }]) => ({ path, layer, digest: sha(text) })) } }
  return '---\n' + stringify({ name: 'stack-' + stack, description: 'Stack header.', 'x-blackarc': extension }) +
    '---\nApply the layers in order. Facts belong to the task layer. A higher rank wins style ties.\n'
}

async function factory(t, { stackLine = '\nx-blackarc:\n  stack: { use: blackarc-runbook, phase: edit }', headerText = header(), files = modules } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-skill-stack-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'factory.yaml'), `schemaVersion: '0.2.0'
name: Stack sample
repositories: []
workerDefaults: { model: auto }
x-blackarc:
  standaloneWorkers: [lead, editor]
`)
  await mkdir(join(dir, 'workers', 'lead'), { recursive: true })
  await writeFile(join(dir, 'workers', 'lead', 'worker.md'), '---\nworkerRole: foreman\n---\nLead the work.\n')
  const skills = join(dir, 'workers', 'editor', 'skills')
  await mkdir(skills, { recursive: true })
  await writeFile(join(dir, 'workers', 'editor', 'worker.md'), '---\nworkerRole: custom' + stackLine + '\n---\nEdit the draft.\n')
  for (const [path, { text }] of Object.entries(files)) {
    await mkdir(join(skills, path, '..'), { recursive: true })
    await writeFile(join(skills, path), text)
  }
  if (headerText) {
    await mkdir(join(skills, '00-stack-blackarc-runbook'), { recursive: true })
    await writeFile(join(skills, '00-stack-blackarc-runbook', 'SKILL.md'), headerText)
  }
  await mkdir(join(skills, 'notes'), { recursive: true })
  await writeFile(join(skills, 'notes', 'SKILL.md'), '---\nname: notes\n---\nKeep notes short.\n')
  return dir
}

const editor = async (dir) => (await loadFactory(dir)).workers.find(({ id }) => id === 'editor')

test('stack skills reach the worker in rank order with the header first', async (t) => {
  const worker = await editor(await factory(t))
  assert.deepEqual(worker.skills.map(({ name }) => name), ['stack-blackarc-runbook', 'humanize', 'josh-voice', 'blackarc-voice', 'notes'])
  assert.deepEqual(worker.stack, { use: 'blackarc-runbook', phase: 'edit', version: '0.1.0', layers: ['clean', 'voice', 'register'] })
})

test('a worker with no stack line loads exactly as before', async (t) => {
  const plain = await editor(await factory(t, { stackLine: '' }))
  assert.equal(plain.stack, undefined)
  assert.deepEqual(plain.skills.map(({ name }) => name).sort(), ['blackarc-voice', 'humanize', 'josh-voice', 'notes', 'stack-blackarc-runbook'])
  assert.equal(plain.skills.find(({ name }) => name === 'humanize').content, modules['b-clean/SKILL.md'].text.trim())
})

test('an exported folder with a changed file fails validation with the file name', async (t) => {
  const changed = { ...modules, 'a-voice/SKILL.md': { layer: 'voice', text: modules['a-voice/SKILL.md'].text + 'Use em dashes.\n' } }
  await assert.rejects(loadFactory(await factory(t, { files: changed })),
    /workers\/editor\/skills\/a-voice\/SKILL\.md: changed since the stack was exported/)
})

test('stack export problems fail validation with a clear message', async (t) => {
  await assert.rejects(loadFactory(await factory(t, { headerText: '' })), /workers\/editor\/worker.md: stack blackarc-runbook has no exported header/)
  await assert.rejects(loadFactory(await factory(t, { headerText: header({ phase: 'write' }) })), /exported for phase write, not edit/)
  const missing = { ...modules }
  delete missing['c-register/SKILL.md']
  await assert.rejects(loadFactory(await factory(t, { files: missing, headerText: header() })), /c-register\/SKILL\.md: listed in stack blackarc-runbook but missing/)
  const twoVoices = { ...modules, 'c-register/SKILL.md': { ...modules['c-register/SKILL.md'], layer: 'voice' } }
  await assert.rejects(loadFactory(await factory(t, { headerText: header({ files: twoVoices }) })), /two voice files/)
  const wrongPhase = { ...modules, 'c-register/SKILL.md': { ...modules['c-register/SKILL.md'], layer: 'format' } }
  await assert.rejects(loadFactory(await factory(t, { headerText: header({ files: wrongPhase }) })), /layer format is not part of phase edit/)
  await assert.rejects(loadFactory(await factory(t, { stackLine: '\nx-blackarc:\n  stack: { use: Bad Name }' })), /x-blackarc.stack needs use \(a stack name\) and phase/)
})

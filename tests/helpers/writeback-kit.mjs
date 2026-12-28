// A live folder, a pinned run copy and the write-back calls, for unit tests of changesets, merges and conflicts.
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readWorkspaces, pinWorkspace } from '../../packages/workspaces/src/index.mjs'
import { updateStateFile, writeCopy } from '../../packages/workspaces/src/copy.mjs'
import { applyChangeset, freezeChangeset } from '../../packages/workspaces/src/writeback.mjs'
import { tempFolder, writeFiles } from './workspace-app.mjs'

export const counterSchema = { type: 'object', required: ['counters'], properties: {
  counters: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } },
  log: { type: 'array' }, x: {}, y: {} } }

export async function liveFolder(t, files) {
  const live = await tempFolder(t, 'processrig-live-')
  await writeFiles(live, files)
  t.after(() => rm(live + '-backups', { recursive: true, force: true }))
  return live
}

export function bind(live, entry = {}) {
  return readWorkspaces({ BSF_WORKSPACES: JSON.stringify({ ws: { path: live, include: ['state.yaml', 'state.json', 'docs/**'],
    write: 'auto', history: 'backup', backupDir: live + '-backups', ...entry } }) }, {}, '/nowhere/data').get('ws')
}

export const declaration = (extra = {}) => ({ id: 'ws', write: 'auto', overwrite: false, editors: 'code',
  state: [{ file: 'state.yaml', format: 'yaml', schema: counterSchema }, { file: 'state.json', format: 'json', schema: counterSchema }], ...extra })

export async function run(t, binding, decl = declaration(), threadId = 'thr_' + Math.random().toString(16).slice(2, 10)) {
  const root = await tempFolder(t, 'processrig-pin-')
  const pin = await pinWorkspace({ binding, root })
  const work = join(root, 'work')
  const journal = { entries: [], read() { return this.entries.at(-1) ?? null }, write(entry) { this.entries.push(structuredClone(entry)) } }
  const audits = []
  return {
    root, work, pin, journal, audits, threadId,
    state: (file, ops) => updateStateFile({ root, work, binding, declaration: decl, file, ops, stage: 'edit' }),
    write: (path, content) => writeCopy({ work, binding, declaration: decl, path, content }),
    freeze: () => freezeChangeset({ binding, declaration: decl, root, pin, threadId, stageId: 'save' }),
    apply: (changeset, options = {}) => applyChangeset({ binding, declaration: decl, root, changeset, mode: decl.write, journal,
      audit: (type, message, data) => audits.push({ type, message, data }), threadId, factoryId: 'sample', stageId: 'save', ...options }),
  }
}

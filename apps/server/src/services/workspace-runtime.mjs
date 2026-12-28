// The run side of persistent workspaces: binding checks at create, pins, worker tools, behavior mounts,
// and the write-back points (a gate approval, an auto stage, the end of the run).
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pinnedPath } from '../../../../packages/sandbox/src/index.mjs'
import { modeRank, pinWorkspace, sha256, walkFolder } from '../../../../packages/workspaces/src/index.mjs'
import { listCopy, openStateFile, patchCopy, readOpsLog, readPart, readStateFile, searchCopy, updateStateFile, writeCopy } from '../../../../packages/workspaces/src/copy.mjs'
import { applyChangeset, changesetSummary, freezeChangeset } from '../../../../packages/workspaces/src/writeback.mjs'
import { checkState, deriveOps, openState } from '../../../../packages/workspaces/src/state.mjs'
import { testCondition } from '../../../../packages/engine/src/index.mjs'

// At thread create: every declared workspace is bound on the host, the host ceiling covers the mode,
// and a worker stage that reads a provider-limited workspace runs on one of those model profiles.
export function checkWorkspaceBindings(definition, blueprint, config, modelSelection = {}) {
  for (const workspace of definition.workspaces ?? []) {
    const binding = config.workspaces?.get(workspace.id)
    if (!binding) throw new Error('Bind workspace ' + workspace.id + ' in BSF_WORKSPACES before running this factory')
    if (modeRank(workspace.write) > modeRank(binding.write)) {
      throw new Error('Workspace ' + workspace.id + ' needs write: ' + workspace.write + ', but the host allows only ' + binding.write)
    }
    if (workspace.editors !== 'none' && !binding.content) throw new Error('Workspace ' + workspace.id + ' is bound with content: false, so it cannot be edited')
  }
  for (const stage of blueprint.stages ?? []) {
    for (const { id } of stage.workspaces ?? []) {
      const providers = config.workspaces?.get(id)?.providers
      const provider = modelSelection[stage.worker]?.provider
      if (providers && provider && !providers.includes(provider)) {
        throw new Error('Stage ' + stage.id + ' reads workspace ' + id + ', which the host limits to model profiles ' + providers.join(', '))
      }
    }
  }
}

// The model profiles a stage may send data to, or null for no limit. Its web research stays inside them too.
export function stageProviders(stage, config) {
  const limits = (stage.workspaces ?? []).map(({ id }) => config.workspaces?.get(id)?.providers).filter(Boolean)
  return limits.length ? limits.reduce((left, right) => left.filter((id) => right.includes(id))) : null
}

const newestPins = (thread) => Object.fromEntries((thread.workspacePins ?? []).map((pin) => [pin.id, pin]))

export function workspaceRunData(thread) {
  return { 'run.workspaces': newestPins(thread), 'run.writeback': thread.writebackResults ?? {} }
}

// Does this stage read or change a private workspace? Then its records keep digests only.
export function stageIsPrivate(thread, stage, config) {
  const ids = [...(stage.workspaces ?? []).map(({ id }) => id), ...Object.values(stage.behavior?.mounts ?? {}),
    ...Object.values(stage.behavior?.with ?? {}).filter((value) => value && typeof value.state === 'string').map(({ state }) => state),
    ...(stage.writeBack ?? []).map(({ id }) => id)]
  return ids.some((id) => config.workspaces?.get(id)?.private !== false)
}

export function createWorkspaceRuntime({ config, runData }) {
  const declared = (thread, id) => thread.definition.workspaces?.find((item) => item.id === id)
  const binding = (id) => {
    const found = config.workspaces?.get(id)
    if (!found) throw new Error('Workspace ' + id + ' is no longer bound on this host')
    return found
  }
  const root = (thread, id) => pinnedPath(config.dataDir, thread.id, id)
  const work = (thread, id) => join(root(thread, id), 'work')
  const closed = (thread, id) => (thread.closedWorkspaces ?? []).includes(id)
  // Inside a parallel scope, the first branch that edits a workspace owns its copy for the run.
  const branchOwners = new Map()
  const claimEdit = (thread, stage, id) => {
    const stages = thread.definition.blueprints?.find((item) => item.id === thread.blueprintId)?.stages ?? []
    const scope = stages.find((item) => item.id === stage.parentId)
    if (!scope?.parallel) return
    const key = thread.id + '\0' + id + '\0' + scope.id
    const owner = branchOwners.get(key) ?? stage.id
    if (owner !== stage.id) throw new Error(stage.name + ': workspace ' + id + ' is editable by one branch only; ' + owner + ' already edits it')
    branchOwners.set(key, owner)
  }

  async function edited(thread, id) {
    if ((await readOpsLog(root(thread, id))).length) return true
    const base = join(root(thread, id), 'base')
    const copy = work(thread, id)
    const paths = [...new Set([...await walkFolder(base), ...await walkFolder(copy)])]
    for (const path of paths) {
      const [a, b] = await Promise.all([readFile(join(base, path)).catch(() => null), readFile(join(copy, path)).catch(() => null)])
      if (!a || !b || !a.equals(b)) return true
    }
    return false
  }

  async function pin(thread, id, number, stage) {
    const record = await pinWorkspace({ binding: binding(id), root: root(thread, id), pin: number, stage })
    for (const entry of declared(thread, id).state ?? []) {
      if (!record.files.some(({ path }) => path === entry.file)) continue
      const { state } = await openStateFile(work(thread, id), declared(thread, id), entry.file)
      const failure = checkState(state, entry.schema)
      if (failure) throw new Error('Workspace ' + id + ': ' + entry.file + ' does not match its schema at the start: ' + failure)
    }
    return record
  }

  return {
    // At the start of a run, when its workspace is prepared. Demo runs take no copy.
    async pinAll(thread, onPinned) {
      const pins = []
      for (const workspace of thread.definition.workspaces ?? []) {
        const record = await pin(thread, workspace.id, 1, null)
        pins.push(record)
        onPinned(record)
      }
      return { ...thread, workspacePins: pins,
        workspacePrivate: (thread.definition.workspaces ?? []).some(({ id }) => config.workspaces?.get(id)?.private !== false) }
    },

    // repin: a fresh copy before this stage, only while the run has made no edits (or after a conflict).
    async repin(thread, stage, onPinned) {
      let pins = thread.workspacePins ?? []
      for (const id of stage.repin ?? []) {
        if (closed(thread, id)) throw new Error(stage.name + ': workspace ' + id + ' was already written back')
        // After a conflict or a rejected changeset, the edits are not wanted: the stage starts again from live bytes.
        const startOver = ['conflict', 'rejected'].includes(thread.writebackResults?.[id]?.status)
        if (!startOver && await edited(thread, id)) {
          throw new Error(stage.name + ': repin of workspace ' + id + ' is refused because this run already edited its copy')
        }
        const number = pins.filter((item) => item.id === id).length + 1
        const record = await pin(thread, id, number, stage.id)
        pins = [...pins, record]
        onPinned(record)
      }
      const results = { ...(thread.writebackResults ?? {}) }
      for (const id of stage.repin ?? []) delete results[id]
      return { ...thread, workspacePins: pins, writebackResults: results, pendingWriteback: Object.fromEntries(
        Object.entries(thread.pendingWriteback ?? {}).filter(([id]) => !(stage.repin ?? []).includes(id))) }
    },

    // Mount folders for a behavior stage: the run's work copies.
    mounts(thread, stage) {
      return Object.fromEntries(Object.entries(stage.behavior?.mounts ?? {}).map(([name, id]) => [name, work(thread, id)]))
    },

    async mountDigests(thread, stage) {
      const digests = {}
      for (const [name, id] of Object.entries(stage.behavior?.mounts ?? {})) {
        const copy = work(thread, id)
        const lines = []
        for (const path of await walkFolder(copy)) lines.push(path + '\0' + sha256(await readFile(join(copy, path))) + '\n')
        digests[name] = 'sha256:' + sha256(lines.sort().join(''))
      }
      return digests
    },

    async stateValues(thread, stage) {
      const values = {}
      for (const [key, value] of Object.entries(stage.behavior?.with ?? {})) {
        if (!value || typeof value.state !== 'string') continue
        values[key] = (await readStateFile({ work: work(thread, value.state), declaration: declared(thread, value.state),
          file: value.file, path: value.path ?? '' })).value
      }
      return values
    },

    // Put a behavior's returned mount files and state operations into the work copies. A schema failure fails the stage.
    async applyBehaviorChanges(thread, stage, { files = [], ops = [] }) {
      const changed = []
      for (const { mount, path, text } of files) {
        const id = stage.behavior.mounts[mount]
        if (closed(thread, id)) throw new Error(stage.name + ': workspace ' + id + ' was already written back')
        claimEdit(thread, stage, id)
        const declaration = declared(thread, id)
        const entry = declaration.state.find(({ file }) => file === path)
        if (entry) {
          const current = await openStateFile(work(thread, id), declaration, path).catch(() => null)
          const next = openState(text, entry.format)
          const derived = deriveOps(current?.state.value ?? {}, next.value)
          if (!current) throw new Error(stage.name + ': ' + path + ' does not exist in workspace ' + id + '; state files are created on the host')
          if (derived.length) {
            await updateStateFile({ root: root(thread, id), work: work(thread, id), binding: binding(id), declaration, file: path, ops: derived, stage: stage.id })
          }
        } else {
          await writeCopy({ work: work(thread, id), binding: binding(id), declaration, path, content: text })
        }
        changed.push({ workspace: id, path })
      }
      for (const { mount, file, ops: list } of ops) {
        const id = stage.behavior.mounts[mount]
        if (closed(thread, id)) throw new Error(stage.name + ': workspace ' + id + ' was already written back')
        claimEdit(thread, stage, id)
        const result = await updateStateFile({ root: root(thread, id), work: work(thread, id), binding: binding(id),
          declaration: declared(thread, id), file, ops: list, stage: stage.id })
        changed.push({ workspace: id, path: file, keys: result.changed })
      }
      return changed
    },

    // Tools for a worker stage that lists workspaces. Each returns { content, evidence } for the trace.
    tools(thread, stage) {
      const listed = stage.workspaces ?? []
      if (!listed.length) return []
      const ids = listed.map(({ id }) => id)
      const editable = listed.filter(({ edit }) => edit).map(({ id }) => id)
      const stateFiles = [...new Set(listed.flatMap(({ id }) => declared(thread, id).state.map(({ file }) => file)))]
      const pick = (args, set = ids) => {
        if (!set.includes(args?.workspace)) throw new Error('This stage cannot use workspace ' + String(args?.workspace))
        return args.workspace
      }
      const evidence = (workspace, extra) => ({ workspace, ...extra })
      const fn = (name, description, properties, required) => ({ type: 'function', function: { name, description,
        parameters: { type: 'object', additionalProperties: false, required, properties } } })
      const workspaceArg = (set) => ({ type: 'string', enum: set, description: 'The workspace ID' })
      const tools = [
        { definition: fn('workspace_list', 'List a folder of a persistent workspace (the run copy). Omit path for the root.',
          { workspace: workspaceArg(ids), path: { type: 'string' } }, ['workspace']),
        async execute(args) {
          const id = pick(args)
          const result = await listCopy(work(thread, id), args.path)
          return { content: JSON.stringify(result), evidence: evidence(id, { path: args.path ?? '.' }) }
        } },
        { definition: fn('workspace_read', 'Read a text file of a persistent workspace by lines (the run copy).',
          { workspace: workspaceArg(ids), path: { type: 'string' }, offset: { type: 'integer', minimum: 1, description: 'First line, default 1' },
            limit: { type: 'integer', minimum: 1, maximum: 4000, description: 'Lines, up to 4000' } }, ['workspace', 'path']),
        async execute(args) {
          const id = pick(args)
          const result = await readPart(work(thread, id), args.path, args.offset ?? 1, args.limit ?? 4000)
          return { content: JSON.stringify(result), evidence: evidence(id, { path: args.path, sha256: result.sha256, bytes: Buffer.byteLength(result.text) }) }
        } },
        { definition: fn('workspace_search', 'Search a persistent workspace for exact text (not a pattern).',
          { workspace: workspaceArg(ids), query: { type: 'string', minLength: 2, maxLength: 200 }, ignoreCase: { type: 'boolean' },
            path: { type: 'string' }, maxResults: { type: 'integer', minimum: 1, maximum: 50 } }, ['workspace', 'query']),
        async execute(args) {
          const id = pick(args)
          const result = await searchCopy(work(thread, id), args.query, args)
          return { content: JSON.stringify(result), evidence: evidence(id, { path: args.path ?? '.', matches: result.matches.length }) }
        } },
        ...(stateFiles.length ? [{ definition: fn('state_get', 'Read a value from a JSON or YAML state file by path. Omit path for the whole file.',
          { workspace: workspaceArg(ids), file: { type: 'string', enum: stateFiles }, path: { type: 'string', description: 'JSON pointer, such as /counters/runs' } },
          ['workspace', 'file']),
        async execute(args) {
          const id = pick(args)
          const result = await readStateFile({ work: work(thread, id), declaration: declared(thread, id), file: args.file, path: args.path ?? '' })
          return { content: JSON.stringify(result), evidence: evidence(id, { path: args.file, key: args.path ?? '/', sha256: result.sha256 }) }
        } }] : []),
      ]
      if (editable.length) {
        const guard = (id) => {
          if (closed(thread, id)) throw new Error('Workspace ' + id + ' was already written back; its copy is closed')
          claimEdit(thread, stage, id)
        }
        const editStateFiles = [...new Set(editable.flatMap((id) => declared(thread, id).state.map(({ file }) => file)))]
        tools.push(
          { definition: fn('workspace_write', 'Create or replace a plain file in the run copy of a workspace. Not for state files.',
            { workspace: workspaceArg(editable), path: { type: 'string' }, content: { type: 'string' } }, ['workspace', 'path', 'content']),
          async execute(args) {
            const id = pick(args, editable)
            guard(id)
            const result = await writeCopy({ work: work(thread, id), binding: binding(id), declaration: declared(thread, id), path: args.path, content: args.content })
            return { content: JSON.stringify(result), evidence: evidence(id, { path: args.path, sha256: result.sha256, bytes: result.bytes }) }
          } },
          { definition: fn('workspace_patch', 'Replace exact text in a plain file of the run copy. old must be found once unless replaceAll.',
            { workspace: workspaceArg(editable), path: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' }, replaceAll: { type: 'boolean' } },
            ['workspace', 'path', 'old', 'new']),
          async execute(args) {
            const id = pick(args, editable)
            guard(id)
            const result = await patchCopy({ work: work(thread, id), binding: binding(id), declaration: declared(thread, id), ...args })
            return { content: JSON.stringify(result), evidence: evidence(id, { path: args.path, sha256: result.sha256 }) }
          } },
          ...(editStateFiles.length ? [{ definition: fn('state_update', 'Change a JSON or YAML state file with typed operations. The result is checked against the file schema.',
            { workspace: workspaceArg(editable), file: { type: 'string', enum: editStateFiles }, ops: { type: 'array', minItems: 1, maxItems: 50,
              items: { type: 'object', additionalProperties: false, required: ['op', 'path'], properties: {
                op: { enum: ['set', 'merge', 'append', 'increment', 'remove'] }, path: { type: 'string', description: 'JSON pointer' },
                value: { description: 'set: any value. merge: an object. append: one list item.' }, by: { type: 'number', description: 'increment only. Default 1.' } } } } },
            ['workspace', 'file', 'ops']),
          async execute(args) {
            const id = pick(args, editable)
            guard(id)
            const result = await updateStateFile({ root: root(thread, id), work: work(thread, id), binding: binding(id), declaration: declared(thread, id),
              file: args.file, ops: args.ops, stage: stage.id })
            return { content: JSON.stringify(result), evidence: evidence(id, { path: args.file, keys: result.changed, sha256: result.sha256 }) }
          } }] : []))
      }
      return tools
    },

    // When a write-back stage finishes: freeze the diff of each workspace it lists.
    async freeze(thread, stage) {
      const frozen = {}
      for (const { id } of stage.writeBack ?? []) {
        const changeset = await freezeChangeset({ binding: binding(id), declaration: declared(thread, id), root: root(thread, id),
          pin: newestPins(thread)[id], threadId: thread.id, stageId: stage.id })
        runData.save(thread.id, 'writeback.' + id, changesetSummary(changeset), { producer: 'host', private: binding(id).private })
        frozen[id] = changesetSummary(changeset)
      }
      return frozen
    },

    async apply(thread, id, { stage, approval, gateId, factoryId, audit, onAfterWrite }) {
      const workspace = declared(thread, id)
      const changeset = JSON.parse(await readFile(join(root(thread, id), 'changeset.json'), 'utf8'))
      const journalName = 'writeback.' + id + '.journal'
      const journal = {
        read: () => runData.find(thread.id, journalName)?.value ?? null,
        write: (entry) => runData.save(thread.id, journalName, entry, { producer: 'host' }),
      }
      return applyChangeset({ binding: binding(id), declaration: workspace, root: root(thread, id), changeset, mode: workspace.write,
        approval, journal, audit, threadId: thread.id, factoryId, stageId: stage, gateId, onAfterWrite })
    },

    // An auto write-back's data test (x-blackarc.if on the writeBack entry).
    allows(entry, read) {
      return entry.if === undefined || testCondition(entry.if, read)
    },

    async changeset(thread, id) {
      return JSON.parse(await readFile(join(root(thread, id), 'changeset.json'), 'utf8'))
    },

    async discard(thread) {
      await rm(join(config.dataDir, 'workspaces', thread.id, 'pinned'), { recursive: true, force: true })
    },
  }
}

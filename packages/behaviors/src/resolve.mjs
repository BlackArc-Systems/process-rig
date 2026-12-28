// Where behaviors live. First match wins:
// 1. <factory>/behaviors/<id>/   2. a Git source named in x-blackarc.behaviorSources   3. behaviors/ in this repo.
// A reference with a source prefix (blocks/quote-price@1) reads only that source.
import { readdir, readFile, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openSharedTree, relativeSharedPath, sourceIdentity } from '../../ofs-loader/src/shared-git.mjs'
import { parseBehaviorRef, readBehavior } from './manifest.mjs'

export const repositoryBehaviors = fileURLToPath(new URL('../../../behaviors/', import.meta.url))

export function normalizeBehaviorSources(value) {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 16) {
    throw new Error('factory.yaml: x-blackarc.behaviorSources must map up to 16 names to Git sources')
  }
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) throw new Error('factory.yaml: invalid behavior source name ' + name)
    const spec = typeof entry === 'string' ? { source: entry } : entry
    if (!spec || typeof spec.source !== 'string') throw new Error('factory.yaml: behavior source ' + name + ' needs a Git source')
    const { source, ref } = sourceIdentity(spec.source)
    const path = relativeSharedPath(spec.path ?? 'behaviors')
    return [name, { source, ref, path }]
  }))
}

async function walk(directory, prefix = '', depth = 0) {
  if (depth > 6) throw new Error('Behavior folders are limited to six levels')
  const found = []
  for (const entry of (await readdir(join(directory, prefix), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = prefix ? prefix + '/' + entry.name : entry.name
    if (entry.isSymbolicLink()) throw new Error(path + ': symlinks are not supported in behaviors')
    if (entry.isDirectory()) found.push(...await walk(directory, path, depth + 1))
    else if (entry.isFile()) found.push(path)
  }
  return found
}

export function directoryTree(directory) {
  return {
    list: () => walk(directory),
    async read(path) {
      const actual = await realpath(join(directory, path))
      const inside = relative(await realpath(directory), actual)
      if (inside.startsWith('..' + sep) || inside === '..') throw new Error(path + ': file must be inside the behavior folder')
      return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(actual)).replace(/\r\n?/g, '\n')
    },
  }
}

async function exists(directory) {
  return readdir(directory).then(() => true, () => false)
}

// factoryTree(id) returns a tree for <factory>/behaviors/<id> or null when it does not exist.
export async function resolveBehavior(reference, { factoryTree, sources = {}, registrations, repoRoot = repositoryBehaviors, location }) {
  const { source, id, major } = parseBehaviorRef(reference)
  const candidates = []
  if (source) {
    const spec = sources[source]
    if (!spec) throw new Error(location + ': behavior source ' + source + ' is not declared in x-blackarc.behaviorSources')
    candidates.push(async () => {
      const tree = await openSharedTree(registrations ?? new Map(), spec.source, spec.ref, spec.path + '/' + id)
      return readBehavior({ list: async () => [...tree.files.keys()], read: (path) => tree.read(path) },
        { label: source + '/' + id, sourceCommit: tree.commit })
    })
  } else {
    candidates.push(async () => {
      const tree = await factoryTree?.(id)
      return tree && readBehavior(tree, { label: 'behaviors/' + id })
    })
    candidates.push(async () => {
      const directory = join(repoRoot, id)
      return await exists(directory) ? readBehavior(directoryTree(directory), { label: 'processrig/behaviors/' + id }) : null
    })
  }
  for (const candidate of candidates) {
    const behavior = await candidate()
    if (!behavior) continue
    if (behavior.id !== id) throw new Error(location + ': behavior folder ' + id + ' declares id ' + behavior.id)
    if (behavior.major !== major) {
      throw new Error(location + ': ' + reference + ' not found. ' + behavior.source + ' has ' + behavior.version)
    }
    return behavior
  }
  throw new Error(location + ': ' + reference + ' not found in the factory, its behavior sources, or the ProcessRig behaviors folder')
}

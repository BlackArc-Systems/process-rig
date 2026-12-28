// Read a factory folder as the source an import sends: factory.yaml and the files under the source folders
// that isFactorySourcePath accepts, behaviors/ included. A symlink anywhere in a source folder is refused,
// so an import never copies a file from outside the factory. Behavior files the import rules do not
// accept (a compiled .pyc, or a file that is not UTF-8) are listed in skipped, so a client can stop before it sends a partial
// behavior; other files that are not source (a README in a worker folder) are left out as before.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { factorySourceFolders, isFactorySourcePath } from './source-paths.mjs'

const utf8 = new TextDecoder('utf-8', { fatal: true })

export async function readFactorySource(directory) {
  const files = {}
  const skipped = []
  async function walk(subdirectory) {
    const entries = (await readdir(join(directory, subdirectory), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const path = subdirectory ? subdirectory + '/' + entry.name : entry.name
      const inSource = factorySourceFolders.has(path.split('/', 1)[0])
      if (entry.isSymbolicLink()) {
        if (inSource || path === 'factory.yaml') throw new Error(path + ': symlinks are not supported in factory source')
      } else if (entry.isDirectory() && inSource) {
        await walk(path)
      } else if (entry.isFile() && isFactorySourcePath(path) && path.startsWith('behaviors/')) {
        const text = await readFile(join(directory, path)).then((bytes) => utf8.decode(bytes), () => null)
        if (text === null) skipped.push(path)
        else files[path] = text
      } else if (entry.isFile() && isFactorySourcePath(path)) {
        files[path] = await readFile(join(directory, path), 'utf8')
      } else if (entry.isFile() && path.startsWith('behaviors/')) {
        skipped.push(path)
      }
    }
  }
  await walk('')
  return { files, skipped }
}

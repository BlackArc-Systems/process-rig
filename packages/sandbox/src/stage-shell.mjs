// A shell for one worker stage. The commands run in one locked container that lives as long as the stage, on a copy of
// the workspace. After each command the changed files go through the caller's rules, then into the workspace.
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, mkdtemp, open, readFile, rm, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { createLocked, packFiles, packWorkspace, runnerShape } from './container.mjs'
import { inspectPath, pathParts } from './index.mjs'
import { checkTimeLimitMs } from './runner.mjs'

const execute = promisify(execFile)
const outputLimit = 128 * 1024
const listLimit = 64 * 1024 * 1024
const folder = '/work/snapshot'
const find = (test) => 'cd ' + folder + ' && find . -path ./.git -prune -o ' + test + ' -print0'

// The start and the end of a long output, because a test run reports its failures at the end.
export function shorten(text, limit) {
  if (text.length <= limit) return text
  const head = Math.floor(limit / 4)
  return text.slice(0, head) + '\n[' + (text.length - limit) + ' characters left out]\n' + text.slice(head - limit)
}

const paths = (output) => output.toString('utf8').split('\0').filter(Boolean).map((path) => path.replace(/^\.\//, ''))

// Runs a program and keeps the end of its output, stdout and stderr in one.
function collect(args, { input, signal, limit, strict }) {
  return new Promise((done, fail) => {
    const child = spawn('docker', args, { signal, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks = []
    const errors = []
    let size = 0
    child.stdout.on('data', (chunk) => {
      chunks.push(chunk)
      size += chunk.byteLength
      if (strict && size > limit) child.kill('SIGKILL')
      while (!strict && size - chunks[0].byteLength >= limit) size -= chunks.shift().byteLength
    })
    child.stderr.on('data', (chunk) => { if (errors.length < 20) errors.push(chunk) })
    child.on('error', fail)
    child.on('close', (code) => {
      if (strict && code !== 0) fail(new Error('The worker container failed: ' + Buffer.concat(errors).toString('utf8').trim().slice(0, 300)))
      else done({ code, output: Buffer.concat(chunks), errors: Buffer.concat(errors).toString('utf8') })
    })
    child.stdin.on('error', () => {})
    if (input?.pipe) { input.on('error', (error) => { child.kill('SIGKILL'); fail(error) }); input.pipe(child.stdin) }
    else child.stdin.end(input)
  })
}

// hidden: paths the worker may not read, which stay out of the copy. checkWrite(name, path) throws when a rule refuses a change.
export function openStageShell({ repo, image, runner, hidden = [], keepChanges, checkWrite, signal }) {
  let container
  const touched = new Set()

  async function start() {
    const name = 'processrig-stage-' + basename(repo).replace(/[^\w.-]/g, '') + '-' + randomUUID()
    const hide = hidden.map((path) => '--exclude=./' + path)
    // The container waits on its input, so it also ends when ProcessRig does.
    container = { name, files: new Set() }
    await createLocked({ name, image, ...runnerShape(runner), env: { PYTHONDONTWRITEBYTECODE: '1' }, script: 'echo ready; exec cat > /dev/null', signal })
    const main = spawn('docker', ['start', '--attach', '--interactive', name], { stdio: ['pipe', 'pipe', 'ignore'] })
    main.stdin.on('error', () => {})
    container.main = main
    await new Promise((ready, fail) => {
      main.stdout.once('data', ready)
      main.once('error', fail)
      main.once('close', () => fail(new Error('The worker container did not start')))
      signal.addEventListener('abort', () => fail(signal.reason), { once: true })
    })
    main.on('error', () => {})
    await inside('mkdir ' + folder + ' && cd ' + folder + ' && tar -xf - --no-same-owner --no-same-permissions', { input: packWorkspace(repo, hide) })
    if (runner?.setupCommands.length) await inside('cd ' + folder + '\n' + runner.setupCommands.join('\n'))
    if (keepChanges) container.files = new Set(paths(await inside(find('-type f'))))
    touched.clear()
  }

  const inside = async (script, { input, args = [] } = {}) => (await collect(['exec', '--interactive', container.name, '/bin/sh', '-ec', script, 'processrig', ...args],
    { input, signal, limit: listLimit, strict: true })).output

  async function close() {
    if (!container) return
    const { name, main } = container
    container = undefined
    main?.stdin.destroy()
    await execute('docker', ['rm', '--force', '--volumes', name], { timeout: 30_000 }).catch(() => {})
  }

  // Bring files that a file tool changed since the last command into the copy.
  async function catchUp() {
    const present = []
    const gone = []
    for (const path of touched) (await lstat(join(repo, path)).catch(() => null) ? present : gone).push(path)
    if (gone.length) await inside('cd ' + folder + ' && xargs -0 rm -f --', { input: gone.join('\0') })
    if (present.length) {
      await inside('cd ' + folder + ' && tar -xf - --no-same-owner --no-same-permissions', { input: packFiles(repo, present.map((path) => './' + path)) })
    }
    for (const path of gone) container.files.delete(path)
    for (const path of present) container.files.add(path)
    touched.clear()
  }

  // Files that Git ignores, such as build output, stay in the container.
  async function kept(candidates) {
    if (!candidates.length) return []
    const ignored = await new Promise((done, fail) => {
      const child = execFile('git', ['-C', repo, 'check-ignore', '-z', '--stdin'], { encoding: 'buffer', maxBuffer: listLimit, signal },
        (error, stdout) => error && error.code !== 1 ? fail(new Error('Could not check the ignored files')) : done(new Set(paths(stdout))))
      child.stdin.on('error', () => {})
      child.stdin.end(candidates.join('\0'))
    })
    return candidates.filter((path) => !ignored.has(path))
  }

  async function bringBack() {
    // Nothing may still run, so the files cannot change between the check and the copy.
    await collect(['exec', container.name, '/bin/sh', '-c', 'kill -9 -1'], { signal, limit: 1024 })
    const files = new Set(paths(await inside(find('-type f'))))
    const newer = paths(await inside(find('-type f -cnewer /work/mark')))
    // A new link, such as one to installed packages, stays in the container. A file that became a link cannot be kept.
    const link = paths(await inside(find('-type l'))).find((path) => container.files.has(path))
    if (link) throw new Error('Nothing from this command was kept. ' + link + ': a file cannot become a link')
    const written = await kept([...new Set([...newer, ...[...files].filter((path) => !container.files.has(path))])])
    const removed = await kept([...container.files].filter((path) => !files.has(path)))
    for (const path of written) checkWrite('write_file', path)
    for (const path of removed) checkWrite('delete_file', path)
    for (const path of [...written, ...removed]) await inspectPath(repo, pathParts(path)).catch((error) => { if (!/Parent directory/.test(error.message)) throw error })
    const directory = await mkdtemp(join(tmpdir(), 'processrig-changes-'))
    try {
      const contents = new Map()
      if (written.length) {
        const archive = await inside('cd ' + folder + ' && tar -cf - --null -T -', { input: written.map((path) => './' + path).join('\0') })
        await new Promise((done, fail) => {
          const child = execFile('tar', ['-xf', '-', '--no-same-owner', '-C', directory], (error) => error ? fail(new Error('Could not read the changed files')) : done())
          child.stdin.on('error', () => {})
          child.stdin.end(archive)
        })
        for (const path of written) {
          const info = await lstat(join(directory, path))
          if (!info.isFile()) throw new Error('Could not read the changed file ' + path)
          contents.set(path, info.mode & 0o111 ? 0o755 : 0o644)
        }
      }
      for (const path of removed) await remove(path)
      for (const [path, mode] of contents) await write(path, await readFile(join(directory, path)), mode)
    } finally { await rm(directory, { recursive: true, force: true }) }
    container.files = files
    return { written, removed }
  }

  async function remove(path) {
    await unlink(await inspectPath(repo, pathParts(path))).catch((error) => { if (error.code !== 'ENOENT') throw error })
    for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
      if (!await rmdir(join(repo, parent)).then(() => true, () => false)) return
    }
  }

  async function write(path, content, mode) {
    const target = await inspectPath(repo, pathParts(path), true)
    const handle = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW | constants.O_NONBLOCK, mode)
    try { await handle.writeFile(content) } finally { await handle.close() }
    await chmod(target, mode)
  }

  return {
    close,
    // A file tool changed this path in the workspace.
    changed: (path) => touched.add(path),
    async run(command, seconds) {
      if (typeof command !== 'string' || !command.trim() || command.length > 32_000) throw new Error('command is 1 to 32,000 characters')
      if (seconds !== undefined && (!Number.isInteger(seconds) || seconds < 1 || seconds * 1000 > checkTimeLimitMs)) throw new Error('timeout is a number of seconds, up to one day')
      try {
        if (container && container.main.exitCode !== null) await close()
        if (!container) await start()
        else if (touched.size) await catchUp()
        if (keepChanges) await inside('touch /work/mark; sleep 0.05')
        const shell = await collect(['exec', container.name, '/bin/sh', '-c',
          'cd ' + folder + ' && exec timeout -k 5 "$1" "$(command -v bash || echo /bin/sh)" -c "$2" 2>&1', 'processrig', String(seconds ?? checkTimeLimitMs / 1000), command],
        { signal, limit: outputLimit })
        const output = shell.output.toString('utf8') + (shell.code === 124 ? '\n[Stopped after ' + seconds + ' seconds]' : '')
        return { exitCode: shell.code, output, changes: keepChanges ? await bringBack() : { written: [], removed: [] } }
      } catch (error) {
        // The copy may differ from the workspace now. The next command starts from a new copy.
        await close()
        signal.throwIfAborted()
        throw error
      }
    },
    // Another worker changed the workspace.
    reset: close,
  }
}

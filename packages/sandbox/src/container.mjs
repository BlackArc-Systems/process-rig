// Run one command in the locked container on a copy of some files: no network, read-only root, no capabilities,
// user 65534. The files stream in as a tar and land on disk, so a project can be any size.
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { promisify } from 'node:util'

const execute = promisify(execFile)
// Threads count too. A large test suite starts one worker for each processor, and each worker has many threads.
const maxProcesses = 4096

// A tar of the named entries as a stream. It fails when tar fails, so a partial copy never looks complete.
export function packFiles(directory, entries, options = []) {
  // macOS tar would add a hidden ._ file and a header that Linux tar warns about, for each file with attributes.
  const child = spawn('tar', ['-cf', '-', '--no-xattrs', ...options, '-C', directory, ...entries], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const archive = new PassThrough()
  const fail = (cause) => archive.destroy(new Error('Could not copy the project files', { cause }))
  child.stdout.pipe(archive, { end: false })
  child.on('error', fail)
  child.on('close', (code) => { if (code === 0) archive.end(); else fail() })
  archive.on('close', () => child.kill('SIGKILL'))
  return archive
}

export const packWorkspace = (repo, options = []) => packFiles(repo, ['.'], ['--exclude=.git', ...options])

// /work is a disk volume that Docker removes with the container. A new volume belongs to root, so open it to the container user.
async function openWork(name, signal) {
  const directory = await mkdtemp(join(tmpdir(), 'processrig-work-'))
  try {
    await mkdir(join(directory, 'work'), { mode: 0o700 })
    await execute('chmod', ['1777', join(directory, 'work')], { signal })
    const copy = spawn('docker', ['cp', '-', name + ':/work'], { signal, stdio: ['pipe', 'ignore', 'ignore'] })
    copy.stdin.on('error', () => {})
    packFiles(join(directory, 'work'), ['.']).on('error', () => copy.kill('SIGKILL')).pipe(copy.stdin)
    const [code] = await once(copy, 'close')
    if (code !== 0) throw new Error('Could not prepare the container workspace')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

// The size and processor type a factory runner or a behavior asks for.
export function runnerShape(runner) {
  const arch = runner?.platform?.arch
  return {
    memory: runner?.instanceShape ? runner.instanceShape.memoryGb + 'g' : undefined,
    cpus: runner?.instanceShape?.vcpus,
    platform: arch ? ['--platform', 'linux/' + (arch === 'aarch64' ? 'arm64' : 'amd64')] : [],
  }
}

export async function createLocked({ name, image, memory = '768m', cpus = 2, platform = [], env = {}, script, args = [], signal }) {
  await execute('docker', ['create', '--interactive', '--name', name, '--rm', '--pull', 'never', '--network', 'none',
    '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--user', '65534:65534', '--pids-limit', String(maxProcesses), '--memory', memory, '--cpus', String(cpus), ...platform,
    '--mount', 'type=volume,dst=/work', '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m,mode=1777',
    ...Object.entries({ HOME: '/tmp', ...env }).flatMap(([key, value]) => ['--env', key + '=' + value]),
    '--workdir', '/work', '--entrypoint', '/bin/sh', image, '-c', script, 'processrig', ...args], { signal, timeout: 60_000 })
  await openWork(name, signal)
}

// `script` reads the tar on stdin. The time limit starts when the last byte is in, so a large copy does not use it up.
// Returns { code, stdout, stderr }. Throws when the copy fails, the time or output limit is reached, or the signal aborts.
// With keepEnd, output over the limit loses its start instead, because a test run reports its failures at the end.
export async function runOnCopy({ archive, prefix, image, memory, cpus, platform, env, script, args, signal, timeout, maxOutput, keepEnd = false }) {
  const name = prefix + '-' + randomUUID()
  let sourceError
  archive.on('error', (error) => { sourceError ??= error })
  try {
    await createLocked({ name, image, memory, cpus, platform, env, script, args, signal })
    if (sourceError) throw sourceError
    return await new Promise((done, fail) => {
      const child = spawn('docker', ['start', '--attach', '--interactive', name], { signal, killSignal: 'SIGKILL' })
      const output = { stdout: [], stderr: [] }
      const size = { stdout: 0, stderr: 0 }
      let timer
      const stop = (error) => { clearTimeout(timer); child.kill('SIGKILL'); fail(error) }
      for (const stream of ['stdout', 'stderr']) {
        child[stream].on('data', (chunk) => {
          size[stream] += chunk.byteLength
          if (size[stream] > maxOutput && !keepEnd) return stop(new Error('The container output exceeded its limit'))
          output[stream].push(chunk)
          while (size[stream] - output[stream][0].byteLength >= maxOutput) size[stream] -= output[stream].shift().byteLength
        })
      }
      child.on('error', stop)
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === null) fail(new Error('The container was stopped'))
        else done({ code, stdout: Buffer.concat(output.stdout).subarray(-maxOutput), stderr: Buffer.concat(output.stderr).subarray(-maxOutput) })
      })
      child.stdin.on('error', () => {})
      archive.on('error', stop)
      archive.on('end', () => {
        child.stdin.end()
        timer = setTimeout(() => stop(new Error('The container reached its time limit')), timeout)
      })
      archive.pipe(child.stdin, { end: false })
    })
  } finally {
    archive.destroy()
    await execute('docker', ['rm', '--force', '--volumes', name], { timeout: 30_000 }).catch(() => {})
  }
}

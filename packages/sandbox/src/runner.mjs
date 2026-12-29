import { packWorkspace, runOnCopy } from './container.mjs'

const outputLimit = 128 * 1024
// Full test suites and builds of large projects can take hours. Canceling the run stops a check at once.
export const checkTimeLimitMs = 24 * 60 * 60_000

// Unpack the project, run the setup commands, then the check.
const script = 'mkdir /work/snapshot && cd /work/snapshot && tar -xf - --no-same-owner --no-same-permissions && exec /bin/sh -ec "$1\nexec /bin/sh -c \\"\\$1\\"" processrig "$2"'

export async function runCheck({ archive, prefix, image, command, runner, signal }) {
  const arch = runner?.platform.arch
  const result = await runOnCopy({
    archive, prefix, image, script, args: [runner?.setupCommands.join('\n') ?? '', command], signal,
    memory: runner?.instanceShape ? runner.instanceShape.memoryGb + 'g' : undefined,
    cpus: runner?.instanceShape?.vcpus,
    platform: arch ? ['--platform', 'linux/' + (arch === 'aarch64' ? 'arm64' : 'amd64')] : [],
    timeout: checkTimeLimitMs, maxOutput: outputLimit, keepEnd: true,
  }).catch((error) => {
    signal.throwIfAborted()
    if (/^Could not copy/.test(error.message)) throw error
    throw new Error('Verification could not finish. Check the runner image, command availability, output limit, and timeout.', { cause: error })
  })
  return { exitCode: result.code, stdout: result.stdout.toString('utf8'), stderr: result.stderr.toString('utf8') }
}

export async function verifyWorkspace(repo, image, command, signal, runner) {
  if (typeof command !== 'string' || !command.trim() || command.length > 4000) {
    throw new Error('Verification command must contain 1 to 4,000 characters')
  }
  return runCheck({ archive: packWorkspace(repo), prefix: 'blackarc-check', image, command, runner, signal })
}

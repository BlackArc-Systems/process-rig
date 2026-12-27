// Find a local Docker image with python3 for behavior tests. Returns null when Docker or an image is missing,
// so Docker tests skip cleanly instead of failing.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export async function behaviorTestImage() {
  let listed
  try {
    listed = (await run('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], { timeout: 10_000 })).stdout.split('\n')
  } catch {
    return null
  }
  const candidates = [process.env.BSF_TEST_BEHAVIOR_IMAGE, ...listed.filter((name) => name.startsWith('processrig-behaviors-python:')),
    ...listed.filter((name) => name.startsWith('processrig-verification:'))].filter(Boolean)
  for (const image of candidates) {
    try {
      await run('docker', ['run', '--rm', '--pull', 'never', '--network', 'none', '--entrypoint', '/bin/sh', image, '-c', 'command -v python3'],
        { timeout: 30_000 })
      return image
    } catch { /* try the next image */ }
  }
  return null
}

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { describeRun } from '../apps/server/src/services/run-record.mjs'
import { call, factoryYaml, setup } from './helpers/scripted-factory.mjs'

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

async function project(t) {
  const home = await mkdtemp(join(tmpdir(), 'start-from-github-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const [remote, local] = [join(home, 'remote'), join(home, 'local')]
  git(home, 'init', '-q', '-b', 'main', remote)
  const commit = async (branch, text) => {
    git(remote, 'checkout', '-q', '-B', branch)
    await writeFile(join(remote, 'price.txt'), text + '\n')
    git(remote, 'add', 'price.txt')
    git(remote, 'commit', '-q', '-m', text)
    return git(remote, 'rev-parse', 'HEAD')
  }
  await commit('main', 'old')
  git(home, 'clone', '-q', remote, local)
  const main = await commit('main', 'new main')
  const develop = await commit('develop', 'new develop')
  const env = { BSF_PROJECTS: JSON.stringify({ shop: local }), BSF_GITHUB: '{"shop":{"repo":"org/shop","base":"develop"}}', BSF_GITHUB_TOKEN: 'testGitHubToken' }
  return { home, remote, local, main, develop, env }
}

async function run(t, { env, remote }) {
  let read
  const rig = await setup(t, { env, config: { githubRemote: () => remote }, yaml: factoryYaml({ setting: 'githubDelivery: manual' }),
    roles: { maker: ({ results }) => { read = results.at(-1); return results.length ? { content: 'Read it.' } : call('read_file', { path: 'price.txt' }) } } })
  const { id } = await (await rig.request('/threads', { title: 'Price', prompt: 'Read the price.', projectId: 'shop' })).json()
  const thread = await rig.settle(id)
  return { rig, thread, read, repo: join(rig.dir, 'data/workspaces', id, 'repo') }
}

test('a run starts from the newest branches on GitHub and leaves the folder on the host alone', async (t) => {
  const shop = await project(t)
  const before = git(shop.local, 'rev-parse', 'HEAD', 'origin/main')
  const { thread, read, repo } = await run(t, shop)
  assert.equal(thread.status, 'completed', thread.events.at(-1).message)
  assert.match(read, /new develop/)
  assert.equal(git(repo, 'branch', '--show-current'), 'develop')
  assert.equal(git(repo, 'rev-parse', 'origin/main'), shop.main)
  assert.equal(git(repo, 'rev-parse', 'origin/develop'), shop.develop)
  assert.equal(git(shop.local, 'rev-parse', 'HEAD', 'origin/main'), before)
  assert.deepEqual(thread.startedFrom, { repo: 'org/shop', base: 'develop', commit: shop.develop })
  assert.match(thread.events.find(({ type }) => type === 'workspace.updated').message, /newest develop on GitHub/)
})

test('a run that cannot reach GitHub does not start from old code', async (t) => {
  const shop = await project(t)
  const { thread, read } = await run(t, { ...shop, remote: join(shop.home, 'absent') })
  assert.equal(thread.status, 'failed')
  assert.match(thread.events.at(-1).message, /Could not get the newest develop branch of org\/shop from GitHub/)
  assert.equal(read, undefined)
})

test('the run record holds the card, the start, every note and message, and nothing from a private stage', () => {
  const stage = (id, more) => ({ id, name: id.toUpperCase(), gates: [], ...more })
  const thread = { id: 'thr_1', title: 'Price', prompt: 'Add a price.', blueprintId: 'main',
    definition: { blueprints: [{ id: 'main', stages: [stage('spec'), stage('build'), stage('secret', { workspaces: [{ id: 'health' }] })] }] },
    eventContext: { reference: { key: 'CE-1', url: 'https://example.atlassian.net/browse/CE-1' } },
    startedFrom: { repo: 'org/shop', base: 'develop', commit: 'a'.repeat(40) },
    directions: [{ text: 'Use blue.\nNot red.' }, { text: 'private message', stages: ['secret'] }, { text: 'Round up.', gateId: 'ok' }],
    answeredInputs: [{ stageId: 'build', question: 'Which color?', answeredBy: 'josh-coder', answer: 'Blue.' }],
    state: { history: [
      { stageId: 'spec', output: 'First spec', decisions: [{ gateId: 'ok', approved: false, response: 'Shorter.' }] },
      { stageId: 'spec', output: 'Second spec', decisions: [{ gateId: 'ok', approved: true, response: 'Round up.', revision: 2 }] },
      { stageId: 'build', output: 'Built it', decisions: [] },
      { stageId: 'secret', output: 'private output', decisions: [{ gateId: 'x', approved: true, response: 'private note' }] }] } }
  const { description, record } = describeRun(thread, { workspaces: new Map() })
  for (const part of ['[CE-1](https://example.atlassian.net/browse/CE-1) Price', '`develop` at `aaaaaaaaaaaa`', '> Use blue.\n> Not red.',
    '**SPEC:** sent back\n\n> Shorter.', '**SPEC:** approved, revision 2\n\n> Round up.']) assert.ok(record.includes(part), part + '\n' + record)
  for (const part of ['> Add a price.', '### SPEC\n\nSecond spec', '### BUILD\n\nBuilt it', '> Which color?\n\njosh-coder: Blue.']) assert.ok(description.includes(part), part + '\n' + description)
  assert.ok(!description.includes('First spec'))
  assert.ok(!/private/.test(description + record))
})

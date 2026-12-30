import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { factoryYaml, setup, writeFactory } from './helpers/scripted-factory.mjs'

const link = 'https://github.com/org/shop/pull/9'
const rule = 'ticketUpdates: { pullRequestCreated: [In Review, In Progress], pullRequestMerged: Done }'

// GitHub and Jira as the rig sees them. Every write to Jira is in `writes`.
function services(more) {
  const world = { pull: { state: 'open', merged: false }, status: 'To Do', board: ['To Do', 'In Progress', 'Done'], comments: [], writes: [], reads: 0, ...more }
  world.fetch = async (url, options = {}) => {
    const { host, pathname } = new URL(url)
    const body = options.body && JSON.parse(options.body)
    if (host === 'api.github.com') {
      assert.equal(pathname, '/repos/org/shop/pulls/9')
      assert.equal(options.headers.Authorization, 'Bearer testGitHubToken')
      world.reads += 1
      return Response.json(world.pull)
    }
    assert.equal(host, 'example.atlassian.net')
    assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('me@example.com:jiraToken').toString('base64'))
    if (world.down) return new Response('jiraToken', { status: world.down })
    if (!body) {
      if (pathname.endsWith('/issue/CE-1')) return Response.json({ fields: { status: { name: world.status } } })
      if (pathname.endsWith('/comment')) return Response.json({ comments: world.comments })
      return Response.json({ transitions: world.board.map((name) => ({ id: name, name: 'Move', to: { name } })) })
    }
    if (pathname.endsWith('/comment')) {
      world.comments.push(body)
      world.writes.push('comment')
      return Response.json({}, { status: 201 })
    }
    world.status = body.transition.id
    world.writes.push(world.status)
    return new Response(null, { status: 204 })
  }
  return world
}

// A finished run that came from the card CE-1 and has the draft pull request 9.
async function delivered(t, world, { setting = rule, ...document } = {}) {
  const rig = await setup(t, {
    yaml: factoryYaml({ setting }), roles: { maker: () => ({ content: 'Made.' }) },
    config: { fetchImpl: world.fetch, ticketPollMs: 30 },
    env: { BSF_GITHUB_TOKEN: 'testGitHubToken', BSF_PROJECTS: JSON.stringify({ shop: process.cwd() }), BSF_GITHUB: '{"shop":{"repo":"org/shop"}}',
      EMAIL: 'me@example.com', TOKEN: 'jiraToken', BSF_EVENT_SOURCES: JSON.stringify({ cards: { type: 'jira', url: 'https://example.atlassian.net', jql: 'x = 1', emailEnv: 'EMAIL', tokenEnv: 'TOKEN' } }) },
  })
  const { id } = await (await rig.request('/threads', { title: 'Card', prompt: 'Do the work.' })).json()
  assert.equal((await rig.settle(id)).status, 'completed')
  const db = new DatabaseSync(join(rig.dir, 'data/runtime.sqlite'))
  const change = (fields) => {
    const { document: text } = db.prepare('SELECT document FROM threads WHERE id = ?').get(id)
    db.prepare('UPDATE threads SET document = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(text), ...fields }), id)
  }
  change({ eventContext: { reference: { kind: 'jira', key: 'CE-1', url: 'https://example.atlassian.net/browse/CE-1' } },
    artifact: { delivery: { status: 'completed', repo: 'org/shop', base: 'main', pull: { url: link, number: 9, repo: 'org/shop' } } }, ...document })
  db.close()
  const events = async () => (await rig.get(id)).events.filter(({ type }) => type.startsWith('ticket.')).map(({ type, message }) => [type, message])
  const until = (type) => rig.until(id, (thread) => thread.events.some((event) => event.type === type))
  return { rig, id, events, until }
}

test('the card gets the link and moves when the pull request is created, and is done only when it is merged', async (t) => {
  const world = services()
  const run = await delivered(t, world)
  await run.until('ticket.updated')
  await delay(200)
  // The board has no In Review, so the second choice counts. Later checks repeat nothing.
  assert.deepEqual(world.writes, ['comment', 'In Progress'])
  assert.ok(JSON.stringify(world.comments[0].body).includes(link))

  await run.rig.restart()
  world.pull = { state: 'closed', merged: true }
  await run.until('ticket.finished')
  assert.deepEqual(world.writes, ['comment', 'In Progress', 'Done'])
  const { reads } = world
  await delay(200)
  assert.equal(world.reads, reads)
  assert.deepEqual((await run.events()).map(([type]) => type), ['ticket.updated', 'ticket.finished'])
})

test('the first status that the board has is the one used', async (t) => {
  const world = services({ board: ['In Progress', 'In Review', 'Done'] })
  const run = await delivered(t, world)
  await run.until('ticket.updated')
  assert.deepEqual(world.writes, ['comment', 'In Review'])
})

test('a card that is already there is not moved or commented on again', async (t) => {
  const world = services({ status: 'in progress', comments: [{ body: { text: link } }] })
  const run = await delivered(t, world)
  await run.until('ticket.updated')
  assert.deepEqual(world.writes, [])
})

test('a pull request that is closed without a merge leaves the status alone', async (t) => {
  const world = services()
  const run = await delivered(t, world)
  await run.until('ticket.updated')
  world.pull = { state: 'closed', merged: false }
  await run.until('ticket.finished')
  assert.deepEqual(world.writes, ['comment', 'In Progress'])
  assert.match((await run.events()).at(-1)[1], /closed without a merge/)
})

test('a Jira problem is reported once, without the login, and tried again', async (t) => {
  const world = services({ down: 403 })
  const run = await delivered(t, world)
  await run.until('ticket.failed')
  await delay(200)
  const [first, ...rest] = await run.events()
  assert.deepEqual(rest, [])
  assert.match(first[1], /CE-1.*403/)
  assert.ok(!first[1].includes('jiraToken'))
  world.down = 0
  await run.until('ticket.updated')
  assert.deepEqual(world.writes, ['comment', 'In Progress'])
})

test('a board without the status says which ones it has', async (t) => {
  const world = services({ board: ['Backlog', 'Closed'] })
  const run = await delivered(t, world)
  await run.until('ticket.failed')
  assert.match((await run.events())[0][1], /In Review or In Progress.*Backlog, Closed/)
})

test('an old pull request that was closed before the setting is left alone, and no setting means no calls', async (t) => {
  const old = services({ pull: { state: 'closed', merged: true } })
  await (await delivered(t, old)).until('ticket.finished')
  assert.deepEqual(old.writes, [])
  const off = services()
  await delivered(t, off, { setting: 'githubDelivery: manual' })
  await delay(200)
  assert.equal(off.reads, 0)
})

test('the factory file takes one status or a list, and nothing else', async (t) => {
  const load = async (setting) => loadFactory((await writeFactory(t, factoryYaml({ setting }))).factory)
  assert.deepEqual((await load(rule)).ticketUpdates, { pullRequestCreated: ['In Review', 'In Progress'], pullRequestMerged: ['Done'] })
  for (const bad of ['Done', '{}', '{ merged: Done }', '{ pullRequestMerged: [] }', '{ pullRequestMerged: 4 }', "{ pullRequestMerged: ' ' }"]) {
    await assert.rejects(load('ticketUpdates: ' + bad), /x-blackarc\.ticketUpdates/, bad)
  }
})

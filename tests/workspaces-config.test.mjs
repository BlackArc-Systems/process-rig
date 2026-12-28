import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { readWorkspaces } from '../packages/workspaces/src/index.mjs'

const dataDir = '/srv/processrig/data'
const env = (map) => ({ BSF_WORKSPACES: JSON.stringify(map) })
const read = (map, projects = {}) => readWorkspaces(env(map), projects, dataDir)

const health = {
  'health-state': { path: '/srv/health/states', include: ['health.json'], write: 'gate', history: 'backup',
    backupDir: '/srv/health/backups', private: true, providers: ['local'] },
  'health-data': { path: '/srv/health/data', include: ['*.yaml'], write: 'read', private: true, providers: ['local'] },
  'hp-run-state': { path: '/srv/processrig/state/health-plan', include: ['run-state.yaml'], write: 'auto', history: 'git' },
}

test('BSF_WORKSPACES accepts the three health entries with their defaults', () => {
  const bound = read(health)
  assert.deepEqual([...bound.keys()], ['health-state', 'health-data', 'hp-run-state'])
  assert.equal(bound.get('health-state').write, 'gate')
  assert.equal(bound.get('health-state').backupDir, '/srv/health/backups')
  assert.deepEqual(bound.get('health-data').providers, ['local'])
  assert.equal(bound.get('hp-run-state').private, true, 'private defaults to true')
  assert.equal(bound.get('hp-run-state').content, true, 'content defaults to true')
  assert.equal(readWorkspaces({}, {}, dataDir).size, 0)
})

test('BSF_WORKSPACES refuses unsafe or incomplete bindings', () => {
  const one = (entry, projects) => read({ ws: { include: ['a.json'], write: 'read', ...entry } }, projects)
  assert.throws(() => one({ path: 'relative/folder' }), /absolute/)
  assert.throws(() => one({ path: '/srv/x/../y' }), /canonical/)
  assert.throws(() => one({ path: '/' }), /root/)
  assert.throws(() => one({ path: homedir() }), /home folder/)
  assert.throws(() => one({ path: dataDir + '/workspaces' }), /BSF_DATA_DIR/)
  assert.throws(() => one({ path: dataDir }), /BSF_DATA_DIR/)
  assert.throws(() => read({ ws: { path: '/srv/x', write: 'read' } }), /include/)
  assert.throws(() => one({ path: '/srv/x', include: [] }), /include/)
  assert.throws(() => one({ path: '/srv/x', include: ['../secrets/*.json'] }), /include/)
  assert.throws(() => one({ path: '/srv/x', include: ['/etc/passwd'] }), /include/)
  assert.throws(() => one({ path: '/srv/x', write: 'gate' }), /history/)
  assert.throws(() => one({ path: '/srv/x', write: 'auto' }), /history/)
  assert.throws(() => one({ path: '/srv/x', write: 'gate', history: 'backup' }), /backupDir/)
  assert.throws(() => one({ path: '/srv/x', write: 'gate', history: 'backup', backupDir: '/srv/x/old' }), /backupDir/)
  assert.throws(() => one({ path: '/srv/x', write: 'sometimes' }), /write/)
  assert.throws(() => one({ path: '/srv/x', content: false, write: 'gate', history: 'git' }), /content/)
  assert.throws(() => one({ path: '/srv/x', surprise: 1 }), /unknown/)
  assert.throws(() => one({ path: '/srv/x' }, { ws: '/srv/repo' }), /project/)
  assert.throws(() => read({ 'bad id!': { path: '/srv/x', include: ['a'], write: 'read' } }), /ID/)
  assert.throws(() => readWorkspaces({ BSF_WORKSPACES: '[]' }, {}, dataDir), /map/)
})

test('the server config carries the workspace bindings', () => {
  const config = readConfig({ BSF_DATA_DIR: dataDir, ...env(health) })
  assert.equal(config.workspaces.get('health-state').path, '/srv/health/states')
  assert.throws(() => readConfig({ BSF_DATA_DIR: dataDir, BSF_PROJECTS: JSON.stringify({ 'health-data': '/srv/repo' }), ...env(health) }), /project/)
})

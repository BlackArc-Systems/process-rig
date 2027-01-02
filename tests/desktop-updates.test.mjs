import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createUpdates, isDeveloperIdSigned, releasePage } from '../apps/desktop/updates.mjs'

function setup({ selfUpdating, available = true }) {
  const autoUpdater = new EventEmitter()
  const messages = []
  const notices = []
  autoUpdater.checkForUpdates = async () => ({ isUpdateAvailable: available, updateInfo: { version: '9.1.0' } })
  const check = createUpdates({
    autoUpdater, selfUpdating,
    showMessage: async (options) => { messages.push(options) },
    onNotice: (notice) => notices.push(notice),
  })
  return { autoUpdater, check, messages, notices }
}

test('only a Developer ID signature lets the app install its own updates', () => {
  assert.equal(isDeveloperIdSigned('Identifier=x\nAuthority=Developer ID Application: BlackArc (ABC)\n'), true)
  assert.equal(isDeveloperIdSigned('Authority=Apple Development: someone (ABC)\n'), false)
  assert.equal(isDeveloperIdSigned('Signature=adhoc\n'), false)
})

test('a signed app downloads the update, then gives notice that it is ready', async () => {
  const { autoUpdater, check, messages, notices } = setup({ selfUpdating: true })
  assert.equal(autoUpdater.autoDownload, true)
  assert.equal(autoUpdater.autoInstallOnAppQuit, true)
  await check()
  assert.deepEqual(notices, [])
  autoUpdater.emit('update-downloaded', { version: '9.1.0' })
  assert.deepEqual(notices, [{ version: '9.1.0', ready: true }])
  assert.equal(messages.length, 0)
})

test('an unsigned app never downloads, and a background check gives notice without a popup', async () => {
  const { autoUpdater, check, messages, notices } = setup({ selfUpdating: false })
  assert.equal(autoUpdater.autoDownload, false)
  assert.equal(autoUpdater.autoInstallOnAppQuit, false)
  await check()
  assert.deepEqual(notices, [{ version: '9.1.0', ready: false }])
  assert.equal(messages.length, 0)
})

test('the download page belongs to the announced version', () => {
  assert.equal(releasePage('9.1.0'), 'https://github.com/BlackArc-Systems/process-rig/releases/tag/v9.1.0')
})

test('a manual check reports that the app is up to date and a background check stays quiet', async () => {
  const { check, messages, notices } = setup({ selfUpdating: false, available: false })
  await check()
  assert.equal(messages.length, 0)
  await check(true)
  assert.match(messages[0].message, /up to date/)
  assert.deepEqual(notices, [])
})

test('a failed check is shown only when the operator asked for it', async () => {
  const { autoUpdater, check, messages } = setup({ selfUpdating: false })
  autoUpdater.checkForUpdates = async () => { throw new Error('offline') }
  await check()
  assert.equal(messages.length, 0)
  await check(true)
  assert.equal(messages[0].detail, 'offline')
})

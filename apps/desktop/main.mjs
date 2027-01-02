import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron'
import updater from 'electron-updater'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { connectionFileName } from '../mcp/src/routes.mjs'
import { createUpdates, isDeveloperIdSigned, releasePage } from './updates.mjs'

app.setName('ProcessRig')

let runtime
let startup
let window
let origin
let stopping
let mcpConnectionFile
let updateNotice = null

async function publishMcpConnection(directory, token) {
  const target = join(directory, connectionFileName)
  const pending = target + '.' + randomBytes(8).toString('hex')
  await writeFile(pending, JSON.stringify({ url: origin, token }), { mode: 0o600, flag: 'wx' })
  try { await rename(pending, target) }
  finally { await rm(pending, { force: true }) }
  mcpConnectionFile = target
}

function openExternal(url) {
  if (/^https?:\/\//i.test(url) && new URL(url).origin !== origin) {
    void shell.openExternal(url).catch((error) => console.error('Could not open the link:', error.message))
  }
}

async function showWindow() {
  if (window) {
    if (window.isMinimized()) window.restore()
    window.focus()
    return
  }
  window = new BrowserWindow({
    width: 1440, height: 940, minWidth: 760, minHeight: 560, show: false,
    title: 'ProcessRig',
    webPreferences: {
      partition: 'persist:processrig', sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: join(import.meta.dirname, 'preload.cjs'),
    },
  })
  window.on('closed', () => { window = null })
  window.once('ready-to-show', () => window?.show())
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-frame-navigate', (event) => {
    if (new URL(event.url).origin === origin) return
    event.preventDefault()
    if (event.isMainFrame) openExternal(event.url)
  })
  window.webContents.on('will-redirect', (event) => {
    if (new URL(event.url).origin !== origin) event.preventDefault()
  })
  await window.loadURL(origin)
}

async function startDesktop() {
  const directory = app.getPath('userData')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  process.chdir(directory)
  try { process.loadEnvFile(join(directory, '.env')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }

  // Finder launches without the PATH customizations used by terminal shells.
  process.env.PATH = [process.env.PATH, join(app.getPath('home'), '.local/bin'),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean).join(delimiter)

  const portFile = join(directory, 'desktop-port')
  const savedPort = Number(await readFile(portFile, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '0'
    throw error
  }))
  const port = Number.isInteger(savedPort) && savedPort > 1023 && savedPort <= 65535 ? savedPort : 0
  const token = randomBytes(32).toString('base64url')
  const mcpToken = randomBytes(32).toString('base64url')
  const { readConfig } = await import('../server/src/config.mjs')
  const { startServer } = await import('../server/src/index.mjs')
  const config = readConfig({
    ...process.env, BSF_HOST: '127.0.0.1', BSF_PORT: String(port), BSF_TOKEN: token, BSF_MCP_TOKEN: mcpToken,
    BSF_DATA_DIR: process.env.BSF_DATA_DIR || join(directory, 'data'),
  })
  try { runtime = await startServer(config) }
  catch (error) {
    if (!port || error.code !== 'EADDRINUSE') throw error
    runtime = await startServer({ ...config, port: 0 })
  }
  const activePort = runtime.server.address().port
  // Preserve the renderer's storage origin across launches and updates.
  await writeFile(portFile, String(activePort), { mode: 0o600 })
  origin = 'http://127.0.0.1:' + activePort
  await publishMcpConnection(directory, mcpToken).catch((error) => {
    console.error('ProcessRig could not publish the local MCP connection:', error.message)
  })
  const desktopSession = session.fromPartition('persist:processrig')
  const canWriteClipboard = (permission, url) =>
    permission === 'clipboard-sanitized-write' && URL.canParse(url) && new URL(url).origin === origin
  desktopSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) =>
    canWriteClipboard(permission, requestingOrigin))
  desktopSession.setPermissionRequestHandler((_contents, permission, respond, details) =>
    respond(canWriteClipboard(permission, details.requestingUrl)))
  desktopSession.webRequest.onBeforeSendHeaders({ urls: [origin + '/api/*'] }, (details, respond) => {
    const requestHeaders = details.requestHeaders
    if (new URL(details.url).origin === origin) requestHeaders.Authorization = 'Bearer ' + token
    respond({ requestHeaders })
  })
}

async function signedForUpdates() {
  const bundle = resolve(process.execPath, '../../..')
  // codesign writes its details to stderr, and fails on a bundle with no signature.
  const { stderr } = await promisify(execFile)('/usr/bin/codesign', ['-dv', '--verbose=4', bundle]).catch((error) => error)
  return isDeveloperIdSigned(String(stderr ?? ''))
}

ipcMain.handle('update-notice', () => updateNotice)
ipcMain.on('apply-update', () => {
  if (!updateNotice) return
  if (updateNotice.ready) app.quit()
  else openExternal(releasePage(updateNotice.version))
})

async function configureUpdates() {
  let check = () => {}
  if (app.isPackaged) {
    check = createUpdates({
      autoUpdater: updater.autoUpdater, selfUpdating: await signedForUpdates(),
      showMessage: (options) => dialog.showMessageBox(options),
      onNotice(notice) {
        updateNotice = notice
        window?.webContents.send('update-notice', notice)
      },
    })
    void check()
    setInterval(check, 4 * 60 * 60 * 1000).unref()
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'ProcessRig', submenu: [
      { role: 'about' },
      { label: 'Check for Updates…', enabled: app.isPackaged, click: () => check(true) },
      { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
  ]))
}

function startupFailed(error) {
  console.error('ProcessRig startup:', error)
  dialog.showErrorBox('ProcessRig could not start', error.message)
  app.quit()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  startup = app.whenReady().then(startDesktop)
  const activate = () => startup.then(showWindow).catch(startupFailed)
  app.on('second-instance', activate)
  app.on('activate', activate)
  activate().then(() => { if (origin) return configureUpdates() })
    .catch((error) => console.error('ProcessRig update:', error.message))

  app.on('before-quit', (event) => {
    if (stopping === 'done') return
    event.preventDefault()
    if (stopping) return
    stopping = startup.catch(() => {}).then(async () => {
      if (mcpConnectionFile) {
        await rm(mcpConnectionFile, { force: true }).catch((error) => console.error('ProcessRig MCP cleanup:', error.message))
      }
      await runtime?.close()
    }).catch((error) => {
      console.error('ProcessRig shutdown:', error.message)
    }).finally(() => {
      stopping = 'done'
      app.quit()
    })
  })
}

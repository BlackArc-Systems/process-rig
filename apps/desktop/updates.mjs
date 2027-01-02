export const releasePage = (version) => 'https://github.com/BlackArc-Systems/process-rig/releases/tag/v' + version

/** macOS replaces an installed app only when both copies carry the same Developer ID signature. */
export function isDeveloperIdSigned(codesignDetails) {
  return /^Authority=Developer ID Application:/m.test(codesignDetails)
}

/**
 * Returns the update check. A signed app downloads the update and gives notice when it is ready to install.
 * Any other build gives notice that the version can be downloaded. Only a manual check opens a dialog.
 */
export function createUpdates({ autoUpdater, selfUpdating, showMessage, onNotice }) {
  autoUpdater.autoDownload = selfUpdating
  autoUpdater.autoInstallOnAppQuit = selfUpdating
  autoUpdater.on('update-downloaded', ({ version }) => onNotice({ version, ready: true }))
  autoUpdater.on('error', (error) => console.error('ProcessRig update:', error.message))

  return async function check(interactive = false) {
    try {
      const result = await autoUpdater.checkForUpdates()
      if (!result) return
      const { version } = result.updateInfo
      if (result.isUpdateAvailable && !selfUpdating) onNotice({ version, ready: false })
      if (interactive) await showMessage({
        type: 'info', message: result.isUpdateAvailable ? 'ProcessRig ' + version + ' is available.' : 'ProcessRig is up to date.',
        detail: !result.isUpdateAvailable ? undefined : selfUpdating ? 'It downloads in the background and installs when you quit.'
          : 'Select the update notice at the bottom left of the window to download it.',
      })
    } catch (error) {
      if (interactive) await showMessage({
        type: 'warning', message: 'ProcessRig could not check for updates.', detail: error.message,
      })
    }
  }
}

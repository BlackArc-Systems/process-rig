// A sandboxed preload must be CommonJS. The page gets the update notice and one action, nothing else.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('processrigDesktop', {
  updateNotice: () => ipcRenderer.invoke('update-notice'),
  onUpdateNotice(listener) {
    const receive = (_event, notice) => listener(notice)
    ipcRenderer.on('update-notice', receive)
    return () => ipcRenderer.removeListener('update-notice', receive)
  },
  applyUpdate: () => ipcRenderer.send('apply-update'),
})

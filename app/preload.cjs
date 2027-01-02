const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('klodik', {
  mac: process.platform === 'darwin',
  watchLid: enabled => ipcRenderer.invoke('lid-watch', enabled),
  onLid: callback => { ipcRenderer.on('lid-angle', (_, angle) => callback(angle)) },
  updates: () => ipcRenderer.invoke('updates'),
  checkUpdates: () => ipcRenderer.invoke('check-updates'),
  openRelease: () => ipcRenderer.invoke('open-release'),
  onUpdate: callback => { ipcRenderer.on('update-status', (_, status) => callback(status)) },
  status: () => ipcRenderer.invoke('status'),
  microphone: enabled => ipcRenderer.invoke('microphone', enabled),
  transcribe: bytes => ipcRenderer.invoke('transcribe', bytes),
  planEnabled: () => ipcRenderer.invoke('plan-enabled'),
  listPlan: () => ipcRenderer.invoke('plan-list'),
  setKey: key => ipcRenderer.invoke('set-key', key),
  ask: data => ipcRenderer.invoke('ask', data),
  stop: () => ipcRenderer.invoke('stop')
})

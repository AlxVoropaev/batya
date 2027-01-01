const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('batya', {
  mac: process.platform === 'darwin',
  updates: () => ipcRenderer.invoke('updates'),
  checkUpdates: () => ipcRenderer.invoke('check-updates'),
  openRelease: () => ipcRenderer.invoke('open-release'),
  onUpdate: callback => { ipcRenderer.on('update-status', (_, status) => callback(status)) },
  status: () => ipcRenderer.invoke('status'),
  setKey: key => ipcRenderer.invoke('set-key', key),
  ask: data => ipcRenderer.invoke('ask', data),
  stop: () => ipcRenderer.invoke('stop')
})

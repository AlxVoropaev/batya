const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('klodikAdmin', {
  snapshot: () => ipcRenderer.invoke('admin:snapshot'),
  signIn: input => ipcRenderer.invoke('admin:command', 'signIn', input),
  signOut: () => ipcRenderer.invoke('admin:command', 'signOut'),
  save: input => ipcRenderer.invoke('admin:command', 'save', input),
  cancel: id => ipcRenderer.invoke('admin:command', 'cancel', { id }),
  refresh: () => ipcRenderer.invoke('admin:command', 'refresh'),
  bind: input => ipcRenderer.invoke('admin:command', 'bind', input),
  revoke: id => ipcRenderer.invoke('admin:command', 'revoke', { id }),
  onState: callback => {
    const listener = (_, state) => callback(state)
    ipcRenderer.on('admin:state', listener)
    return () => ipcRenderer.removeListener('admin:state', listener)
  }
})

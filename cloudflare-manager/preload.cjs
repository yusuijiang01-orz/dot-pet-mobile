const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('tunnelManager', {
  inventory: () => ipcRenderer.invoke('inventory'),
  openPath: path => ipcRenderer.invoke('open-path', path),
  start: path => ipcRenderer.invoke('tunnel-start', path),
  stop: path => ipcRenderer.invoke('tunnel-stop', path),
  taskAction: (name, action) => ipcRenderer.invoke('task-action', name, action),
  stopProcess: pid => ipcRenderer.invoke('process-stop', pid),
  onRefresh: callback => ipcRenderer.on('refresh-inventory', callback)
});

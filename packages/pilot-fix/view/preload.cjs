const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('islxLayout', {
  request: request => ipcRenderer.invoke('islx:layout-request', request),
  onFix: listener => { ipcRenderer.on('islx:layout-fix', () => listener()); },
});

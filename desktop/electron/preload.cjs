const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('SHIZHEN_TOKEN', ipcRenderer.sendSync('shizhen:token'));
  contextBridge.exposeInMainWorld('shizhen', { isElectron: true, recentChanges: () => ipcRenderer.invoke('shizhen:recent-changes') });
}

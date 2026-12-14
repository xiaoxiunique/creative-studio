const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('SHIZHEN_TOKEN', ipcRenderer.sendSync('shizhen:token'));
  contextBridge.exposeInMainWorld('shizhen', { isElectron: true, debug: ipcRenderer.sendSync('shizhen:debug'), recentChanges: () => ipcRenderer.invoke('shizhen:recent-changes') });
}

const { contextBridge, ipcRenderer } = require('electron');

const prefix = '--accounts-login-session=';
const arg = process.argv.find((value) => value.startsWith(prefix));
const session = arg ? arg.slice(prefix.length) : '';

contextBridge.exposeInMainWorld('loginBridge', {
  state: () => ipcRenderer.invoke('accounts:login-state', session),
  paste: (text) => ipcRenderer.invoke('accounts:login-paste', session, text),
  wechat: () => ipcRenderer.invoke('accounts:login-wechat', session),
});

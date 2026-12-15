import { contextBridge, ipcRenderer, webUtils } from "electron";

contextBridge.exposeInMainWorld("shizhen", {
  demo: process.env.SHIZHEN_DEMO_PORT !== undefined,
  invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
  on: (event: string, callback: (payload: unknown) => void) => {
    const listener = (_event: unknown, payload: unknown) => callback(payload);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
  /** 拖进来的文件在本机的路径（上传给 amux 用） */
  pathForFile: (file: File) => webUtils.getPathForFile(file),
});

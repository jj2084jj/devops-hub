const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopOps", {
  isDesktop: true,
  listServers: () => ipcRenderer.invoke("ops:list"),
  startServer: (id) => ipcRenderer.invoke("ops:start", id),
  stopServer: (id) => ipcRenderer.invoke("ops:stop", id),
  restartServer: (id) => ipcRenderer.invoke("ops:restart", id),
  readLogs: (id) => ipcRenderer.invoke("ops:logs", id),
  openExternal: (url) => ipcRenderer.invoke("ops:openExternal", url),
  addServer: (payload) => ipcRenderer.invoke("ops:addServer", payload),
});

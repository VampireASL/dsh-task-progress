/** Minimal window-control bridge for the detached task-progress window. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tpWindow', {
  minimize: () => ipcRenderer.send('tp:minimize'),
  close: () => ipcRenderer.send('tp:close'),
  setAlwaysOnTop: (value) => ipcRenderer.send('tp:set-always-on-top', !!value),
});

// Bridge between the hidden recorder page and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('recorderBridge', {
  platform: process.platform,
  onStart: (fn) => ipcRenderer.on('recorder:start', (_e, options) => fn(options)),
  onStop: (fn) => ipcRenderer.on('recorder:stop', () => fn()),
  begin: (info) => ipcRenderer.invoke('recorder:begin', info),
  started: (info) => ipcRenderer.invoke('recorder:started', info),
  chunk: (buffer) => ipcRenderer.invoke('recorder:chunk', buffer),
  screenshot: (elapsedSeconds, buffer) => ipcRenderer.invoke('recorder:screenshot', elapsedSeconds, buffer),
  stopped: (info) => ipcRenderer.invoke('recorder:stopped', info),
  failed: (message) => ipcRenderer.invoke('recorder:failed', message),
  log: (message) => ipcRenderer.invoke('recorder:log', message),
});

// Kriya One desktop shell preload (sandboxed: contextIsolation true, nodeIntegration false, sandbox true).
// Exposes a tiny, frozen window.kriyaDesktop to Kriya's own loopback pages only. The main process checks again that
// each call comes from the Kriya panel's top frame, so a canvas page or a web page gets nothing from it.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const loopback = location.protocol === 'http:' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost');

if (loopback) {
  contextBridge.exposeInMainWorld(
    'kriyaDesktop',
    Object.freeze({
      isElectron: true,
      platform: process.platform,
      pickFolder: () => ipcRenderer.invoke('kriya:pick-folder'),
      openExternal: (url) => ipcRenderer.invoke('kriya:open-external', String(url)),
      quitApp: () => ipcRenderer.invoke('kriya:quit'),
      restartBackend: () => ipcRenderer.invoke('kriya:restart-backend'),
    }),
  );
}

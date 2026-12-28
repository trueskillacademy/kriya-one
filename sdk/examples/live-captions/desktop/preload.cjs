// Sandboxed Electron preload for Live Captions (contextIsolation: true, nodeIntegration: false, sandbox: true).
// Exposes ONLY window.captionsBridge on the app's own captions:// origin. Never exposes the app key.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'captions:' && location.hostname === 'app') {
  contextBridge.exposeInMainWorld(
    'captionsBridge',
    Object.freeze({
      getState: () => ipcRenderer.invoke('captions:get-state'),
      saveConfig: (payload) => ipcRenderer.invoke('captions:save-config', {
        url: String(payload?.url ?? ''),
        key: String(payload?.key ?? ''),
      }),
      resetConfig: () => ipcRenderer.invoke('captions:reset-config'),
      engines: () => ipcRenderer.invoke('captions:engines'),
      saveLastEngine: (choice) => ipcRenderer.invoke('captions:save-last-engine', choice),
      startWorker: (choice) => ipcRenderer.invoke('captions:start-worker', choice),
      stopWorker: () => ipcRenderer.invoke('captions:stop-worker'),
      submitAudio: (wavBuffer, opts) => {
        const bytes = wavBuffer instanceof Uint8Array ? wavBuffer : new Uint8Array(wavBuffer);
        return ipcRenderer.invoke('captions:submit-audio', {
          bytes,
          lang: String(opts?.lang ?? 'en'),
          phraseEndedAt: Number(opts?.phraseEndedAt) || Date.now(),
        });
      },
      submitText: (text) => ipcRenderer.invoke('captions:submit-text', String(text ?? '')),
      getAlwaysOnTop: () => ipcRenderer.invoke('captions:get-on-top'),
      setAlwaysOnTop: (on) => ipcRenderer.invoke('captions:set-on-top', on === true),
      onEvent: (fn) => {
        const handler = (_ev, msg) => fn(msg);
        ipcRenderer.on('captions:event', handler);
        return () => ipcRenderer.removeListener('captions:event', handler);
      },
    }),
  );
}

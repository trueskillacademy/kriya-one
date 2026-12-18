// Kriya One desktop shell preload (sandboxed: contextIsolation true, nodeIntegration false, sandbox true).
// Exposes a tiny, frozen window.kriyaDesktop ONLY to the active Kriya origin or the bundled welcome.html picker:
//   - welcome.html: safe mode-picker setup IPCs only (getShellConfig, pickModeLocal, testServer, connectRemote, removeServer, openExternal)
//   - local loopback panel: full local desktop IPCs (pickFolder, openExternal, quitApp, restartBackend, switchMode, update,
//     openCoach / coachOnTop: NAT-MEETPACK1's Meeting Coach window)
//   - active configured remote server: safe thin-client IPCs only (openExternal, quitApp, switchMode; NEVER pickFolder or restartBackend)
//   - splash.html, canvas frames, or any other origin: nothing exposed.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const isLoopback = location.protocol === 'http:' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
const isWelcome = location.protocol === 'file:' && /(?:^|\/)welcome\.html$/i.test(location.pathname);
const isHttp = location.protocol === 'http:' || location.protocol === 'https:';

let info = { role: isWelcome ? 'welcome' : isLoopback ? 'local' : 'none', serverName: '' };
if (typeof ipcRenderer.sendSync === 'function') {
  try {
    const res = ipcRenderer.sendSync('kriya:preload-info');
    if (res && typeof res.role === 'string') info = res;
  } catch {
    info = { role: 'none', serverName: '' };
  }
}

if (info.role === 'welcome' && isWelcome) {
  contextBridge.exposeInMainWorld(
    'kriyaDesktop',
    Object.freeze({
      isElectron: true,
      platform: process.platform,
      mode: 'picker',
      getShellConfig: () => ipcRenderer.invoke('kriya:get-shell-config'),
      pickModeLocal: () => ipcRenderer.invoke('kriya:pick-mode-local'),
      testServer: (url) => ipcRenderer.invoke('kriya:test-server', String(url)),
      connectRemote: (payload) => ipcRenderer.invoke('kriya:connect-remote', payload),
      removeServer: (id) => ipcRenderer.invoke('kriya:remove-server', String(id)),
      openExternal: (url) => ipcRenderer.invoke('kriya:open-external', String(url)),
    }),
  );
} else if (info.role === 'local' && isLoopback) {
  contextBridge.exposeInMainWorld(
    'kriyaDesktop',
    Object.freeze({
      isElectron: true,
      platform: process.platform,
      mode: 'local',
      pickFolder: () => ipcRenderer.invoke('kriya:pick-folder'),
      openExternal: (url) => ipcRenderer.invoke('kriya:open-external', String(url)),
      quitApp: () => ipcRenderer.invoke('kriya:quit'),
      restartBackend: () => ipcRenderer.invoke('kriya:restart-backend'),
      switchMode: () => ipcRenderer.invoke('kriya:switch-mode'),
      // NAT-MEETPACK1: the Meeting Coach's window (and its "keep on top" pin)
      openCoach: () => ipcRenderer.invoke('kriya:open-coach'),
      coachOnTop: (on) => ipcRenderer.invoke('kriya:coach-on-top', on === true),
      // NAT-UPG3: Settings → Update (the whole app, through the installer inside it)
      update: Object.freeze({
        status: () => ipcRenderer.invoke('kriya:update-status'),
        check: () => ipcRenderer.invoke('kriya:update-check'),
        install: () => ipcRenderer.invoke('kriya:update-install'),
      }),
    }),
  );
} else if (info.role === 'remote' && isHttp) {
  contextBridge.exposeInMainWorld(
    'kriyaDesktop',
    Object.freeze({
      isElectron: true,
      platform: process.platform,
      mode: 'remote',
      serverName: String(info.serverName || ''),
      openExternal: (url) => ipcRenderer.invoke('kriya:open-external', String(url)),
      quitApp: () => ipcRenderer.invoke('kriya:quit'),
      switchMode: () => ipcRenderer.invoke('kriya:switch-mode'),
      openCoach: () => ipcRenderer.invoke('kriya:open-coach'),
      coachOnTop: (on) => ipcRenderer.invoke('kriya:coach-on-top', on === true),
    }),
  );
}

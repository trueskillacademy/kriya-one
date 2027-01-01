// Kriya One desktop shell preload (sandboxed: contextIsolation true, nodeIntegration false, sandbox true).
// Exposes a tiny, frozen window.kriyaDesktop ONLY to the active Kriya origin or the bundled welcome.html picker:
//   - welcome.html: safe mode-picker setup IPCs only (getShellConfig, pickModeLocal, testServer, connectRemote, removeServer, openExternal)
//   - local loopback panel: full local desktop IPCs (pickFolder, openExternal, quitApp, restartBackend, switchMode, update,
//     openCoach / coachOnTop / coachHide: the Meeting Coach window)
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

// NAT-DICTATE1: the dictation pill (desktop/dictation.mjs) gets its own few calls, nothing else.
const isPill = isHttp && /^\/ui\/dictatepill\.html$/.test(location.pathname) && (() => { try { return ipcRenderer.sendSync('kriya:dictation-role') === true; } catch { return false; } })();
const dictation = Object.freeze({ get: () => ipcRenderer.invoke('kriya:dictation-get'), set: (p) => ipcRenderer.invoke('kriya:dictation-set', { enabled: p?.enabled, hotkey: p?.hotkey, stopOnSilence: p?.stopOnSilence }), openAccessibility: () => ipcRenderer.invoke('kriya:dictation-accessibility') });

// COMPANION1: Companion's window (desktop/companionwin.mjs) gets its own few calls, nothing else. The other pages get
// what they need of it: open it, say whether it is on, hear when it opens and closes; Meeting Coach its microphone word.
const isCompanion = isHttp && location.pathname === '/companion' && (() => { try { return ipcRenderer.sendSync('kriya:companion-role') === true; } catch { return false; } })();
const COMPANION_CALLS = ['info', 'size', 'drag', 'keyboard', 'pressed', 'aside', 'mic-closed', 'closing', 'close', 'open-kriya', 'sound-settings', 'access-settings'];
const companion = Object.freeze({
  open: () => ipcRenderer.invoke('kriya:companion-open'),
  on: (on) => ipcRenderer.invoke('kriya:companion-on', on === true),
  onOpen: (f) => void ipcRenderer.on('kriya:companion-open', (_e, open) => f(open === true)),
});
// The OS view's page in the main window (desktop/universewin.mjs): the same. It has what every Kriya page has too (kriyaDesktop
// below), because Settings and Files are in it: the app's update, dictation, the folder window, the Meeting Coach.
const isUniverse = isHttp && location.pathname === '/universe' && (() => { try { return ipcRenderer.sendSync('kriya:universe-role') === true; } catch { return false; } })();
const UNIVERSE_CALLS = ['info', 'back', 'left', 'close', 'mic-closed', 'talk-done', 'sound-settings'];
const universe = Object.freeze({
  open: () => ipcRenderer.invoke('kriya:universe-open'),
  on: (on, name) => ipcRenderer.invoke('kriya:universe-on', on === true, String(name ?? '')),
  onOpen: (f) => void ipcRenderer.on('kriya:universe-open', (_e, open) => f(open === true)),
  onKeep: (f) => void ipcRenderer.on('kriya:universe-keep', (_e, view) => f(String(view))),
});
// An installed app's microphone (web/app/appmic.js): why no app in this page may listen now ('meeting', 'hidden', …), or null.
const appMic = Object.freeze({
  info: () => ipcRenderer.invoke('kriya:app-mic'),
  onHold: (f) => void ipcRenderer.on('kriya:app-mic', (_e, why) => f(typeof why === 'string' ? why : null)),
});
// SHORTCUT1: a shortcut to an app made here, on this computer's desktop. desktop/shortcut.mjs checks both and asks the person.
const putShortcut = (a) => ipcRenderer.invoke('kriya:put-shortcut', { name: String(a?.name ?? ''), url: String(a?.url ?? '') });
// REMOTENATIVE1: apps for this Mac, from a Kriya elsewhere (desktop/appsmac.mjs): a one-time secret goes in, yes or no comes out.
const appsHere = (secret) => ipcRenderer.invoke('kriya:apps-here', String(secret ?? ''));
// … and the one-time set-up (desktop/appssetup.mjs, which asks the person): a join code goes in.
const appsSetup = (code) => ipcRenderer.invoke('kriya:apps-setup', String(code ?? ''));
const coachMic = (on) => ipcRenderer.invoke('kriya:coach-mic', on === true);
// The coach window's "Hide from screen sharing": true / false sets it, nothing asks.
const coachHide = (on) => ipcRenderer.invoke('kriya:coach-hide', typeof on === 'boolean' ? on : null);

if (isUniverse) {
  contextBridge.exposeInMainWorld('kriyaUniverse', Object.freeze({ onEvent: (f) => void ipcRenderer.on('kriya:universe-event', (_e, m) => f(m)), call: (name) => (UNIVERSE_CALLS.includes(name) ? ipcRenderer.invoke('kriya:universe-call', name) : Promise.resolve()) }));
}
if (isCompanion) {
  contextBridge.exposeInMainWorld('kriyaCompanion', Object.freeze({ onEvent: (f) => void ipcRenderer.on('kriya:companion-event', (_e, m) => f(m)), call: (name, arg) => (COMPANION_CALLS.includes(name) ? ipcRenderer.invoke('kriya:companion-call', name, arg) : Promise.resolve()) }));
} else if (isPill) {
  contextBridge.exposeInMainWorld('kriyaPill', Object.freeze({ onCommand: (f) => void ipcRenderer.on('kriya:dictation-cmd', (_e, m) => f(m)), done: (m) => ipcRenderer.invoke('kriya:dictation-done', { text: m?.text, error: m?.error }), cancel: () => ipcRenderer.invoke('kriya:dictation-cancel'), silence: () => ipcRenderer.invoke('kriya:dictation-silence') }));
} else if (info.role === 'welcome' && isWelcome) {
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
      coachOrientation: (o) => ipcRenderer.invoke('kriya:coach-orientation', o === 'landscape' ? 'landscape' : 'portrait'),
      coachMic,
      coachHide,
      companion,
      universe,
      appMic,
      putShortcut,
      dictation,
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
      coachOrientation: (o) => ipcRenderer.invoke('kriya:coach-orientation', o === 'landscape' ? 'landscape' : 'portrait'),
      coachMic,
      coachHide,
      companion,
      universe,
      appMic,
      putShortcut,
      appsHere,
      appsSetup,
      dictation,
    }),
  );
}

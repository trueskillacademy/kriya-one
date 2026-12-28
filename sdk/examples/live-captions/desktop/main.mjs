// Electron desktop shell for Kriya Live Captions (always on top, resizable, hardened sandbox).
// Runs the Kriya SDK client and private key storage inside the main process — the renderer page never sees the key.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, protocol, screen, session } from 'electron';
import { createCaptionsCore } from '../lib/core.mjs';
import { clampBounds, MIN_BOUNDS, readWindowState, resolveSafeWebFile, writeWindowState } from './window.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(HERE, '..', 'web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'captions',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let win = null;
let core = null;
let pinned = true;

app.whenReady().then(() => {
  const dataDir = process.env.LIVE_CAPTIONS_DATA_DIR || path.join(app.getPath('userData'), 'live-captions');
  const configFile = path.join(dataDir, 'config.json');
  const notesDir = path.join(dataDir, 'notes');
  const boundsFile = path.join(dataDir, 'window.json');

  core = createCaptionsCore({ configFile, notesDir, captionsFile: path.join(dataDir, 'captions.json') });

  // Serve the shared web/ page over captions://app/ with zero open network ports and strict CSP.
  protocol.handle('captions', (request) => {
    const u = new URL(request.url);
    if (u.hostname !== 'app') return new Response('Not found', { status: 404 });
    const file = resolveSafeWebFile(WEB_DIR, u.pathname);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return new Response('Not found', { status: 404 });
    }
    const ext = path.extname(file).toLowerCase();
    const body = fs.readFileSync(file);
    const headers = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
    };
    if (ext === '.html') {
      headers['content-security-policy'] =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'none'; img-src 'self' data:; base-uri 'none'; form-action 'none'";
    }
    return new Response(body, { status: 200, headers });
  });

  // Grant microphone permission ONLY to our own captions://app origin.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    callback(permission === 'media' && url.startsWith('captions://app/'));
  });

  const saved = readWindowState(boundsFile);
  pinned = saved?.alwaysOnTop !== false;
  const display = saved?.bounds
    ? screen.getDisplayMatching(saved.bounds)
    : screen.getPrimaryDisplay();
  const bounds = clampBounds(saved?.bounds, display.workArea);

  win = new BrowserWindow({
    ...bounds,
    ...MIN_BOUNDS,
    title: 'Live Captions',
    resizable: true,
    alwaysOnTop: pinned,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });

  if (pinned) win.setAlwaysOnTop(true, 'floating');

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (ev, url) => {
    if (!url.startsWith('captions://app/')) ev.preventDefault();
  });

  const saveWinState = () => {
    if (!win || win.isDestroyed()) return;
    writeWindowState(boundsFile, { bounds: win.getNormalBounds(), alwaysOnTop: pinned });
  };
  win.on('close', saveWinState);
  win.on('closed', () => {
    win = null;
  });

  const unsubscribe = core.subscribe((ev) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('captions:event', ev);
    }
  });

  const guardSender = (ev) => {
    if (!win || win.isDestroyed() || ev.sender !== win.webContents) {
      throw new Error('Unauthorized IPC caller.');
    }
  };

  ipcMain.handle('captions:get-state', (ev) => (guardSender(ev), core.getPublicState()));
  ipcMain.handle('captions:save-config', (ev, payload) => (guardSender(ev), core.saveConfig(payload)));
  ipcMain.handle('captions:reset-config', (ev) => (guardSender(ev), core.resetConfig()));
  ipcMain.handle('captions:engines', (ev) => (guardSender(ev), core.engines()));
  ipcMain.handle('captions:save-last-engine', (ev, choice) => (guardSender(ev), core.saveLastEngine(choice)));
  ipcMain.handle('captions:start-worker', (ev, choice) => (guardSender(ev), core.startWorker(choice)));
  ipcMain.handle('captions:stop-worker', (ev) => (guardSender(ev), core.stopWorker()));
  ipcMain.handle('captions:submit-audio', (ev, payload) => {
    guardSender(ev);
    const { seq, id } = core.submitAudio(payload.bytes, {
      lang: payload.lang || 'en',
      phraseEndedAt: payload.phraseEndedAt || Date.now(),
    });
    return { seq, id };
  });
  ipcMain.handle('captions:submit-text', (ev, text) => {
    guardSender(ev);
    const { seq, id } = core.submitText(text);
    return { seq, id };
  });
  ipcMain.handle('captions:get-on-top', (ev) => (guardSender(ev), pinned));
  ipcMain.handle('captions:set-on-top', (ev, on) => {
    guardSender(ev);
    pinned = Boolean(on);
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(pinned, 'floating');
    saveWinState();
    return pinned;
  });

  app.on('before-quit', () => {
    unsubscribe();
    core?.dispose();
  });

  void win.loadURL('captions://app/index.html');
});

app.on('second-instance', () => {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

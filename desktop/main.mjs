// Kriya One desktop shell (Electron main process). A thin, owned window around the local Kriya server:
//   - one instance only: opening Kriya One again focuses the window that is already there (NAT-WIN1)
//   - starts the Kriya backend when /healthz does not answer, with a branded splash while it comes up
//   - lives in the menu bar / system tray: closing the window hides it, "Quit Kriya completely" stops Kriya (NAT-TRAY1)
//   - native folder picker for shared folders over IPC (NAT-SHARE1)
//   - sign-in and other web links open in the person's own default browser; nothing else leaves the loopback origin
// Pure logic (paths, URL rules, permissions, commands) lives in lib.mjs so it is unit-tested without Electron.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, Menu, Tray, app, dialog, ipcMain, nativeImage, nativeTheme, screen, session, shell } from 'electron';
import * as lib from './lib.mjs';

const SHELL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ICONS = path.join(SHELL_DIR, 'icons');
const TITLE = 'Kriya One';

app.setName(TITLE);
if (process.platform === 'win32') app.setAppUserModelId('in.getkriya.one');

// ---------------------------------------------------------------- one instance only (NAT-WIN1)
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const inst = lib.instanceInfo();
const paths = lib.resolvePaths({ resourcesPath: app.isPackaged ? process.resourcesPath : '', shellDir: SHELL_DIR });
let ports = lib.resolveEndpoint(process.env, lib.readEnvFile(inst.envFile));
const stateFile = path.join(inst.instDir, 'window-state.json');

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Tray | null} */
let tray = null;
let isQuitting = false;
let busy = false;
let lastStartOutput = '';

function showMain(hash = '') {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (hash) mainWindow.loadURL(new URL(hash, ports.base).toString()).catch(() => {});
}

app.on('second-instance', () => showMain());
app.on('activate', () => showMain()); // macOS: clicking the Dock icon brings the window back

// ---------------------------------------------------------------- backend lifecycle

function run(action, { timeoutMs = 120_000 } = {}) {
  const cmd = lib.backendCommand(action, {
    appRoot: paths.appRoot,
    launcher: paths.launcher,
    inst,
    port: process.env.KRIYA_ONE_PORT || lib.readEnvFile(inst.envFile).KRIYA_ONE_PORT ? ports.port : null,
    node: paths.node,
    hasEnvFile: fs.existsSync(inst.envFile),
  });
  if (!cmd) return Promise.resolve({ code: 0, out: '' });
  const [file, args, extraEnv] = cmd;
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      // detached + windowsHide: the backend Kriya starts outlives this window, and no console window flashes on Windows.
      child = spawn(file, args, { cwd: paths.appRoot || undefined, env: { ...process.env, ...extraEnv }, windowsHide: true, detached: action !== 'stop', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: -1, out: String(e) });
      return;
    }
    const timer = setTimeout(() => resolve({ code: null, out }), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (e) => (clearTimeout(timer), resolve({ code: -1, out: out + String(e) })));
    child.on('exit', (code) => (clearTimeout(timer), resolve({ code, out })));
    child.unref();
  });
}

function refreshPorts(out = '') {
  const picked = lib.parseRunningUrl(out);
  ports = picked ? { ...ports, port: picked.port, canvasPort: picked.port + 100, base: picked.base } : lib.resolveEndpoint(process.env, lib.readEnvFile(inst.envFile));
}

/** /healthz answers? Else start Kriya (an in-flight start by launchd / the installer gets a few seconds first). */
async function ensureBackend() {
  if (await lib.healthy(ports.base)) return true;
  if (await lib.waitHealthy(ports.base, { timeoutMs: 3000 })) return true;
  if (!paths.appRoot) return false;
  setSplash('Starting Kriya…');
  const started = run('start');
  const first = await Promise.race([lib.waitHealthy(ports.base, { timeoutMs: lib.HEALTH_TIMEOUT_MS }).then((ok) => ({ ok })), started.then((r) => ({ r }))]);
  if (first.ok) return true;
  if (!first.r) return false; // 30 s without an answer
  refreshPorts(first.r.out);
  if (first.r.code !== 0 && first.r.code !== null) {
    lastStartOutput = first.r.out.trim().split(/\r?\n/).slice(-3).join('\n'); // e.g. "drag Kriya One.app into /Applications"
    return lib.healthy(ports.base);
  }
  return lib.waitHealthy(ports.base, { timeoutMs: lib.HEALTH_TIMEOUT_MS });
}

function setSplash(text) {
  if (!mainWindow || !mainWindow.webContents.getURL().startsWith('file:')) return;
  mainWindow.webContents.executeJavaScript(`window.setStatus && window.setStatus(${JSON.stringify(String(text))})`).catch(() => {});
}

async function boot() {
  for (;;) {
    if (await ensureBackend()) {
      await mainWindow?.loadURL(ports.base).catch(() => {});
      return;
    }
    setSplash('Kriya did not start.');
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: TITLE,
      message: 'Kriya did not start',
      detail: `${lastStartOutput ? `${lastStartOutput}\n\n` : ''}Nothing answered on ${ports.base}. Logs: ${path.join(inst.instDir, 'logs', 'server.log')}`,
      buttons: ['Try again', 'Open logs folder', 'Quit'],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 1) shell.openPath(path.join(inst.instDir, 'logs'));
    if (response === 2) return quitCompletely({ stopBackend: false, confirm: false });
    lastStartOutput = '';
    setSplash('Starting Kriya…');
  }
}

async function restartBackend() {
  if (busy) return { ok: false, busy: true };
  busy = true;
  try {
    showMain();
    await mainWindow?.loadFile(path.join(SHELL_DIR, 'splash.html'), { query: { status: 'Restarting Kriya…' } });
    refreshPorts((await run('restart')).out);
    const ok = await lib.waitHealthy(ports.base, { timeoutMs: lib.HEALTH_TIMEOUT_MS }) || (await ensureBackend());
    if (ok) await mainWindow?.loadURL(ports.base).catch(() => {});
    else setSplash('Kriya did not come back. Try “Restart Kriya” again from the tray.');
    return { ok };
  } finally {
    busy = false;
  }
}

async function quitCompletely({ stopBackend = true, confirm = true } = {}) {
  if (confirm && process.env.KRIYA_DESKTOP_NO_CONFIRM !== '1') {
    const { response } = await dialog.showMessageBox(mainWindow?.isVisible() ? mainWindow : undefined, {
      type: 'question',
      title: TITLE,
      message: 'Quit Kriya completely?',
      detail: 'This stops Kriya in the background too: your assistant, its workers and scheduled jobs stop until you open Kriya One again.',
      buttons: ['Quit Kriya', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;
  }
  isQuitting = true;
  tray?.setToolTip(`${TITLE}: stopping…`);
  if (stopBackend && paths.appRoot) await run('stop', { timeoutMs: 20_000 });
  app.exit(0);
}

// ---------------------------------------------------------------- window, tray, links, permissions

function trayIcon() {
  if (process.platform === 'darwin') {
    const img = nativeImage.createFromPath(path.join(ICONS, 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(ICONS, 'tray.png'));
}

function createTray() {
  if (process.env.KRIYA_DESKTOP_NO_TRAY === '1') return; // desktops without a tray (and headless smoke tests)
  try {
    tray = new Tray(trayIcon());
  } catch {
    return; // no tray on this desktop (some Linux sessions): the window still works, and quits normally
  }
  tray.setToolTip(TITLE);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Kriya', click: () => showMain() },
      { label: 'Settings', click: () => showMain('/setup#settings') },
      { label: 'Restart Kriya', click: () => restartBackend() },
      { type: 'separator' },
      { label: 'Quit Kriya completely', click: () => quitCompletely() },
    ]),
  );
  if (process.platform !== 'darwin') tray.on('click', () => showMain());
}

function createWindow() {
  const saved = lib.loadWindowState(stateFile);
  const visible = saved.x === undefined || screen.getAllDisplays().some(({ workArea: a }) => saved.x < a.x + a.width - 80 && saved.x + saved.width > a.x + 80 && saved.y >= a.y - 20 && saved.y < a.y + a.height - 80);
  const dark = nativeTheme.shouldUseDarkColors;
  mainWindow = new BrowserWindow({
    title: TITLE,
    icon: path.join(ICONS, process.platform === 'win32' ? 'kriya.ico' : 'icon.png'),
    width: saved.width,
    height: saved.height,
    ...(visible && saved.x !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: 480,
    minHeight: 360,
    show: false,
    backgroundColor: dark ? '#0b1020' : '#f7f8fb',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(SHELL_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  });
  if (saved.maximized) mainWindow.maximize();
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('page-title-updated', (ev) => ev.preventDefault()); // the window is always "Kriya One"

  // Close = hide to the menu bar / tray; Kriya keeps running. Only "Quit Kriya completely" (or Cmd+Q) quits.
  mainWindow.on('close', (ev) => {
    saveState();
    if (!isQuitting && tray) {
      ev.preventDefault();
      mainWindow?.hide();
    }
  });
  let t;
  const later = () => (clearTimeout(t), (t = setTimeout(saveState, 500)));
  mainWindow.on('resize', later);
  mainWindow.on('move', later);
  mainWindow.loadFile(path.join(SHELL_DIR, 'splash.html'));
}

function saveState() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
  lib.saveWindowState(stateFile, { ...mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() });
}

function openExternal(url) {
  if (lib.isSafeExternal(url)) shell.openExternal(url).catch(() => {});
}

/** Every web page (the window, a popup, a canvas frame): links stay in Kriya or go to the default browser; nothing else. */
app.on('web-contents-created', (_ev, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    const kind = lib.classifyUrl(url, ports);
    if (kind === 'app') {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: path.join(ICONS, 'icon.png') } };
    }
    if (kind === 'external') openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (ev, url) => {
    const kind = lib.classifyUrl(url, ports);
    if (kind === 'app') return;
    ev.preventDefault();
    if (kind === 'external') openExternal(url); // OAuth sign-in uses the person's own, signed-in browser
  });
  contents.on('will-attach-webview', (ev) => ev.preventDefault());
});

function guardPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb, details) => cb(lib.permissionAllowed(permission, details?.requestingUrl || wc?.getURL(), ports)));
  ses.setPermissionCheckHandler((wc, permission, origin) => lib.permissionAllowed(permission, origin || wc?.getURL() || '', ports));
}

// ---------------------------------------------------------------- IPC (only from the Kriya panel's own frame)

function fromPanel(ev) {
  const url = ev.senderFrame?.url || '';
  return ev.senderFrame === ev.sender.mainFrame && lib.isKriyaOrigin(url, ports);
}

ipcMain.handle('kriya:pick-folder', async (ev) => {
  if (!fromPanel(ev)) return { ok: false, error: 'not allowed' };
  const owner = BrowserWindow.fromWebContents(ev.sender) || mainWindow;
  const r = await dialog.showOpenDialog(owner, { properties: ['openDirectory', 'createDirectory'], title: 'Choose a folder to share with Kriya' });
  return r.canceled || !r.filePaths[0] ? { ok: true, cancelled: true } : { ok: true, path: r.filePaths[0] };
});
ipcMain.handle('kriya:open-external', (ev, url) => {
  if (!fromPanel(ev) || !lib.isSafeExternal(url)) return { ok: false };
  openExternal(url);
  return { ok: true };
});
ipcMain.handle('kriya:quit', (ev) => (fromPanel(ev) ? quitCompletely().then(() => ({ ok: true })) : { ok: false }));
ipcMain.handle('kriya:restart-backend', (ev) => (fromPanel(ev) ? restartBackend() : { ok: false }));

// ---------------------------------------------------------------- start

app.on('before-quit', () => {
  saveState();
  isQuitting = true; // Cmd+Q / app menu Quit closes the window for real (Kriya keeps running in the background)
});
app.on('window-all-closed', () => {
  if (!tray || isQuitting) app.quit();
});

app.whenReady().then(() => {
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(path.join(ICONS, 'icon.png'));
  guardPermissions();
  createTray();
  createWindow();
  boot();
});

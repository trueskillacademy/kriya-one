// Kriya One desktop shell (Electron main process). One thin window for both modes (NAT-REMOTE1):
//   - Local mode: starts the local Kriya backend when /healthz does not answer, opens http://127.0.0.1:<port>/
//   - Remote mode: thin client window to a Kriya server on another computer (zero local backend install/start)
//   - First launch (no ~/Kriya/shell-config.json and no existing local install): shows welcome.html mode picker
//   - One instance only (NAT-WIN1), menu bar / system tray (NAT-TRAY1), native folder picker in local mode (NAT-SHARE1)
// Pure logic (paths, shell-config, testServer, URL/permission rules, tray, commands) lives in lib.mjs.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, Menu, Notification, Tray, WebContentsView, app, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, powerMonitor, screen, session, shell, systemPreferences } from 'electron';
import { createCoachWindows, displayMediaHandler, readCoachState } from './coachwin.mjs';
import { installCompanion } from './companionwin.mjs';
import { installUniverse } from './universewin.mjs';
import { installShortcut } from './shortcut.mjs';
import { installAppsMac } from './appsmac.mjs';
import { installAppsSetup } from './appssetup.mjs';
import { beforeReady as dictationBeforeReady, hasCommand, installDictation, runQuiet } from './dictation.mjs';
import { startFlavor } from './flavor.mjs';
import * as lib from './lib.mjs';
import * as upd from './updater.mjs';

const SHELL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ICONS = path.join(SHELL_DIR, 'icons');
const WELCOME_FILE = path.join(SHELL_DIR, 'welcome.html');
const SPLASH_FILE = path.join(SHELL_DIR, 'splash.html');
// NAT-SEC2: the shell refuses debugging switches (desktop/flavor.mjs) before any window or session exists.
// NAT-TEST1: a lab build (lab-flavor.json next to the shell) has its own name, instance and CDP instead.
const FLAVOR = startFlavor({ app, shellDir: SHELL_DIR });
const TITLE = FLAVOR.title;

app.setName(TITLE);
dictationBeforeReady(app); // NAT-DICTATE1: the Wayland global-shortcuts portal
if (process.platform === 'win32') app.setAppUserModelId(FLAVOR.appUserModelId);

// ---------------------------------------------------------------- one instance only (NAT-WIN1)
// NAT-UPG3: a second launch tells the running shell which build it is, so a shell left running from a replaced copy
// knows at once that it is the old one.
// (let: NAT-LNX2's ensureStableApp points appRoot at the AppImage's copied app before the backend starts.)
let paths = lib.resolvePaths({ resourcesPath: app.isPackaged ? process.resourcesPath : '', shellDir: SHELL_DIR });
if (!app.requestSingleInstanceLock({ build: lib.appIdentity(paths.appRoot)?.build || '', version: app.getVersion() })) {
  app.quit();
  process.exit(0);
}

const inst = lib.instanceInfo();
// NAT-UPG1: never run (or start the backend) from inside the app bundle an upgrade replaces.
const stableDir = () => [inst.instDir, inst.dataDir, os.homedir()].find((d) => fs.existsSync(d)) || os.tmpdir();
try {
  process.chdir(stableDir());
} catch {
  /* keep the cwd we were given */
}
// NAT-LNX2: an AppImage's own folder is a mount that changes every start: its app is copied to <data>/app/desktop-<id>
// first (ensureStableApp), and the backend runs from there.
const APPIMAGE = lib.appImagePath({ resourcesPath: app.isPackaged ? process.resourcesPath : '' });
let ports = lib.resolveEndpoint(process.env, lib.readEnvFile(inst.envFile));
const stateFile = path.join(inst.instDir, 'window-state.json');
const coachStateFile = path.join(inst.instDir, 'coach-window.json'); // MEET-CARDS1: the coach window's shape and places
// NAT-WIN2: every backend start, its output and why it failed go to logs\shell.log (the dialog points there).
lib.ensureKriyaDir(inst.dataDir);
const logsDir = path.join(inst.instDir, 'logs');
const slog = lib.shellLogger(path.join(logsDir, 'shell.log'));
slog(`KriyaOne ${app.getVersion()} pid ${process.pid} (${process.platform}/${process.arch}) appRoot=${paths.appRoot || '(none)'} instance=${inst.instDir} cwd=${process.cwd()}`);

if (APPIMAGE && process.env.KRIYA_CHROMIUM_SANDBOX === 'off') {
  slog('appimage: this system refuses unprivileged user namespaces (Ubuntu 24.04+ AppArmor): the window runs without Chromium\'s sandbox. The .deb (setuid chrome-sandbox + an AppArmor profile) keeps it.');
}

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Tray | null} */
let tray = null;
let isQuitting = false;
let busy = false;
let lastFailure = null;
let bootSeq = 0;
let activeMode = 'picker'; // 'picker' | 'local' | 'remote'
let activeTarget = { mode: 'picker' };
let activeServer = null;
let shellConfig = lib.readShellConfig(inst.shellConfigFile) || { mode: null, servers: [] };

// NAT-MEETPACK1: the Meeting Coach's window (desktop/coachwin.mjs), from the tray even when the main window is hidden.
const coach = createCoachWindows({ make: (b) => new BrowserWindow({ ...b, ...windowOptions(), title: `Meeting Coach · ${TITLE}` }), workArea: (b) => (b ? screen.getDisplayMatching(b) : screen.getPrimaryDisplay()).workArea, load: () => readCoachState(coachStateFile), save: (s) => lib.saveWindowState(coachStateFile, s), log: (t) => slog(t) });

/** COMPANION1: Companion's small see-through window (desktop/companionwin.mjs), once the app is ready. @type {ReturnType<typeof installCompanion> | null} */
let companion = null;
/** The OS view, a second page in the main window (desktop/universewin.mjs), once the app is ready. @type {ReturnType<typeof installUniverse> | null} */
let universe = null;

const SETTINGS = '/setup#settings';
/** The window comes to the front, in the view that is in use. */
function showMain(hash = '') {
  if (!mainWindow) return;
  companion?.mainShown(); // one or the other: Companion closes, its work goes on
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  universe?.front(); // the view that is in use, full screen again when it is the OS view
  if (hash === SETTINGS && universe?.up) return universe.settings();
  if (hash && activeMode === 'local') mainWindow.loadURL(new URL(hash, ports.base).toString()).catch(() => {});
}

app.on('second-instance', (_ev, _argv, _cwd, data) => {
  lib.osSpy('secondInstance', {});
  if (data?.build && data.build !== replaceWatch.boot?.build) slog(`NAT-UPG3: a second launch is build ${data.build} (this shell: ${replaceWatch.boot?.build || '(none)'})`);
  checkReplaced('second-instance', { show: true }).then((relaunching) => relaunching || showMain());
});
// macOS: clicking the Dock icon (or opening the app again in Finder) brings the window back, or, if the app was
// replaced meanwhile, the new version.
app.on('activate', () => checkReplaced('activate', { show: true }).then((relaunching) => relaunching || showMain()));

// macOS: Cmd+Tab says only this, not 'activate'.
app.on('did-become-active', () => universe?.activated());

// ---------------------------------------------------------------- NAT-UPG3: the app replaced under this shell
const replaceWatch = lib.replaceWatcher({ root: app.isPackaged || process.env.KRIYA_DESKTOP_WATCH_INSTALL === '1' ? lib.installRoot({ appRoot: paths.appRoot }) : '' });
let relaunching = false;
/**
 * Was the app this shell runs from replaced (a drag-in Replace, a Setup, the in-app update)? Then: the splash says
 * "Kriya One was updated to <v> · restarting…", a reply in progress is waited for, and the shell relaunches from the
 * new copy (app.relaunch waits for this process to exit, so the single-instance lock passes to the new shell). The new
 * shell restarts the backend (NAT-UPG2: its build differs). Resolves true when it is relaunching.
 */
async function checkReplaced(why, { show = false } = {}) {
  if (relaunching) return true;
  const r = replaceWatch.check();
  if (r.state === 'settling') {
    setTimeout(() => checkReplaced(`${why}, settled`, { show }), lib.REPLACE_LIMITS.retryMs);
    return false;
  }
  if (r.state !== 'replaced') return false;
  relaunching = true;
  const visible = show || !!mainWindow?.isVisible() || !tray;
  const status = lib.updatedStatus(r.stamp.version);
  slog(`NAT-UPG3: this app was replaced (${r.reason}) [${why}]: relaunching from ${r.stamp.root}`);
  if (visible && mainWindow) {
    showMain();
    universe?.rest();
    await mainWindow.loadFile(SPLASH_FILE, { query: { status } }).catch(() => {});
  }
  if (activeMode === 'local') {
    await lib.waitForTurn({
      health: await lib.fetchHealth(ports.base),
      getHealth: () => lib.fetchHealth(ports.base),
      onStatus: (_t, detail) => setSplash(status, detail ? `Waiting for the assistant to finish its reply · ${detail.replace(/^.*· /, '')}` : ''),
      log: slog,
      status,
      turnStatus: status,
      tag: 'NAT-UPG3',
      what: 'relaunching',
    });
  }
  const plan = lib.relaunchPlan({ stamp: r.stamp, visible });
  slog(`NAT-UPG3: relaunch ${plan.execPath} ${plan.args.join(' ')}`);
  isQuitting = true;
  saveState();
  app.relaunch(plan);
  app.releaseSingleInstanceLock();
  app.exit(0);
  return true;
}

// ---------------------------------------------------------------- NAT-UPG3: the in-app Update (the one-line installer)
// Settings → Update runs the installer inside this app (install-app.sh / .ps1) detached: it downloads, checks the
// SHA-256, waits for a reply, swaps the app (macOS; this window then sees its app replaced and relaunches) or runs
// Setup (Windows; this window closes, Setup's end opens the new one), and rolls back if the new one isn't healthy.
const updateDir = path.join(inst.instDir, 'update');
const updateProgress = path.join(updateDir, 'progress.jsonl');
let updCheck = null;
let updChecking = false;
let updRunning = false;
const updChannel = () => upd.channelUrl({ shellConfig });
const updSupported = () => ['darwin', 'win32'].includes(process.platform) && (app.isPackaged || process.env.KRIYA_DESKTOP_UPDATE === '1') && !!upd.bundledInstaller(paths.appRoot);
async function checkUpdates(why) {
  if (!updSupported() || updChecking || updRunning) return;
  updChecking = true;
  try {
    updCheck = await upd.checkForUpdate({ current: lib.appIdentity(paths.appRoot)?.version || app.getVersion(), channel: updChannel() });
    slog(`update check (${why}): ${updCheck.available ? `${updCheck.latest} is available (${updCheck.file})` : updCheck.error || `up to date (${updCheck.latest})`}`);
  } finally {
    updChecking = false;
  }
}
const updateStatus = () =>
  upd.updateView({ supported: updSupported(), checking: updChecking, check: updCheck, running: updRunning, progress: upd.readProgress(updateProgress), last: upd.readLastResult(inst.instDir) });
function installUpdate() {
  if (!updSupported() || updRunning || !updCheck?.available) return { ok: false, status: updateStatus() };
  const script = upd.bundledInstaller(paths.appRoot);
  const cmd = upd.installCommand({ script, inst, channel: updChannel(), progressFile: updateProgress });
  fs.mkdirSync(updateDir, { recursive: true });
  for (const f of [updateProgress, path.join(updateDir, 'last.json')]) fs.rmSync(f, { force: true });
  fs.copyFileSync(script, cmd.copy);
  const out = fs.openSync(path.join(logsDir, 'update.log'), 'a');
  slog(`update: ${updCheck.current} → ${updCheck.latest}: ${cmd.file} ${cmd.args.join(' ')}`);
  updRunning = true;
  const child = spawn(cmd.file, cmd.args, { cwd: stableDir(), env: { ...process.env, ...cmd.env }, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
  child.on('exit', (code) => ((updRunning = false), slog(`update: the installer ended (${code})`)));
  child.on('error', (e) => ((updRunning = false), slog(`update: the installer did not start: ${e}`)));
  child.unref();
  if (process.platform === 'win32') {
    // Setup replaces this window's files: close it (cleanly) once the installer starts installing.
    const t = setInterval(() => {
      if (upd.readProgress(updateProgress)?.phase !== 'install') return;
      clearInterval(t);
      slog('update: closing this window for Setup (it opens the new one)');
      isQuitting = true;
      saveState();
      app.exit(0);
    }, 500);
  }
  return { ok: true, status: updateStatus() };
}
/** After a relaunch: an update that rolled back is told once (Settings keeps saying so). */
async function tellRolledBack() {
  const last = upd.readLastResult(inst.instDir);
  if (last?.status !== 'rolled_back' || last.told) return;
  fs.writeFileSync(path.join(updateDir, 'last.json'), JSON.stringify({ ...last, told: true }));
  await dialog.showMessageBox(mainWindow, { type: 'warning', title: TITLE, message: `The update to Kriya One ${last.to} didn't work`, detail: `It didn't start (${last.reason}), so Kriya One ${last.from} came back by itself. Your chats, settings and sign-ins are as they were.` });
}

// ---------------------------------------------------------------- NAT-INST1: the first launch of a plain download
/** First launch of a download macOS or Windows still blocks: the same steps as docs/install.md, once. */
async function tellUnsigned() {
  const marker = path.join(app.getPath('userData'), 'unsigned-tip-shown');
  if (!app.isPackaged || fs.existsSync(marker)) return;
  const reason = lib.blockedReason({ hasXattr: (p) => spawnSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', p], { stdio: 'ignore' }).status === 0 });
  const tip = lib.quarantineTip(reason);
  if (!tip) return;
  slog(`unsigned tip: ${reason}`);
  fs.writeFileSync(marker, `${reason}\n`);
  await dialog.showMessageBox(mainWindow, { type: 'info', title: tip.title, message: tip.message, detail: tip.detail, buttons: ['OK'] });
}

// ---------------------------------------------------------------- backend lifecycle (local mode only)

let stableApp = null;
function ensureStableApp() {
  if (!APPIMAGE) return Promise.resolve(true);
  stableApp ??= lib
    .stageAppImage({ resourcesPath: process.resourcesPath, dataDir: inst.dataDir, appImage: APPIMAGE, log: slog })
    .then((r) => {
      paths = { ...paths, appRoot: r.appRoot, node: r.node || paths.node };
      slog(`appimage: ${APPIMAGE} → app ${r.appRoot}${r.staged ? ' (copied now)' : ''}`);
      return true;
    })
    .catch((e) => {
      stableApp = null;
      slog(`appimage: copying the app failed: ${e?.stack || e}`);
      lastFailure = { reason: 'start-failed', code: -1, out: `Kriya One could not copy its app to ${inst.dataDir}: ${e?.message || e}` };
      return false;
    });
  return stableApp;
}

// NAT-HANG1: on Windows a script that "exited 0" without its "ran" line never ran: kill the frozen server, run it again.
async function run(action, opts) {
  const r = await runOnce(action, opts);
  if (!lib.scriptDidNotRun({ code: r.code, out: r.out, file: r.file })) return r;
  slog(`run ${action}: kriya-native.ps1 exited ${r.code} without running (no "ran" line)`);
  if (action === 'stop' || action === 'restart') slog(`run ${action}: killed the frozen server itself: ${lib.killFrozenServer({ port: ports.port }).join(', ') || 'none on the port'}`);
  return runOnce(action === 'restart' ? 'start' : action, opts);
}

function runOnce(action, { timeoutMs = 120_000 } = {}) {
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
  const cwd = stableDir();
  slog(`run ${action}: ${file} ${args.join(' ')} (cwd ${cwd})`);
  return new Promise((resolve) => {
    let out = '';
    let child;
    const done = (r) => {
      clearTimeout(timer);
      slog(`run ${action}: ${r.code === null ? `no exit after ${Math.round(timeoutMs / 1000)} s` : `exit ${r.code}`}`);
      resolve({ ...r, file });
    };
    try {
      // detached (not on Windows: NAT-HANG1) + windowsHide: the backend outlives this window, no console flashes.
      child = spawn(file, args, { cwd, env: { ...process.env, ...extraEnv }, ...lib.backendSpawnOptions(action), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      slog(`run ${action}: spawn failed: ${e}`);
      resolve({ code: -1, out: String(e) });
      return;
    }
    const timer = setTimeout(() => done({ code: null, out }), timeoutMs);
    const take = (d) => {
      out += d;
      slog(`[${action}] ${String(d)}`);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => done({ code: -1, out: out + String(e) }));
    child.on('exit', (code) => done({ code, out }));
    child.unref();
  });
}

/** run() with its live state ({ running, code, out }) for waitForBackend. */
function runTracked(action, opts) {
  const state = { running: true, code: undefined, out: '' };
  const promise = run(action, opts).then((r) => Object.assign(state, { running: false, code: r.code, out: r.out }));
  return { state, promise };
}

function refreshPorts(out = '') {
  const picked = lib.parseRunningUrl(out);
  ports = picked ? { ...ports, port: picked.port, canvasPort: picked.port + 100, base: picked.base } : lib.resolveEndpoint(process.env, lib.readEnvFile(inst.envFile));
  if (activeMode === 'local') activeTarget = { ...ports, mode: 'local' };
}

/**
 * NAT-UPG2: a backend answers, but is it this app's? After an upgrade done while the old backend ran (the app replaced,
 * Cmd+Q, open), launchd kept the old one running from the deleted bundle. Compare its /healthz identity and its
 * process with the app this shell starts, and restart it the normal way (macOS: the launcher → plist sync →
 * kickstart -k; Linux: kriya-native.sh restart → the systemd unit; Windows: kriya-native.ps1 restart), after any turn
 * in progress. Once per shell: a backend this shell (re)started is never checked into a loop.
 */
let upgradeChecked = false;
async function checkRunningBackend(seq) {
  if (upgradeChecked) return true;
  upgradeChecked = true;
  const own = lib.appIdentity(paths.appRoot);
  const health = await lib.fetchHealth(ports.base);
  if (!own || !health) return true;
  const pid = lib.backendPid({ instDir: inst.instDir, port: ports.port });
  const proc = lib.inspectBackendProcess({ pid, appRoot: paths.appRoot });
  slog(`backend: version ${health.version || '?'} build ${health.build || '(none)'}${health.appStale ? ' (its app folder was replaced)' : ''}${pid ? ` pid ${pid}` : ''}${proc?.stale ? ` (${proc.reason})` : ''}; this app: version ${own.version || '?'} build ${own.build || '(none)'}`);
  if (seq !== bootSeq || activeMode !== 'local') return false;
  const res = await lib.upgradeBackend({
    base: ports.base,
    own,
    health,
    proc,
    runRestart: () => runTracked('restart', { timeoutMs: 10 * 60_000 }),
    signs: () => lib.backendSigns(inst.instDir),
    onStatus: (text, detail) => setSplash(text, detail),
    log: slog,
    shouldStop: () => seq !== bootSeq || activeMode !== 'local',
  });
  if (res.ok) return true;
  if (res.reason !== 'stopped') slog(`update restart failed: ${res.reason}${res.code !== undefined ? ` (restart command code ${res.code})` : ''}`);
  lastFailure = res;
  return false;
}

/**
 * /healthz answers? Else start Kriya (an in-flight start by the logon task / the installer gets a few seconds first)
 * and wait for it as long as it shows signs of life (NAT-WIN2: no fixed 30 s timeout; a slow PC shows progress).
 */
async function ensureBackend(seq, { action = 'start' } = {}) {
  if (!(await ensureStableApp())) return false;
  if (action === 'start' && (await lib.healthy(ports.base))) return checkRunningBackend(seq);
  if (action === 'start' && (await lib.waitHealthy(ports.base, { timeoutMs: lib.START_LIMITS.graceMs }))) return checkRunningBackend(seq);
  // F11 (specs/electronLifecycle.qnt RemoteNeverStartsLocal): the user may have picked Remote during the wait.
  if (seq !== bootSeq || activeMode !== 'local') return false;
  if (!paths.appRoot) {
    slog('no Kriya app found next to the shell: nothing to start');
    lastFailure = { reason: 'start-failed', code: -1, out: 'The Kriya app was not found next to Kriya One. Reinstall Kriya One.' };
    return false;
  }
  setSplash('Starting Kriya…');
  const started = runTracked(action, { timeoutMs: 10 * 60_000 });
  started.promise.then((s) => refreshPorts(s.out));
  if (action === 'restart') await started.promise; // the old server answers until its stop is done
  const res = await lib.waitForBackend({
    base: ports.base,
    startState: () => started.state,
    signs: () => lib.backendSigns(inst.instDir),
    healthyImpl: () => lib.healthy(ports.base), // ports may move once the start says where it runs
    shouldStop: () => seq !== bootSeq || activeMode !== 'local',
    onProgress: (ms, info) => {
      const p = lib.startProgress(ms, info);
      setSplash(p.status, p.detail);
    },
    log: slog,
  });
  if (res.ok) return true;
  // NAT-VOX1: Kriya runs but does not answer (oldwindows: reopening the app did nothing; only Restart server helped):
  // restart it the way Restart server does, once, instead of waiting on it.
  if (res.reason === 'unresponsive' && action === 'start' && seq === bootSeq && activeMode === 'local') {
    slog('backend: running but not answering /healthz: restarting it (kriya-native restart)');
    setSplash('Kriya is not answering. Restarting it…');
    return ensureBackend(seq, { action: 'restart' });
  }
  if (res.reason !== 'stopped') slog(`start failed: ${res.reason}${res.code !== undefined ? ` (start command code ${res.code})` : ''}`);
  lastFailure = res;
  return false;
}

// NAT-VOX1: while the app shows its local backend, a backend that stops answering (its process alive) is restarted
// by the shell itself, never left as a page that cannot reach it.
let watchTimer = null;
const watch = lib.backendWatch({
  check: () => lib.answering(ports.base),
  signs: () => lib.backendSigns(inst.instDir),
  restart: async () => {
    if (activeMode !== 'local' || busy) return;
    await restartBackend({ why: 'Kriya stopped answering. Restarting it…' });
  },
  onGiveUp: () => setSplash('Kriya is still not answering after a restart.', `Logs: ${logsDir}`),
  log: slog,
});
function startWatch() {
  watch.seen();
  if (watchTimer) return;
  watchTimer = setInterval(() => {
    if (activeMode !== 'local' || busy) return watch.seen();
    void watch.tick();
  }, lib.WATCH_LIMITS.intervalMs);
  watchTimer.unref?.();
}
function stopWatch() {
  if (watchTimer) clearInterval(watchTimer);
  watchTimer = null;
}

function setSplash(text, detail = '') {
  if (!mainWindow || !mainWindow.webContents.getURL().startsWith('file:')) return;
  mainWindow.webContents.executeJavaScript(`window.setStatus && window.setStatus(${JSON.stringify(String(text))}, ${JSON.stringify(String(detail))})`).catch(() => {});
}

async function openModePicker({ switching = false } = {}) {
  bootSeq++;
  coach.close();
  companion?.off();
  universe?.off();
  stopWatch();
  activeMode = 'picker';
  activeTarget = { mode: 'picker' };
  activeServer = null;
  updateTrayMenu();
  if (switching) showMain();
  await mainWindow?.loadFile(WELCOME_FILE, switching ? { query: { switch: '1' } } : undefined).catch(() => {});
}

async function bootLocal() {
  const seq = ++bootSeq;
  activeMode = 'local';
  activeServer = null;
  refreshPorts();
  activeTarget = { ...ports, mode: 'local' };
  updateTrayMenu();
  slog(`boot local: ${ports.base}`);
  const old = lib.oldInstance(lib.readEnvFile(inst.envFile), inst);
  if (old) {
    slog(`boot local: ${inst.envFile} is Kriya One 0.4's (port ${old.port}): not started`);
    showMain();
    const { response } = await dialog.showMessageBox(mainWindow, { type: 'warning', title: TITLE, message: old.message, detail: old.detail, buttons: ['Switch server / mode…', 'Quit'], defaultId: 1, cancelId: 1 });
    return response === 0 ? openModePicker({ switching: true }) : quitCompletely({ stopBackend: false, confirm: false });
  }
  await mainWindow?.loadFile(SPLASH_FILE, { query: { status: 'Starting Kriya…' } }).catch(() => {});
  for (;;) {
    if (seq !== bootSeq) return;
    if (await ensureBackend(seq)) {
      if (seq !== bootSeq) return;
      await mainWindow?.loadURL(ports.base).catch(() => {});
      startWatch();
      if (APPIMAGE) {
        const keep = [lib.stageOf(paths.appRoot), lib.stageOf(lib.readEnvFile(inst.envFile).KRIYA_APP_ROOT || '')];
        for (const p of lib.pruneAppImageStages({ dataDir: inst.dataDir, keep })) slog(`appimage: removed the old copy ${p}`);
      }
      return;
    }
    if (seq !== bootSeq) return;
    setSplash('Kriya did not start.');
    const detail = lib.startFailureDetail(lastFailure, { base: ports.base, logsDir });
    slog(`dialog: Kriya did not start\n${detail}`);
    showMain();
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: TITLE,
      message: 'Kriya did not start',
      detail,
      buttons: ['Try again', 'Open logs folder', 'Switch server / mode…', 'Quit'],
      defaultId: 0,
      cancelId: 3,
    });
    if (response === 1) {
      fs.mkdirSync(logsDir, { recursive: true });
      shell.openPath(logsDir);
    }
    if (response === 2) return openModePicker({ switching: true });
    if (response === 3) return quitCompletely({ stopBackend: false, confirm: false });
    lastFailure = null;
    slog('try again');
    setSplash('Starting Kriya…');
  }
}

async function bootRemote(server) {
  const target = lib.remoteTarget(server?.url);
  if (!target) return openModePicker({ switching: true });
  coach.close();
  companion?.off();
  universe?.off();
  const seq = ++bootSeq;
  stopWatch();
  activeMode = 'remote';
  activeTarget = target;
  activeServer = { ...server, url: target.origin };
  updateTrayMenu();
  await mainWindow?.loadFile(SPLASH_FILE, { query: { status: `Connecting to ${activeServer.name}…` } }).catch(() => {});
  for (;;) {
    if (seq !== bootSeq) return;
    const probe = await lib.testServer(target.origin);
    if (seq !== bootSeq) return;
    if (probe.ok) {
      try {
        await mainWindow?.loadURL(target.base);
        return;
      } catch (err) {
        if (seq !== bootSeq) return;
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: 'error',
          title: TITLE,
          message: `Could not open ${activeServer.name}`,
          detail: `${target.origin} could not be loaded: ${err?.message || 'connection interrupted'}.`,
          buttons: ['Try again', 'Switch server / mode…', 'Quit'],
          defaultId: 0,
          cancelId: 2,
        });
        if (response === 1) return openModePicker({ switching: true });
        if (response === 2) return quitCompletely({ stopBackend: false, confirm: false });
        continue;
      }
    }
    setSplash(`Could not reach ${activeServer.name}.`);
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: TITLE,
      message: `Could not reach ${activeServer.name}`,
      detail: probe.error,
      buttons: ['Try again', 'Switch server / mode…', 'Quit'],
      defaultId: 0,
      cancelId: 2,
    });
    if (response === 1) return openModePicker({ switching: true });
    if (response === 2) return quitCompletely({ stopBackend: false, confirm: false });
    setSplash(`Connecting to ${activeServer.name}…`);
  }
}

async function boot() {
  const decision = lib.resolveStartupMode({ env: process.env, inst, shellConfig: lib.readShellConfig(inst.shellConfigFile) });
  shellConfig = decision.config || { mode: null, servers: [] };
  if (decision.action === 'local') return bootLocal();
  if (decision.action === 'remote' && decision.server) return bootRemote(decision.server);
  return openModePicker({ switching: false });
}

async function restartBackend({ why = '' } = {}) {
  if (activeMode !== 'local') return { ok: false, error: 'not in local mode' };
  if (busy) return { ok: false, busy: true };
  busy = true;
  try {
    showMain();
    universe?.rest(); // Kriya's page opens it again
    await mainWindow?.loadFile(SPLASH_FILE, { query: { status: why || 'Restarting Kriya…' } });
    const seq = bootSeq;
    const ok = await ensureBackend(seq, { action: 'restart' });
    if (ok) await mainWindow?.loadURL(ports.base).catch(() => {});
    else setSplash('Kriya did not come back. Try “Restart Kriya” again from the tray.');
    return { ok };
  } finally {
    busy = false;
    watch.seen();
  }
}

async function quitCompletely({ stopBackend = true, confirm = true } = {}) {
  universe?.ending(); // its question alone must not bring the window back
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
  saveState();
  if (stopBackend) tray?.setToolTip(`${TITLE}: stopping…`);
  if (stopBackend && paths.appRoot) await run('stop', { timeoutMs: 20_000 });
  app.exit(0);
}

function quitForActiveMode() {
  return quitCompletely(lib.quitPlan(activeMode));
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

function updateTrayMenu() {
  if (!tray) return;
  tray.setToolTip(activeMode === 'remote' && activeServer?.name ? `${TITLE} — ${activeServer.name}` : TITLE);
  tray.setContextMenu(
    Menu.buildFromTemplate(
      lib.buildTrayTemplate({
        mode: activeMode,
        serverName: activeServer?.name || '',
        companion: !!companion?.on,
        universe: universe?.item ?? '',
        handlers: {
          open: () => showMain(),
          coach: () => coach.open(activeTarget),
          companion: () => companion?.open(),
          universe: () => universe?.swap(),
          settings: () => showMain(SETTINGS),
          restart: () => restartBackend(),
          switchMode: () => openModePicker({ switching: true }),
          quitLocal: () => quitCompletely(lib.quitPlan('local')),
          quitRemote: () => quitCompletely(lib.quitPlan('remote')),
        },
      }),
    ),
  );
}

function createTray() {
  if (process.env.KRIYA_DESKTOP_NO_TRAY === '1') return; // desktops without a tray (and headless smoke tests)
  try {
    tray = new Tray(trayIcon());
  } catch {
    lib.osSpy('createTray', { ok: false });
    return; // no tray on this desktop (some Linux sessions): the window still works, and quits normally
  }
  lib.osSpy('createTray', { ok: true, platform: process.platform });
  updateTrayMenu();
  if (process.platform !== 'darwin') tray.on('click', () => showMain());
}

/** What every Kriya window has (the main one, the Meeting Coach's): the icon, the theme's background, the hardened page. */
function windowOptions() {
  return {
    icon: path.join(ICONS, process.platform === 'win32' ? 'kriya.ico' : 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#08090c' : '#f6f8fc',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(SHELL_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  };
}

const workAreas = () => screen.getAllDisplays().map((x) => x.workArea);

function createWindow() {
  const saved = lib.loadWindowState(stateFile);
  const visible = saved.x === undefined || lib.reachable(saved, workAreas());
  const dark = nativeTheme.shouldUseDarkColors;
  mainWindow = new BrowserWindow({
    ...windowOptions(),
    title: TITLE,
    width: saved.width,
    height: saved.height,
    ...(visible && saved.x !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: 480,
    minHeight: 360,
    // NAT-WIN2: shown at once (its splash says Kriya is starting), never only once a slow first paint is done.
    // NAT-UPG3: except a relaunch after an update of a shell that was in the tray only: it stays there.
    show: !(lib.startHidden() && tray),
    backgroundColor: dark ? '#08090c' : '#f6f8fc',
  });
  if (saved.maximized) mainWindow.maximize();
  mainWindow.on('page-title-updated', (ev) => ev.preventDefault()); // the window is always "Kriya One"

  // Close = hide to the menu bar / tray in active local/remote modes; quit cleanly if still on initial setup picker.
  mainWindow.on('close', (ev) => {
    saveState();
    if (!isQuitting && tray && activeMode !== 'picker') {
      ev.preventDefault();
      universe ? universe.leaveScreen('hide') : mainWindow?.hide();
    }
  });
  let t;
  const later = () => (clearTimeout(t), (t = setTimeout(saveState, 500)));
  mainWindow.on('resize', later);
  mainWindow.on('move', later);
  mainWindow.on('restore', () => companion?.mainShown()); // from the taskbar or the Dock
  universe?.attach(mainWindow);
}

function saveState() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
  const was = universe?.classicLook; // full screen or the OS view: Classic's own place and size stay as they were
  lib.saveWindowState(stateFile, was ? { ...was.bounds, maximized: was.maximized } : { ...mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() });
}

function openExternal(url) {
  if (!lib.isSafeExternal(url)) return;
  lib.osSpy('openExternal', { via: 'shell.openExternal', url: lib.osSpyRedact(url) }); // QA only (NAT-QA2), no-op unless KRIYA_QA_OS_SPY
  shell.openExternal(url).catch(() => {});
}

/** Every web page (the window, a popup, a canvas frame): links stay in Kriya or go to the default browser; nothing else. */
app.on('web-contents-created', (_ev, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    const kind = lib.classifyUrl(url, activeTarget);
    if (kind === 'app') {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: path.join(ICONS, 'icon.png') } };
    }
    if (kind === 'external') openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (ev, url) => {
    const kind = lib.classifyUrl(url, activeTarget);
    if (kind === 'app') return;
    ev.preventDefault();
    if (kind === 'external') openExternal(url); // OAuth sign-in uses the person's own, signed-in browser
  });
  contents.on('will-attach-webview', (ev) => ev.preventDefault());
});

function guardPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb, details) => cb(lib.permissionAllowed(permission, details?.requestingUrl || wc?.getURL(), activeTarget)));
  ses.setPermissionCheckHandler((wc, permission, origin) => lib.permissionAllowed(permission, origin || wc?.getURL() || '', activeTarget));
  // NAT-MEETPACK1: "Mic + call sound" in the Meeting Coach's window only (the computer's sound as loopback audio).
  ses.setDisplayMediaRequestHandler?.(displayMediaHandler({ desktopCapturer, isCoach: (frame) => !!coach.window && frame?.top === coach.window.webContents.mainFrame && lib.isKriyaOrigin(frame?.url || '', activeTarget), display: () => coach.window && screen.getDisplayMatching(coach.window.getBounds()).id, log: slog }));
}

// ---------------------------------------------------------------- IPC (strictly scoped by active origin / welcome.html)

function fromLocalPanel(ev) {
  const url = ev.senderFrame?.url || '';
  return ev.senderFrame === ev.sender.mainFrame && lib.isLocalKriyaOrigin(url, activeTarget);
}

function fromActivePanel(ev) {
  const url = ev.senderFrame?.url || '';
  return ev.senderFrame === ev.sender.mainFrame && lib.isKriyaOrigin(url, activeTarget);
}

function fromWelcome(ev) {
  const url = ev.senderFrame?.url || '';
  return ev.senderFrame === ev.sender.mainFrame && lib.isWelcomeUrl(url, WELCOME_FILE);
}

ipcMain.on('kriya:preload-info', (ev) => {
  if (fromWelcome(ev)) return (ev.returnValue = { role: 'welcome', serverName: '' });
  if (fromLocalPanel(ev)) return (ev.returnValue = { role: 'local', serverName: '' });
  if (activeMode === 'remote' && fromActivePanel(ev)) return (ev.returnValue = { role: 'remote', serverName: activeServer?.name || '' });
  ev.returnValue = { role: 'none', serverName: '' };
});

ipcMain.handle('kriya:pick-folder', async (ev) => {
  if (!fromLocalPanel(ev)) return { ok: false, error: 'not allowed' };
  if (lib.osSpyDry()) {
    // QA only (NAT-QA2): KRIYA_QA_OS_SPY + KRIYA_QA_OS_SPY_DRY=1 return a fixed QA folder instead of a modal dialog
    const qa = path.join(app.getPath('temp'), 'kriya-qa-picked-folder');
    fs.mkdirSync(qa, { recursive: true });
    lib.osSpy('pickFolder', { via: 'dialog.showOpenDialog', dry: true, path: qa });
    return { ok: true, path: qa };
  }
  lib.osSpy('pickFolder', { via: 'dialog.showOpenDialog' });
  const owner = BrowserWindow.fromWebContents(ev.sender) || mainWindow;
  const r = await dialog.showOpenDialog(owner, { properties: ['openDirectory', 'createDirectory'], title: 'Choose a folder to share with Kriya' });
  return r.canceled || !r.filePaths[0] ? { ok: true, cancelled: true } : { ok: true, path: r.filePaths[0] };
});
ipcMain.handle('kriya:open-external', (ev, url) => {
  if ((!fromActivePanel(ev) && !fromWelcome(ev)) || !lib.isSafeExternal(url)) return { ok: false };
  openExternal(url);
  return { ok: true };
});
ipcMain.handle('kriya:quit', (ev) => (fromActivePanel(ev) ? quitForActiveMode().then(() => ({ ok: true })) : { ok: false }));
ipcMain.handle('kriya:restart-backend', (ev) => (fromLocalPanel(ev) ? restartBackend() : { ok: false }));
ipcMain.handle('kriya:update-status', (ev) => (fromLocalPanel(ev) ? updateStatus() : { state: 'unsupported' }));
ipcMain.handle('kriya:update-check', async (ev) => (fromLocalPanel(ev) ? (await checkUpdates('Check for updates'), updateStatus()) : { state: 'unsupported' }));
ipcMain.handle('kriya:update-install', (ev) => (fromLocalPanel(ev) ? installUpdate() : { ok: false }));
ipcMain.handle('kriya:open-coach', (ev) => (fromActivePanel(ev) ? { ok: !!coach.open(activeTarget) } : { ok: false }));
ipcMain.handle('kriya:coach-on-top', (ev, on) => ({ ok: fromActivePanel(ev) && coach.onTop(ev.sender, on === true) }));
ipcMain.handle('kriya:coach-hide', (ev, on) => (fromActivePanel(ev) ? coach.hide(ev.sender, on) : { ok: false }));
ipcMain.handle('kriya:coach-orientation', (ev, o) => ({ ok: fromActivePanel(ev) && coach.orient(ev.sender, o) }));
ipcMain.handle('kriya:switch-mode', (ev) => (fromActivePanel(ev) ? openModePicker({ switching: true }).then(() => ({ ok: true })) : { ok: false }));

ipcMain.handle('kriya:get-shell-config', (ev) => {
  if (!fromWelcome(ev)) return { ok: false };
  const saved = lib.readShellConfig(inst.shellConfigFile) || shellConfig || { mode: null, servers: [] };
  return { ok: true, config: saved, hasLocalInstall: fs.existsSync(inst.envFile) };
});
ipcMain.handle('kriya:test-server', (ev, url) => (fromWelcome(ev) ? lib.testServer(url) : { ok: false, error: 'not allowed' }));
ipcMain.handle('kriya:pick-mode-local', async (ev) => {
  if (!fromWelcome(ev)) return { ok: false, error: 'not allowed' };
  const prev = lib.readShellConfig(inst.shellConfigFile) || shellConfig;
  shellConfig = lib.saveShellConfig(inst.shellConfigFile, { ...prev, mode: 'local' });
  bootLocal();
  return { ok: true };
});
ipcMain.handle('kriya:connect-remote', async (ev, payload) => {
  if (!fromWelcome(ev)) return { ok: false, error: 'not allowed' };
  const prev = lib.readShellConfig(inst.shellConfigFile) || shellConfig;
  const res = lib.upsertServer(prev, { id: payload?.id, name: payload?.name, url: payload?.url });
  if (!res.ok) return res;
  shellConfig = lib.saveShellConfig(inst.shellConfigFile, res.config);
  bootRemote(res.server);
  return { ok: true, server: res.server };
});
ipcMain.handle('kriya:remove-server', (ev, id) => {
  if (!fromWelcome(ev)) return { ok: false };
  const prev = lib.readShellConfig(inst.shellConfigFile) || shellConfig;
  shellConfig = lib.saveShellConfig(inst.shellConfigFile, lib.removeServer(prev, String(id || '')));
  return { ok: true, config: shellConfig };
});

// ---------------------------------------------------------------- start

app.on('before-quit', () => {
  saveState();
  isQuitting = true; // Cmd+Q / app menu Quit closes the window for real
});
app.on('window-all-closed', () => {
  if (!tray || isQuitting || activeMode === 'picker') app.quit();
});

app.whenReady().then(() => {
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(path.join(ICONS, 'icon.png'));
  guardPermissions();
  if (APPIMAGE) {
    // NAT-LNX2: the app menu entry + icon for this AppImage (the .deb ships its own).
    try {
      slog(`appimage: menu entry ${lib.integrateAppImage({ appImage: APPIMAGE, iconSrc: path.join(ICONS, 'icon.png'), version: app.getVersion() })}`);
    } catch (e) {
      slog(`appimage: menu entry failed: ${e}`);
    }
  }
  companion = installCompanion(
    { BrowserWindow, globalShortcut, ipcMain, powerMonitor, screen, shell },
    { file: path.join(inst.instDir, 'companion-window.json'), windowOptions, title: TITLE, main: () => mainWindow, showMain: () => showMain(), coachWindow: () => coach.window, target: () => activeTarget, allowed: fromActivePanel, ozone: app.commandLine.getSwitchValue('ozone-platform'), quitting: () => isQuitting, menuChanged: updateTrayMenu, save: lib.saveWindowState, log: slog, onOpen: (open) => universe?.lend(open), stepAside: () => universe?.leaveScreen('minimize'), alsoHold: (who, on) => universe?.hold(who, on) },
  );
  universe = installUniverse(
    { WebContentsView, globalShortcut, ipcMain, powerMonitor, shell },
    { windowOptions, main: () => mainWindow, showMain: () => showMain(), closeCompanion: () => companion?.mainShown(), workArea: (b) => (lib.reachable(b, workAreas()) ? null : screen.getDisplayMatching(b).workArea), others: () => BrowserWindow.getAllWindows().some((w) => w !== mainWindow && w.isVisible()), target: () => activeTarget, allowed: fromActivePanel, menuChanged: updateTrayMenu, log: slog },
  );
  installShortcut({ app, dialog, ipcMain, nativeImage }, { target: () => activeTarget, allowed: fromActivePanel, owner: (ev) => BrowserWindow.fromWebContents(ev.sender) || mainWindow, log: slog, run: runQuiet }); // SHORTCUT1
  installAppsMac({ ipcMain }, { target: () => activeTarget, allowed: fromActivePanel, log: slog }); // REMOTENATIVE1
  installAppsSetup({ app, dialog, ipcMain }, { target: () => activeTarget, server: () => activeServer?.name || '', appRoot: () => paths.appRoot, allowed: fromActivePanel, owner: (ev) => BrowserWindow.fromWebContents(ev.sender) || mainWindow, log: slog }); // REMOTENATIVE1, the one button
  createTray();
  createWindow();
  boot();
  // NAT-UPG3: a light look at the install (a stat and two small files) every minute and when the window gets focus.
  setInterval(() => checkReplaced('timer'), lib.REPLACE_LIMITS.checkMs);
  app.on('browser-window-focus', () => checkReplaced('focus', { show: true }));
  // NAT-UPG3: the release channel at start and once a day; what happened to the last update.
  setTimeout(() => checkUpdates('start'), upd.FIRST_CHECK_MS);
  setInterval(() => checkUpdates('daily'), upd.CHECK_EVERY_MS);
  // NAT-INST1: once, the way past the OS warning, when this copy still looks blocked or quarantined.
  tellRolledBack().then(tellUnsigned).catch((e) => slog(`first-launch notes: ${e}`));
  // NAT-DICTATE1: dictation in any app (Settings → Voice → Dictation; off by default): desktop/dictation.mjs.
  const pillUrl = () => (activeTarget.mode === 'picker' || !activeTarget.base ? '' : new URL('/ui/dictatepill.html', activeTarget.base).href);
  installDictation({ app, BrowserWindow, globalShortcut, clipboard, ipcMain, screen, shell, systemPreferences, Notification }, { file: path.join(inst.instDir, 'dictation.json'), preload: path.join(SHELL_DIR, 'preload.cjs'), log: slog, run: runQuiet, has: hasCommand, pillUrl, allowed: fromActivePanel, onListening: (on) => (void companion?.hold('dictation', on), void universe?.hold('dictation', on)) });
});

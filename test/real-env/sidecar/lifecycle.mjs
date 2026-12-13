// Kriya One Lab control sidecar · install, launch, quit and upgrade the Lab app the way a person does, per OS:
//   macOS    the .app (folder, .app.tar.gz or .dmg) → /Applications/Kriya One Lab.app (REAL_ENV_APPS_DIR to move it),
//            replace = the old bundle to the Trash, then ditto; xattr -dr quarantine; codesign --force --deep --sign -
//            (an artefact built on Linux: its fuses changed Electron Framework); open -a; quit = AppleScript quit.
//   Windows  KriyaOneLab-Setup-*.exe /VERYSILENT → %LOCALAPPDATA%\Programs\Kriya One Lab; shell\KriyaOneLab.exe.
//   Linux    the Linux Lab folder (test/real-env/lib/build-linux.mjs: Electron + resources/app + resources/kriya) →
//            ~/KriyaLab/apps/Kriya One Lab; replace = the old folder deleted while it runs; launch = the real Electron
//            shell, headless (--ozone-platform=headless; --no-sandbox: chrome-sandbox can't be setuid without root),
//            which starts the backend through kriya-native.sh → systemd --user unit kriya-one-lab.service.
// Every path written or deleted is checked by assertLabPath: never a person's Kriya One.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertLabPath, cleanEnv, labPaths } from './paths.mjs';

const run = (file, args, opts = {}) => spawnSync(file, args, { encoding: 'utf8', timeout: 600_000, maxBuffer: 64 * 1024 * 1024, ...opts });
const must = (r, what) => {
  if (r.status !== 0) throw new Error(`${what} failed (${r.status}): ${`${r.stderr || ''}${r.stdout || ''}`.trim().slice(-600)}`);
  return r;
};

export const LAB_NAME = 'Kriya One Lab';

/** Where the installed Lab app lives on this OS, and its userData (Electron: app.setName('Kriya One Lab')). */
export function installTarget(env = process.env) {
  const lp = labPaths(env);
  const home = env.USERPROFILE || env.HOME || os.homedir();
  if (process.platform === 'darwin') {
    const dir = env.REAL_ENV_APPS_DIR || '/Applications';
    return { app: path.join(dir, `${LAB_NAME}.app`), appRoot: path.join(dir, `${LAB_NAME}.app`, 'Contents', 'Resources', 'kriya'), userData: path.join(home, 'Library', 'Application Support', LAB_NAME) };
  }
  if (process.platform === 'win32') {
    const app = path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', LAB_NAME);
    return { app, appRoot: path.join(app, 'app'), exe: path.join(app, 'shell', 'KriyaOneLab.exe'), userData: path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), LAB_NAME) };
  }
  const app = path.join(lp.appsDir, LAB_NAME);
  return { app, appRoot: path.join(app, 'resources', 'kriya'), exe: path.join(app, 'kriya-one-lab'), userData: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), LAB_NAME) };
}

const fenced = (p) => {
  const t = installTarget();
  return assertLabPath(p, [labPaths().dataDir, t.app, t.userData, path.join(os.homedir(), '.Trash')]);
};

/** { version, build } of an artefact (folder, .tar.gz, .exe with its receipt). */
export function artifactInfo(artifact) {
  const st = fs.statSync(artifact);
  const pick = (dir) => {
    for (const rel of ['Contents/Resources/kriya', 'resources/kriya', 'app', '.']) {
      const f = path.join(dir, rel, 'BUILD_ID');
      if (fs.existsSync(f)) return { version: fs.readFileSync(path.join(dir, rel, 'VERSION'), 'utf8').trim(), build: fs.readFileSync(f, 'utf8').trim() };
    }
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && /\.app$|^Kriya One/.test(e.name)) return pick(path.join(dir, e.name));
    return null;
  };
  if (st.isDirectory()) return pick(artifact);
  if (/\.(tar\.gz|tgz)$/.test(artifact)) {
    const list = must(run('tar', ['-tzf', artifact]), 'tar -t').stdout.split('\n');
    const b = list.find((l) => /(^|\/)(Contents\/Resources\/kriya|resources\/kriya)\/BUILD_ID$/.test(l));
    if (!b) return null;
    const build = must(run('tar', ['-xzOf', artifact, b]), 'tar -xO').stdout.trim();
    return { version: build.split('+')[0], build };
  }
  if (/\.exe$/i.test(artifact)) {
    const m = path.basename(artifact).match(/Setup-(\d+\.\d+\.\d+[^-]*)-/);
    return { version: m?.[1] ?? null, build: null };
  }
  return null;
}

/** Unpacks a .tar.gz / .dmg next to the Lab and returns the app folder inside. */
function unpackToDir(artifact) {
  if (fs.statSync(artifact).isDirectory()) return { dir: artifact, done: () => {} };
  const tmp = fenced(fs.mkdtempSync(path.join(labPaths().dataDir, '.unpack-')));
  const done = () => fs.rmSync(tmp, { recursive: true, force: true });
  if (/\.(tar\.gz|tgz)$/.test(artifact)) {
    must(run('tar', ['-xzf', artifact, '-C', tmp]), 'tar -x');
  } else if (/\.dmg$/.test(artifact) && process.platform === 'darwin') {
    const mnt = path.join(tmp, 'mnt');
    fs.mkdirSync(mnt);
    must(run('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mnt, artifact]), 'hdiutil attach');
    const app = fs.readdirSync(mnt).find((n) => n.endsWith('.app'));
    const copy = path.join(tmp, app);
    must(run('ditto', [path.join(mnt, app), copy]), 'ditto');
    run('hdiutil', ['detach', mnt, '-force']);
    return { dir: copy, done };
  } else throw new Error(`can't unpack ${artifact} here`);
  const app = fs.readdirSync(tmp).find((n) => n.endsWith('.app') || n.startsWith('Kriya One'));
  return { dir: app ? path.join(tmp, app) : tmp, done };
}

/**
 * Installs `artifact` as the Lab app. overwrite: the person's way of upgrading (the old app goes while it may still
 * run). Returns { app, appRoot, replaced }.
 */
export function install({ artifact, overwrite = true } = {}) {
  const t = installTarget();
  if (!artifact || !fs.existsSync(artifact)) throw new Error(`no artefact at ${artifact}`);
  if (process.platform === 'win32') {
    must(run(artifact, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', `/DIR=${t.app}`]), 'setup.exe /VERYSILENT');
    return { app: t.app, appRoot: t.appRoot, replaced: overwrite };
  }
  const src = unpackToDir(artifact);
  try {
    const name = path.basename(src.dir);
    if (process.platform === 'darwin' && !/Lab\.app$/.test(name)) throw new Error(`${artifact} is not a ${LAB_NAME} build (${name})`);
    if (process.platform === 'linux' && !fs.existsSync(path.join(src.dir, 'resources', 'app', 'lab-flavor.json'))) throw new Error(`${artifact} is not a Linux ${LAB_NAME} folder (no resources/app/lab-flavor.json)`);
    let replaced = false;
    if (fs.existsSync(t.app)) {
      if (!overwrite) throw new Error(`${t.app} exists (overwrite: false)`);
      replaced = true;
      if (process.platform === 'darwin') {
        const trash = path.join(os.homedir(), '.Trash', `${LAB_NAME} ${Date.now()}.app`);
        fs.renameSync(fenced(t.app), trash); // Finder's "Replace": the old bundle moves to the Trash, then goes
        fs.rmSync(fenced(trash), { recursive: true, force: true });
      } else fs.rmSync(fenced(t.app), { recursive: true, force: true });
    }
    fs.mkdirSync(path.dirname(t.app), { recursive: true });
    if (process.platform === 'darwin') {
      must(run('ditto', [src.dir, fenced(t.app)]), 'ditto');
      run('xattr', ['-dr', 'com.apple.quarantine', t.app]);
      must(run('codesign', ['--force', '--deep', '--sign', '-', t.app]), 'codesign (ad hoc)');
    } else {
      must(run('cp', ['-a', src.dir, fenced(t.app)]), 'cp -a');
    }
    return { app: t.app, appRoot: t.appRoot, replaced };
  } finally {
    src.done();
  }
}

const electronPidFile = () => path.join(labPaths().controlDir, 'electron.pid');

/** Starts the Lab app (the Electron shell, which starts or restarts the backend itself). */
export function launch({ env = process.env } = {}) {
  const t = installTarget();
  const lp = labPaths();
  fs.mkdirSync(lp.controlDir, { recursive: true });
  const logFile = path.join(lp.controlDir, `electron-${Date.now()}.log`);
  if (process.platform === 'darwin') {
    must(run('open', ['-a', t.app]), 'open -a');
    return { app: t.app, how: 'open -a', userData: t.userData };
  }
  // Linux: --no-sandbox because chrome-sandbox can't be setuid root without sudo and Ubuntu's AppArmor blocks the
  // user-namespace sandbox for unconfined apps. The window needs a display: REAL_ENV_WAYLAND_DISPLAY (run.mjs starts a
  // headless GNOME Shell for it: gnome-shell --headless --wayland --virtual-monitor), else a desktop session's own
  // DISPLAY / WAYLAND_DISPLAY. Electron's GTK window code aborts on --ozone-platform=headless.
  const wl = env.REAL_ENV_WAYLAND_DISPLAY || '';
  const args = process.platform === 'linux' ? ['--no-sandbox', ...(wl || env.WAYLAND_DISPLAY ? ['--ozone-platform=wayland'] : env.DISPLAY ? [] : ['--ozone-platform=headless'])] : [];
  const out = fs.openSync(logFile, 'a');
  const extra = process.platform === 'linux' && wl ? { WAYLAND_DISPLAY: wl } : {};
  const child = spawn(t.exe, args, { cwd: os.homedir(), env: cleanEnv(env, extra), detached: true, stdio: ['ignore', out, out], windowsHide: false });
  child.unref();
  fs.writeFileSync(electronPidFile(), String(child.pid));
  return { app: t.app, how: `${path.basename(t.exe)} ${args.join(' ')}`.trim(), pid: child.pid, log: logFile, userData: t.userData };
}

/** Quits the Lab app's window process (Cmd+Q / tray Quit without "stop Kriya"); stopBackend also stops the backend. */
export function quit({ stopBackend = false, env = process.env } = {}) {
  const t = installTarget();
  const lp = labPaths();
  const res = { quit: false, stopped: false };
  if (process.platform === 'darwin') {
    res.quit = run('osascript', ['-e', 'tell application id "in.getkriya.one.lab" to quit']).status === 0;
  } else if (process.platform === 'win32') {
    res.quit = run('taskkill', ['/T', '/IM', 'KriyaOneLab.exe']).status === 0;
  } else {
    try {
      const pid = Number(fs.readFileSync(electronPidFile(), 'utf8'));
      process.kill(-pid, 'SIGTERM');
      res.quit = true;
    } catch {
      /* not running */
    }
  }
  if (stopBackend) res.stopped = stopBackendNow({ env });
  return res;
}

/** Stops the Lab's backend through its own manager (launchd job / systemd unit / Windows supervisor). */
export function stopBackendNow({ env = process.env } = {}) {
  const t = installTarget();
  const lp = labPaths();
  if (process.platform === 'darwin') return run('launchctl', ['bootout', `gui/${process.getuid()}/in.getkriya.one.lab`]).status === 0;
  if (process.platform === 'win32') {
    const ps1 = path.join(t.appRoot, 'deploy', 'one', 'kriya-native.ps1');
    return run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, 'stop', '-Name', 'lab', '-Data', lp.dataDir, '-AppRoot', t.appRoot]).status === 0;
  }
  const sh = path.join(lp.appRoot || t.appRoot, 'deploy', 'one', 'kriya-native.sh');
  return run('sh', [sh, 'stop', '--name', 'lab', '--data', lp.dataDir], { env: cleanEnv(env) }).status === 0;
}

/** Starts the Lab's backend the way the Lab shell does at launch (desktop/lib.mjs backendCommand 'start'). */
export function startBackendNow({ env = process.env } = {}) {
  const t = installTarget();
  const lp = labPaths();
  if (process.platform === 'darwin') return run('/bin/sh', [path.join(t.app, 'Contents', 'Resources', 'kriya-launcher')], { env: cleanEnv(env, { KRIYA_NO_OPEN: '1', KRIYA_ONE_NAME: 'lab', KRIYA_DIR: lp.dataDir }) }).status === 0;
  if (process.platform === 'win32') {
    const ps1 = path.join(t.appRoot, 'deploy', 'one', 'kriya-native.ps1');
    return run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, 'start', '-NoWait', '-Name', 'lab', '-Port', '8830', '-Data', lp.dataDir, '-AppRoot', t.appRoot]).status === 0;
  }
  const sh = path.join(t.appRoot, 'deploy', 'one', 'kriya-native.sh');
  return run('/bin/sh', [sh, 'start', '--name', 'lab', '--port', '8830', '--data', lp.dataDir, '--app-root', t.appRoot], { env: cleanEnv(env) }).status === 0;
}

/** The CDP endpoint of the running Lab window: <userData>/DevToolsActivePort (Chromium writes it for port 0). */
export function cdpEndpoint() {
  const t = installTarget();
  try {
    const [port, wsPath] = fs.readFileSync(path.join(t.userData, 'DevToolsActivePort'), 'utf8').split(/\r?\n/);
    return { port: Number(port), http: `http://127.0.0.1:${Number(port)}`, ws: `ws://127.0.0.1:${Number(port)}${wsPath}` };
  } catch {
    return null;
  }
}

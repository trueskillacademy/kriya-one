// NAT-SHELL1: the Kriya One desktop shell (desktop/: a thin Electron app) and how the macOS / Windows packagers carry
// it. Electron itself is not a dependency of this repo, so main.mjs is checked for syntax and its security settings,
// its logic is exercised through desktop/lib.mjs (no Electron import), the preload runs in a vm with a fake
// `electron`, and the macOS packager is run end to end against a fake Electron release served from file://.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = path.join(REPO, 'desktop');
const lib = await import(pathToFileURL(path.join(DESKTOP, 'lib.mjs')).href);
const read = (...p: string[]) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-electron-shell-'));
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const PORTS = { port: 8810, canvasPort: 8910, bind: '127.0.0.1', base: 'http://127.0.0.1:8810/' };

/** A minimal zip (stored, no compression) of { name: content } entries; names ending in / are folders. */
function storeZip(entries: Record<string, string | Buffer>, modes: Record<string, number> = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const nameBuf = Buffer.from(name);
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // made by Unix, so the external attributes carry the file mode
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    const mode = modes[name] ?? (name.endsWith('/') ? 0o40755 : 0o100644);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// ---------------------------------------------------------------- 1. desktop/ files: syntax and hardening

describe('NAT-SHELL1 desktop/ shell files', () => {
  test('main.mjs, lib.mjs and preload.cjs pass node --check; package.json points Electron at main.mjs', () => {
    for (const f of ['main.mjs', 'lib.mjs', 'preload.cjs']) {
      const r = spawnSync(process.execPath, ['--check', path.join(DESKTOP, f)], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${f}: ${r.stderr}`);
    }
    const pkg = JSON.parse(read('desktop', 'package.json'));
    assert.equal(pkg.main, 'main.mjs');
    assert.equal(pkg.productName, 'Kriya One');
    assert.equal(pkg.license, 'Apache-2.0');
    assert.ok(!pkg.dependencies && !pkg.devDependencies, 'the shell has no npm dependencies (zero build step)');
    const root = JSON.parse(read('package.json'));
    assert.ok(!JSON.stringify(root.dependencies).includes('electron'), 'Electron is never a runtime dependency of the Kriya server');
    for (const icon of ['icon.png', 'kriya.ico', 'tray.png', 'tray@2x.png', 'trayTemplate.png', 'trayTemplate@2x.png']) {
      const buf = fs.readFileSync(path.join(DESKTOP, 'icons', icon));
      assert.ok(buf.length > 100, `${icon} is a real image`);
    }
    const loc = ['main.mjs', 'lib.mjs', 'preload.cjs'].reduce((n, f) => n + read('desktop', f).split('\n').length, 0);
    assert.ok(loc < 600, `the shell stays thin (${loc} lines)`);
  });

  test('BrowserWindow is hardened: contextIsolation, no nodeIntegration, sandbox, webSecurity; no webviews', () => {
    const main = read('desktop', 'main.mjs');
    assert.match(main, /contextIsolation: true/);
    assert.match(main, /nodeIntegration: false/);
    assert.match(main, /sandbox: true/);
    assert.match(main, /webSecurity: true/);
    assert.ok(!/nodeIntegration: true|contextIsolation: false|sandbox: false|webSecurity: false|allowRunningInsecureContent/.test(main));
    assert.match(main, /will-attach-webview[^\n]*preventDefault/);
    assert.match(main, /preload: path\.join\(SHELL_DIR, 'preload\.cjs'\)/);
  });

  test('single-instance lock: a second launch focuses the existing window and exits (NAT-WIN1)', () => {
    const main = read('desktop', 'main.mjs');
    const lock = main.indexOf('app.requestSingleInstanceLock()');
    assert.ok(lock > 0 && lock < main.indexOf('new BrowserWindow('), 'the lock is taken before any window exists');
    assert.match(main, /if \(!app\.requestSingleInstanceLock\(\)\) \{\s*app\.quit\(\);\s*process\.exit\(0\);/);
    assert.match(main, /app\.on\('second-instance', \(\) => showMain\(\)\)/);
    assert.match(main, /app\.on\('activate', \(\) => showMain\(\)\)/);
    const show = main.slice(main.indexOf('function showMain'), main.indexOf('app.on(\'second-instance\''));
    assert.ok(show.includes('restore()') && show.includes('show()') && show.includes('focus()'));
  });

  test('tray menu, close-to-tray and full quit (NAT-TRAY1)', () => {
    const main = read('desktop', 'main.mjs');
    for (const label of ["'Open Kriya'", "'Settings'", "'Restart Kriya'", "type: 'separator'", "'Quit Kriya completely'"]) {
      assert.ok(main.includes(label), `tray menu has ${label}`);
    }
    const order = ["'Open Kriya'", "'Settings'", "'Restart Kriya'", "type: 'separator'", "'Quit Kriya completely'"].map((l) => main.indexOf(l));
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'tray menu order');
    assert.match(main, /showMain\('\/setup#settings'\)/);
    assert.match(main, /tray\.setToolTip\(TITLE\)/);
    assert.match(main, /setTemplateImage\(true\)/, 'macOS menu bar icon is a template image');
    // close hides (Kriya keeps running) unless quitting
    const close = main.slice(main.indexOf("mainWindow.on('close'"), main.indexOf("mainWindow.on('close'") + 300);
    assert.match(close, /if \(!isQuitting && tray\) \{\s*ev\.preventDefault\(\);\s*mainWindow\?\.hide\(\);/);
    // full quit: isQuitting, stop the backend, exit
    const quit = main.slice(main.indexOf('async function quitCompletely'), main.indexOf('// ----', main.indexOf('async function quitCompletely')));
    assert.ok(quit.indexOf('isQuitting = true') < quit.indexOf("run('stop'") && quit.indexOf("run('stop'") < quit.indexOf('app.exit(0)'));
    assert.match(quit, /showMessageBox/, 'asks before stopping Kriya');
    assert.match(main, /app\.on\('before-quit', \(\) => \{\s*saveState\(\);\s*isQuitting = true;/);
  });

  test('links: window.open and navigations leave the app only for http(s) in the default browser', () => {
    const main = read('desktop', 'main.mjs');
    assert.match(main, /app\.on\('web-contents-created'/, 'guards every webContents, popups included');
    assert.match(main, /setWindowOpenHandler\(/);
    assert.match(main, /contents\.on\('will-navigate'/);
    assert.match(main, /shell\.openExternal\(url\)/);
    assert.match(main, /if \(lib\.isSafeExternal\(url\)\) shell\.openExternal/, 'openExternal only after the protocol check');
    assert.match(main, /return \{ action: 'deny' \}/);
  });

  test('permissions and folder picker: loopback-only grants; pick-folder IPC from the panel frame only (NAT-SHARE1)', () => {
    const main = read('desktop', 'main.mjs');
    assert.match(main, /setPermissionRequestHandler\(/);
    assert.match(main, /setPermissionCheckHandler\(/);
    assert.match(main, /lib\.permissionAllowed\(/);
    const pick = main.slice(main.indexOf("ipcMain.handle('kriya:pick-folder'"), main.indexOf("ipcMain.handle('kriya:open-external'"));
    assert.match(pick, /if \(!fromPanel\(ev\)\)/);
    assert.match(pick, /properties: \['openDirectory', 'createDirectory'\]/);
    assert.match(pick, /title: 'Choose a folder to share with Kriya'/);
    assert.match(pick, /\{ ok: true, cancelled: true \}/);
    assert.match(pick, /\{ ok: true, path: r\.filePaths\[0\] \}/);
    for (const ch of ['kriya:open-external', 'kriya:quit', 'kriya:restart-backend']) assert.ok(main.includes(`ipcMain.handle('${ch}'`), ch);
    assert.match(main, /ev\.senderFrame === ev\.sender\.mainFrame && lib\.isKriyaOrigin\(url, ports\)/);
  });

  test('splash.html is self-contained, CSP-locked, light/dark aware, and has a status hook', () => {
    const html = read('desktop', 'splash.html');
    assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
    assert.match(html, /prefers-color-scheme: dark/);
    assert.match(html, /--ts-bg/);
    assert.match(html, /window\.setStatus = /);
    assert.ok(!/https?:\/\//.test(html.replace(/http-equiv/g, '')), 'no network fetches from the splash');
    const main = read('desktop', 'main.mjs');
    assert.match(main, /show: false/, 'window shows on ready-to-show: no white flash');
    assert.match(main, /backgroundColor: dark \?/);
    assert.ok(main.indexOf("loadFile(path.join(SHELL_DIR, 'splash.html'))") > 0);
  });
});

// ---------------------------------------------------------------- 2. preload in a vm

describe('NAT-SHELL1 preload.cjs', () => {
  const src = read('desktop', 'preload.cjs');
  const runPreload = (href: string) => {
    const exposed: Record<string, unknown> = {};
    const invoked: unknown[][] = [];
    const electron = {
      contextBridge: { exposeInMainWorld: (k: string, v: unknown) => (exposed[k] = v) },
      ipcRenderer: { invoke: (...a: unknown[]) => (invoked.push(a), Promise.resolve({ ok: true })) },
    };
    const u = new URL(href);
    vm.runInNewContext(src, { require: (m: string) => (m === 'electron' ? electron : assert.fail(`preload required ${m}`)), location: u, process: { platform: 'darwin' } });
    return { exposed, invoked };
  };

  test('exposes a frozen, minimal window.kriyaDesktop to Kriya loopback pages', async () => {
    const { exposed, invoked } = runPreload('http://127.0.0.1:8810/');
    const api = exposed.kriyaDesktop as Record<string, any>;
    assert.ok(api, 'kriyaDesktop exposed');
    assert.ok(Object.isFrozen(api));
    assert.deepEqual(Object.keys(api).sort(), ['isElectron', 'openExternal', 'pickFolder', 'platform', 'quitApp', 'restartBackend']);
    assert.equal(api.isElectron, true);
    assert.equal(api.platform, 'darwin');
    await api.pickFolder();
    await api.openExternal('https://example.com/');
    await api.quitApp();
    await api.restartBackend();
    assert.deepEqual(invoked, [['kriya:pick-folder'], ['kriya:open-external', 'https://example.com/'], ['kriya:quit'], ['kriya:restart-backend']]);
  });

  test('exposes nothing to the splash (file:) or any non-loopback page', () => {
    for (const href of ['file:///app/splash.html', 'https://accounts.google.com/', 'http://192.168.1.4:8810/', 'http://evil.example:8810/']) {
      assert.deepEqual(runPreload(href).exposed, {}, href);
    }
  });

  test('preload uses no Node APIs beyond the sandboxed electron module', () => {
    assert.ok(!/require\((?!'electron'\))/.test(src), 'only require("electron")');
    assert.match(src, /'use strict'/);
  });
});

// ---------------------------------------------------------------- 3. lib.mjs logic

describe('NAT-SHELL1 lib.mjs: URLs, permissions, endpoint, paths, commands, window state', () => {
  test('classifyUrl: loopback panel/canvas stay in the app, http(s) go to the default browser, everything else is denied', () => {
    assert.equal(lib.classifyUrl('http://127.0.0.1:8810/setup#settings', PORTS), 'app');
    assert.equal(lib.classifyUrl('http://localhost:8810/', PORTS), 'app');
    assert.equal(lib.classifyUrl('http://127.0.0.1:8910/page.html', PORTS), 'app');
    assert.equal(lib.classifyUrl('https://accounts.google.com/o/oauth2/auth?x=1', PORTS), 'external');
    assert.equal(lib.classifyUrl('https://claude.ai/oauth/authorize', PORTS), 'external');
    assert.equal(lib.classifyUrl('http://127.0.0.1:9999/', PORTS), 'external', 'another local port is not Kriya');
    assert.equal(lib.classifyUrl('https://127.0.0.1:8810/', PORTS), 'external', 'https on the port is not the panel origin');
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', 'ms-msdt:/id', 'smb://host/share', 'not a url']) {
      assert.equal(lib.classifyUrl(bad, PORTS), 'deny', bad);
      assert.equal(lib.isSafeExternal(bad), false, bad);
    }
    assert.equal(lib.isSafeExternal('https://example.com'), true);
    assert.equal(lib.isSafeExternal('mailto:a@example.com'), true);
  });

  test('permissionAllowed: mic, clipboard-read, notifications only for the panel origin; never canvas or web', () => {
    for (const p of ['media', 'audioCapture', 'clipboard-read', 'notifications']) {
      assert.equal(lib.permissionAllowed(p, 'http://127.0.0.1:8810/', PORTS), true, p);
      assert.equal(lib.permissionAllowed(p, 'http://localhost:8810', PORTS), true, p);
      assert.equal(lib.permissionAllowed(p, 'http://127.0.0.1:8910/', PORTS), false, `${p} on the canvas origin`);
      assert.equal(lib.permissionAllowed(p, 'https://evil.example/', PORTS), false, `${p} on the web`);
      assert.equal(lib.permissionAllowed(p, '', PORTS), false);
    }
    for (const p of ['geolocation', 'midi', 'openExternal', 'hid', 'serial', 'usb', 'pointerLock']) {
      assert.equal(lib.permissionAllowed(p, 'http://127.0.0.1:8810/', PORTS), false, p);
    }
  });

  test('resolveEndpoint and parseRunningUrl: env, then kriya-one.env, then 8810; always loopback', () => {
    assert.deepEqual(lib.resolveEndpoint({}, {}), PORTS);
    assert.equal(lib.resolveEndpoint({ KRIYA_ONE_PORT: '8811' }, { KRIYA_ONE_PORT: '8820' }).port, 8811);
    assert.equal(lib.resolveEndpoint({}, { KRIYA_ONE_PORT: '8820' }).canvasPort, 8920);
    assert.equal(lib.resolveEndpoint({ KRIYA_ONE_PORT: '80' }, {}).port, 8810, 'invalid port ignored');
    assert.equal(lib.resolveEndpoint({ KRIYA_ONE_BIND: '0.0.0.0' }, { KRIYA_ONE_BIND: '192.168.1.5' }).bind, '127.0.0.1');
    assert.deepEqual(lib.parseRunningUrl('Kriya One: updated…\nKriya One is running at http://127.0.0.1:8811/\n'), { base: 'http://127.0.0.1:8811/', port: 8811 });
    assert.equal(lib.parseRunningUrl('Kriya One is running at http://10.0.0.2:8811/'), null);
    const envFile = path.join(tmpRoot, 'k.env');
    fs.writeFileSync(envFile, "# c\nKRIYA_ONE_PORT='8833'\nKRIYA_APP_ROOT=\"/x y\"\n\nBAD\n");
    assert.deepEqual(lib.readEnvFile(envFile), { KRIYA_ONE_PORT: '8833', KRIYA_APP_ROOT: '/x y' });
    assert.deepEqual(lib.readEnvFile(path.join(tmpRoot, 'missing.env')), {});
    const inst = lib.instanceInfo({ KRIYA_DIR: path.join(tmpRoot, 'K'), KRIYA_ONE_NAME: 'Bad Name!' }, '/home/x');
    assert.equal(inst.name, 'assistant');
    assert.equal(inst.envFile, path.join(tmpRoot, 'K', 'assistant', 'kriya-one.env'));
  });

  test('resolvePaths: macOS bundle, Windows install and dev checkout layouts; Electron-as-Node fallback', () => {
    const mk = (f: string) => (fs.mkdirSync(path.dirname(f), { recursive: true }), fs.writeFileSync(f, ''));
    // macOS: Kriya One.app/Contents/Resources/{app,kriya,node,kriya-launcher}
    const res = path.join(tmpRoot, 'Kriya One.app', 'Contents', 'Resources');
    mk(path.join(res, 'kriya', 'server', 'main.ts'));
    mk(path.join(res, 'node', 'bin', 'node'));
    mk(path.join(res, 'kriya-launcher'));
    const mac = lib.resolvePaths({ env: {}, platform: 'darwin', resourcesPath: res, shellDir: path.join(res, 'app') });
    assert.equal(mac.appRoot, path.join(res, 'kriya'));
    assert.deepEqual(mac.node, { bin: path.join(res, 'node', 'bin', 'node'), env: {} });
    assert.equal(mac.launcher, path.join(res, 'kriya-launcher'));
    // Windows: {app}\shell\resources, {app}\app, {app}\runtime\node\node.exe
    const winApp = path.join(tmpRoot, 'WinOne');
    const winRes = path.join(winApp, 'shell', 'resources');
    mk(path.join(winApp, 'app', 'server', 'main.ts'));
    mk(path.join(winApp, 'runtime', 'node', 'node.exe'));
    const win = lib.resolvePaths({ env: {}, platform: 'win32', resourcesPath: winRes, shellDir: path.join(winRes, 'app') });
    assert.equal(win.appRoot, path.join(winApp, 'app'));
    assert.equal(win.node.bin, path.join(winApp, 'runtime', 'node', 'node.exe'));
    assert.equal(win.launcher, '');
    // dev checkout: desktop/ inside the repo, no bundled Node: Electron runs as Node
    const dev = lib.resolvePaths({ env: {}, platform: 'linux', resourcesPath: '', shellDir: DESKTOP, execPath: '/opt/electron/electron' });
    assert.equal(dev.appRoot, REPO);
    assert.deepEqual(dev.node, { bin: '/opt/electron/electron', env: { ELECTRON_RUN_AS_NODE: '1' } });
    // KRIYA_APP_ROOT wins
    assert.equal(lib.resolvePaths({ env: { KRIYA_APP_ROOT: path.join(winApp, 'app') }, platform: 'linux', shellDir: DESKTOP }).appRoot, path.join(winApp, 'app'));
  });

  test('backendCommand: kriya-native.ps1 on Windows (hidden), the bundle launcher on macOS, kriya-native.sh elsewhere', () => {
    const inst = { name: 'assistant', dataDir: '/home/a/Kriya' };
    const node = { bin: '/n/node', env: {} };
    const [wfile, wargs] = lib.backendCommand('start', { platform: 'win32', appRoot: 'C:\\K\\One\\app', inst, port: null, node, hasEnvFile: true });
    assert.equal(wfile, 'powershell.exe');
    assert.ok(wargs.includes('-WindowStyle') && wargs[wargs.indexOf('-WindowStyle') + 1] === 'Hidden');
    assert.equal(wargs[wargs.indexOf('-File') + 1], 'C:\\K\\One\\app\\deploy\\one\\kriya-native.ps1');
    assert.equal(wargs[wargs.indexOf('-File') + 2], 'start');
    assert.equal(wargs[wargs.indexOf('-AppRoot') + 1], 'C:\\K\\One\\app');
    const [, wfirst] = lib.backendCommand('start', { platform: 'win32', appRoot: 'C:\\K\\One\\app', inst, port: null, node, hasEnvFile: false });
    assert.deepEqual(wfirst.slice(wfirst.indexOf('-File') + 2, wfirst.indexOf('-File') + 4), ['install', '-NoAutoStart']);
    const [, wstop] = lib.backendCommand('stop', { platform: 'win32', appRoot: 'C:\\K\\One\\app', inst, port: null, node });
    assert.equal(wstop[wstop.indexOf('-File') + 2], 'stop');

    const [mfile, margs, menv] = lib.backendCommand('start', { platform: 'darwin', appRoot: '/A/kriya', launcher: '/A/kriya-launcher', inst, port: null, node });
    assert.deepEqual([mfile, margs], ['/bin/sh', ['/A/kriya-launcher']]);
    assert.equal(menv.KRIYA_NO_OPEN, '1', 'the launcher must not open a browser window');

    const [lfile, largs] = lib.backendCommand('start', { platform: 'linux', appRoot: REPO, inst, port: null, node, hasEnvFile: false });
    assert.equal(lfile, '/bin/sh');
    assert.deepEqual(largs.slice(0, 3), [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'install', '--no-open']);
    assert.ok(!largs.includes('--port'), 'a first install may pick a free port pair');
    const [, lrestart] = lib.backendCommand('restart', { platform: 'darwin', appRoot: REPO, launcher: '/A/kriya-launcher', inst, port: 8811, node });
    assert.deepEqual(lrestart.slice(1, 2), ['restart']);
    assert.equal(lrestart[lrestart.indexOf('--port') + 1], '8811');
    assert.throws(() => lib.backendCommand('rm -rf', { platform: 'linux', appRoot: REPO, inst, node }));

    // no manager scripts at all: native-start.mjs with the resolved Node (or Electron as Node)
    const bare = path.join(tmpRoot, 'bare');
    fs.mkdirSync(path.join(bare, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(bare, 'scripts', 'native-start.mjs'), '');
    const [bfile, bargs, benv] = lib.backendCommand('start', { platform: 'linux', appRoot: bare, inst, port: null, node: { bin: '/e/electron', env: { ELECTRON_RUN_AS_NODE: '1' } } });
    assert.equal(bfile, '/e/electron');
    assert.equal(bargs[0], path.join(bare, 'scripts', 'native-start.mjs'));
    assert.equal(benv.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(lib.backendCommand('stop', { platform: 'linux', appRoot: bare, inst, node }), null);
  });

  test('window state: saved bounds round-trip; malformed or absurd state falls back to defaults', () => {
    const f = path.join(tmpRoot, 'ws', 'window-state.json');
    assert.deepEqual(lib.loadWindowState(f), { width: 1280, height: 860 });
    lib.saveWindowState(f, { x: 40, y: 50, width: 1000, height: 700, maximized: true });
    assert.deepEqual(lib.loadWindowState(f), { x: 40, y: 50, width: 1000, height: 700, maximized: true });
    fs.writeFileSync(f, '{"width":10,"height":10}');
    assert.deepEqual(lib.loadWindowState(f), { width: 1280, height: 860 });
    fs.writeFileSync(f, 'not json');
    assert.deepEqual(lib.loadWindowState(f), { width: 1280, height: 860 });
  });

  test('healthy / waitHealthy poll /healthz until it answers 200', async () => {
    let up = false;
    const srv = http.createServer((req, res) => {
      res.writeHead(req.url === '/healthz' && up ? 200 : 503);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}/`;
    try {
      assert.equal(await lib.healthy(base), false);
      assert.equal(await lib.waitHealthy(base, { timeoutMs: 300, intervalMs: 50 }), false);
      setTimeout(() => (up = true), 200);
      assert.equal(await lib.waitHealthy(base, { timeoutMs: 5000, intervalMs: 50 }), true);
      assert.equal(await lib.healthy('http://127.0.0.1:1/'), false);
    } finally {
      srv.close();
    }
  });
});

// ---------------------------------------------------------------- 4. packagers: pinned Electron, bundle layout

describe('NAT-SHELL1 packagers carry a SHA-256-pinned Electron', () => {
  const mac = read('scripts', 'package-macos-native.sh');
  const win = read('scripts', 'package-windows-native.ps1');

  test('macOS and Windows pin the same Electron release, with real SHASUMS256 hashes', () => {
    const macVer = mac.match(/^DEFAULT_ELECTRON_VERSION="([^"]+)"/m)?.[1];
    const winVer = win.match(/^\$DefaultElectronVersion = '([^']+)'/m)?.[1];
    assert.ok(macVer && /^\d+\.\d+\.\d+$/.test(macVer));
    assert.equal(winVer, macVer);
    assert.ok(Number(macVer.split('.')[0]) >= 35, 'a current Electron major');
    assert.equal(JSON.parse(read('desktop', 'package.json')).electronVersion, macVer);
    const hashes = [
      mac.match(/^ELECTRON_SHA256_DARWIN_ARM64="([0-9a-f]+)"/m)?.[1],
      mac.match(/^ELECTRON_SHA256_DARWIN_X64="([0-9a-f]+)"/m)?.[1],
      win.match(/^\$ElectronSha256Win32X64 = '([0-9a-f]+)'/m)?.[1],
    ];
    for (const h of hashes) assert.match(String(h), /^[0-9a-f]{64}$/);
    assert.equal(new Set(hashes).size, 3);
    // the official release location, checked against both the pin and the release's SHASUMS256.txt
    assert.ok(mac.includes('https://github.com/electron/electron/releases/download'));
    assert.ok(win.includes('https://github.com/electron/electron/releases/download'));
    assert.match(mac, /does not match the pinned SHA-256/);
    assert.match(win, /does not match the pinned SHA-256/);
    assert.match(mac, /SHA-256 mismatch for \$zip_name/);
    assert.match(win, /SHA-256 mismatch for \$\{ezipName\}/);
  });

  test('macOS packager: Electron.app becomes Kriya One.app (KriyaOne executable, Info.plist, ad-hoc sign, headless hdiutil)', () => {
    assert.match(mac, /mv "\$app_dir\/Contents\/MacOS\/Electron" "\$app_dir\/Contents\/MacOS\/KriyaOne"/);
    assert.match(mac, /rm -f "\$app_dir\/Contents\/Resources\/default_app\.asar"/);
    assert.match(mac, /<key>CFBundleIdentifier<\/key>\n {2}<string>in\.getkriya\.one<\/string>/);
    assert.match(mac, /<key>CFBundleIconFile<\/key>\n {2}<string>kriya\.icns<\/string>/);
    assert.match(mac, /<key>NSMicrophoneUsageDescription<\/key>/);
    assert.match(mac, /codesign --force --deep --sign - "\$app_dir"/);
    assert.match(mac, /-nobrowse/);
    assert.ok(!/hdiutil attach|open -a Finder|\bopen "\$dmg/.test(mac), 'never opens Finder');
  });

  test('macOS packager shellcheck-clean (when shellcheck is installed)', (t) => {
    const r = spawnSync('shellcheck', ['-x', '-P', 'SCRIPTDIR', path.join(REPO, 'scripts', 'package-macos-native.sh')], { encoding: 'utf8' });
    if (r.error) return t.skip('shellcheck not installed (npm run lint runs it via Docker)');
    assert.equal(r.status, 0, r.stdout);
  });

  const haveUnzip = !spawnSync('unzip', ['-v'], { encoding: 'utf8' }).error;

  /** A fake Electron darwin release (file://) with its SHASUMS256.txt. */
  function fakeElectronDist(ver: string, opts: { tamper?: boolean } = {}) {
    const dist = path.join(tmpRoot, `edist-${ver}-${opts.tamper ? 't' : 'ok'}`);
    const dir = path.join(dist, `v${ver}`);
    fs.mkdirSync(dir, { recursive: true });
    const zipName = `electron-v${ver}-darwin-arm64.zip`;
    const zip = storeZip(
      {
        'LICENSE': 'MIT License (fake electron)\n',
        'Electron.app/': '',
        'Electron.app/Contents/': '',
        'Electron.app/Contents/MacOS/': '',
        'Electron.app/Contents/MacOS/Electron': '#!/bin/sh\necho FAKE_ELECTRON "$@"\n',
        'Electron.app/Contents/Info.plist': '<plist/>\n',
        'Electron.app/Contents/Frameworks/': '',
        'Electron.app/Contents/Frameworks/Electron Framework.framework/': '',
        'Electron.app/Contents/Frameworks/Electron Framework.framework/marker': 'fw\n',
        'Electron.app/Contents/Resources/': '',
        'Electron.app/Contents/Resources/default_app.asar': 'asar',
        'Electron.app/Contents/Resources/electron.icns': 'icns',
      },
      { 'Electron.app/Contents/MacOS/Electron': 0o100755 },
    );
    fs.writeFileSync(path.join(dir, zipName), zip);
    const sum = crypto.createHash('sha256').update(opts.tamper ? Buffer.concat([zip, Buffer.from('x')]) : zip).digest('hex');
    fs.writeFileSync(path.join(dir, 'SHASUMS256.txt'), `${'0'.repeat(64)} *electron-v${ver}-win32-x64.zip\n${sum} *${zipName}\n`);
    return `file://${dist}`;
  }

  const runMac = (outDir: string, args: string[], env: NodeJS.ProcessEnv) =>
    spawnSync('bash', [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', outDir, '--arch', 'arm64', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg', ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      timeout: 60_000,
    });

  test('macOS packager end to end with a SHA-256-verified (fake) Electron release', (t) => {
    if (process.platform === 'win32') return t.skip('POSIX macOS packager');
    if (!haveUnzip) return t.skip('unzip not installed');
    const outDir = path.join(tmpRoot, 'mac-electron');
    const r = runMac(outDir, ['--electron-version', '0.0.1'], { KRIYA_ELECTRON_DIST_URL: fakeElectronDist('0.0.1') });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /Verified Electron SHA-256: [0-9a-f]{64}/);
    assert.match(r.stdout, /not the pinned v/, 'an unpinned version says it checks SHASUMS256.txt only');
    const c = path.join(outDir, 'Kriya One.app', 'Contents');
    assert.match(fs.readFileSync(path.join(c, 'MacOS', 'KriyaOne'), 'utf8'), /FAKE_ELECTRON/, 'KriyaOne is the Electron executable');
    assert.ok((fs.statSync(path.join(c, 'MacOS', 'KriyaOne')).mode & 0o111) !== 0);
    assert.ok(!fs.existsSync(path.join(c, 'MacOS', 'Electron')));
    assert.ok(fs.existsSync(path.join(c, 'Frameworks', 'Electron Framework.framework', 'marker')));
    assert.ok(!fs.existsSync(path.join(c, 'Resources', 'default_app.asar')));
    assert.ok(!fs.existsSync(path.join(c, 'Resources', 'electron.icns')));
    assert.ok(fs.existsSync(path.join(c, 'Resources', 'licenses', 'electron-LICENSE')));
    assert.ok(fs.existsSync(path.join(c, 'Resources', 'app', 'main.mjs')));
    assert.ok(fs.existsSync(path.join(c, 'Resources', 'kriya', 'server', 'main.ts')));
    assert.ok(fs.existsSync(path.join(c, 'Resources', 'kriya.icns')));
    const plist = fs.readFileSync(path.join(c, 'Info.plist'), 'utf8');
    assert.ok(plist.includes('<string>Kriya One</string>') && plist.includes('<string>in.getkriya.one</string>'));
    assert.ok(plist.includes('NSMicrophoneUsageDescription'));
    // the shell's own resolver finds this bundle's Kriya and launcher
    const p = lib.resolvePaths({ env: {}, platform: 'darwin', resourcesPath: path.join(c, 'Resources'), shellDir: path.join(c, 'Resources', 'app') });
    assert.equal(p.appRoot, path.join(c, 'Resources', 'kriya'));
    assert.equal(p.launcher, path.join(c, 'Resources', 'kriya-launcher'));
  });

  test('macOS packager refuses a tampered Electron zip and a SHASUMS256.txt that disagrees with the pin', (t) => {
    if (process.platform === 'win32') return t.skip('POSIX macOS packager');
    if (!haveUnzip) return t.skip('unzip not installed');
    const bad = runMac(path.join(tmpRoot, 'mac-tampered'), ['--electron-version', '0.0.2'], { KRIYA_ELECTRON_DIST_URL: fakeElectronDist('0.0.2', { tamper: true }) });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /SHA-256 mismatch for electron-v0\.0\.2-darwin-arm64\.zip/);
    const pinnedVer = mac.match(/^DEFAULT_ELECTRON_VERSION="([^"]+)"/m)![1];
    const pin = runMac(path.join(tmpRoot, 'mac-pin'), [], { KRIYA_ELECTRON_DIST_URL: fakeElectronDist(pinnedVer) });
    assert.notEqual(pin.status, 0);
    assert.match(pin.stderr, /does not match the pinned SHA-256/);
  });

  test('Windows packager: KriyaOne.exe + shell\\resources\\app; installer shortcuts and Finish launch KriyaOne.exe', () => {
    assert.match(win, /Move-Item -LiteralPath \$electronExe -Destination \(Join-Path \$StageShell 'KriyaOne\.exe'\)/);
    assert.match(win, /\$StageShellApp = Join-Path \$StageShell 'resources\\app'/);
    assert.match(win, /default_app\.asar/);
    assert.match(win, /Get-FileHash -LiteralPath \$ezipPath -Algorithm SHA256/);
    const iss = read('deploy', 'one', 'windows', 'kriya-one-native.iss');
    const icons = iss.slice(iss.indexOf('[Icons]'), iss.indexOf('[Run]'));
    const main = icons.split('\n').filter((l) => l.startsWith('Name: "{group}\\{#MyAppName}";') || l.startsWith('Name: "{autodesktop}'));
    assert.equal(main.length, 2);
    for (const l of main) {
      assert.ok(l.includes('Filename: "{app}\\shell\\KriyaOne.exe"'), l);
      assert.ok(l.includes('IconFilename: "{app}\\shell\\resources\\app\\icons\\kriya.ico"'), l);
      assert.ok(l.includes('AppUserModelID: "in.getkriya.one"'), l);
      assert.ok(!/chrome|msedge|powershell/i.test(l), 'no browser or PowerShell between the shortcut and the app');
    }
    assert.match(iss, /Source: "\{#StageDir\}\\shell\\\*"; DestDir: "\{app\}\\shell"/);
    assert.match(iss, /Filename: "\{app\}\\shell\\KriyaOne\.exe"; WorkingDir: "\{app\}\\shell"; Description: "Open Kriya One"; Flags: postinstall skipifsilent nowait/);
    assert.match(read('desktop', 'main.mjs'), /app\.setAppUserModelId\('in\.getkriya\.one'\)/, 'taskbar grouping matches the shortcuts');
  });
});

// ---------------------------------------------------------------- 5. `open` hands over to the desktop app

describe('NAT-SHELL1 kriya-native open prefers the desktop app', () => {
  test('kriya-native.sh open runs KRIYA_DESKTOP_BIN instead of a browser --app window', async (t) => {
    if (process.platform === 'win32') return t.skip('POSIX shell');
    const srv = http.createServer((req, res) => {
      res.writeHead(req.url === '/healthz' ? 200 : 404, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as net.AddressInfo).port;
    const dir = path.join(tmpRoot, 'open-desktop');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const shellLog = path.join(dir, 'shell.log');
    const chromeLog = path.join(dir, 'chrome.log');
    const desktopBin = path.join(dir, 'KriyaOne');
    fs.writeFileSync(desktopBin, `#!/bin/sh\necho DESKTOP "$@" > "${shellLog}"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'google-chrome'), `#!/bin/sh\necho "$@" > "${chromeLog}"\n`, { mode: 0o755 });
    try {
      const run = (env: NodeJS.ProcessEnv) =>
        new Promise<number | null>((resolve) => {
          const p = spawn('sh', [path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'open', '--name', 'desk', '--port', String(port), '--bind', '127.0.0.1', '--data', path.join(dir, 'Kriya')], {
            env: { HOME: dir, DISPLAY: ':0', PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, ...env },
            stdio: 'ignore',
          });
          p.on('close', resolve);
        });
      assert.equal(await run({ KRIYA_DESKTOP_BIN: desktopBin }), 0);
      for (let i = 0; i < 40 && !fs.existsSync(shellLog); i++) await new Promise((r) => setTimeout(r, 50));
      assert.match(fs.readFileSync(shellLog, 'utf8'), /^DESKTOP/);
      assert.equal(fs.existsSync(chromeLog), false, 'no browser window when the desktop app is there');
      // KRIYA_OPEN_BROWSER=default still forces the browser path
      fs.rmSync(shellLog);
      assert.equal(await run({ KRIYA_DESKTOP_BIN: desktopBin, KRIYA_OPEN_BROWSER: 'default' }), 0);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(fs.existsSync(shellLog), false);
    } finally {
      srv.close();
    }
  });

  test('kriya-native.ps1 open launches shell\\KriyaOne.exe when installed, with the browser fallback kept for CLI installs', () => {
    const ps = read('deploy', 'one', 'kriya-native.ps1');
    assert.match(ps, /function Resolve-KriyaDesktopExe/);
    assert.match(ps, /Join-Path \(Split-Path -Parent \$root\) 'shell\\KriyaOne\.exe'/);
    const open = ps.slice(ps.indexOf("'open' {"), ps.indexOf("'install' {"));
    assert.ok(open.indexOf('Resolve-KriyaDesktopExe') < open.indexOf('Open-KriyaAppWindow'));
    assert.match(open, /Start-Process -FilePath \$desktopExe/);
    assert.ok(open.includes('Open-KriyaAppWindow'), 'browser fallback stays');
  });
});

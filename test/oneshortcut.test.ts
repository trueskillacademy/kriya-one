import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { installerPort, tmpDir } from './harness.ts';

// 0.4.7 N15: the installer's shortcut (deploy/one/install.sh shortcut_make; install.ps1 has its own, see the end).
// Linux, for real, in a throwaway HOME with the fake engine (test/fixtures/fake-docker.mjs): an install makes
// "Kriya One (Therapist)" in ~/.local/share/applications and on the Desktop, running a launcher with this instance's
// port; the launcher opens the address; once the app is installed (GET /api/one/status → appInstalled) it opens the
// installed app and removes its desktop copy (never while it isn't installed), and an upgrade doesn't bring it back;
// uninstall removes them; --no-shortcut makes none (and is saved). macOS's .app and the launcher's text are checked
// as generated (the functions of install.sh, sourced): not run on a Mac here.

const REPO = path.resolve(import.meta.dirname, '..');
const SH = path.join(REPO, 'deploy/one/install.sh');
const PS1 = path.join(REPO, 'deploy/one/install.ps1');
const ROOT = tmpDir('kriya-oneshortcut-');
const BIN = path.join(ROOT, 'bin');
fs.mkdirSync(BIN, { recursive: true });
fs.copyFileSync(path.join(REPO, 'test/fixtures/fake-docker.mjs'), path.join(BIN, 'docker'));
fs.chmodSync(path.join(BIN, 'docker'), 0o755);
// xdg-open and gio that only say what they were asked (never this machine's own desktop).
const CALLS = path.join(ROOT, 'calls.log');
for (const cmd of ['xdg-open', 'gio', 'gtk-launch', 'update-desktop-database']) fs.writeFileSync(path.join(BIN, cmd), `#!/bin/sh\nprintf '%s\\n' "${cmd} $*" >>${JSON.stringify(CALLS)}\n`, { mode: 0o755 });
const PIDS = path.join(ROOT, 'pids');
after(() => {
  for (const p of (fs.existsSync(PIDS) ? fs.readFileSync(PIDS, 'utf8') : '').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(p));
    } catch {}
  }
});
const IMAGE = 'kriya-one:local';
const linux = process.platform === 'linux' && !/microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'));

let n = 0;
function box() {
  const home = path.join(ROOT, `home${++n}`);
  fs.mkdirSync(path.join(home, 'Desktop'), { recursive: true });
  const env: Record<string, string> = {
    PATH: `${BIN}:${process.env.PATH}`,
    HOME: home,
    TZ: 'UTC',
    DISPLAY: ':99',
    FAKE_DOCKER_LOG: path.join(home, 'docker.log'),
    FAKE_DOCKER_STATE: path.join(home, 'docker.json'),
    FAKE_DOCKER_PIDS: PIDS,
    FAKE_DOCKER_STATUS: path.join(home, 'status.json'),
    KRIYA_ONE_WAIT: '20',
    KRIYA_ONE_DOWNLOAD: 'http://127.0.0.1:9', // nothing: the kriya-one command is this file
    KRIYA_TAILSCALE: path.join(home, 'no-tailscale'),
  };
  for (const k of ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'WSL_DISTRO_NAME']) delete env[k];
  const run = (args: string[], o: { cli?: boolean; file?: string } = {}) => {
    fs.writeFileSync(CALLS, '');
    const r = spawnSync('sh', [o.file ?? (o.cli ? path.join(home, '.local/bin/kriya-one') : SH), ...args], { env, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, calls: fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean) };
  };
  const status = (s: object) => fs.writeFileSync(env.FAKE_DOCKER_STATUS!, JSON.stringify(s));
  return { home, env, run, status, apps: path.join(home, '.local/share/applications'), desk: path.join(home, 'Desktop'), launchers: path.join(home, '.config/kriya-one/launchers') };
}

test('Linux: install makes the shortcut in the app list and on the Desktop; the launcher opens the address, tidies itself once the app is installed; uninstall removes it', { skip: !linux && 'Linux only' }, async () => {
  const b = box();
  const port = await installerPort();
  b.status({ mode: 'one', pending: false, setupDone: true, appInstalled: false, appName: 'Kriya One · Therapist' });
  const inst = b.run(['--yes', '--no-open', '--name', 'therapist', '--port', String(port), '--memory', '4g', '--image', IMAGE]);
  assert.equal(inst.code, 0, inst.out);
  assert.match(inst.out, /Shortcut: "Kriya One \(Therapist\)" on the Desktop and in your apps/);
  const app = path.join(b.apps, 'kriya-one-therapist.desktop');
  const desk = path.join(b.desk, 'kriya-one-therapist.desktop');
  const launcher = path.join(b.launchers, 'therapist.sh');
  for (const f of [app, desk]) {
    const t = fs.readFileSync(f, 'utf8');
    assert.match(t, /^\[Desktop Entry\]\nType=Application\n/);
    assert.match(t, /^Name=Kriya One \(Therapist\)$/m);
    assert.match(t, new RegExp(`^Exec=sh "${launcher.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"$`, 'm'));
    assert.match(t, new RegExp(`^Icon=${path.join(b.launchers, 'therapist.png').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`, 'm'));
    assert.match(t, /^X-Kriya-One-Instance=therapist$/m);
    assert.ok(fs.statSync(f).mode & 0o100, `${f} executable`);
  }
  assert.ok(fs.readFileSync(path.join(b.launchers, 'therapist.png')).subarray(1, 4).toString() === 'PNG', 'the app icon');
  assert.ok(inst.calls.some((c) => c.startsWith(`gio set ${desk} metadata::trusted true`)), 'trusted on GNOME\'s desktop');
  const lt = fs.readFileSync(launcher, 'utf8');
  assert.match(lt, new RegExp(`^PORT=${port}$`, 'm'));
  assert.match(lt, new RegExp(`^DESK='${desk.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}'$`, 'm'));
  assert.equal(spawnSync('sh', ['-n', launcher]).status, 0, 'the launcher parses');

  // The launcher, the app not installed: opens the address, the desktop copy stays.
  let l = b.run([], { file: launcher });
  assert.equal(l.code, 0, l.out);
  assert.deepEqual(l.calls, [`xdg-open http://localhost:${port}/`]);
  assert.ok(fs.existsSync(desk), 'never removed while the app is not installed');

  // Installed from this machine's browser (Chrome made its own .desktop): the launcher opens that app, and the desktop
  // copy goes; the app list's stays.
  b.status({ mode: 'one', pending: false, setupDone: true, appInstalled: true, appName: 'Kriya One · Therapist' });
  const pwa = path.join(b.apps, 'chrome-abcdefghijklmnop-Default.desktop');
  fs.writeFileSync(pwa, '[Desktop Entry]\nName=Kriya One · Therapist\nExec=chrome --app-id=abcdefghijklmnop\n');
  fs.writeFileSync(path.join(b.apps, 'chrome-zzzz-Default.desktop'), '[Desktop Entry]\nName=Something else\n');
  l = b.run([], { file: launcher });
  assert.equal(l.code, 0, l.out);
  assert.deepEqual(l.calls, [`gio launch ${pwa}`], 'the installed app opens');
  assert.ok(!fs.existsSync(desk), 'its desktop copy removed itself');
  assert.ok(fs.existsSync(app), 'the app list keeps its entry');
  // No installed app's .desktop found (another browser): the address, which the browser hands to the app.
  fs.rmSync(pwa);
  l = b.run([], { file: launcher });
  assert.deepEqual(l.calls, [`xdg-open http://localhost:${port}/`]);

  // An upgrade (kriya-one config) remakes the launcher for the new options but doesn't bring the desktop copy back.
  b.status({ mode: 'one', pending: false, setupDone: true, appInstalled: false });
  const cf = b.run(['config', '--memory', '3g', '--yes'], { cli: true });
  assert.equal(cf.code, 0, cf.out);
  assert.ok(fs.existsSync(app));
  assert.ok(!fs.existsSync(desk), 'tidied away for good');
  assert.match(cf.out, /Shortcut: "Kriya One \(Therapist\)" in your apps/);

  // Setup still pending: the launcher hands over to kriya-one open (the setup link with its code).
  b.status({ mode: 'one', pending: true });
  l = b.run([], { file: launcher });
  assert.equal(l.code, 0, l.out);
  assert.match(l.out, new RegExp(`http://localhost:${port}/setup\\?code=`), 'kriya-one open: the setup link');
  // (kriya-one open starts xdg-open in the background.)
  for (let i = 0; i < 50 && !fs.readFileSync(CALLS, 'utf8').includes('xdg-open'); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(fs.readFileSync(CALLS, 'utf8'), new RegExp(`^xdg-open http://localhost:${port}/setup\\?code=`, 'm'));

  // Uninstall: the shortcuts and the launcher go.
  const un = b.run(['uninstall', '--yes'], { cli: true });
  assert.equal(un.code, 0, un.out);
  assert.match(un.out, /removed the shortcut "Kriya One \(Therapist\)"/);
  assert.ok(!fs.existsSync(app) && !fs.existsSync(launcher) && !fs.existsSync(path.join(b.launchers, 'therapist.png')));
});

test('Linux: two instances, two shortcuts by name; --no-shortcut makes none and is saved; a desktop-less machine gets the app list only', { skip: !linux && 'Linux only' }, async () => {
  const b = box();
  const p1 = await installerPort();
  const a = b.run(['--yes', '--no-open', '--name', 'assistant', '--port', String(p1), '--image', IMAGE]);
  assert.equal(a.code, 0, a.out);
  assert.match(fs.readFileSync(path.join(b.desk, 'kriya-one-assistant.desktop'), 'utf8'), /^Name=Kriya One$/m, 'the default one is just "Kriya One"');
  const p2 = await installerPort();
  const c = b.run(['--yes', '--no-open', '--name', 'coach', '--port', String(p2), '--image', IMAGE, '--no-shortcut']);
  assert.equal(c.code, 0, c.out);
  assert.ok(!fs.existsSync(path.join(b.apps, 'kriya-one-coach.desktop')) && !fs.existsSync(path.join(b.desk, 'kriya-one-coach.desktop')));
  assert.match(fs.readFileSync(path.join(b.home, 'Kriya/coach/kriya-one.env'), 'utf8'), /^KRIYA_ONE_SHORTCUT=0$/m);
  const up = b.run(['config', '--name', 'coach', '--memory', '3g', '--yes'], { cli: true });
  assert.equal(up.code, 0, up.out);
  assert.ok(!fs.existsSync(path.join(b.apps, 'kriya-one-coach.desktop')), 'an upgrade keeps --no-shortcut');
  // Removing one instance leaves the other's shortcut alone.
  assert.equal(b.run(['uninstall', '--name', 'coach', '--yes'], { cli: true }).code, 0);
  assert.ok(fs.existsSync(path.join(b.desk, 'kriya-one-assistant.desktop')));
  // No Desktop folder (a server): only the app list.
  const d = box();
  fs.rmSync(d.desk, { recursive: true });
  const p3 = await installerPort();
  const r = d.run(['--yes', '--no-open', '--name', 'x', '--port', String(p3), '--image', IMAGE]);
  assert.equal(r.code, 0, r.out);
  assert.ok(fs.existsSync(path.join(d.apps, 'kriya-one-x.desktop')));
  assert.ok(!fs.existsSync(d.desk), 'no Desktop folder made');
  assert.match(fs.readFileSync(path.join(d.launchers, 'x.sh'), 'utf8'), /^DESK=''$/m);
});

/** install.sh's functions without its last line (the call): sourced, then `script` runs with them. */
function withFunctions(script: string, env: Record<string, string> = {}) {
  const lib = path.join(ROOT, 'install-lib.sh');
  const src = fs.readFileSync(SH, 'utf8').split('\n');
  const last = src.findLastIndex((l) => l.startsWith('{ entry "$@"; }'));
  fs.writeFileSync(lib, src.slice(0, last).join('\n'));
  return spawnSync('sh', ['-c', `. ${JSON.stringify(lib)}\n${script}`], { encoding: 'utf8', env: { PATH: process.env.PATH!, HOME: ROOT, ...env } });
}

test('macOS (as generated, not run on a Mac): a small .app with the launcher, its Info.plist valid', () => {
  const home = path.join(ROOT, 'machome');
  const app = path.join(home, 'Applications/Kriya/Kriya One (Therapist & Co).app');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'launch.sh'), '#!/bin/sh\necho hi\n');
  const r = withFunctions(`NAME=therapist DISPLAY_NAME='Therapist & Co'; mac_app ${JSON.stringify(app)} ${JSON.stringify(path.join(home, 'launch.sh'))} /nonexistent`, { HOME: home });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.statSync(path.join(app, 'Contents/MacOS/launch')).mode & 0o100);
  const plist = fs.readFileSync(path.join(app, 'Contents/Info.plist'), 'utf8');
  assert.match(plist, /<key>CFBundleExecutable<\/key><string>launch<\/string>/);
  assert.match(plist, /<key>CFBundleIdentifier<\/key><string>one\.kriya\.shortcut\.therapist<\/string>/);
  assert.match(plist, /<string>Kriya One \(Therapist &amp; Co\)<\/string>/);
  const py = spawnSync('python3', ['-c', 'import plistlib,sys; d=plistlib.load(open(sys.argv[1],"rb")); print(d["CFBundleName"], d["CFBundlePackageType"], d["LSUIElement"])', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' });
  if (py.status === 0) assert.equal(py.stdout.trim(), 'Kriya One (Therapist & Co) APPL True');
});

test('the launcher as generated: its values quoted, a desktop path with a quote, sh -n clean; Exec escapes', () => {
  const r = withFunctions(`NAME=n1 PORT=8899 CFGDIR=${ROOT}/cfg KRIYA_ONE_BIN="${ROOT}/it's bin"; shortcut_launcher "/home/u/Desk top/it's.desktop"`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^PORT=8899$/m);
  assert.match(r.stdout, /^DESK='\/home\/u\/Desk top\/it'\\''s\.desktop'$/m);
  assert.ok(r.stdout.includes(`KRIYA_ONE='${ROOT}/it'\\''s bin/kriya-one'`), r.stdout);
  const f = path.join(ROOT, 'gen-launcher.sh');
  fs.writeFileSync(f, r.stdout);
  assert.equal(spawnSync('sh', ['-n', f]).status, 0);
  const e = withFunctions(`NAME=assistant; desktop_entry '/opt/a "b" $c %d.sh' /nonexistent`);
  // The quoting rule (\" \$), then the string rule doubles each backslash: \\" in the file (the Desktop Entry spec).
  assert.match(e.stdout, /^Exec=sh "\/opt\/a \\\\"b\\\\" \\\\\$c %%d\.sh"$/m);
  assert.match(e.stdout, /^Name=Kriya One$/m);
  assert.doesNotMatch(e.stdout, /^Icon=/m, 'no icon line without the icon');
});

test('install.ps1 (as written, not run on Windows here): a .lnk on the Desktop and in the Start menu, a launcher that asks first, removed on uninstall', () => {
  const ps = fs.readFileSync(PS1, 'utf8');
  assert.match(ps, /\[switch\]\$NoShortcut/);
  assert.match(ps, /GetFolderPath\('Desktop'\)/);
  assert.match(ps, /GetFolderPath\('Programs'\)\) 'Kriya'/);
  assert.match(ps, /New-Object -ComObject WScript\.Shell/);
  assert.match(ps, /if \(\$ShortcutOff\) \{ \$null = ShortcutRemove \} else \{ ShortcutMake \$PortN \}/);
  assert.match(ps, /\$null = ShortcutRemove\n/, 'uninstall removes it');
  assert.match(ps, /'KRIYA_ONE_SHORTCUT'/, 'saved');
});

const which = (cmd: string) => (process.env.PATH ?? '').split(':').map((d) => path.join(d, cmd)).find((p) => fs.existsSync(p)) ?? '';
const PWSH = process.env.PWSH || which('pwsh');
/** install.ps1's script-level functions (all but its last line, the call), then `script`, in pwsh. */
function ps(script: string, env: Record<string, string> = {}) {
  const lib = path.join(ROOT, 'install-lib.ps1');
  const src = fs.readFileSync(PS1, 'utf8').split('\n');
  const last = src.findLastIndex((l) => l.startsWith('if ($true) { try {'));
  fs.writeFileSync(lib, `${src.slice(0, last).join('\n')}\n${script}\n`);
  return spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', lib], { encoding: 'utf8', env: { ...process.env, HOME: ROOT, ...env } });
}

test('install.ps1\'s parts in pwsh: the label, the launcher (parses; values quoted), the .ico around the PNG', { skip: !PWSH && 'no pwsh (PWSH or pwsh on PATH)' }, () => {
  const r = ps(`
Get-KriyaOneShortcutLabel 'assistant' ''
Get-KriyaOneShortcutLabel 'therapist' 'Therapist'
$l = Get-KriyaOneLauncher 8899 'therapist' "C:\\Users\\o'neil\\Desktop\\Kriya One (Therapist).lnk" 'C:\\k\\kriya-one.cmd' 'C:\\t\\therapist.tidied' 'C:\\P\\Kriya'
$e = $null; $null = [System.Management.Automation.Language.Parser]::ParseInput($l, [ref]$null, [ref]$e); "errors=$($e.Count)"
$l
$png = [Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
$ico = ConvertTo-KriyaOneIco $png
"ico=$($ico.Length) $($ico[0..5] -join ',') $([BitConverter]::ToUInt32($ico, 14)) $([BitConverter]::ToUInt32($ico, 18)) $([Text.Encoding]::ASCII.GetString($ico, 23, 3))"
`);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n');
  assert.equal(lines[0], 'Kriya One');
  assert.equal(lines[1], 'Kriya One (Therapist)');
  assert.ok(lines.includes('errors=0'), r.stdout);
  assert.match(r.stdout, /^\$Port = 8899$/m);
  assert.match(r.stdout, /^\$Desk = 'C:\\Users\\o''neil\\Desktop\\Kriya One \(Therapist\)\.lnk'$/m);
  assert.match(r.stdout, /\/api\/one\/status/);
  assert.match(r.stdout, /^ico=92 0,0,1,0,1,0 70 22 PNG$/m);
});

test('install.ps1\'s launcher run by pwsh (Linux here): the address while the app isn\'t installed; installed: its desktop copy goes', { skip: (!PWSH || !linux) && 'needs pwsh on Linux' }, async () => {
  const b = box();
  const port = await installerPort();
  // The fake engine's panel answers on the port: a container started by hand here.
  const st = spawnSync('docker', ['run', '-d', '--name', 'kriya-one-ps', '-p', `127.0.0.1:${port}:7800`, IMAGE], { env: b.env, encoding: 'utf8' });
  assert.equal(st.status, 0, st.stderr);
  for (let i = 0; i < 50 && spawnSync('curl', ['-fs', `http://127.0.0.1:${port}/healthz`]).status !== 0; i++) await new Promise((r) => setTimeout(r, 100));
  const desk = path.join(b.desk, 'Kriya One (P).lnk');
  fs.writeFileSync(desk, 'a shortcut');
  const tidied = path.join(b.home, 'p.tidied');
  const launcher = path.join(b.home, 'p.ps1');
  const g = ps(`Get-KriyaOneLauncher ${port} 'p' '${desk}' '/nonexistent/kriya-one.cmd' '${tidied}' '/nonexistent' | Set-Content -LiteralPath '${launcher}'`, b.env);
  assert.equal(g.status, 0, g.stderr);
  const run = () => {
    fs.writeFileSync(CALLS, '');
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', launcher], { env: b.env, encoding: 'utf8', timeout: 60_000 });
    return { ...r, calls: fs.readFileSync(CALLS, 'utf8') };
  };
  b.status({ mode: 'one', pending: false, appInstalled: false, appName: 'Kriya One · P' });
  let r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.calls, new RegExp(`xdg-open http://localhost:${port}/`));
  assert.ok(fs.existsSync(desk), 'kept while the app is not installed');
  b.status({ mode: 'one', pending: false, appInstalled: true, appName: 'Kriya One · P' });
  r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(desk) && fs.existsSync(tidied), 'installed: the desktop copy removed itself');
  assert.match(r.calls, new RegExp(`xdg-open http://localhost:${port}/`), 'no app shortcut found here: the address');
  spawnSync('docker', ['rm', '-f', 'kriya-one-ps'], { env: b.env });
});

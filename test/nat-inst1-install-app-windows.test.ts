// NAT-UPG3 Part 2 on Windows: deploy/one/install-app.ps1, the one line
//   irm https://getkriya.in/install-app.ps1 | iex
// that installs or updates the desktop app (and that the app's Update button runs): Setup over HTTPS from the pinned
// release hosts, its SHA-256 from the release's SHA256SUMS, Unblock-File, a reply in progress waited for, a copy of the
// installed app kept, Setup run silently (/VERYSILENT /SUPPRESSMSGBOXES /NORESTART), the new app opened, and the old
// copy put back if the new one is not healthy.
// It runs here in real PowerShell 7 (pwsh, the portable copy in ~/.cache/kriya-formal/pwsh, or PWSH) with real curl
// and a real local HTTPS channel. What only Windows has is faked: Setup is a script with the new app as its payload
// (it does what kriya-one-native.iss does: PrepareToInstall stops Kriya, the files are replaced, [Run] starts the new
// Kriya), kriya-native.ps1 and KriyaOne.exe are small fakes. Off Windows there is no Mark-of-the-Web: Unblock-File is
// checked statically (it follows the hash check) and on oldwindows by the recipe in REPORT.md.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { channel, makeCert } from './inst1-channel.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(REPO, 'deploy', 'one', 'install-app.ps1');
const PWSH = [process.env.PWSH, path.join(os.homedir(), '.cache', 'kriya-formal', 'pwsh', 'pwsh'), '/usr/bin/pwsh'].find((p) => p && fs.existsSync(p));
const ROOT = tmpDir('kriya-upg3-win-');
const NODE = process.execPath;
const B1 = '0.4.19+4cf8402a1b2c.20261212T101500Z';
const B2 = '0.5.0+9f00c0ffee12.20261212T121500Z';
const kids = new Set<ChildProcess>();
const pids = new Set<number>();
after(() => {
  for (const k of kids) k.kill('SIGKILL');
  for (const p of pids) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {}
  }
});
let TLS: ReturnType<typeof makeCert>;
before(() => (TLS = makeCert(ROOT)));

const BACKEND = `import http from 'node:http'; import fs from 'node:fs';
const [port, version, build, masterFile, pidFile] = process.argv.slice(2);
fs.writeFileSync(pidFile, String(process.pid));
http.createServer((q, r) => {
  if (q.url !== '/healthz') return void (r.writeHead(404), r.end());
  r.writeHead(200, { 'content-type': 'application/json' });
  r.end(JSON.stringify({ ok: true, runtime: 'native', version, build, master: fs.readFileSync(masterFile, 'utf8').trim() }));
}).listen(Number(port), '127.0.0.1');
`;
// kriya-native.ps1 (fake): stop = end the backend; start = start it from this app folder's BUILD_ID.
/** Put-Back, with the checksum it uses. */
const putBack = () => ['Get-Sum', 'Put-Back'].map((n) => fs.readFileSync(SCRIPT, 'utf8').replaceAll('\r\n', '\n').match(new RegExp(`^function ${n}\\b[\\s\\S]*?^\\}`, 'm'))![0]).join('\n');
const NATIVE_PS1 = `param([Parameter(Position=0)][string]$Action, [string]$AppRoot, [string]$Name, [string]$Data, [switch]$NoWait)
Add-Content -LiteralPath $env:FAKE_CALLS -Value "kriya-native $Action -AppRoot $AppRoot$(if ($Data) { " -Data $Data" })"
$pidf = Join-Path $env:FAKE_DIR 'backend.pid'
if ($Action -eq 'stop' -and (Test-Path $pidf)) { Stop-Process -Id ([int](Get-Content $pidf)) -Force -ErrorAction SilentlyContinue }
if ($Action -eq 'start') { $b = (Get-Content (Join-Path $AppRoot 'BUILD_ID') -Raw).Trim(); Start-Process -FilePath $env:FAKE_NODE -ArgumentList @($env:FAKE_BACKEND, $env:FAKE_PORT, ($b -split '\\+')[0], $b, $env:FAKE_MASTER, $pidf) -RedirectStandardOutput (Join-Path $env:FAKE_DIR 'be.out') -RedirectStandardError (Join-Path $env:FAKE_DIR 'be.err') }
`;
const SHELL_EXE = (build: string) => `#!/bin/sh\nprintf '%s start build ${build}\\n' "$$" >> "$FAKE_SHELL_LOG"\ntrap 'printf "%s stopped\\n" "$$" >> "$FAKE_SHELL_LOG"; exit 0' TERM\nwhile :; do sleep 0.2; done\n`;

/** An installed Kriya One ({app}: app\, shell\, runtime\, bin\) of that build. */
function appTree(dir: string, build: string, backup = false) {
  for (const d of ['app/server', 'app/deploy/one', 'shell', 'runtime/node', 'bin']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app', 'server', 'main.ts'), '');
  fs.writeFileSync(path.join(dir, 'app', 'BUILD_ID'), `${build}\r\n`);
  fs.writeFileSync(path.join(dir, 'app', 'package.json'), JSON.stringify({ version: build.split('+')[0] }));
  fs.writeFileSync(path.join(dir, 'app', 'deploy', 'one', 'kriya-native.ps1'), NATIVE_PS1);
  fs.writeFileSync(path.join(dir, 'shell', 'KriyaOne.exe'), SHELL_EXE(build), { mode: 0o755 });
  fs.rmSync(path.join(dir, 'runtime', 'node', 'node.exe'), { force: true }); // never write through a symlink made below
  fs.writeFileSync(path.join(dir, 'runtime', 'node', 'node.exe'), 'MZ');
  if (backup) {
    // NAT-UPDBACKUP1: the real light backup CLI, run by this machine's Node.js standing in for runtime\node\node.exe
    fs.copyFileSync(path.join(REPO, 'server', 'updatebackup.mjs'), path.join(dir, 'app', 'server', 'updatebackup.mjs'));
    fs.rmSync(path.join(dir, 'runtime', 'node', 'node.exe'));
    fs.symlinkSync(NODE, path.join(dir, 'runtime', 'node', 'node.exe'));
  }
  return dir;
}

/** KriyaOne-Setup-<v>-x64-unsigned.exe (fake): kriya-one-native.iss's steps, with the new app as its payload. */
function setupExe(file: string, build: string, backup = false) {
  const src = appTree(path.join(ROOT, `payload-${build.split('+')[0]}${backup ? '-b' : ''}`), build, backup);
  const tgz = spawnSync('tar', ['-czf', '-', '-C', src, 'app', 'shell'], { maxBuffer: 64 << 20 }).stdout;
  const head = `#!/bin/sh
printf 'setup %s\\n' "$*" >> "$FAKE_CALLS"
[ -f "$FAKE_DIR/backend.pid" ] && kill "$(cat "$FAKE_DIR/backend.pid")" 2>/dev/null; sleep 0.2
n=$(awk '/^__PAYLOAD__$/ { print NR + 1; exit }' "$0")
tail -n +"$n" "$0" | tar -xzf - -C "$KRIYA_APP_DIR" || exit 2
[ ! -f "$FAKE_DIR/SLOW" ] || { sleep 2; if pgrep -f "$KRIYA_APP_DIR/shell/KriyaOne.exe" >/dev/null; then : > "$KRIYA_APP_DIR/unfinished"; exit 5; fi; }
b=$(tr -d '\\r\\n' < "$KRIYA_APP_DIR/app/BUILD_ID")
[ ! -f "$FAKE_DIR/BROKEN" ] || [ ! -d "$FAKE_PREFS_DIR" ] || echo 'MIGRATED by 0.5.0' > "$FAKE_PREFS_DIR/prefs.md"
[ -f "$FAKE_DIR/BROKEN" ] || nohup "$FAKE_NODE" "$FAKE_BACKEND" "$FAKE_PORT" "\${b%%+*}" "$b" "$FAKE_MASTER" "$FAKE_DIR/backend.pid" >/dev/null 2>&1 &
exit 0
__PAYLOAD__
`;
  fs.writeFileSync(file, Buffer.concat([Buffer.from(head), tgz]), { mode: 0o755 });
}

function release(dir: string, { tamper = false, backup = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const exe = 'KriyaOne-Setup-0.5.0-x64-unsigned.exe';
  setupExe(path.join(dir, exe), B2, backup);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, exe))).digest('hex');
  if (tamper) fs.appendFileSync(path.join(dir, exe), 'x');
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version: '0.5.0', assets: {} }));
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${sha}  ${exe}\n${'3'.repeat(64)}  latest.json\n`);
  return { exe, sha };
}

async function pc(name: string, { broken = false, installed = B1, backup = false } = {}) {
  const dir = path.join(ROOT, `pc-${name}`);
  const app = appTree(path.join(dir, 'Local', 'Kriya', 'One'), installed, backup);
  const inst = path.join(dir, 'Kriya', 'assistant');
  fs.mkdirSync(inst, { recursive: true });
  const prefsDir = path.join(inst, 'agent', 'master', 'memory');
  if (backup) {
    fs.mkdirSync(prefsDir, { recursive: true });
    fs.writeFileSync(path.join(prefsDir, 'prefs.md'), 'likes short answers\n');
  }
  const port = await freePort(2);
  fs.writeFileSync(path.join(inst, 'kriya-one.env'), `KRIYA_ONE_PORT=${port}\r\n`);
  const f = (n: string) => path.join(dir, n);
  fs.writeFileSync(f('backend.mjs'), BACKEND);
  fs.writeFileSync(f('master'), 'idle');
  fs.writeFileSync(f('calls.log'), '');
  fs.writeFileSync(f('shell.log'), '');
  if (broken) fs.writeFileSync(f('BROKEN'), '');
  const env = { FAKE_DIR: dir, FAKE_CALLS: f('calls.log'), FAKE_NODE: NODE, FAKE_BACKEND: f('backend.mjs'), FAKE_PORT: String(port), FAKE_MASTER: f('master'), FAKE_SHELL_LOG: f('shell.log'), FAKE_PREFS_DIR: prefsDir, KRIYA_APP_DIR: app };
  const be = spawn(NODE, [f('backend.mjs'), String(port), installed.split('+')[0], installed, f('master'), f('backend.pid')], { stdio: 'ignore', detached: true });
  kids.add(be);
  const sh = spawn(path.join(app, 'shell', 'KriyaOne.exe'), [], { stdio: 'ignore', detached: true, env: { ...process.env, ...env } });
  kids.add(sh);
  const t0 = Date.now();
  while (!(await build(port)) || !fs.readFileSync(f('shell.log'), 'utf8')) {
    assert.ok(Date.now() - t0 < 10_000);
    await new Promise((r) => setTimeout(r, 100));
  }
  return { dir, app, inst, port, env, f, oldShell: sh.pid! };
}
async function build(port: number) {
  try {
    return ((await (await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) })).json()) as { build: string }).build;
  } catch {
    return '';
  }
}

function install(m: Awaited<ReturnType<typeof pc>>, ch: { base: string }, env: Record<string, string> = {}, extra: string[] = []) {
  const copy = path.join(m.dir, 'install-app.ps1');
  fs.copyFileSync(SCRIPT, copy);
  const progress = m.f('progress.jsonl');
  return new Promise<{ code: number; out: string; err: string; progress: any[] }>((resolve) => {
    const c = spawn(PWSH!, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', copy, '-Progress', progress, ...extra], {
      env: {
        PATH: process.env.PATH,
        HOME: m.dir,
        LOCALAPPDATA: path.join(m.dir, 'Local'),
        USERPROFILE: m.dir,
        KRIYA_NATIVE_OS: 'Windows',
        KRIYA_CHANNEL: `${ch.base}/ch`,
        CURL_CA_BUNDLE: TLS.certFile,
        KRIYA_POLL_S: '0.2',
        KRIYA_HEALTH_TIMEOUT_S: '10',
        ...m.env,
        ...env,
      },
    });
    kids.add(c);
    let out = '';
    let err = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (err += d));
    c.on('exit', (code) => resolve({ code: code ?? -1, out, err, progress: fs.existsSync(progress) ? fs.readFileSync(progress, 'utf8').replace(/^\uFEFF/, '').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [] }));
  });
}
const buildAt = (app: string) => fs.readFileSync(path.join(app, 'app', 'BUILD_ID'), 'utf8').trim();
const running = (app: string) => spawnSync('pgrep', ['-f', `${app.replace(/[.]/g, '\\.')}/shell/KriyaOne\\.exe`], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).map(Number);

describe('NAT-UPG3 install-app.ps1 (PowerShell 7 here; Windows PowerShell 5.1 on the PC)', { skip: !PWSH && 'no pwsh' }, () => {
  test('over a running Kriya One: waits for the reply, keeps a copy, Setup silently, new app opened, healthy, copy removed', { timeout: 90_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-up'), TLS);
    const rel = release(path.join(ROOT, 'rel-up'));
    const m = await pc('up');
    try {
      fs.writeFileSync(m.f('master'), 'working');
      const job = install(m, ch);
      const t0 = Date.now();
      while (!fs.existsSync(m.f('progress.jsonl')) || !/"phase":"turn"/.test(fs.readFileSync(m.f('progress.jsonl'), 'utf8'))) {
        assert.ok(Date.now() - t0 < 30_000, 'it waits for the reply');
        await new Promise((r) => setTimeout(r, 100));
      }
      await new Promise((r) => setTimeout(r, 1000));
      assert.equal(fs.readFileSync(m.f('calls.log'), 'utf8'), '', 'Setup has not run mid-reply');
      fs.writeFileSync(m.f('master'), 'idle');
      const r = await job;
      assert.equal(r.code, 0, r.err + r.out);
      assert.match(fs.readFileSync(m.f('calls.log'), 'utf8'), /^setup \/VERYSILENT \/SUPPRESSMSGBOXES \/NORESTART \/NOCANCEL \/LOG=.*setup-0\.5\.0\.log$/m);
      assert.equal(buildAt(m.app), B2);
      assert.equal(await build(m.port), B2, 'the new server answers');
      const sl = fs.readFileSync(m.f('shell.log'), 'utf8');
      assert.throws(() => process.kill(m.oldShell, 0), 'the old window was closed (Stop-Process) before Setup');
      assert.match(sl, new RegExp(`^\\d+ start build ${B2.replace(/[.+]/g, '\\$&')}$`, 'm'), 'the new window opened');
      for (const p of running(m.app)) pids.add(p);
      assert.ok(!fs.existsSync(`${m.app}.rollback`), 'the kept copy is removed once healthy');
      assert.equal(JSON.parse(fs.readFileSync(path.join(m.inst, 'update', 'last.json'), 'utf8').replace(/^\uFEFF/, '')).status, 'ok');
      const phases = r.progress.map((p) => p.phase).filter((p, i, a) => a.indexOf(p) === i);
      assert.deepEqual(phases, ['check', 'download', 'verify', 'trust', 'turn', 'backup', 'install', 'restart', 'health', 'done']);
      assert.ok(ch.reqs.some((q) => q.url === `/ch/${rel.exe}`));
    } finally {
      ch.close();
    }
  });

  test('a Setup whose SHA-256 is not the release\'s is refused: never unblocked, never run', { timeout: 60_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-bad-sha'), TLS);
    release(path.join(ROOT, 'rel-bad-sha'), { tamper: true });
    const m = await pc('badsha');
    try {
      const r = await install(m, ch);
      assert.notEqual(r.code, 0);
      assert.match(r.err + r.out, /the download's SHA-256 doesn't match the release's SHA256SUMS: nothing was installed/);
      assert.equal(fs.readFileSync(m.f('calls.log'), 'utf8'), '');
      assert.equal(buildAt(m.app), B1);
      assert.ok(!r.progress.some((p) => p.phase === 'trust'));
      for (const p of running(m.app)) pids.add(p);
    } finally {
      ch.close();
    }
  });

  test('the new version does not come up healthy → the kept copy is put back, the old server and window restarted', { timeout: 90_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-broken'), TLS);
    release(path.join(ROOT, 'rel-broken'));
    const m = await pc('broken', { broken: true });
    try {
      const r = await install(m, ch, { KRIYA_HEALTH_TIMEOUT_S: '4' });
      assert.notEqual(r.code, 0);
      assert.match(r.err + r.out, /Kriya One 0\.5\.0 didn't start \(its server did not answer as build .* within 4 s\)\. The previous version \(0\.4\.19\) is back; your data was not touched\./);
      assert.equal(buildAt(m.app), B1, 'the old app is back');
      assert.equal(await build(m.port), B1, 'the old server answers (kriya-native.ps1 start from the restored app)');
      assert.match(fs.readFileSync(m.f('calls.log'), 'utf8'), /^kriya-native stop -AppRoot .*\nkriya-native start -AppRoot /m);
      assert.equal(JSON.parse(fs.readFileSync(path.join(m.inst, 'update', 'last.json'), 'utf8').replace(/^\uFEFF/, '')).status, 'rolled_back');
      assert.ok(!fs.existsSync(`${m.app}.rollback`));
      await new Promise((res) => setTimeout(res, 500));
      assert.match(fs.readFileSync(m.f('shell.log'), 'utf8'), new RegExp(`\\n\\d+ start build ${B1.replace(/[.+]/g, '\\$&')}\\n?$`), 'the old window is back');
      for (const p of running(m.app)) pids.add(p);
    } finally {
      ch.close();
    }
  });

  // specs/appUpdater.qnt RollbackRestores: a run cut short after Setup, before its new version answered.
  test('an update cut short (a whole kept copy left): the next run puts the checked version back first; a half-made copy is only removed', { timeout: 90_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-cut'), TLS);
    release(path.join(ROOT, 'rel-cut'));
    const m = await pc('cut', { broken: true, installed: B2 });
    appTree(`${m.app}.rollback`, B1);
    for (const d of ['runtime', 'bin']) fs.rmSync(path.join(`${m.app}.rollback`, d), { recursive: true });
    fs.writeFileSync(path.join(`${m.app}.rollback`, '.complete'), B1);
    try {
      const r = await install(m, ch, { KRIYA_HEALTH_TIMEOUT_S: '4' });
      assert.equal(r.progress[0].phase, 'recover');
      assert.doesNotMatch(r.out, /already installed/);
      assert.notEqual(r.code, 0, 'then 0.5.0 is installed again, checked, and does not answer');
      assert.match(r.err + r.out, /The previous version \(0\.4\.19\) is back/);
      assert.equal(buildAt(m.app), B1);
      assert.equal(await build(m.port), B1);
      assert.ok(!fs.existsSync(`${m.app}.rollback`));
      for (const p of running(m.app)) pids.add(p);
    } finally {
      ch.close();
    }
    const ch2 = await channel(path.join(ROOT, 'rel-cut2'), TLS);
    release(path.join(ROOT, 'rel-cut2'));
    const m2 = await pc('half');
    appTree(`${m2.app}.rollback`, '0.4.1+000000000000.20260101T000000Z'); // no .complete: the copy was cut short
    try {
      const r = await install(m2, ch2);
      assert.equal(r.code, 0, r.err + r.out);
      assert.ok(!r.progress.some((p) => p.phase === 'recover'), 'a half-made copy is never put back');
      assert.equal(buildAt(m2.app), B2);
      for (const p of running(m2.app)) pids.add(p);
    } finally {
      ch2.close();
    }
  });

  test('same version installed: nothing downloaded; a redirect to another host is refused', { timeout: 60_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-same'), TLS);
    release(path.join(ROOT, 'rel-same'));
    const m = await pc('same', { installed: B2 });
    try {
      const r = await install(m, ch);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /Kriya One 0\.5\.0 is already installed/);
      assert.ok(!ch.reqs.some((q) => q.url.endsWith('.exe')));
      const red = await install(m, ch, { KRIYA_CHANNEL: `${ch.base}/other` });
      assert.notEqual(red.code, 0);
      assert.match(red.err + red.out, /refused https:\/\/localhost:\d+\/ch\/latest\.json: Kriya downloads only over HTTPS from its release hosts/);
      for (const p of running(m.app)) pids.add(p);
    } finally {
      ch.close();
    }
  });

  test('spaces in user profile (Ann Example PC) & empty 0-byte BUILD_ID install cleanly under StrictMode', { timeout: 90_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-spaces'), TLS);
    release(path.join(ROOT, 'rel-spaces'));
    const m = await pc('Ann Example PC');
    fs.writeFileSync(path.join(m.app, 'app', 'BUILD_ID'), '');
    try {
      const r = await install(m, ch);
      assert.equal(r.code, 0, r.err + r.out);
      assert.equal(buildAt(m.app), B2);
      assert.equal(await build(m.port), B2);
      assert.doesNotMatch(r.err + r.out, /null-valued expression|cannot be found on this object/i);
      for (const p of running(m.app)) pids.add(p);
    } finally {
      ch.close();
    }
  });

  // NAT-UPDBACKUP1: a light backup before Setup; after a good update {app}.previous is kept; -Rollback puts the previous
  // app AND that backup back; a version that does not come up has its data put back too.
  test('NAT-UPDBACKUP1: light backup before Setup; -Rollback restores the previous app and the data together', { timeout: 120_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-lb'), TLS);
    release(path.join(ROOT, 'rel-lb'), { backup: true });
    const m = await pc('lb', { backup: true });
    const prefs = path.join(m.inst, 'agent', 'master', 'memory', 'prefs.md');
    try {
      const r = await install(m, ch);
      assert.equal(r.code, 0, r.err + r.out);
      assert.equal(buildAt(m.app), B2);
      const ids = fs.readdirSync(path.join(m.inst, 'update-backups'));
      assert.equal(ids.length, 1);
      const b = JSON.parse(fs.readFileSync(path.join(m.inst, 'update-backups', ids[0]!, 'manifest.json'), 'utf8'));
      assert.deepEqual([b.fromVersion, b.toVersion, b.fromApp], ['0.4.19', '0.5.0', `${m.app}.previous`]);
      assert.ok(r.progress.findIndex((p) => /light backup/.test(p.text)) < r.progress.findIndex((p) => p.phase === 'install'));
      assert.equal(buildAt(`${m.app}.previous`), B1, 'the previous app is kept');
      assert.ok(!fs.existsSync(`${m.app}.rollback`));
      assert.match(r.progress.at(-1).text, /A light backup of your data from before the update is in/);
      for (const p of running(m.app)) pids.add(p);
      fs.writeFileSync(prefs, 'MIGRATED by 0.5.0\n');
      fs.rmSync(m.f('progress.jsonl'), { force: true });
      const rb = await install(m, ch, {}, ['-Rollback']);
      assert.equal(rb.code, 0, rb.err + rb.out);
      assert.equal(buildAt(m.app), B1, 'the previous app is back');
      assert.equal(fs.readFileSync(prefs, 'utf8'), 'likes short answers\n', 'and the data with it');
      assert.equal(await build(m.port), B1);
      assert.ok(!fs.existsSync(`${m.app}.previous`));
      assert.equal(JSON.parse(fs.readFileSync(path.join(m.inst, 'update', 'last.json'), 'utf8').replace(/^\uFEFF/, '')).status, 'rolled_back');
      assert.match(rb.progress.at(-1).text, /Rolled back: Kriya One 0\.4\.19 is back/);
      for (const p of running(m.app)) pids.add(p);
      const again = await install(m, ch, {}, ['-Rollback']);
      assert.notEqual(again.code, 0);
      assert.match(again.err + again.out, /no previous version of Kriya One is kept/);
    } finally {
      ch.close();
    }
  });

  // 2 Jan 2027, Windows 11: a file in use kept the folder, and the old version landed inside it (app\\app).
  // Here a folder nobody may change stands for a file in use.
  test('-Rollback with a file in use: the previous version goes into its folder, not inside it', { timeout: 90_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-busy'), TLS);
    release(path.join(ROOT, 'rel-busy'), { backup: true });
    const m = await pc('busy', { backup: true });
    const busy = path.join(m.app, 'app', 'tools');
    try {
      const r = await install(m, ch);
      assert.equal(r.code, 0, r.err + r.out);
      for (const p of running(m.app)) pids.add(p);
      fs.mkdirSync(busy, { recursive: true });
      fs.writeFileSync(path.join(busy, 'in-use'), '');
      fs.chmodSync(busy, 0o555);
      const rb = await install(m, ch, { KRIYA_HEALTH_TIMEOUT_S: '8' }, ['-Rollback']);
      assert.equal(rb.code, 0, rb.err + rb.out);
      assert.ok(!fs.existsSync(path.join(m.app, 'app', 'app')), 'not inside');
      assert.equal(buildAt(m.app), B1);
      assert.equal(await build(m.port), B1);
      for (const p of running(m.app)) pids.add(p);
    } finally {
      fs.chmodSync(busy, 0o755);
      ch.close();
    }
  });

  // GitHub's Windows, 2 Jan 2027: the window of 0.5.14's installer was still open. Its stand-in does what that one does
  // when Kriya stops: it opens Kriya again and removes the kept copy; Setup then finds a file in use (code 5).
  test('the window of an older installer is still open: the update works, and it does not open Kriya in the middle', { timeout: 90_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-oldwin'), TLS);
    release(path.join(ROOT, 'rel-oldwin'));
    const m = await pc('oldwin');
    fs.writeFileSync(m.f('SLOW'), '');
    fs.writeFileSync(m.f('old.ps1'), `$t = Join-Path '${m.dir}/Local/Kriya/updates' ".run-$PID"; $null = New-Item -ItemType Directory -Force $t; Set-Content (Join-Path $t 'KriyaOne-Setup-0.4.19-x64-unsigned.exe') x
$b = [int](Get-Content '${m.f('backend.pid')}'); Set-Content '${m.f('old.ready')}' 1
while (Get-Process -Id $b -ErrorAction SilentlyContinue | Where-Object { -not $_.HasExited }) { Start-Sleep -Milliseconds 50 }
Start-Process '${m.app}/shell/KriyaOne.exe'; Remove-Item -Recurse -Force '${m.app}.rollback'; Start-Sleep 60`);
    const old = spawn(PWSH!, ['-NoProfile', '-NonInteractive', '-File', m.f('old.ps1')], { stdio: 'ignore', env: { ...process.env, ...m.env } });
    kids.add(old);
    try {
      while (!fs.existsSync(m.f('old.ready'))) await new Promise((r) => setTimeout(r, 50));
      const r = await install(m, ch);
      for (const p of running(m.app)) pids.add(p);
      assert.equal(r.code, 0, r.err + r.out);
      assert.match(r.out, /Closing the window of an earlier installer/);
      assert.equal(await build(m.port), B2);
      assert.equal(fs.readFileSync(m.f('shell.log'), 'utf8').split('\n').filter((l) => / start build 0\.4/.test(l)).length, 1, 'the old window opened once, before the update');
    } finally {
      ch.close();
    }
  });

  test('half an installation with the new version’s number is repaired by the same line, and the data stays', { timeout: 90_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-mixed'), TLS);
    release(path.join(ROOT, 'rel-mixed'), { backup: true });
    const m = await pc('mixed', { installed: B2, backup: true });
    process.kill(Number(fs.readFileSync(m.f('backend.pid'), 'utf8')), 'SIGKILL'); // it does not start any more
    fs.writeFileSync(path.join(m.app, 'unfinished'), '');
    fs.rmSync(path.join(m.app, 'app', 'server'), { recursive: true });
    fs.rmSync(path.join(m.app, 'runtime', 'node', 'node.exe'));
    try {
      const r = await install(m, ch);
      for (const p of running(m.app)) pids.add(p);
      assert.equal(r.code, 0, r.err + r.out);
      assert.doesNotMatch(r.out, /already installed/);
      assert.ok(fs.existsSync(path.join(m.app, 'app', 'server', 'main.ts')));
      assert.equal(await build(m.port), B2);
      assert.equal(fs.readFileSync(path.join(m.inst, 'agent', 'master', 'memory', 'prefs.md'), 'utf8'), 'likes short answers\n');
      for (const f of [path.join(m.app, 'unfinished'), `${m.app}.rollback`, `${m.app}.previous`]) assert.ok(!fs.existsSync(f), f);
    } finally {
      ch.close();
    }
  });

  test('a repair that fails leaves the mark: the next run repairs again, and does not say "already installed"', { timeout: 90_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-mixed2'), TLS);
    release(path.join(ROOT, 'rel-mixed2'), { backup: true });
    const m = await pc('mixed2', { installed: B2, backup: true });
    process.kill(Number(fs.readFileSync(m.f('backend.pid'), 'utf8')), 'SIGKILL');
    fs.writeFileSync(path.join(m.app, 'unfinished'), '');
    fs.writeFileSync(m.f('BROKEN'), '');
    try {
      const r = await install(m, ch, { KRIYA_HEALTH_TIMEOUT_S: '3' });
      for (const p of running(m.app)) pids.add(p);
      assert.notEqual(r.code, 0, r.out);
      assert.ok(fs.existsSync(path.join(m.app, 'unfinished')), 'still known as half an installation');
      fs.rmSync(m.f('BROKEN'));
      const again = await install(m, ch);
      for (const p of running(m.app)) pids.add(p);
      assert.equal(again.code, 0, again.err + again.out);
      assert.doesNotMatch(again.out, /already installed/);
      assert.equal(await build(m.port), B2);
      assert.ok(!fs.existsSync(path.join(m.app, 'unfinished')));
    } finally {
      ch.close();
    }
  });

  // The log of GitHub's Windows, 2 Jan 2027: Copy-Item ended the whole roll back at app\\LICENSE, open in another program.
  // A real lock here (.NET keeps one on Linux too), in a folder nobody may change, so that the file can't be removed.
  for (const same of [true, false]) {
    test(`-Rollback while another program has a file open, ${same ? 'the same in both versions: all is back' : 'another one in each version: it says which, and goes on later'}`, { timeout: 90_000 }, async () => {
      const name = same ? 'held' : 'held2';
      const ch = await channel(path.join(ROOT, `rel-${name}`), TLS);
      release(path.join(ROOT, `rel-${name}`), { backup: true });
      const m = await pc(name, { backup: true });
      const prefs = path.join(m.inst, 'agent', 'master', 'memory', 'prefs.md');
      const held = path.join(m.app, 'app', 'legal', 'LICENSE');
      const kept = `${m.app}.previous/app/legal/LICENSE`;
      let hold: ChildProcess | undefined;
      try {
        const r = await install(m, ch);
        assert.equal(r.code, 0, r.err + r.out);
        for (const p of running(m.app)) pids.add(p);
        for (const f of [held, kept]) {
          fs.mkdirSync(path.dirname(f), { recursive: true });
          fs.writeFileSync(f, same || f === kept ? 'old' : 'new');
        }
        hold = spawn(PWSH!, ['-NoProfile', '-NonInteractive', '-Command', `$s = [IO.File]::Open('${held}', 'Open', 'Read', 'Read'); Set-Content '${m.f('held')}' 1; Start-Sleep 120`], { stdio: 'ignore' });
        kids.add(hold);
        while (!fs.existsSync(m.f('held'))) await new Promise((res) => setTimeout(res, 50));
        fs.chmodSync(path.dirname(held), 0o555);
        fs.writeFileSync(prefs, 'MIGRATED by 0.5.0\n');
        const rb = await install(m, ch, {}, ['-Rollback']);
        for (const p of running(m.app)) pids.add(p);
        assert.equal(await build(m.port), B1, rb.err + rb.out);
        assert.equal(fs.readFileSync(prefs, 'utf8'), 'likes short answers\n');
        if (same) {
          assert.equal(rb.code, 0, rb.err + rb.out);
          assert.ok(!fs.existsSync(`${m.app}.previous`));
          return;
        }
        assert.notEqual(rb.code, 0);
        assert.match((rb.err + rb.out).replace(/\s+/g, ''), /anotherprogramuses1file\(s\)ofKriyaOne,thefirstis\S*LICENSE/);
        assert.ok(fs.existsSync(`${m.app}.previous/app/BUILD_ID`), 'the whole copy stays');
        hold.kill('SIGKILL');
        fs.chmodSync(path.dirname(held), 0o755);
        fs.writeFileSync(prefs, 'written since\n');
        const again = await install(m, ch, {}, ['-Rollback']);
        for (const p of running(m.app)) pids.add(p);
        assert.equal(again.code, 0, again.err + again.out);
        assert.equal(fs.readFileSync(held, 'utf8'), 'old');
        assert.equal(fs.readFileSync(prefs, 'utf8'), 'written since\n', 'the data is not put back twice');
        assert.ok(!fs.existsSync(`${m.app}.previous`) && !fs.existsSync(path.join(m.app, 'unfinished')));
      } finally {
        hold?.kill('SIGKILL');
        fs.chmodSync(path.dirname(held), 0o755);
        ch.close();
      }
    });
  }

  // Windows PowerShell 5.1 ends the script for a file in use (the lines of GitHub's log: "Copy-Item : The process cannot
  // access the file … LICENSE"), although -ErrorAction says to go on; PowerShell 7 does not. Here Copy-Item is as in 5.1.
  test('a file in use stops only itself in Windows PowerShell 5.1 too: the other files come after it', () => {
    const dir = path.join(ROOT, 'putback51');
    const [app, keep] = [path.join(dir, 'One'), path.join(dir, 'One.previous')];
    for (const d of [app, keep]) {
      fs.mkdirSync(path.join(d, 'app', 'a-held'), { recursive: true });
      fs.writeFileSync(path.join(d, 'app', 'a-held', 'LICENSE'), 'the same');
    }
    for (const f of ['app/VERSION', 'shell/main.mjs']) {
      fs.mkdirSync(path.dirname(path.join(keep, f)), { recursive: true });
      fs.writeFileSync(path.join(keep, f), 'old');
    }
    const fn = putBack();
    fs.writeFileSync(path.join(dir, 'run.ps1'), `$ErrorActionPreference = 'Stop'
function Copy-Item { [CmdletBinding()] param([Parameter(ValueFromPipelineByPropertyName)][Alias('PSPath')][string]$LiteralPath, [string]$Destination, [switch]$Recurse, [switch]$Force)
  process { if ("$LiteralPath$Destination" -match 'a-held') { $PSCmdlet.ThrowTerminatingError([Management.Automation.ErrorRecord]::new([IO.IOException]::new('in use'), 'x', 'NotSpecified', $null)) }; Microsoft.PowerShell.Management\\Copy-Item -LiteralPath $LiteralPath -Destination $Destination -Recurse:$Recurse -Force:$Force } }
function Get-FileHash { throw 'started from PowerShell 7, 5.1 may not find this command: its module path is the other one' }
$AppDir = '${app}'; $Keep = '${keep}'; $Parts = @('app', 'shell')
${fn}
Put-Back`);
    fs.chmodSync(path.join(app, 'app', 'a-held'), 0o555);
    try {
      const r = spawnSync(PWSH!, ['-NoProfile', '-NonInteractive', '-File', path.join(dir, 'run.ps1')], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      for (const f of ['app/VERSION', 'shell/main.mjs']) assert.equal(fs.readFileSync(path.join(app, f), 'utf8'), 'old', f);
      assert.ok(!fs.existsSync(keep));
    } finally {
      fs.chmodSync(path.join(app, 'app', 'a-held'), 0o755);
    }
  });

  test('what can’t all be put back is not thrown away: the kept copy stays until it is whole', () => {
    const dir = path.join(ROOT, 'putback');
    const [app, keep] = [path.join(dir, 'One'), path.join(dir, 'One.rollback')];
    for (const d of [app, keep]) fs.mkdirSync(path.join(d, 'app', 'tools'), { recursive: true });
    fs.writeFileSync(path.join(app, 'app', 'tools', 'in-use'), '');
    fs.writeFileSync(path.join(keep, 'app', 'tools', 'needed.mjs'), 'old');
    fs.writeFileSync(path.join(keep, 'app', 'BUILD_ID'), 'old');
    const fn = putBack();
    fs.writeFileSync(path.join(dir, 'run.ps1'), `$ErrorActionPreference = 'Stop'\n$AppDir = '${app}'; $Keep = '${keep}'; $Parts = @('app')\n${fn}\nPut-Back`);
    const run = () => spawnSync(PWSH!, ['-NoProfile', '-NonInteractive', '-File', path.join(dir, 'run.ps1')], { encoding: 'utf8' });
    fs.chmodSync(path.join(app, 'app', 'tools'), 0o555);
    try {
      run();
      assert.equal(fs.readFileSync(path.join(app, 'app', 'BUILD_ID'), 'utf8'), 'old');
      assert.ok(fs.existsSync(path.join(keep, 'app', 'tools', 'needed.mjs')), 'the only copy of it');
    } finally {
      fs.chmodSync(path.join(app, 'app', 'tools'), 0o755);
    }
    run();
    assert.equal(fs.readFileSync(path.join(app, 'app', 'tools', 'needed.mjs'), 'utf8'), 'old', 'the next run does it');
    assert.ok(!fs.existsSync(keep));
  });

  // GitHub's Windows computer (2 Jan 2027): its temporary folder is written RUNNER~1, and Windows gave the long name. Here: a path with `..`.
  test('all is back although a file is in use: the kept copy goes, also when its folder can be written in two ways', () => {
    const dir = path.join(ROOT, 'putback2');
    const [app, keep] = [path.join(dir, 'One'), path.join(dir, 'One.rollback')];
    for (const d of [app, keep]) fs.mkdirSync(path.join(d, 'app', 'tools'), { recursive: true });
    const busy = path.join(app, 'app', 'tools', 'busy');
    fs.mkdirSync(busy);
    fs.writeFileSync(path.join(busy, 'in-use'), '');
    fs.writeFileSync(path.join(keep, 'app', 'tools', 'needed.mjs'), 'old');
    const fn = putBack();
    fs.writeFileSync(path.join(dir, 'run.ps1'), `$ErrorActionPreference = 'Stop'\n$AppDir = '${app}'; $Keep = '${dir}/One/../One.rollback'; $Parts = @('app')\n${fn}\nPut-Back`);
    fs.chmodSync(busy, 0o555);
    try {
      const r = spawnSync(PWSH!, ['-NoProfile', '-NonInteractive', '-File', path.join(dir, 'run.ps1')], { encoding: 'utf8' });
      assert.equal(fs.readFileSync(path.join(app, 'app', 'tools', 'needed.mjs'), 'utf8'), 'old', r.stderr);
      assert.ok(!fs.existsSync(path.join(app, 'app', 'app')));
      assert.ok(!fs.existsSync(keep), `the kept copy ${r.stderr}`);
    } finally {
      fs.chmodSync(busy, 0o755);
    }
  });

  // The command Setup runs to end the web browser's helper: a Windows account may be called O'Brien.
  test('Setup’s own PowerShell command has no path inside its text', () => {
    const iss = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'windows', 'kriya-one-native.iss'), 'utf8').replaceAll('\r\n', '\n');
    const cmd = iss.match(/-Command "(\$f = New-Object[\s\S]*?)"',\n/)?.[1];
    assert.ok(cmd, 'the command');
    assert.doesNotMatch(cmd, /ExpandConstant/);
    const r = spawnSync(PWSH!, ['-NoProfile', '-NonInteractive', '-Command', `$e = $null; $null = [System.Management.Automation.Language.Parser]::ParseInput($env:CMD, [ref]$null, [ref]$e); $e.Count`], { encoding: 'utf8', env: { ...process.env, CMD: cmd.replaceAll("''", "'") } });
    assert.equal(r.stdout.trim(), '0', r.stdout + r.stderr);
  });

  test('NAT-UPDBACKUP1: a new version that does not come up: the app AND the data it migrated are put back', { timeout: 90_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-lb-broken'), TLS);
    release(path.join(ROOT, 'rel-lb-broken'), { backup: true });
    const m = await pc('lb-broken', { broken: true, backup: true });
    try {
      const r = await install(m, ch, { KRIYA_HEALTH_TIMEOUT_S: '4' });
      assert.notEqual(r.code, 0);
      assert.match(r.err + r.out, /The previous version \(0\.4\.19\) is back; your data is as it was before the update \(light backup \d{8}T\d{6}Z-0\.4\.19\)\./);
      assert.equal(fs.readFileSync(path.join(m.inst, 'agent', 'master', 'memory', 'prefs.md'), 'utf8'), 'likes short answers\n');
      assert.equal(buildAt(m.app), B1);
      assert.equal(await build(m.port), B1);
      assert.ok(!fs.existsSync(`${m.app}.previous`), 'nothing kept for a rollback that already happened');
      // (It was started with -Data "your data is as it was before the update …": a new, empty Kriya in a folder of that name.)
      assert.doesNotMatch(fs.readFileSync(m.f('calls.log'), 'utf8'), / -Data /, 'on the same data folder as before');
      await new Promise((res) => setTimeout(res, 500));
      for (const p of running(m.app)) pids.add(p);
    } finally {
      ch.close();
    }
  });

  test('statically: Unblock-File only after the hash check, Setup flags, curl.exe never follows a redirect itself', () => {
    const s = fs.readFileSync(SCRIPT, 'utf8');
    const hash = s.indexOf('if ((Get-Sum $part) -ne $Want) {');
    const unblock = s.indexOf('Unblock-File -LiteralPath $Setup');
    const run = s.indexOf("Invoke-Setup $Setup @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL'");
    assert.ok(hash > 0 && unblock > hash && run > unblock, 'hash → unblock → run');
    assert.match(s, /\$Pinned = @\('github\.com', 'objects\.githubusercontent\.com', 'release-assets\.githubusercontent\.com', 'getkriya\.in', 'kriya-ai\.web\.app'\)/);
    assert.ok(!/Invoke-WebRequest|DownloadFile/.test(s), 'every download goes through the pinned curl path');
    assert.match(s, /-ExecutionPolicy', 'Bypass', '-File', \$ps1/, 'kriya-native.ps1 runs in a child PowerShell (the machine policy may forbid scripts)');
    assert.ok(/^[\x00-\x7F]*$/.test(s), 'ASCII only: Windows PowerShell 5.1 reads a .ps1 without a BOM as ANSI');
  });
});

// NAT-INST1 (the founder's model, 12 Dec 13:02): Kriya One installs and updates with one line in Terminal,
//   curl -fsSL https://getkriya.in/install-app.sh | bash
// deploy/one/install-app.sh: the release's Mac app over HTTPS from pinned hosts only (no redirect elsewhere), its
// SHA-256 from the release's SHA256SUMS, the app inside checked, signed ad hoc and its quarantine cleared, a reply in
// progress waited for (NAT-UPG2), the app swapped in, the server and the window restarted from it, and the old copy put
// back if the new one is not healthy. (NAT-UPG3's Update button runs the same script, the copy inside the app.)
//
// Everything runs for real on Linux except what only macOS has: the bundles come from the real packager
// (scripts/package-macos-native.sh --no-electron), the channel is a real local HTTPS server (a self-signed CA in
// CURL_CA_BUNDLE), curl/sha256sum/unzip/pgrep are real, and the restart goes through the bundle's real kriya-launcher
// (--restart → launchctl kickstart -k, NAT-UPG2). Fakes on PATH stand in for launchctl (it restarts a fake backend
// from whatever bundle is installed), open (LaunchServices: activate the running app, else start it), codesign,
// xattr and ditto. The window is a small process: a shell as shipped (opening the app again only shows its window),
// or, once desktop/lib.mjs has NAT-UPG3 Part 1 (replaceWatcher), one running that REAL logic, which relaunches itself
// from the new copy when it is activated.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { freePort, tmpDir } from './harness.ts';
import { channel, makeCert } from './inst1-channel.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(REPO, 'deploy', 'one', 'install-app.sh');
const ROOT = tmpDir('kriya-upg3-app-');
const NODE = process.execPath;
const LIB = pathToFileURL(path.join(REPO, 'desktop', 'lib.mjs')).href;
/** NAT-UPG3 Part 1 in this checkout's shell: a window relaunches itself from the new copy (else it is asked to quit). */
const PART1 = typeof (await import(LIB)).replaceWatcher === 'function';
const B1 = '0.4.19+4cf8402a1b2c.20261212T101500Z';
const B2 = '0.5.0+9f00c0ffee12.20261212T121500Z';
/**
 * macOS: LaunchServices opens and activates an app by its bundle id (in.getkriya.one), so with the computer's own Kriya
 * One running, it, not the test's copy, gets activated (the real-Mac RC run). Then these tests are skipped. A Kriya One
 * window from a test's temp folder doesn't count.
 */
const REAL_APP_RUNNING = (() => {
  if (process.platform !== 'darwin') return false;
  const tmp = [fs.realpathSync(os.tmpdir()), os.tmpdir(), '/private/var/folders/', '/var/folders/', '/tmp/', '/private/tmp/'];
  const args = spawnSync('ps', ['-axo', 'args='], { encoding: 'utf8' }).stdout ?? '';
  const own = args.split('\n').filter((l) => l.includes('/Kriya One.app/Contents/MacOS/') && !tmp.some((t) => l.includes(t)));
  return own.length ? 'the computer\'s own Kriya One app is running: LaunchServices would activate it instead of the test\'s copy' : false;
})();
const kids = new Set<ChildProcess>();
const pidsToKill = new Set<number>();
after(() => {
  for (const k of kids) k.kill('SIGKILL');
  for (const p of pidsToKill) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {}
  }
});

// ---------------------------------------------------------------- the packaged apps (the real packager)
function pack(version: string, build: string): string {
  const out = path.join(ROOT, `pkg-${version}`);
  const r = spawnSync('bash', [path.join(REPO, 'scripts', 'package-macos-native.sh'), '--out', out, '--version', version, '--arch', 'arm64', '--no-electron', '--no-node-bundle', '--no-node-modules', '--no-tar', '--no-dmg'], {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, KRIYA_BUILD_ID: build },
  });
  assert.equal(r.status, 0, r.stderr);
  const app = path.join(out, 'Kriya One.app');
  // The window: instead of Electron, a process running the real Part 1 logic (desktop/lib.mjs).
  fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'KriyaOne'), `#!/bin/sh\nexec '${NODE}' '${path.join(ROOT, 'fake-shell.mjs')}' "$0"\n`, { mode: 0o755 });
  return app;
}

const FAKE_SHELL = `import fs from 'node:fs';
import { spawn } from 'node:child_process';
const lib = await import(${JSON.stringify(LIB)});
const exe = process.argv[2];
const root = exe.replace(/\\/Contents\\/MacOS\\/[^/]+$/, '');
const log = (m) => fs.appendFileSync(process.env.FAKE_SHELL_LOG, process.pid + ' ' + m + '\\n');
const preUpg3 = typeof lib.replaceWatcher !== 'function' || fs.existsSync(root + '/Contents/Resources/app/PRE_UPG3');
const w = preUpg3 ? null : lib.replaceWatcher({ root, platform: 'darwin' });
log('start build ' + fs.readFileSync(root + '/Contents/Resources/kriya/BUILD_ID', 'utf8').trim());
let busy = false;
async function check(why) {
  if (busy) return;
  const r = w.check();
  if (r.state === 'settling') return void setTimeout(() => check(why), lib.REPLACE_LIMITS.retryMs);
  if (r.state !== 'replaced') return log(why + ': ' + r.state);
  busy = true;
  log('replaced: ' + r.reason);
  const hz = process.env.FAKE_HZ;
  await lib.waitForTurn({ health: await lib.fetchHealth(hz), getHealth: () => lib.fetchHealth(hz), limits: { ...lib.UPGRADE_LIMITS, intervalMs: 200 }, log, tag: 'NAT-UPG3' });
  const plan = lib.relaunchPlan({ stamp: r.stamp, platform: 'darwin', execPath: exe, argv: [exe] });
  log('relaunch ' + plan.execPath);
  spawn(plan.execPath, plan.args, { detached: true, stdio: 'ignore' }).unref();
  process.exit(0);
}
process.on('SIGUSR2', () => (preUpg3 ? log('activate: only shows its window (a shell without NAT-UPG3 Part 1)') : check('activate')));
process.on('SIGTERM', () => (log('SIGTERM: quits'), process.exit(0)));
setInterval(() => {}, 1000);
`;

function release(dir: string, newApp: string, { tamper = false, omit = false, version = '0.5.0' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const zip = `Kriya-One-${version}-arm64-unsigned.zip`;
  const r = spawnSync('zip', ['-qry', path.join(dir, zip), 'Kriya One.app'], { cwd: path.dirname(newApp) });
  assert.equal(r.status, 0, String(r.stderr));
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, zip))).digest('hex');
  if (tamper) fs.appendFileSync(path.join(dir, zip), 'x'); // a byte changed on the way (or by whoever swapped the file)
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version, notes: 'test release', assets: {} }, null, 2));
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${'1'.repeat(64)}  install.sh\n${omit ? '' : `${sha}  ${zip}\n`}${'2'.repeat(64)}  latest.json\n`);
  return { zip, sha, size: fs.statSync(path.join(dir, zip)).size };
}

// ---------------------------------------------------------------- one Mac: /Applications, ~/Kriya, launchd, the window
async function mac(name: string, { oldApp, running = false, preUpg3 = false, broken = false }: { oldApp?: string; running?: boolean; preUpg3?: boolean; broken?: boolean } = {}) {
  const dir = path.join(ROOT, `mac-${name}`);
  const home = path.join(dir, 'home');
  const apps = path.join(dir, 'Applications');
  const bin = path.join(dir, 'bin');
  const kdir = path.join(home, 'Kriya');
  const inst = path.join(kdir, 'assistant');
  for (const d of [home, apps, bin, path.join(dir, 'LaunchAgents')]) fs.mkdirSync(d, { recursive: true });
  const port = await freePort(2);
  const calls = path.join(dir, 'calls.log');
  const shellLog = path.join(dir, 'shell.log');
  const masterFile = path.join(dir, 'master');
  fs.writeFileSync(masterFile, 'idle');
  fs.writeFileSync(calls, '');
  fs.writeFileSync(shellLog, '');
  const target = path.join(apps, 'Kriya One.app');
  if (oldApp) {
    fs.cpSync(oldApp, target, { recursive: true, verbatimSymlinks: true });
    if (preUpg3) fs.writeFileSync(path.join(target, 'Contents', 'Resources', 'app', 'PRE_UPG3'), '');
  }
  if (broken) fs.writeFileSync(path.join(dir, 'BROKEN'), '');
  const backend = path.join(dir, 'backend.mjs');
  fs.writeFileSync(
    backend,
    `import http from 'node:http'; import fs from 'node:fs';
const [port, version, build, masterFile, pidFile] = process.argv.slice(2);
fs.writeFileSync(pidFile, String(process.pid));
http.createServer((q, r) => {
  if (q.url !== '/healthz') return void (r.writeHead(404), r.end());
  r.writeHead(200, { 'content-type': 'application/json' });
  r.end(JSON.stringify({ ok: true, runtime: 'native', agent: null, version, build, master: fs.readFileSync(masterFile, 'utf8').trim(), app: 'x', appStale: false }));
}).listen(Number(port), '127.0.0.1');
`,
  );
  const sh = (file: string, body: string) => fs.writeFileSync(path.join(bin, file), `#!/bin/sh\n${body}`, { mode: 0o755 });
  // launchctl: kickstart -k = the backend comes back from whatever app is installed now (a broken one doesn't).
  sh('launchctl', `printf 'launchctl %s\\n' "$*" >> '${calls}'
case "$1" in
  print) exit 0 ;;
  bootout) kill "$(cat '${dir}/backend.pid')" 2>/dev/null; exit 0 ;;
  kickstart)
    kill "$(cat '${dir}/backend.pid')" 2>/dev/null; sleep 0.2
    b='${target}/Contents'
    v=$(sed -n '/<key>CFBundleShortVersionString<\\/key>/{n;s/.*<string>\\(.*\\)<\\/string>.*/\\1/p;}' "$b/Info.plist")
    # a broken new build: it migrates the data at its start (NAT-UPDBACKUP1), then never answers
    [ -f '${dir}/BROKEN' ] && [ "$(cat "$b/Resources/kriya/BUILD_ID")" = '${B2}' ] && { [ ! -d '${inst}/agent/master/memory' ] || echo 'MIGRATED by 0.5.0' >'${inst}/agent/master/memory/prefs.md'; exit 0; }
    nohup '${NODE}' '${backend}' ${port} "$v" "$(cat "$b/Resources/kriya/BUILD_ID")" '${masterFile}' '${dir}/backend.pid' >/dev/null 2>&1 &
    exit 0 ;;
esac
exit 0
`);
  // open: LaunchServices activates a running copy of the app (by its bundle), else starts it.
  sh('open', `printf 'open %s\\n' "$*" >> '${calls}'
for a; do case "$a" in -*) ;; *) b="$a" ;; esac; done
re=$(printf '%s' "$b/Contents/MacOS/" | sed 's/[].[*^$()+?{|\\\\]/\\\\&/g')
p=$(pgrep -f "$re")
if [ -n "$p" ]; then for x in $p; do kill -USR2 "$x"; done; exit 0; fi
nohup "$b/Contents/MacOS/KriyaOne" >/dev/null 2>&1 &
`);
  sh('codesign', `printf 'codesign %s\\n' "$*" >> '${calls}'\n[ -z "$FAKE_CODESIGN_FAIL" ] || case "$*" in *--verify*) exit 1 ;; esac\nexit 0\n`);
  sh('xattr', `printf 'xattr %s\\n' "$*" >> '${calls}'\nexit 0\n`);
  sh('ditto', `printf 'ditto %s\\n' "$*" >> '${calls}'\nif [ "$1" = -x ]; then exec unzip -q "$3" -d "$4"; fi\nexec cp -R "$1" "$2"\n`);
  fs.writeFileSync(path.join(dir, 'fake-shell-placeholder'), '');
  let backendProc: ChildProcess | null = null;
  if (running && oldApp) {
    fs.mkdirSync(inst, { recursive: true });
    fs.writeFileSync(path.join(inst, 'kriya-one.env'), `KRIYA_ONE_PORT=${port}\nKRIYA_ONE_BIND=127.0.0.1\n`);
    fs.mkdirSync(path.join(inst, 'agent', 'master', 'memory'), { recursive: true });
    fs.writeFileSync(path.join(inst, 'agent', 'master', 'memory', 'prefs.md'), 'likes short answers\n');
    backendProc = spawn(NODE, [backend, String(port), '0.4.19', B1, masterFile, path.join(dir, 'backend.pid')], { stdio: 'ignore', detached: true });
    kids.add(backendProc);
    // the window, started from the installed app (its argv[0] is the app's path, as on macOS)
    const w = spawn(path.join(target, 'Contents', 'MacOS', 'KriyaOne'), [], { stdio: 'ignore', detached: true, env: { ...process.env, FAKE_SHELL_LOG: shellLog, FAKE_HZ: `http://127.0.0.1:${port}/` } });
    kids.add(w);
    const t0 = Date.now();
    while (!/start build/.test(fs.readFileSync(shellLog, 'utf8')) || !(await up(port))) {
      assert.ok(Date.now() - t0 < 10_000, 'the old window and backend start');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return { dir, home, apps, bin, kdir, inst, port, calls, shellLog, masterFile, target, backendProc };
}

async function up(port: number) {
  try {
    return (await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}
async function hz(port: number) {
  return (await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()) as { build: string; version: string; master: string };
}

/** Run install-app.sh as `curl … | bash` would (a copy outside the checkout), asynchronously (the channel is in-process). */
function install(m: Awaited<ReturnType<typeof mac>>, ch: { base: string }, args: string[] = [], env: Record<string, string> = {}) {
  const copy = path.join(m.dir, 'install-app.sh');
  fs.copyFileSync(SCRIPT, copy);
  const progress = path.join(m.dir, 'progress.jsonl');
  return new Promise<{ code: number; out: string; err: string; progress: any[] }>((resolve) => {
    const c = spawn('bash', [copy, '--progress', progress, ...args], {
      env: {
        PATH: `${m.bin}:${process.env.PATH}`,
        HOME: m.home,
        KRIYA_NATIVE_OS: 'Darwin',
        // the release here is the Apple-chip app: an x86_64 runner (the Desk gate) would ask for the Intel one
        KRIYA_NATIVE_ARCH: 'arm64',
        KRIYA_APPLICATIONS: m.apps,
        KRIYA_CHANNEL: `${ch.base}/ch`,
        CURL_CA_BUNDLE: TLS.certFile,
        KRIYA_POLL_S: '0.2',
        KRIYA_HEALTH_TIMEOUT_S: '12',
        KRIYA_RELAUNCH_WAIT_S: '15',
        KRIYA_LAUNCH_AGENTS_DIR: path.join(m.dir, 'LaunchAgents'),
        FAKE_SHELL_LOG: m.shellLog,
        FAKE_HZ: `http://127.0.0.1:${m.port}/`,
        ...env,
      },
    });
    kids.add(c);
    let out = '';
    let err = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (err += d));
    c.on('exit', (code) => {
      const lines = fs.existsSync(progress) ? fs.readFileSync(progress, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      resolve({ code: code ?? -1, out, err, progress: lines });
    });
  });
}

const buildAt = (app: string) => fs.readFileSync(path.join(app, 'Contents', 'Resources', 'kriya', 'BUILD_ID'), 'utf8').trim();
const shellPids = (target: string) =>
  spawnSync('pgrep', ['-f', `${target.replace(/[.]/g, '\\.')}/Contents/MacOS/`], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).map(Number);

let TLS: ReturnType<typeof makeCert>;
let OLD = '';
let NEW = '';
before(() => {
  fs.writeFileSync(path.join(ROOT, 'fake-shell.mjs'), FAKE_SHELL);
  TLS = makeCert(ROOT);
  OLD = pack('0.4.19', B1);
  NEW = pack('0.5.0', B2);
});

describe('NAT-UPG3 install-app.sh: download, check, refuse', { skip: REAL_APP_RUNNING }, () => {
  test('fresh install: HTTPS from the channel, SHA-256 from SHA256SUMS, signed ad hoc, quarantine cleared, into Applications, opened', { timeout: 60_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-fresh'), TLS);
    const rel = release(path.join(ROOT, 'rel-fresh'), NEW);
    const m = await mac('fresh');
    try {
      const r = await install(m, ch);
      assert.equal(r.code, 0, r.err + r.out);
      assert.equal(buildAt(m.target), B2, 'the new app is in Applications');
      assert.deepEqual(ch.reqs.filter((q) => !q.range).map((q) => q.url), ['/ch/latest.json', '/ch/SHA256SUMS', `/ch/${rel.zip}`].filter((u, i) => i < 2 || u), 'latest.json and SHA256SUMS, then the app');
      const calls = fs.readFileSync(m.calls, 'utf8');
      const staged = new RegExp(`${m.apps.replace(/[.]/g, '\\.')}/\\.kriya-one-staged\\.\\d+/Kriya One\\.app`);
      const order = [/^ditto -x -k .*Kriya-One-0\.5\.0-arm64-unsigned\.zip/m, /^xattr -dr com\.apple\.quarantine /m, /^codesign --force --deep -s - /m, /^codesign --verify --deep --strict /m, /^open /m].map((re) => calls.search(re));
      assert.ok(order.every((i) => i >= 0), calls);
      assert.deepEqual([...order].sort((a, b) => a - b), order, `unpack → clear quarantine → sign → verify → open:\n${calls}`);
      assert.match(calls, new RegExp(`^xattr -dr com\\.apple\\.quarantine ${staged.source}$`, 'm'), 'only the checked, staged copy is cleared');
      assert.match(calls, new RegExp(`^codesign --force --deep -s - ${staged.source}$`, 'm'));
      assert.match(calls, new RegExp(`^open ${m.target.replace(/[.]/g, '\\.')}$`, 'm'));
      assert.ok(!fs.existsSync(m.kdir), 'no Kriya data written on a fresh install (the app\'s first start asks)');
      assert.deepEqual(fs.readdirSync(m.apps), ['Kriya One.app'], 'nothing staged or kept aside');
      assert.deepEqual(r.progress.map((p) => p.phase).filter((p, i, a) => a.indexOf(p) === i), ['check', 'download', 'verify', 'trust', 'install', 'done']);
      assert.doesNotMatch(r.out + r.err, /No such file|Doesn't Exist|\(over /, 'no stray line about the app that is not there yet');
      for (const p of shellPids(m.target)) pidsToKill.add(p);
    } finally {
      ch.close();
    }
  });

  test('a named instance that is not installed yet: another Kriya on port 8810 is not taken for it, nor restarted', { timeout: 60_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-named'), TLS);
    release(path.join(ROOT, 'rel-named'), NEW);
    const m = await mac('named');
    // curl: the computer's own Kriya answers on the default port, as this very build; everything else is the real curl.
    fs.writeFileSync(path.join(m.bin, 'curl'), `#!/bin/sh\ncase "$*" in *127.0.0.1:8810/healthz*) echo asked >>'${m.dir}/asked-8810'; printf '{"ok":true,"build":"${B2}","master":"idle"}'; exit 0 ;; esac\nPATH='${process.env.PATH}' exec curl "$@"\n`, { mode: 0o755 });
    try {
      const r = await install(m, ch, ['--name', 't2-other', '--no-open']);
      assert.equal(r.code, 0, r.err + r.out);
      assert.equal(buildAt(m.target), B2);
      assert.ok(!fs.existsSync(path.join(m.dir, 'asked-8810')), 'the other Kriya is not asked');
      assert.doesNotMatch(r.out, /and running|Restarting Kriya/);
      assert.doesNotMatch(fs.readFileSync(m.calls, 'utf8'), /launchctl/);
    } finally {
      ch.close();
    }
  });

  test('a download whose SHA-256 is not in the release\'s SHA256SUMS is refused: nothing installed, nothing signed', { timeout: 60_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-tamper'), TLS);
    release(path.join(ROOT, 'rel-tamper'), NEW, { tamper: true });
    const m = await mac('tamper', { oldApp: OLD });
    try {
      const r = await install(m, ch);
      assert.notEqual(r.code, 0);
      assert.match(r.err, /the download's SHA-256 doesn't match the release's SHA256SUMS: nothing was installed/);
      assert.equal(buildAt(m.target), B1, 'the old app is untouched');
      assert.doesNotMatch(fs.readFileSync(m.calls, 'utf8'), /codesign|xattr|ditto|open/, 'nothing unpacked, signed, cleared or opened');
      assert.deepEqual(fs.readdirSync(m.apps), ['Kriya One.app']);
      assert.equal(r.progress.at(-1).phase, 'failed');
      assert.ok(!fs.readdirSync(path.join(m.home, 'Library', 'Caches', 'Kriya One', 'updates')).some((f) => f.endsWith('.part')), 'the bad download is deleted');
    } finally {
      ch.close();
    }
  });

  test('SHA256SUMS without a line for the app (or a release changed meanwhile): refused before any download', { timeout: 30_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-omit'), TLS);
    release(path.join(ROOT, 'rel-omit'), NEW, { omit: true });
    const m = await mac('omit', { oldApp: OLD });
    try {
      const r = await install(m, ch);
      assert.notEqual(r.code, 0);
      assert.match(r.err, /has no Mac app for arm64 in its SHA256SUMS/);
      assert.ok(!ch.reqs.some((q) => q.url.endsWith('.zip')), 'the app was never downloaded');
    } finally {
      ch.close();
    }
  });

  test('a redirect to another host is refused; one on the same host is followed', { timeout: 60_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-redir'), TLS);
    release(path.join(ROOT, 'rel-redir'), NEW);
    const m = await mac('redir', { oldApp: OLD });
    try {
      const bad = await install(m, ch, ['--no-open'], { KRIYA_CHANNEL: `${ch.base}/other` });
      assert.notEqual(bad.code, 0);
      assert.match(bad.err, /refused https:\/\/localhost:\d+\/ch\/latest\.json: Kriya downloads only over HTTPS from its release hosts, never from a redirect elsewhere/);
      assert.ok(!ch.reqs.some((q) => q.url.startsWith('/ch/')), 'the other host was never asked');
      const good = await install(m, ch, ['--no-open'], { KRIYA_CHANNEL: `${ch.base}/same` });
      assert.equal(good.code, 0, good.err);
      assert.equal(buildAt(m.target), B2);
    } finally {
      ch.close();
    }
  });

  test('HTTP to another computer, or HTTPS from a host that is not pinned, is refused before anything is fetched', { timeout: 30_000 }, async () => {
    const m = await mac('plain');
    for (const [chUrl, re] of [
      ['http://downloads.example.test/kriya', /refused http:\/\/downloads\.example\.test\/kriya\/latest\.json/],
      ['ftp://127.0.0.1/kriya', /refused ftp:/],
    ] as const) {
      const r = await install(m, { base: '' }, [], { KRIYA_CHANNEL: chUrl });
      assert.notEqual(r.code, 0);
      assert.match(r.err, re);
    }
    // the pinned list itself: github.com and its two download hosts, getkriya.in, kriya-ai.web.app; HTTPS only
    const s = fs.readFileSync(SCRIPT, 'utf8');
    assert.match(s, /^PINNED="github\.com objects\.githubusercontent\.com release-assets\.githubusercontent\.com getkriya\.in kriya-ai\.web\.app"$/m);
    assert.match(s, /http:\/\/\*\) case "\$_h" in 127\.0\.0\.1\|localhost\) return 0 ;; esac ;;/, 'plain http only to this computer');
    assert.match(s, /--max-redirs 0/, 'curl never follows a redirect by itself');
  });

  test('an interrupted download resumes where it stopped (Range), and the whole file is still checked', { timeout: 60_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-resume'), TLS);
    const rel = release(path.join(ROOT, 'rel-resume'), NEW);
    const m = await mac('resume', { oldApp: OLD });
    try {
      const cache = path.join(m.home, 'Library', 'Caches', 'Kriya One', 'updates');
      fs.mkdirSync(cache, { recursive: true });
      const half = Math.floor(rel.size / 2);
      fs.writeFileSync(path.join(cache, `${rel.zip}.part`), fs.readFileSync(path.join(ROOT, 'rel-resume', rel.zip)).subarray(0, half));
      const r = await install(m, ch, ['--no-open']);
      assert.equal(r.code, 0, r.err);
      assert.ok(ch.reqs.some((q) => q.url === `/ch/${rel.zip}` && q.range === `bytes=${half}-`), `resumed from byte ${half}: ${JSON.stringify(ch.reqs)}`);
      assert.equal(buildAt(m.target), B2);
      assert.equal(r.progress.find((p) => p.phase === 'download').total, rel.size, 'the size comes from the server (Content-Range)');
    } finally {
      ch.close();
    }
  });

  test('run again with the same version installed: nothing downloaded, the app is opened (idempotent)', { timeout: 30_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-same'), TLS);
    release(path.join(ROOT, 'rel-same'), NEW);
    const m = await mac('same', { oldApp: NEW });
    try {
      const r = await install(m, ch);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /Kriya One 0\.5\.0 is already installed/);
      assert.ok(!ch.reqs.some((q) => q.url.endsWith('.zip')));
      assert.match(fs.readFileSync(m.calls, 'utf8'), /^open /m);
      for (const p of shellPids(m.target)) pidsToKill.add(p);
    } finally {
      ch.close();
    }
  });

  test('an update interrupted between its two moves: the old app is put back first', { timeout: 60_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-interrupt'), TLS);
    release(path.join(ROOT, 'rel-interrupt'), NEW);
    const m = await mac('interrupt');
    fs.cpSync(OLD, path.join(m.apps, '.Kriya One.app.prev'), { recursive: true });
    fs.mkdirSync(path.join(m.apps, '.kriya-one-staged.999', 'Kriya One.app'), { recursive: true });
    try {
      const r = await install(m, ch, ['--no-open']);
      assert.equal(r.code, 0, r.err);
      assert.equal(r.progress[0].phase, 'recover');
      assert.equal(buildAt(m.target), B2);
      assert.deepEqual(fs.readdirSync(m.apps), ['Kriya One.app'], 'the left-over staging folder is gone');
    } finally {
      ch.close();
    }
  });
});

describe('NAT-UPG3 install-app.sh over a running Kriya One (the founder\'s upgrade, no quit)', { skip: REAL_APP_RUNNING }, () => {
  test(`a reply in progress is waited for; then swap, server restarted (launcher --restart), ${PART1 ? 'the window relaunches itself from the new app' : 'the old window asked to quit and the new app opened'}`, { timeout: 120_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-run'), TLS);
    release(path.join(ROOT, 'rel-run'), NEW);
    const m = await mac('run', { oldApp: OLD, running: true });
    try {
      const oldWindow = shellPids(m.target);
      assert.equal(oldWindow.length, 1);
      fs.writeFileSync(m.masterFile, 'working'); // the assistant is in the middle of a reply
      let idleAt = 0;
      const job = install(m, ch, [], PART1 ? {} : { KRIYA_RELAUNCH_WAIT_S: '2' });
      // the installer must wait: the app stays the old one while the reply runs
      const t0 = Date.now();
      while (!fs.existsSync(path.join(m.dir, 'progress.jsonl')) || !/"phase":"turn"/.test(fs.readFileSync(path.join(m.dir, 'progress.jsonl'), 'utf8'))) {
        assert.ok(Date.now() - t0 < 30_000, 'it says it waits for the reply');
        await new Promise((r) => setTimeout(r, 100));
      }
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(buildAt(m.target), B1, 'nothing swapped mid-reply');
      fs.writeFileSync(m.masterFile, 'idle');
      idleAt = Math.floor(Date.now() / 1000);
      const r = await job;
      assert.equal(r.code, 0, r.err + r.out);
      const install1 = r.progress.find((p) => p.phase === 'install');
      assert.ok(install1.at >= idleAt, 'swapped only after the reply ended');
      assert.match(r.progress.find((p) => p.phase === 'turn').text, /^Waiting for the assistant to finish its reply · 0:0\d$/);
      // the server: restarted through the new app's real launcher (NAT-UPG2 path)
      assert.match(fs.readFileSync(m.calls, 'utf8'), new RegExp(`^launchctl kickstart -k gui/${process.getuid!()}/in\\.getkriya\\.one\\.assistant$`, 'm'));
      const h = await hz(m.port);
      assert.equal(h.build, B2);
      assert.equal(h.version, '0.5.0');
      const sl = fs.readFileSync(m.shellLog, 'utf8');
      if (PART1) {
        // the window: activated by `open`, saw its app replaced (NAT-UPG3 Part 1), relaunched from the new one
        assert.match(sl, new RegExp(`^${oldWindow[0]} replaced: build ${B1.replace(/[.+]/g, '\\$&')} → ${B2.replace(/[.+]/g, '\\$&')}; version 0\\.4\\.19 → 0\\.5\\.0; the app at .* is a new copy`, 'm'));
        assert.match(sl, new RegExp(`^${oldWindow[0]} relaunch ${m.target.replace(/[.]/g, '\\.')}/Contents/MacOS/KriyaOne$`, 'm'));
      } else {
        // the window as shipped: `open` only shows it, so it is asked to quit (SIGTERM), then the new app is opened
        assert.match(sl, new RegExp(`^${oldWindow[0]} activate: only shows its window`, 'm'));
        assert.match(sl, new RegExp(`^${oldWindow[0]} SIGTERM: quits$`, 'm'));
      }
      assert.match(sl, new RegExp(`^\\d+ start build ${B2.replace(/[.+]/g, '\\$&')}$`, 'm'), 'the new window runs the new build');
      const now = shellPids(m.target);
      assert.equal(now.length, 1);
      assert.notEqual(now[0], oldWindow[0], 'one window, the new one');
      for (const p of now) pidsToKill.add(p);
      // NAT-UPDBACKUP1: the old copy is kept (one) for "Roll back to 0.4.19", no longer as .prev (the recovery's name).
      assert.deepEqual(fs.readdirSync(m.apps).sort(), ['.Kriya One.app.previous', 'Kriya One.app'], 'the old copy is kept as .previous once the new one is healthy');
      assert.equal(buildAt(path.join(m.apps, '.Kriya One.app.previous')), B1);
      assert.equal(JSON.parse(fs.readFileSync(path.join(m.inst, 'update', 'last.json'), 'utf8')).status, 'ok');
      assert.equal(fs.readFileSync(path.join(m.inst, 'kriya-one.env'), 'utf8'), `KRIYA_ONE_PORT=${m.port}\nKRIYA_ONE_BIND=127.0.0.1\n`, 'user data untouched');
    } finally {
      ch.close();
    }
  });

  test('a window from before NAT-UPG3 (it only shows itself when opened) is asked to quit, then the new app is opened', { timeout: 120_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-pre'), TLS);
    release(path.join(ROOT, 'rel-pre'), NEW);
    const m = await mac('pre', { oldApp: OLD, running: true, preUpg3: true });
    try {
      const oldWindow = shellPids(m.target);
      const r = await install(m, ch, [], { KRIYA_RELAUNCH_WAIT_S: '2' });
      assert.equal(r.code, 0, r.err + r.out);
      const sl = fs.readFileSync(m.shellLog, 'utf8');
      assert.match(sl, new RegExp(`^${oldWindow[0]} activate: only shows its window`, 'm'));
      assert.match(sl, new RegExp(`^${oldWindow[0]} SIGTERM: quits$`, 'm'));
      assert.match(sl, new RegExp(`^\\d+ start build ${B2.replace(/[.+]/g, '\\$&')}$`, 'm'));
      assert.equal((await hz(m.port)).build, B2);
      for (const p of shellPids(m.target)) pidsToKill.add(p);
    } finally {
      ch.close();
    }
  });

  test('the new build does not come up healthy → the old app is put back, its server and window restarted, and it says so', { timeout: 120_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-bad'), TLS);
    release(path.join(ROOT, 'rel-bad'), NEW);
    const m = await mac('bad', { oldApp: OLD, running: true, broken: true });
    try {
      const r = await install(m, ch, [], { KRIYA_HEALTH_TIMEOUT_S: '4' });
      assert.notEqual(r.code, 0);
      assert.match(r.err, /Kriya One 0\.5\.0 didn't start \(its server did not answer as build 0\.5\.0\+9f00c0ffee12\.20261212T121500Z within 4 s\)\. The previous version \(0\.4\.19\) is back; your data is as it was before the update \(light backup \d{8}T\d{6}Z-0\.4\.19\)\./);
      // NAT-UPDBACKUP1: what the broken build migrated at its start is undone with the light backup.
      assert.equal(fs.readFileSync(path.join(m.inst, 'agent', 'master', 'memory', 'prefs.md'), 'utf8'), 'likes short answers\n');
      assert.equal(buildAt(m.target), B1, 'the old app is back at its place');
      assert.equal(buildAt(path.join(m.apps, '.Kriya One.app.failed')), B2, 'the failed one is kept aside for a look');
      assert.equal((await hz(m.port)).build, B1, 'the old server answers again');
      const last = JSON.parse(fs.readFileSync(path.join(m.inst, 'update', 'last.json'), 'utf8'));
      assert.equal(last.status, 'rolled_back');
      assert.match(last.reason, /did not answer as build/);
      assert.deepEqual(r.progress.slice(-2).map((p) => p.phase), ['rollback', 'failed']);
      await new Promise((res) => setTimeout(res, 1500));
      assert.match(fs.readFileSync(m.shellLog, 'utf8'), new RegExp(`^\\d+ start build ${B1.replace(/[.+]/g, '\\$&')}$`, 'm'));
      for (const p of shellPids(m.target)) pidsToKill.add(p);
    } finally {
      ch.close();
    }
  });

  // Found by specs/appUpdater.qnt (RollbackRestores, a killed run then a new one): before the fix the next run saw
  // 0.5.0 installed, said "already installed" and kept a build nobody had checked, with the checked one in .prev.
  test('an update cut short after the swap (its new version never checked): the next run puts the checked version back first', { timeout: 120_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-cut'), TLS);
    release(path.join(ROOT, 'rel-cut'), NEW);
    const m = await mac('cut', { oldApp: NEW, running: true, broken: true });
    fs.cpSync(OLD, path.join(m.apps, '.Kriya One.app.prev'), { recursive: true });
    try {
      const r = await install(m, ch, [], { KRIYA_HEALTH_TIMEOUT_S: '4' });
      assert.equal(r.progress[0].phase, 'recover');
      assert.match(r.progress[0].text, /An earlier update stopped before the new version was checked: putting the previous version back first/);
      assert.doesNotMatch(r.out, /already installed/);
      // then 0.5.0 is installed again, this time checked: it doesn't answer, so 0.4.19 stays
      assert.notEqual(r.code, 0);
      assert.match(r.err, /Kriya One 0\.5\.0 didn't start .* The previous version \(0\.4\.19\) is back/);
      assert.equal(buildAt(m.target), B1);
      assert.equal((await hz(m.port)).build, B1);
      for (const p of shellPids(m.target)) pidsToKill.add(p);
    } finally {
      ch.close();
    }
  });

  // NAT-UPDBACKUP1: before the swap, a light backup of the instance; after a good update the old app is kept, and
  // --rollback (Settings → Updates → Roll back to <previous>) puts the old app AND that backup back together.
  test('NAT-UPDBACKUP1: light backup before the swap; --rollback restores the previous app and the data together', { timeout: 120_000 }, async () => {
    const ch = await channel(path.join(ROOT, 'rel-rb'), TLS);
    release(path.join(ROOT, 'rel-rb'), NEW);
    const m = await mac('rb', { oldApp: OLD, running: true });
    try {
      const r = await install(m, ch, [], PART1 ? {} : { KRIYA_RELAUNCH_WAIT_S: '2' });
      assert.equal(r.code, 0, r.err + r.out);
      assert.ok(r.progress.findIndex((p) => p.phase === 'backup') < r.progress.findIndex((p) => p.phase === 'install'), 'the backup comes before the swap');
      const ids = fs.readdirSync(path.join(m.inst, 'update-backups'));
      assert.equal(ids.length, 1);
      const b = JSON.parse(fs.readFileSync(path.join(m.inst, 'update-backups', ids[0]!, 'manifest.json'), 'utf8'));
      assert.deepEqual([b.fromVersion, b.toVersion, b.fromApp], ['0.4.19', '0.5.0', path.join(m.apps, '.Kriya One.app.previous')]);
      assert.ok(b.files.some((f: any) => f.path === 'agent/master/memory/prefs.md'));
      assert.equal((await hz(m.port)).build, B2);
      // the newer version changed the data
      fs.writeFileSync(path.join(m.inst, 'agent', 'master', 'memory', 'prefs.md'), 'MIGRATED by 0.5.0\n');
      for (const p of shellPids(m.target)) pidsToKill.add(p);
      fs.rmSync(path.join(m.dir, 'progress.jsonl'), { force: true });
      const rb = await install(m, ch, ['--rollback']);
      assert.equal(rb.code, 0, rb.err + rb.out);
      assert.equal(buildAt(m.target), B1, 'the previous app is back');
      assert.ok(!fs.existsSync(path.join(m.apps, '.Kriya One.app.previous')));
      assert.equal(fs.readFileSync(path.join(m.inst, 'agent', 'master', 'memory', 'prefs.md'), 'utf8'), 'likes short answers\n', 'and the data with it');
      assert.equal((await hz(m.port)).build, B1, 'its server runs again');
      assert.match(fs.readFileSync(m.calls, 'utf8'), /^launchctl bootout gui\/\d+\/in\.getkriya\.one\.assistant$/m, 'stopped before the data was put back');
      const last = JSON.parse(fs.readFileSync(path.join(m.inst, 'update', 'last.json'), 'utf8'));
      assert.equal(last.status, 'rolled_back');
      assert.match(rb.progress.at(-1).text, /Rolled back: Kriya One 0\.4\.19 is back/);
      for (const p of shellPids(m.target)) pidsToKill.add(p);
      // nothing more to roll back to
      const again = await install(m, ch, ['--rollback']);
      assert.notEqual(again.code, 0);
      assert.match(again.err, /no previous version of Kriya One is kept/);
    } finally {
      ch.close();
    }
  });
});

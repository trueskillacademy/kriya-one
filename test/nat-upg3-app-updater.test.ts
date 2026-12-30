// NAT-UPG3: the app's side of the in-app Update (desktop/updater.mjs). The check runs against a
// real release channel over HTTPS on this computer (test/upg3-channel.ts); the shell's fetch follows redirects one at
// a time and refuses one to another host, as the installer does. The installer itself: nat-inst1-install-app*.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tmpDir } from './harness.ts';
import { channel, makeCert } from './inst1-channel.ts';

const upd = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'desktop', 'updater.mjs')).href);
const ROOT = tmpDir('kriya-upg3-updater-');
let TLS: ReturnType<typeof makeCert>;
before(() => (TLS = makeCert(ROOT)));
/** fetch over https.request trusting the test certificate (redirects are returned, never followed). */
const fetchTls: typeof fetch = (async (url: string) =>
  new Promise((resolve, reject) => {
    https.get(url, { ca: TLS.cert }, (r) => {
      const chunks: Buffer[] = [];
      r.on('data', (d) => chunks.push(d));
      r.on('end', () => resolve(new Response([204, 304].includes(r.statusCode!) ? null : Buffer.concat(chunks), { status: r.statusCode, headers: r.headers as Record<string, string> })));
    }).on('error', reject);
  })) as unknown as typeof fetch;

function release(dir: string, version: string, files: string[]) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version, notesUrl: `https://github.com/trueskillacademy/kriya-one/releases/tag/v${version}`, changes: ['Seamless updates'] }));
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), files.map((f, i) => `${String(i).repeat(64)}  ${f}\n`).join(''));
}

describe('NAT-UPG3 the release channel check (desktop/updater.mjs)', () => {
  test('channel: KRIYA_CHANNEL, else shell-config updateChannel, else GitHub Releases', () => {
    assert.equal(upd.channelUrl({ env: {} }), 'https://github.com/trueskillacademy/kriya-one/releases/latest/download');
    assert.equal(upd.channelUrl({ env: {}, shellConfig: { updateChannel: 'https://getkriya.in/release/kriya/' } }), 'https://getkriya.in/release/kriya');
    assert.equal(upd.channelUrl({ env: { KRIYA_CHANNEL: 'https://127.0.0.1:9/ch' }, shellConfig: { updateChannel: 'https://x.example' } }), 'https://127.0.0.1:9/ch');
    assert.equal(upd.channelUrl({ env: { KRIYA_CHANNEL: 'javascript:alert(1)' } }), upd.DEFAULT_CHANNEL);
  });

  test('urlAllowed: HTTPS from the pinned hosts or the channel host; plain http only to this computer', () => {
    assert.deepEqual([...upd.PINNED_HOSTS].sort(), ['getkriya.in', 'github.com', 'kriya-ai.web.app', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'], 'the same hosts as install-app.sh / .ps1');
    for (const h of upd.PINNED_HOSTS) assert.ok(upd.urlAllowed(`https://${h}/x`), h);
    for (const u of ['http://127.0.0.1:5/x', 'http://localhost:5/x']) assert.ok(upd.urlAllowed(u), u);
    for (const u of ['http://github.com/a', 'https://evil.example/x', 'https://github.com.evil.example/x', 'file:///etc/passwd', 'ftp://github.com/x', 'not a url']) assert.ok(!upd.urlAllowed(u), u);
    assert.ok(upd.urlAllowed('https://mirror.example/k/latest.json', 'https://mirror.example/k'), "the configured channel's host");
  });

  test('a newer version for this Mac: available, with the file the installer will take and its SHA-256', async () => {
    const dir = path.join(ROOT, 'rel-a');
    release(dir, '0.5.1', ['Kriya-One-0.5.1-arm64-unsigned.dmg', 'Kriya-One-0.5.1-arm64-unsigned.zip', 'KriyaOne-Setup-0.5.1-x64-unsigned.exe']);
    const ch = await channel(dir, TLS);
    try {
      const mac = await upd.checkForUpdate({ current: '0.5.0', channel: `${ch.base}/ch`, platform: 'darwin', arch: 'arm64', fetchImpl: fetchTls });
      assert.equal(mac.error, null);
      assert.equal(mac.available, true);
      assert.equal(mac.latest, '0.5.1');
      assert.equal(mac.file, 'Kriya-One-0.5.1-arm64-unsigned.zip', 'the .zip first, as install-app.sh');
      assert.equal(mac.sha256, '1'.repeat(64));
      assert.deepEqual(mac.changes, ['Seamless updates']);
      const win = await upd.checkForUpdate({ current: '0.5.0', channel: `${ch.base}/ch`, platform: 'win32', arch: 'x64', fetchImpl: fetchTls });
      assert.equal(win.file, 'KriyaOne-Setup-0.5.1-x64-unsigned.exe');
      const intel = await upd.checkForUpdate({ current: '0.5.0', channel: `${ch.base}/ch`, platform: 'darwin', arch: 'x64', fetchImpl: fetchTls });
      assert.equal(intel.available, false, 'no Intel Mac app in this release');
      assert.match(intel.error!, /no download for this computer yet/);
      const same = await upd.checkForUpdate({ current: '0.5.1', channel: `${ch.base}/ch`, platform: 'darwin', arch: 'arm64', fetchImpl: fetchTls });
      assert.equal(same.available, false);
      assert.equal(same.error, null);
      const older = await upd.checkForUpdate({ current: '0.6.0', channel: `${ch.base}/ch`, platform: 'darwin', arch: 'arm64', fetchImpl: fetchTls });
      assert.equal(older.available, false, 'never "updates" to an older version');
      // A redirect on the same host is followed; one to another host is refused.
      const via = await upd.checkForUpdate({ current: '0.5.0', channel: `${ch.base}/same`, platform: 'darwin', arch: 'arm64', fetchImpl: fetchTls });
      assert.equal(via.available, true);
      const other = await upd.checkForUpdate({ current: '0.5.0', channel: `${ch.base}/other`, platform: 'darwin', arch: 'arm64', fetchImpl: fetchTls });
      assert.equal(other.available, false);
      assert.match(other.error!, /refused https:\/\/localhost:\d+\/ch\/latest\.json: Kriya downloads only over HTTPS from its release hosts/);
      assert.ok(!ch.reqs.some((q) => q.url.endsWith('.zip') || q.url.endsWith('.exe')), 'the check never downloads the app');
    } finally {
      ch.close();
    }
  });

  test('a channel that is down or says nonsense: an error, never "available"', async () => {
    const dir = path.join(ROOT, 'rel-bad');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version: '../../etc' }));
    const ch = await channel(dir, TLS);
    try {
      const bad = await upd.checkForUpdate({ current: '0.5.0', channel: `${ch.base}/ch`, platform: 'darwin', arch: 'arm64', fetchImpl: fetchTls });
      assert.equal(bad.available, false);
      assert.match(bad.error!, /no valid version/);
      fs.rmSync(path.join(dir, 'latest.json'));
      const gone = await upd.checkForUpdate({ current: '0.5.0', channel: `${ch.base}/ch`, platform: 'darwin', arch: 'arm64', fetchImpl: fetchTls });
      assert.match(gone.error!, /HTTP 404/);
    } finally {
      ch.close();
    }
  });
});

describe('NAT-UPG3 running the installer from the app', () => {
  const inst = { name: 'assistant', instDir: '/Users/u/Kriya/assistant', dataDir: '/Users/u/Kriya' };
  test('macOS: /bin/sh <copy of the bundled install-app.sh> --from-app --progress, the checked channel', () => {
    const c = upd.installCommand({ platform: 'darwin', script: '/Applications/Kriya One.app/Contents/Resources/kriya/deploy/one/install-app.sh', inst, channel: 'https://github.com/trueskillacademy/kriya-one/releases/latest/download', progressFile: '/Users/u/Kriya/assistant/update/progress.jsonl' })!;
    assert.equal(c.copy, '/Users/u/Kriya/assistant/update/install-app.sh', 'a copy outside the app it is about to move aside');
    assert.equal(c.file, '/bin/sh');
    assert.deepEqual(c.args, [c.copy, '--from-app', '--progress', '/Users/u/Kriya/assistant/update/progress.jsonl', '--name', 'assistant', '--data', '/Users/u/Kriya']);
    assert.equal(c.env.KRIYA_CHANNEL, 'https://github.com/trueskillacademy/kriya-one/releases/latest/download');
  });
  test('Windows: Windows PowerShell -ExecutionPolicy Bypass -File <copy of install-app.ps1> -FromApp -Progress', () => {
    const c = upd.installCommand({ platform: 'win32', script: 'C:\\Users\\u\\AppData\\Local\\Kriya\\One\\app\\deploy\\one\\install-app.ps1', inst: { ...inst, instDir: 'C:\\Users\\u\\Kriya\\assistant' }, progressFile: 'p.jsonl', env: { SystemRoot: 'C:\\Windows' } })!;
    assert.equal(c.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.deepEqual(c.args.slice(0, 9), ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', c.copy]);
    assert.ok(c.args.includes('-FromApp'));
  });
  test('bundledInstaller: only the copy inside the installed app (never one from the network)', () => {
    const app = path.join(ROOT, 'Kriya One.app', 'Contents', 'Resources', 'kriya');
    assert.equal(upd.bundledInstaller(app, 'darwin'), '');
    fs.mkdirSync(path.join(app, 'deploy', 'one'), { recursive: true });
    fs.copyFileSync(path.resolve(import.meta.dirname, '..', 'deploy', 'one', 'install-app.sh'), path.join(app, 'deploy', 'one', 'install-app.sh'));
    assert.equal(upd.bundledInstaller(app, 'darwin'), path.join(app, 'deploy', 'one', 'install-app.sh'));
  });
  test('the packagers put install-app.sh / .ps1 (what Update runs) and updater.mjs in the app', () => {
    const repo = path.resolve(import.meta.dirname, '..');
    const mac = fs.readFileSync(path.join(repo, 'scripts', 'package-macos-native.sh'), 'utf8');
    assert.match(mac, /cp "\$REPO\/deploy\/one\/install-app\.sh" "\$app_root\/deploy\/one\/install-app\.sh"/);
    assert.match(mac, /for _f in main\.mjs lib\.mjs (flavor\.mjs )?(kriyadir\.mjs )?updater\.mjs (dictation\.mjs )?preload\.cjs/);
    const win = fs.readFileSync(path.join(repo, 'scripts', 'package-windows-native.ps1'), 'utf8');
    assert.match(win, /'main\.mjs', 'lib\.mjs', ('flavor\.mjs', )?('kriyadir\.mjs', )?'updater\.mjs', ('dictation\.mjs', )?'preload\.cjs'/);
    const linux = fs.readFileSync(path.join(repo, 'scripts', 'package-linux-native.sh'), 'utf8');
    assert.match(linux, /for _f in main\.mjs lib\.mjs (flavor\.mjs )?(kriyadir\.mjs )?updater\.mjs (dictation\.mjs )?preload\.cjs/, 'main.mjs imports updater.mjs: the Linux app carries it too');
    assert.match(win, /'deploy\\one'/, "deploy\\one (install-app.ps1 with it) is in {app}\\app");
  });
  test('main.mjs: checks at start and daily; a rollback told once; IPC for the local panel only', () => {
    const main = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'desktop', 'main.mjs'), 'utf8');
    assert.match(main, /setTimeout\(\(\) => checkUpdates\('start'\), upd\.FIRST_CHECK_MS\);\n\s+setInterval\(\(\) => checkUpdates\('daily'\), upd\.CHECK_EVERY_MS\);/);
    assert.match(main, /tellRolledBack\(\)\.then\(tellUnsigned\)/);
    for (const ch of ['update-status', 'update-check', 'update-install']) assert.match(main, new RegExp(`ipcMain\\.handle\\('kriya:${ch}', [^\\n]*fromLocalPanel\\(ev\\)`), ch);
    const pre = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'desktop', 'preload.cjs'), 'utf8');
    assert.match(pre, /update: Object\.freeze\(\{\n\s+status: \(\) => ipcRenderer\.invoke\('kriya:update-status'\),/);
  });
});

// (The top bar chip's words, in the page: nat-upg3-update-ui-browser.test.ts.)
describe('NAT-UPG3 what Settings shows', () => {
  const check = { available: true, current: '0.5.0', latest: '0.5.1', checkedAt: '2026-12-12T10:00:00Z', notes: null, notesUrl: null, changes: [], error: null };
  const pr = (phase: string, done = 0, total = 0) => ({ phase, text: phase, done, total, at: 0 });
  test('each step of the installer → a state', () => {
    const map: Record<string, string> = { check: 'downloading', download: 'downloading', verify: 'verifying', trust: 'verifying', turn: 'waiting', backup: 'installing', install: 'installing', restart: 'restarting', health: 'restarting' };
    for (const [phase, state] of Object.entries(map)) assert.equal(upd.updateView({ check, running: true, progress: pr(phase) }).state, state, phase);
    assert.equal(upd.updateView({ check, running: true, progress: pr('download', 50, 200) }).pct, 25);
    assert.equal(upd.updateView({ check, progress: pr('failed') }).state, 'failed');
    assert.equal(upd.updateView({ check }).state, 'available');
    assert.equal(upd.updateView({ check: { ...check, available: false } }).state, 'up-to-date');
    assert.equal(upd.updateView({ check: { ...check, latest: null, error: 'offline' } }).state, 'error');
    assert.equal(upd.updateView({}).state, 'idle');
    assert.equal(upd.updateView({ supported: false }).state, 'unsupported');
    const now = () => Date.parse('2026-12-12T12:00:00Z');
    const last = { status: 'rolled_back', from: '0.5.0', to: '0.5.1', reason: 'x', at: '2026-12-12T11:00:00Z' };
    assert.equal(upd.updateView({ check, last, now }).state, 'rolled-back');
    assert.equal(upd.updateView({ check, last: { ...last, at: '2026-12-10T11:00:00Z' }, now }).state, 'available', 'a day later it is an available update again');
  });
  test('the progress file and the last outcome (a BOM from Windows PowerShell is fine)', () => {
    const f = path.join(ROOT, 'progress.jsonl');
    fs.writeFileSync(f, '\uFEFF{"phase":"check","text":"a","done":0,"total":0,"at":1}\n{"phase":"download","text":"b","done":5,"total":10,"at":2}\nnot json\n');
    assert.deepEqual(upd.readProgress(f), { phase: 'download', text: 'b', done: 5, total: 10, at: 2 });
    assert.equal(upd.readProgress(path.join(ROOT, 'none')), null);
    fs.mkdirSync(path.join(ROOT, 'inst', 'update'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'inst', 'update', 'last.json'), '\uFEFF{"status":"ok","to":"0.5.1"}');
    assert.equal(upd.readLastResult(path.join(ROOT, 'inst'))!.status, 'ok');
  });
});

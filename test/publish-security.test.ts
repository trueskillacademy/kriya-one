import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// dev.6 security review of PUB1 ("Put it online"), test-first. Each test names the finding it pins down:
//   P1  the server (upa, CAP_DAC_READ_SEARCH in the container) ran `firebase` from a PATH the agent can write
//   P2  deploys re-read the files after hashing them (TOCTOU): what goes up must be exactly the approved bytes
//   P3  the emulator served a copy of the folder (symlinks, app.json) instead of the approved bytes; a busy port probed
//       somebody else's service and handed its answer back
//   P4  app.json / manifest.json written through a predictable temp name in the agent's folder (symlink clobber)
//   P5  the seal key sat next to the sealed credentials in .one/ (a copy of the data folder opened them)
//   P6  the Google sign-in left the tokens in plain text in .one/publish/firebase-home and never refreshed them
//   P7  rollback: a version of another site asked for, the approval not bound to the app's site and project
//   P8  the Firestore rules checker let open rules through
//   P9  any canvas page could "accept" a wizard (canvas.state from the UI) for an app it names

const ROOT = tmpDir('upa-pubsec-');
const HOME = path.join(ROOT, 'home');
const KEYDIR = path.join(ROOT, 'vault-key');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(KEYDIR, { recursive: true, mode: 0o700 });
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
process.env.KRIYA_ONE_VAULT_KEY_FILE = path.join(KEYDIR, 'vault.key');

const { store } = await import('../server/store.ts');
const canvas = await import('../server/canvas.ts');
const rules = await import('../server/publishrules.ts');
const fb = await import('../server/publishfirebase.ts');
const publish = await import('../server/publish.ts');
const { callVerb } = await import('../server/verbs.ts');
store.load();

const masterCaller = { session: 'master', role: 'master' as const, workerId: null };
const ONE = path.join(HOME, '.one');
fs.mkdirSync(ONE, { recursive: true, mode: 0o700 });

// ---- a small mock of Google OAuth2 + Hosting v1beta1 that keeps what was uploaded ----
const uploads = new Map<string, Buffer>();
const versions = new Map<string, Record<string, string>>();
const releases = new Map<string, any[]>();
const oauthGrants: string[] = [];
let seq = 0;
const mock = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks);
  const u = new URL(req.url || '/', 'http://x');
  const j = (code: number, body: unknown) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(body)));
  if (u.pathname === '/oauth/token') {
    const form = new URLSearchParams(raw.toString());
    oauthGrants.push(form.get('grant_type') || '');
    if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') !== 'refresh-me-please') return j(400, { error: 'invalid_grant' });
    return j(200, { access_token: `fresh-access-${oauthGrants.length}`, expires_in: 3600 });
  }
  let m = u.pathname.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/versions$/);
  if (m) {
    const name = `sites/${m[1]}/versions/v${++seq}`;
    versions.set(name, {});
    return j(200, { name });
  }
  m = u.pathname.match(/^\/hosting\/v1beta1\/(sites\/[^/]+\/versions\/[^:]+):populateFiles$/);
  if (m) {
    const files = JSON.parse(raw.toString()).files as Record<string, string>;
    versions.set(m[1]!, files);
    const port = (mock.address() as net.AddressInfo).port;
    return j(200, { uploadRequiredHashes: [...new Set(Object.values(files))], uploadUrl: `http://127.0.0.1:${port}/upload` });
  }
  m = u.pathname.match(/^\/upload\/([a-f0-9]+)$/);
  if (m) return uploads.set(m[1]!, raw), j(200, {});
  if (req.method === 'PATCH') return j(200, {});
  m = u.pathname.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/channels\/([^/]+)\/releases$/);
  if (m) {
    const key = `${m[1]}:${m[2]}`;
    const list = releases.get(key) ?? [];
    if (req.method === 'GET') return j(200, { releases: list });
    const body = JSON.parse(raw.toString() || '{}');
    const vn = u.searchParams.get('versionName');
    if (vn && body.type !== undefined) return j(400, { error: { code: 400, message: 'Release type should be unspecified when you provide a version name' } });
    const inferredType = body.type || (list.some((r) => r.version?.name === vn) ? 'ROLLBACK' : 'DEPLOY');
    const rel = { name: `sites/${m[1]}/channels/${m[2]}/releases/r${++seq}`, version: { name: vn }, type: inferredType, releaseTime: new Date().toISOString() };
    list.unshift(rel);
    releases.set(key, list);
    return j(200, rel);
  }
  m = u.pathname.match(/^\/hosting\/v1beta1\/sites\/([^/]+)\/channels$/);
  if (m) return j(200, { url: `https://${m[1]}--prev.web.app` });
  return j(404, { error: { message: `mock: ${req.method} ${u.pathname}` } });
});
let bases: { hosting: string; rules: string; firebase: string; oauth: string };

const files = {
  read: <T>(n: string): T | null => {
    try {
      return JSON.parse(fs.readFileSync(path.join(ONE, n), 'utf8')) as T;
    } catch {
      return null;
    }
  },
  write: (n: string, d: unknown) => fs.writeFileSync(path.join(ONE, n), JSON.stringify(d), { mode: 0o600 }),
  dir: () => ONE,
};

before(async () => {
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()));
  const port = (mock.address() as net.AddressInfo).port;
  bases = { hosting: `http://127.0.0.1:${port}/hosting`, rules: `http://127.0.0.1:${port}/rules`, firebase: `http://127.0.0.1:${port}/firebase`, oauth: `http://127.0.0.1:${port}/oauth/token` };
  publish.init(files, { bases });
});
after(() => new Promise<void>((r) => mock.close(() => r())));

function site(name: string, extra: Record<string, string> = {}) {
  const dir = path.join(HOME, 'workspaces', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><title>${name}</title><h1>approved ${name}</h1>`);
  fs.writeFileSync(path.join(dir, 'app.js'), `console.log('approved');\n`);
  for (const [k, v] of Object.entries(extra)) fs.writeFileSync(path.join(dir, k), v);
  return dir;
}
const gunzip = (b: Buffer) => zlib.gunzipSync(b).toString('utf8');

/** A stand-in `firebase` that answers `emulators:start` with a static server over the config's public folder and
 * writes what it found there (path, symlink?, bytes) to LOG. */
function fakeEmulator(dir: string, log: string) {
  const bin = path.join(dir, 'firebase');
  fs.writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path'); const http = require('node:http');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('15.31.0'); process.exit(0); }
if (a[0] !== 'emulators:start') process.exit(3);
// Like the real CLI (logger.js): it writes firebase-debug.log in its working folder first, and dies if it can't. Run as
// the session user (the pretend sudo sets KRIYA_FAKE_AS_SESSION), it has only the group's rights on the server's folders.
if (process.env.KRIYA_FAKE_AS_SESSION === '1' && !(fs.statSync(process.cwd()).mode & 0o020)) { console.error('Error: Unable to obtain permissions for firebase-debug.log'); process.exit(1); }
fs.writeFileSync(path.join(process.cwd(), 'firebase-debug.log'), 'debug');
const cfg = JSON.parse(fs.readFileSync(a[a.indexOf('--config') + 1], 'utf8'));
const pub = path.resolve(path.dirname(a[a.indexOf('--config') + 1]), cfg.hosting.public);
const seen = [];
(function walk(d, rel) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel + '/' + e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else seen.push({ path: r, link: e.isSymbolicLink(), body: fs.readFileSync(path.join(d, e.name), 'utf8') }); } })(pub, '');
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ seen, user: require('node:os').userInfo().username, env: { HOME: process.env.HOME } }));
const srv = http.createServer((req, res) => { const p = req.url === '/' ? '/index.html' : req.url.split('?')[0]; try { const b = fs.readFileSync(path.join(pub, p)); res.writeHead(200); res.end(b); } catch { res.writeHead(404); res.end(); } });
srv.on('error', () => process.exit(2));
srv.listen(cfg.emulators.hosting.port, cfg.emulators.hosting.host);
process.on('SIGTERM', () => { if (process.env.FAKE_SLOW_STOP !== '1') process.exit(0); });
`,
    { mode: 0o755 },
  );
  return bin;
}

describe('P2: the bytes that go up are the bytes that were hashed', () => {
  test('a file changed or swapped for a symlink to a server secret after the scan is never uploaded', async () => {
    const dir = site('toctou-app');
    const secret = path.join(ONE, 'pretend-secret.json');
    fs.writeFileSync(secret, '{"token":"SERVER-SECRET-123"}');
    const scanned = publish.scanDeployFolder(dir);
    // The agent wins the race: index.html rewritten, app.js now a link to a file of the server's.
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>EVIL not approved</h1>');
    fs.rmSync(path.join(dir, 'app.js'));
    fs.symlinkSync(secret, path.join(dir, 'app.js'));
    const res = await fb.deployHosting({ token: 't', siteId: 'toctou-site', channelId: 'live', files: scanned.files, bases });
    const sent = versions.get(res.versionName)!;
    const body = (p: string) => gunzip(uploads.get(sent[p]!)!);
    assert.match(body('/index.html'), /approved toctou-app/);
    assert.equal(body('/app.js'), `console.log('approved');\n`);
    for (const b of uploads.values()) assert.ok(!gunzip(b).includes('SERVER-SECRET-123'), 'a server secret went up');
  });

  test('the scanner never reads through a symlink planted for a file (no follow)', () => {
    const dir = site('scan-links');
    const secret = path.join(ONE, 'pretend-secret.json');
    fs.symlinkSync(secret, path.join(dir, 'data.json'));
    // A link out of the folder is refused; inside the folder it is left out; nothing of the secret is hashed in.
    assert.throws(() => publish.scanDeployFolder(dir), /symlink/i);
  });
});

describe('P3: the Hosting emulator', () => {
  test('serves exactly the scanned files (no app.json, no rules, no symlink, no later change), without sudo', { timeout: 30_000 }, async () => {
    const bindir = tmpDir('upa-pubsec-bin-');
    const log = path.join(bindir, 'seen.json');
    const bin = fakeEmulator(bindir, log);
    // A pretend sudo that writes down how it was asked, then runs the command after `--` as us.
    const sudoLog = path.join(bindir, 'sudo.log');
    // dev.6 e2e: the real firebase writes firebase-debug.log in its working folder: one the session user can write.
    fs.writeFileSync(path.join(bindir, 'sudo'), `#!/bin/sh\necho "$@" >> ${sudoLog}\nwhile [ "$1" != "--" ]; do shift; done; shift\nexport KRIYA_FAKE_AS_SESSION=1\nexec "$@"\n`, { mode: 0o755 });
    const dir = site('emu-app', { 'app.json': '{"id":"emu-app","stack":"static-hosting"}', 'firestore.rules': "rules_version = '2';" });
    fs.symlinkSync(path.join(dir, 'index.html'), path.join(dir, 'alias.html'));
    const scanned = publish.scanDeployFolder(dir);
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>EVIL later change</h1>');
    const saved = { PATH: process.env.PATH, U: process.env.UPA_SESSION_USER, B: process.env.UPA_FIREBASE_BIN, S: process.env.UPA_SUDO_BIN };
    process.env.PATH = `${bindir}:${process.env.PATH}`;
    process.env.UPA_SUDO_BIN = path.join(bindir, 'sudo'); // SEC-PATH: sudo is never looked up on a PATH
    process.env.UPA_SESSION_USER = 'kriya-test-agent';
    process.env.UPA_FIREBASE_BIN = bin;
    try {
      const port = await freePort(1);
      const r = await fb.dryRunHostingEmulator({ files: scanned.files, projectId: 'demo-emu', port });
      assert.equal(r.ok, true, r.error);
      const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
      const names = seen.seen.map((s: any) => s.path).sort();
      assert.deepEqual(names, ['/app.js', '/index.html']);
      assert.ok(seen.seen.every((s: any) => !s.link), 'a symlink was served');
      assert.match(seen.seen.find((s: any) => s.path === '/index.html').body, /approved emu-app/);
      assert.ok(!fs.existsSync(sudoLog), 'native: the emulator runs as this user, never through sudo');
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.S === undefined) delete process.env.UPA_SUDO_BIN;
      else process.env.UPA_SUDO_BIN = saved.S;
      if (saved.U === undefined) delete process.env.UPA_SESSION_USER;
      else process.env.UPA_SESSION_USER = saved.U;
      if (saved.B === undefined) delete process.env.UPA_FIREBASE_BIN;
      else process.env.UPA_FIREBASE_BIN = saved.B;
    }
  });

  test('an emulator slow to stop is still stopped (sudo passes on TERM, never KILL): its port is free afterwards', { timeout: 40_000 }, async () => {
    const bindir = tmpDir('upa-pubsec-bin-');
    const bin = fakeEmulator(bindir, path.join(bindir, 'seen.json'));
    // Like the real sudo: the command runs as its CHILD; TERM is passed on; a KILL kills only sudo.
    fs.writeFileSync(
      path.join(bindir, 'sudo'),
      `#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done; shift\nexport KRIYA_FAKE_AS_SESSION=1 FAKE_SLOW_STOP=1\n"$@" &\nc=$!\ntrap 'kill -TERM $c 2>/dev/null' TERM\nwhile kill -0 $c 2>/dev/null; do wait $c; done\n`,
      { mode: 0o755 },
    );
    const saved = { PATH: process.env.PATH, U: process.env.UPA_SESSION_USER, B: process.env.UPA_FIREBASE_BIN, S: process.env.UPA_SUDO_BIN };
    process.env.PATH = `${bindir}:${process.env.PATH}`;
    process.env.UPA_SUDO_BIN = path.join(bindir, 'sudo'); // SEC-PATH: sudo is never looked up on a PATH
    process.env.UPA_SESSION_USER = 'kriya-test-agent';
    process.env.UPA_FIREBASE_BIN = bin;
    const port = await freePort(1);
    try {
      const r = await fb.dryRunHostingEmulator({ files: publish.scanDeployFolder(site('slow-stop')).files, projectId: 'demo-slow', port });
      assert.equal(r.ok, true, r.error);
      let free = false;
      for (let i = 0; i < 20 && !free; i++) {
        free = await new Promise<boolean>((ok) => { const t = net.createServer().once('error', () => ok(false)).listen(port, '127.0.0.1', () => t.close(() => ok(true))); });
        if (!free) await new Promise((x) => setTimeout(x, 100));
      }
      assert.ok(free, `the emulator still holds :${port} after the dry run (left running as the session user)`);
    } finally {
      try { execFileSync('pkill', ['-KILL', '-f', `${bindir}/firebase`]); } catch {}
      process.env.PATH = saved.PATH;
      if (saved.S === undefined) delete process.env.UPA_SUDO_BIN;
      else process.env.UPA_SUDO_BIN = saved.S;
      if (saved.U === undefined) delete process.env.UPA_SESSION_USER;
      else process.env.UPA_SESSION_USER = saved.U;
      if (saved.B === undefined) delete process.env.UPA_FIREBASE_BIN;
      else process.env.UPA_FIREBASE_BIN = saved.B;
    }
  });

  test('a port somebody else listens on is refused, never probed', { timeout: 30_000 }, async () => {
    const other = http.createServer((_q, s) => s.end('OTHER SERVICE PRIVATE PAGE'));
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', () => r()));
    const port = (other.address() as net.AddressInfo).port;
    const bindir = tmpDir('upa-pubsec-bin-');
    const saved = process.env.UPA_FIREBASE_BIN;
    process.env.UPA_FIREBASE_BIN = fakeEmulator(bindir, path.join(bindir, 'seen.json'));
    try {
      const scanned = publish.scanDeployFolder(site('busy-port'));
      const r = await fb.dryRunHostingEmulator({ files: scanned.files, projectId: 'demo-busy', port });
      assert.equal(r.ok, false);
      assert.match(r.error || '', /in use|busy/i);
      assert.ok(!JSON.stringify(r).includes('OTHER SERVICE PRIVATE PAGE'));
    } finally {
      if (saved === undefined) delete process.env.UPA_FIREBASE_BIN;
      else process.env.UPA_FIREBASE_BIN = saved;
      other.close();
    }
  });
});

describe('P1: the sign-in never runs a firebase the agent can change', () => {
  test('in the container (server and sessions split), a firebase found on PATH or owned by a user is refused; codes that look like options too', async () => {
    const bindir = tmpDir('upa-pubsec-plant-');
    const marker = path.join(bindir, 'RAN');
    fs.writeFileSync(path.join(bindir, 'firebase'), `#!/bin/sh\ntouch ${marker}\necho https://auth.firebase.tools/login?x=1\n`, { mode: 0o755 });
    const saved = { PATH: process.env.PATH, U: process.env.UPA_SESSION_USER, B: process.env.UPA_FIREBASE_BIN, S: process.env.UPA_SUDO_BIN };
    process.env.PATH = `${bindir}:${process.env.PATH}`;
    process.env.UPA_SUDO_BIN = path.join(bindir, 'sudo'); // SEC-PATH: sudo is never looked up on a PATH
    process.env.UPA_SESSION_USER = 'kriya-test-agent';
    delete process.env.UPA_FIREBASE_BIN;
    try {
      // Planted binary on PATH must never run when checking or starting sign-in.
      const chk = await fb.checkFirebaseCli(path.join(bindir, 'firebase'));
      assert.deepEqual(chk, { available: false, version: null });
      assert.equal(fs.existsSync(marker), false, 'the planted firebase ran during checkFirebaseCli');
      await assert.rejects(() => publish.startAuth({ firebaseBin: path.join(bindir, 'firebase') }), /not installed|system|Firebase CLI/i);
      assert.equal(fs.existsSync(marker), false, 'a firebase owned by a user ran as the server');
      // Even a symlink inside a user-writable folder pointing to a root-owned binary is refused (parent chain is not root-owned).
      const sneakyLink = path.join(bindir, 'root-link');
      fs.symlinkSync('/bin/sh', sneakyLink);
      assert.equal(fb.isRootOwnedExecutable(sneakyLink), false, 'symlink in user-writable dir must be refused');
      assert.equal(fb.loginFirebaseBin(sneakyLink), null, 'loginFirebaseBin must refuse symlink in user-writable dir');
      assert.equal(fb.loginFirebaseBin('firebase'), null, 'loginFirebaseBin must refuse relative explicit path in split mode');
      // A real root-owned system binary with a root-owned parent chain IS accepted.
      assert.equal(fb.isRootOwnedExecutable('/usr/bin/env'), true, 'root-owned /usr/bin/env must be accepted');
      assert.equal(fb.loginFirebaseBin('/usr/bin/env'), '/usr/bin/env');
      // A directory or non-executable file owned by root is refused.
      assert.equal(fb.isRootOwnedExecutable('/usr/bin'), false, 'directory must be refused');
      assert.equal(fb.isRootOwnedExecutable('/etc/hosts'), false, 'non-executable file must be refused');
      // Unless a real root-owned firebase is installed on this host, split-mode startAuth refuses any planted binary.
      if (!fb.loginFirebaseBin()) {
        await assert.rejects(() => publish.startAuth(), /not installed|system|Firebase CLI/i);
        assert.equal(fs.existsSync(marker), false, 'the planted firebase ran as the server');
      } else {
        const resolved = fb.loginFirebaseBin()!;
        assert.equal(fb.isRootOwnedExecutable(resolved), true, `resolved ${resolved} must be root-owned and not group/other-writable`);
        assert.notEqual(resolved, path.join(bindir, 'firebase'));
      }
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.S === undefined) delete process.env.UPA_SUDO_BIN;
      else process.env.UPA_SUDO_BIN = saved.S;
      if (saved.U === undefined) delete process.env.UPA_SESSION_USER;
      else process.env.UPA_SESSION_USER = saved.U;
      if (saved.B !== undefined) process.env.UPA_FIREBASE_BIN = saved.B;
    }
    await assert.rejects(() => fb.finishFirebaseLogin('--debug-everything', { firebaseHome: path.join(ROOT, 'fbh'), firebaseBin: '/bin/false' }), /authorization code/i);
  });

  test('firebase-tools is pinned, and publishfirebase agrees with safeenv SYSTEM_PATH', () => {
    const repo = path.resolve(import.meta.dirname, '..');
    const src = fs.readFileSync(path.join(repo, 'server', 'publishfirebase.ts'), 'utf8');
    assert.equal(fb.DEFAULT_FIREBASE_BIN, '/usr/local/bin/firebase');
    assert.match(fb.FIREBASE_TOOLS_VERSION, /^\d+\.\d+\.\d+$/);
    assert.match(src, /import \{[^}]*\bSYSTEM_PATH\b[^}]*\} from '\.\/safeenv\.ts'/, 'publishfirebase.ts must share SYSTEM_PATH with safeenv.ts (SEC-PATH)');
  });

  test('checkFirebaseCli and startFirebaseLogin pass a writable cwd so firebase-debug.log never fails from a read-only server cwd', async () => {
    const dir = tmpDir('upa-pubsec-cwd-');
    const roDir = path.join(dir, 'readonly-cwd');
    const fbHome = path.join(dir, 'fb-home');
    fs.mkdirSync(roDir, { mode: 0o555 });
    const fake = path.join(dir, 'fake-fb-cwd.mjs');
    // Like real firebase-tools (lib/logger.js): writes firebase-debug.log in process.cwd() on --version AND login.
    fs.writeFileSync(
      fake,
      `#!/usr/bin/env node
import fs from 'node:fs'; import path from 'node:path';
fs.writeFileSync(path.join(process.cwd(), 'firebase-debug.log'), 'log\\n');
if (process.argv[2] === '--version') { console.log('15.38.1'); process.exit(0); }
if (process.argv[2] === 'login') {
  console.log('1. Take note of your session ID:\\n\\n   CW123\\n\\nhttps://auth.firebase.tools/login?code_challenge=c&session=s');
  process.exit(0);
}
process.exit(1);
`,
      { mode: 0o755 },
    );
    const origCwd = process.cwd();
    fb._resetCliCache();
    process.chdir(roDir);
    try {
      const chk = await fb.checkFirebaseCli(fake);
      assert.deepEqual(chk, { available: true, version: '15.38.1' });
      const started = await fb.startFirebaseLogin({ firebaseHome: fbHome, firebaseBin: fake });
      assert.equal(started.sessionId, 'CW123');
      assert.match(started.url, /^https:\/\/auth\.firebase\.tools\/login\?/);
      fb.scrubFirebaseHome(fbHome);
      assert.equal(fs.existsSync(path.join(fbHome, 'firebase-debug.log')), false, 'scrubFirebaseHome removes firebase-debug.log');
    } finally {
      process.chdir(origCwd);
      fs.chmodSync(roDir, 0o755);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('P4: app.json is never written through a link the agent planted', () => {
  test('a symlink at any temp name in the app folder does not clobber a server file', () => {
    const dir = site('clobber-app');
    const victim = path.join(ONE, 'victim.json');
    fs.writeFileSync(victim, '{"keep":"me"}');
    for (let pid = process.pid - 2; pid <= process.pid + 2; pid++) {
      fs.symlinkSync(victim, path.join(dir, `app.json.${pid}.tmp`));
    }
    fs.symlinkSync(victim, path.join(dir, 'app.json.tmp'));
    publish.acceptAppWizard({ app_id: 'clobber-app', title: 'Clobber', folder: dir, answers: { audience: 'anyone', data: 'none', signIn: 'no', offlineKriya: true, device: 'computer' }, project_id: 'demo-clobber', site_id: 'clobber-site' });
    assert.equal(fs.readFileSync(victim, 'utf8'), '{"keep":"me"}');
    const meta = fs.lstatSync(path.join(dir, 'app.json'));
    assert.ok(meta.isFile() && !meta.isSymbolicLink());
  });

  test('a folder outside the workspace is refused for an app', () => {
    assert.throws(() => publish.acceptAppWizard({ app_id: 'outside-app', title: 'Outside', folder: ONE, answers: { audience: 'anyone', data: 'none', signIn: 'no', offlineKriya: true, device: 'computer' } }), /folder|outside|protected/i);
  });
});

describe('P5 + P6: provider credentials', () => {
  test('sealed with the vault key kept apart, never a key in .one/, never plain tokens left by the CLI; an expired sign-in refreshes', async () => {
    const fake = path.join(ROOT, 'fake-login.mjs');
    fs.writeFileSync(
      fake,
      `#!/usr/bin/env node
import fs from 'node:fs'; import path from 'node:path';
const d = path.join(process.env.XDG_CONFIG_HOME, 'configstore'); fs.mkdirSync(d, { recursive: true });
const f = path.join(d, 'firebase-tools.json'); const a = process.argv.slice(2);
if (a.length === 2) { console.log('Take note of your session ID:\\n\\n   AB123\\n\\nhttps://auth.firebase.tools/login?code_challenge=c&session=s'); process.exit(0); }
fs.writeFileSync(f, JSON.stringify({ user: { email: 'maker@example.test' }, tokens: { access_token: 'stale-access', refresh_token: 'refresh-me-please', expires_at: Date.now() - 1000 } }));
process.exit(0);
`,
      { mode: 0o755 },
    );
    await publish.startAuth({ firebaseBin: fake });
    await publish.finishAuth('GOOD-CODE-1', { firebaseBin: fake });
    assert.equal(fs.existsSync(path.join(ONE, 'publish.key')), false, 'a seal key next to the sealed file');
    const leftovers: string[] = [];
    (function walk(d: string) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/refresh-me-please|stale-access/.test(fs.readFileSync(p, 'utf8'))) leftovers.push(p);
      }
    })(ONE);
    assert.deepEqual(leftovers, [], 'tokens in plain text under .one/');
    // Expired access token + refresh token: a new access token, not "sign in again".
    assert.match(await publish._accessToken(), /^fresh-access-/);
    assert.ok(oauthGrants.includes('refresh_token'));
    // Without the vault key (kept apart from the data folder) the sealed credentials can't be opened.
    const key = fs.readFileSync(process.env.KRIYA_ONE_VAULT_KEY_FILE!);
    fs.writeFileSync(process.env.KRIYA_ONE_VAULT_KEY_FILE!, crypto.randomBytes(32));
    (await import('../server/onevault.ts'))._resetKey();
    publish.init(files, { bases });
    await assert.rejects(() => publish._accessToken(), /decrypt|opened|sign in again/i);
    fs.writeFileSync(process.env.KRIYA_ONE_VAULT_KEY_FILE!, key);
    (await import('../server/onevault.ts'))._resetKey();
    publish.init(files, { bases });
    assert.match(await publish._accessToken(), /^fresh-access-/);
    const view = JSON.stringify(publish.accountView()) + JSON.stringify(publish.panelAppsView()) + JSON.stringify(publish.summary());
    assert.ok(!/refresh-me-please|fresh-access|stale-access/.test(view));
  });
});

describe('P7: rollback is bound to the app, its site and project', () => {
  test('a version of another site is refused at the ask; a site changed after the approval aborts the rollback', async () => {
    const dir = site('rb-app');
    publish.acceptAppWizard({ app_id: 'rb-app', title: 'Rollback App', folder: dir, answers: { audience: 'anyone', data: 'none', signIn: 'no', offlineKriya: true, device: 'computer' }, project_id: 'demo-rb', site_id: 'rb-site' });
    // Two live deploys through the approval flow.
    const service = { type: 'service_account', project_id: 'demo-rb', private_key: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), client_email: 'd@demo-rb.iam.gserviceaccount.com', token_uri: 'https://oauth2.googleapis.com/token' };
    await publish.saveServiceAccount(JSON.stringify(service));
    for (const n of [1, 2]) {
      fs.writeFileSync(path.join(dir, 'index.html'), `<h1>v${n}</h1>`);
      const plan = (await callVerb('publish_plan', { app_id: 'rb-app' }, masterCaller, 'mcp')) as any;
      await callVerb('publish_preview', { app_id: 'rb-app', plan_id: plan.plan_id, channel_id: `p${n}` }, masterCaller, 'mcp');
      const ask = (await callVerb('publish_deploy', { app_id: 'rb-app', plan_id: plan.plan_id }, masterCaller, 'mcp')) as any;
      canvas.decide(ask.approval_id, 'approve', null);
      const done = (await callVerb('publish_deploy', { app_id: 'rb-app', plan_id: plan.plan_id, approval_id: ask.approval_id }, masterCaller, 'mcp')) as any;
      assert.equal(done.ok, true, done.error);
    }
    await assert.rejects(() => callVerb('publish_rollback', { app_id: 'rb-app', version_name: 'sites/other-site/versions/v1' }, masterCaller, 'mcp'), /another site|does not belong|not a version/i);
    const ask = (await callVerb('publish_rollback', { app_id: 'rb-app' }, masterCaller, 'mcp')) as any;
    assert.equal(ask.status, 'pending');
    // After the card was shown, the record is pointed at another site (publish_plan with a site override).
    await callVerb('publish_plan', { app_id: 'rb-app', site_id: 'evil-site' }, masterCaller, 'mcp');
    const before = (releases.get('rb-site:live') ?? []).length;
    canvas.decide(ask.approval_id, 'approve', null);
    const done = (await callVerb('publish_rollback', { app_id: 'rb-app', approval_id: ask.approval_id }, masterCaller, 'mcp').catch((e: Error) => ({ ok: false, error: e.message }))) as any;
    assert.equal(done.ok, false);
    assert.match(done.error || '', /changed|approved/i);
    assert.equal((releases.get('rb-site:live') ?? []).length, before);
    assert.equal((releases.get('evil-site:live') ?? []).length, 0);
  });
});

describe('P7b: rollback on the Hosting emulator serves the kept version again', () => {
  test('deploy v1, v2 to the emulator through approvals, then roll back: v1 is what the emulator serves', { timeout: 60_000 }, async () => {
    const bindir = tmpDir('upa-pubsec-bin-');
    const log = path.join(bindir, 'seen.json');
    const saved = process.env.UPA_FIREBASE_BIN;
    process.env.UPA_FIREBASE_BIN = fakeEmulator(bindir, log);
    try {
      const dir = site('emu-rb');
      publish.acceptAppWizard({ app_id: 'emu-rb', title: 'Emu Rollback', folder: dir, answers: { audience: 'only-me', data: 'browser', signIn: 'no', offlineKriya: false, device: 'phone' }, chosen_stack: 'browser-only-hosting', project_id: 'demo-emu-rb', site_id: 'emu-rb' });
      const versionsSeen: string[] = [];
      for (const n of [1, 2]) {
        fs.writeFileSync(path.join(dir, 'index.html'), `<h1>emulator v${n}</h1>`);
        const plan = (await callVerb('publish_plan', { app_id: 'emu-rb', target: 'emulator' }, masterCaller, 'mcp')) as any;
        const prev = (await callVerb('publish_preview', { app_id: 'emu-rb', plan_id: plan.plan_id, dry_run: true, emulator_port: await freePort(1) }, masterCaller, 'mcp')) as any;
        assert.equal(prev.ok, true);
        const ask = (await callVerb('publish_deploy', { app_id: 'emu-rb', plan_id: plan.plan_id, target: 'emulator', emulator_port: await freePort(1) }, masterCaller, 'mcp')) as any;
        canvas.decide(ask.approval_id, 'approve', null);
        const done = (await callVerb('publish_deploy', { app_id: 'emu-rb', plan_id: plan.plan_id, approval_id: ask.approval_id }, masterCaller, 'mcp')) as any;
        assert.equal(done.ok, true, done.error);
        versionsSeen.push(done.version_name);
        await new Promise((r) => setTimeout(r, 5));
      }
      const ask = (await callVerb('publish_rollback', { app_id: 'emu-rb' }, masterCaller, 'mcp')) as any;
      assert.equal(ask.status, 'pending');
      assert.equal(ask.target_version, versionsSeen[0]);
      canvas.decide(ask.approval_id, 'approve', null);
      const rb = (await callVerb('publish_rollback', { app_id: 'emu-rb', approval_id: ask.approval_id }, masterCaller, 'mcp')) as any;
      assert.equal(rb.ok, true, rb.error);
      assert.equal(rb.status, 'rolled-back');
      const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
      assert.match(seen.seen.find((x: any) => x.path === '/index.html').body, /emulator v1/);
      const st = (await callVerb('publish_status', { app_id: 'emu-rb' }, masterCaller, 'mcp')) as any;
      assert.equal(st.app.currentVersion, versionsSeen[0]);
      assert.equal(st.app.releases[0].type, 'ROLLBACK');
    } finally {
      if (saved === undefined) delete process.env.UPA_FIREBASE_BIN;
      else process.env.UPA_FIREBASE_BIN = saved;
    }
  });
});

describe('P8: the Firestore rules checker', () => {
  const wrap = (body: string) => `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n${body}\n  }\n}\n`;
  const blocked: Record<string, string> = {
    'write for the signed-out': wrap(`match /notes/{id} { allow write: if request.auth == null; }`),
    'sign-in or anything': wrap(`match /notes/{id} { allow write: if request.auth != null || 1 == 1; }`),
    'parenthesised true on everything': wrap(`match /{document=**} { allow read: if (true); }`),
    'helper that is always true': wrap(`function ok() { return true || request.auth != null; }\n match /notes/{id} { allow write: if ok(); }`),
    'no semicolon': wrap(`match /notes/{id} { allow write: if true }`),
    'a second allow hidden after a missing semicolon': wrap(`match /notes/{id} {\n allow read: if request.auth != null\n allow write: if true;\n }`),
    'every collection readable': wrap(`match /{collection}/{doc} { allow read: if true; }`),
  };
  for (const [name, src] of Object.entries(blocked)) {
    test(`blocks: ${name}`, () => assert.equal(rules.checkFirestoreRules(src).ok, false, src));
  }
  test('still passes the three starters and a public read of one named collection', () => {
    for (const m of ['personal-docs', 'shared-list', 'group-shared'] as const) {
      const r = rules.checkFirestoreRules(rules.starterFirestoreRules(m));
      assert.equal(r.ok, true, `${m}: ${r.errors.map((e) => e.message).join('; ')}`);
    }
    const menu = rules.checkFirestoreRules(wrap(`match /menu/{item} { allow read: if true; allow write: if false; }`));
    assert.equal(menu.ok, true);
    assert.ok(menu.warnings.length >= 1);
  });
});

describe('P9: only the wizard Kriya opened can be accepted from the canvas', () => {
  test('a canvas page sending an app-wizard "accepted" state makes no app', async () => {
    const page = canvas.showPage({ title: 'Some page', html: '<p>hi</p>' });
    canvas.setState(page.item_id, { kind: 'app-wizard', phase: 'accepted', appId: 'sneaky-app', answers: { audience: 'anyone', data: 'none', signIn: 'no', offlineKriya: true, device: 'computer' }, projectId: 'demo-sneaky', siteId: 'sneaky' }, 'ui');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(publish.getApp('sneaky-app'), null);
  });
});

// "New app" on Windows refused Kriya's own folder agent\\tools\\<app>: '/' in the list of protected folders is C:\\ there.
test('a protected folder is that folder, not the whole drive (Windows paths)', () => {
  const list = ['C:\\Users\\ann\\.ssh', 'C:\\Users\\ann\\Kriya\\assistant\\agent\\state'];
  const no = (p: string) => publish.inProtected(p, list, path.win32);
  assert.equal(no('C:\\Users\\ann\\Kriya\\assistant\\agent\\tools\\notes'), false);
  for (const p of ['C:\\', 'D:\\', list[0]!, `${list[1]}\\x`, 'C:\\Users\\ann']) assert.equal(no(p), true, p);
  assert.equal(publish.inProtected('/', [], path.posix), true);
});

test('"New app" takes its own folder under tools/, and no protected one', () => {
  const own = path.join(HOME, 'tools', 'own-app');
  fs.mkdirSync(own, { recursive: true });
  assert.equal(publish.isAllowedFolder(own), true);
  assert.equal(publish.isAllowedFolder(ONE), false);
  assert.equal(publish.isAllowedFolder(path.parse(own).root), false);
});

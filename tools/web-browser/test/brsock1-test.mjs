// NAT-BRSOCK1: a Unix socket path has a hard length limit (sun_path: 104 bytes on macOS, 108 on Linux, NUL included),
// so browserd could not start when the Kriya folder path is long (a long home folder on a Mac). The socket now moves
// to a short private folder under /tmp (named after a hash of the run folder, so the broker and its clients agree)
// whenever <run>/browserd.sock would be too long; a folder there that is not this user's private one is refused.
// The same limit exists on Linux, so this is tested here with a long home path, end to end with a fake Chromium.
// Usage: node --test test/brsock1-test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as sockcdp from '../lib/sockcdp.mjs';

const { placement, jsonRequest } = sockcdp;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const BROWSERD = path.join(HERE, '..', 'lib', 'browserd.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brsock1-'));
const cleanup = [];
after(() => {
  for (const f of cleanup) try { f(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});

// A home folder long enough that <home>/Kriya/assistant/agent/tool-data/web-browser/browserd/browserd.sock is > 108 bytes.
const LONG_HOME = path.join(tmp, 'Users', 'a-very-long-user-name-for-the-socket-path-limit', 'Library', 'Application Support', 'deep');
const LONG_STATE = path.join(LONG_HOME, 'Kriya', 'assistant', 'agent', 'tool-data', 'web-browser');
const bytes = (s) => Buffer.byteLength(s);

test('the long-home fixture really is past both limits', () => {
  assert.ok(bytes(path.join(LONG_STATE, 'browserd', 'browserd.sock')) > 108);
});

test('placement keeps a short socket path on macOS (≤103 bytes) and Linux (≤107 bytes) for a long home folder', () => {
  for (const [platform, max] of [['darwin', 103], ['linux', 107]]) {
    const p = placement(LONG_STATE, { KRIYA_RUNTIME: 'native' }, platform);
    assert.equal(p.transport, 'unix');
    assert.ok(bytes(p.socket) <= max, `${platform}: ${p.socket} is ${bytes(p.socket)} bytes`);
    // The run folder (transfer, profile …) stays where it was: only the socket moves.
    assert.equal(p.run, path.join(LONG_STATE, 'browserd'));
    // Same run folder → same socket (the broker and every client agree); another run folder → another socket.
    assert.equal(placement(LONG_STATE, { KRIYA_RUNTIME: 'native' }, platform).socket, p.socket);
    assert.notEqual(placement(`${LONG_STATE}-2`, { KRIYA_RUNTIME: 'native' }, platform).socket, p.socket);
    // The dev/container placement (not native) gets the same treatment.
    assert.ok(bytes(placement(LONG_STATE, { WEB_BROWSER_USER: 'no-such-user-xyz' }, platform).socket) <= max);
  }
});

test('a short state folder keeps its socket in <run>/browserd.sock (nothing changes for the usual case)', () => {
  const st = path.join(tmp, 's');
  assert.equal(placement(st, { KRIYA_RUNTIME: 'native' }, 'darwin').socket, path.join(st, 'browserd', 'browserd.sock'));
  assert.equal(placement(st, { KRIYA_RUNTIME: 'native' }, 'linux').socket, path.join(st, 'browserd', 'browserd.sock'));
  // The isolated container folder is short and never moves.
  assert.equal(sockcdp.unixSocketPath?.(sockcdp.ISOLATED_RUN, 'linux'), path.join(sockcdp.ISOLATED_RUN, 'browserd.sock'));
});

test('a 105-byte socket path is fine on Linux but moves on macOS', () => {
  const run = path.join('/', 'x'.repeat(105 - '/browserd.sock'.length - 1));
  assert.equal(bytes(path.join(run, 'browserd.sock')), 105);
  assert.equal(sockcdp.unixSocketPath(run, 'linux'), path.join(run, 'browserd.sock'));
  assert.notEqual(sockcdp.unixSocketPath(run, 'darwin'), path.join(run, 'browserd.sock'));
});

test('a planted short folder (not private to this user) is refused by the broker side and the client side', () => {
  const run = path.join(LONG_STATE, 'browserd-planted');
  const sock = sockcdp.unixSocketPath(run, process.platform);
  const dir = path.dirname(sock);
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { mode: 0o755 });
  fs.chmodSync(dir, 0o755); // as another local user would leave it: others can enter (and with 0777, plant a fake broker)
  assert.throws(() => sockcdp.ensureSocketDir(sock), /not private/);
  assert.throws(() => sockcdp.resolveEndpoint(sock), /not private/);
  // A symlink in its place is refused too.
  fs.rmSync(dir, { recursive: true, force: true });
  fs.symlinkSync(tmp, dir);
  assert.throws(() => sockcdp.ensureSocketDir(sock), /not private/);
  fs.rmSync(dir, { force: true });
  // Made by us: fine, 0700.
  sockcdp.ensureSocketDir(sock);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.doesNotThrow(() => sockcdp.resolveEndpoint(sock));
});

test('net.listen on the long <run>/browserd.sock fails: the bug this fixes', async () => {
  const longSock = path.join(LONG_STATE, 'browserd', 'browserd.sock');
  fs.mkdirSync(path.dirname(longSock), { recursive: true });
  const listen = (p) => new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', (e) => resolve({ err: e }));
    s.listen(p, () => resolve({ s }));
  });
  const bad = await listen(longSock);
  if (bad.s) bad.s.close();
  assert.ok(bad.err, 'the over-long path must not be bindable (else this test proves nothing)');
});

test('browserd starts under a long home folder and answers /json/version on the placement socket (fake Chromium)', async () => {
  // A fake Chromium: answers every CDP command on the pipe (fd 3 in, fd 4 out), as --remote-debugging-pipe does.
  const fake = path.join(tmp, 'fake-chromium.mjs');
  fs.writeFileSync(fake, `#!${process.execPath}
import fs from 'node:fs';
const out = fs.createWriteStream(null, { fd: 4 });
let buf = '';
fs.createReadStream(null, { fd: 3 }).on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\\0')) >= 0) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    const result = m.method === 'Browser.getVersion' ? { product: 'FakeChrome/1.0', protocolVersion: '1.3', userAgent: 'fake' } : m.method === 'Target.getTargets' ? { targetInfos: [] } : {};
    out.write(JSON.stringify({ id: m.id, result, ...(m.sessionId ? { sessionId: m.sessionId } : {}) }) + '\\0');
  }
});
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1 << 30);
`, { mode: 0o755 });
  const env = { ...process.env, KRIYA_RUNTIME: 'native', KRIYA_CHROMIUM_NO_SANDBOX: '1' };
  delete env.WEB_BROWSER_RUN;
  delete env.WEB_BROWSER_TRANSPORT;
  const p = placement(LONG_STATE, env);
  const child = spawn(process.execPath, [BROWSERD, JSON.stringify({ state: LONG_STATE, exe: fake })], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  cleanup.push(() => { try { process.kill(child.pid, 'SIGKILL'); } catch {} fs.rmSync(path.dirname(p.socket), { recursive: true, force: true }); });
  const exited = new Promise((r) => child.once('exit', (code) => r(code)));
  let version = null;
  for (let i = 0; i < 100 && version == null; i++) {
    const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r(undefined), 100))]);
    if (code !== undefined) break;
    version = await jsonRequest(p.socket, '/json/version', 1000).catch(() => null);
  }
  child.kill('SIGTERM');
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  assert.ok(version, `browserd did not answer on ${p.socket}\n${err}`);
  assert.match(JSON.stringify(version), /FakeChrome/);
  assert.match(err, new RegExp(`on ${p.socket.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(!fs.existsSync(p.socket), 'the socket is removed when browserd quits');
});

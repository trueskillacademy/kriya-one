import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpDir } from './harness.ts';

// NAT-MACX64 · the release side of the Intel Mac app: the download rows, the in-app updater and install-app.sh take
// Kriya-One-<v>-x64-unsigned.* on an Intel Mac (macOS 12+) and the arm64 files on Apple silicon; an Intel Mac below
// macOS 12, or a release without the Intel app, is told so plainly before anything is downloaded or changed.

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = tmpDir('kriya-macx64-rel-');
const { downloads } = await import(pathToFileURL(path.join(REPO, 'scripts', 'download-snippet.mjs')).href);
const upd = await import(pathToFileURL(path.join(REPO, 'desktop', 'updater.mjs')).href);

const H = (c: string) => c.repeat(64);
const SUMS = [
  `${H('a')}  Kriya-One-0.5.2-arm64-unsigned.dmg`,
  `${H('b')}  Kriya-One-0.5.2-arm64-unsigned.zip`,
  `${H('c')}  Kriya-One-0.5.2-x64-unsigned.dmg`,
  `${H('d')}  Kriya-One-0.5.2-x64-unsigned.zip`,
  `${H('e')}  KriyaOne-Setup-0.5.2-x64-unsigned.exe`,
  `${H('f')}  install.sh`,
].join('\n');

test('the portal download rows: an "Intel Mac (macOS 12+)" row next to Apple silicon, with its own SHA-256', () => {
  const rows = downloads(SUMS) as Array<{ label: string; file: string; sha256: string }>;
  const intel = rows.find((r) => r.file === 'Kriya-One-0.5.2-x64-unsigned.dmg');
  assert.equal(intel?.label, 'Intel Mac (macOS 12+)');
  assert.equal(intel?.sha256, H('c'));
  assert.deepEqual(
    rows.map((r) => r.label),
    ['macOS · Apple silicon', 'Intel Mac (macOS 12+)', 'Windows 10/11 · 64-bit', 'Linux (and the server)'],
  );
});

test('the in-app updater takes the x64 app on an Intel Mac and the arm64 one on Apple silicon', () => {
  assert.deepEqual(upd.assetFor('0.5.2', { platform: 'darwin', arch: 'x64' }), ['zip', 'dmg', 'app.tar.gz'].map((e) => `Kriya-One-0.5.2-x64-unsigned.${e}`));
  assert.equal(upd.assetFor('0.5.2', { platform: 'darwin', arch: 'arm64' })[0], 'Kriya-One-0.5.2-arm64-unsigned.zip');
});

/** A local release channel (plain http to 127.0.0.1, which install-app.sh allows for tests). */
async function channel(files: Record<string, string>) {
  const reqs: string[] = [];
  const server = http.createServer((req, res) => {
    reqs.push(req.url ?? '');
    const name = (req.url ?? '').replace(/^\/ch\//, '');
    if (!(name in files)) {
      res.writeHead(404).end('not found');
      return;
    }
    const body = Buffer.from(files[name]!);
    res.writeHead(req.headers.range ? 206 : 200, { 'content-length': String(req.headers.range ? 1 : body.length), ...(req.headers.range ? { 'content-range': `bytes 0-0/${body.length}` } : {}) });
    res.end(req.headers.range ? body.subarray(0, 1) : body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}/ch`, reqs, close: () => new Promise((r) => server.close(r)) };
}

function installApp(env: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(ROOT, 'run-'));
  const copy = path.join(dir, 'install-app.sh');
  fs.copyFileSync(path.join(REPO, 'deploy', 'one', 'install-app.sh'), copy);
  fs.mkdirSync(path.join(dir, 'Applications'));
  return new Promise<{ code: number; err: string }>((resolve) => {
    const c = spawn('bash', [copy, '--no-open'], {
      env: { PATH: process.env.PATH!, HOME: dir, KRIYA_NATIVE_OS: 'Darwin', KRIYA_APPLICATIONS: path.join(dir, 'Applications'), ...env },
    });
    let err = '';
    c.stderr.on('data', (d) => (err += d));
    c.stdout.on('data', () => {});
    c.on('exit', (code) => resolve({ code: code ?? -1, err }));
  });
}

test('install-app.sh on an Intel Mac below macOS 12: says it needs 12, downloads nothing', async () => {
  const ch = await channel({ 'latest.json': '{"version":"0.5.2"}', SHA256SUMS: SUMS });
  try {
    const r = await installApp({ KRIYA_NATIVE_ARCH: 'x86_64', KRIYA_MACOS_VERSION: '11.7.10', KRIYA_CHANNEL: ch.base });
    assert.equal(r.code, 1);
    assert.match(r.err, /Kriya One for Intel Macs needs macOS 12 \(Monterey\) or newer; this Mac has macOS 11\.7\.10/);
    assert.deepEqual(ch.reqs, [], 'not even latest.json');
  } finally {
    await ch.close();
  }
});

test('install-app.sh on an Intel Mac (macOS 12.7.6): a release without the Intel app says so; with it, the x64 zip is taken', async () => {
  const noIntel = await channel({ 'latest.json': '{"version":"0.5.2"}', SHA256SUMS: SUMS.split('\n').filter((l) => !l.includes('-x64-unsigned.')).join('\n') });
  try {
    const r = await installApp({ KRIYA_NATIVE_ARCH: 'x86_64', KRIYA_MACOS_VERSION: '12.7.6', KRIYA_CHANNEL: noIntel.base });
    assert.equal(r.code, 1);
    assert.match(r.err, /the release 0\.5\.2 has no Intel Mac app \(Kriya-One-0\.5\.2-x64-unsigned\.zip\) in its SHA256SUMS yet: nothing was changed/);
  } finally {
    await noIntel.close();
  }
  const ch = await channel({ 'latest.json': '{"version":"0.5.2"}', SHA256SUMS: SUMS });
  try {
    const r = await installApp({ KRIYA_NATIVE_ARCH: 'x86_64', KRIYA_MACOS_VERSION: '12.7.6', KRIYA_CHANNEL: ch.base });
    assert.equal(r.code, 1, 'the test channel has no app bytes');
    assert.ok(ch.reqs.includes('/ch/Kriya-One-0.5.2-x64-unsigned.zip'), ch.reqs.join(' '));
    assert.ok(!ch.reqs.some((u) => u.includes('arm64')), 'never the Apple silicon app');
  } finally {
    await ch.close();
  }
  // Apple silicon on any macOS: the arm64 app (the macOS 12 rule is the Intel app's).
  const arm = await channel({ 'latest.json': '{"version":"0.5.2"}', SHA256SUMS: SUMS });
  try {
    await installApp({ KRIYA_NATIVE_ARCH: 'arm64', KRIYA_MACOS_VERSION: '14.6', KRIYA_CHANNEL: arm.base });
    assert.ok(arm.reqs.includes('/ch/Kriya-One-0.5.2-arm64-unsigned.zip'), arm.reqs.join(' '));
  } finally {
    await arm.close();
  }
});

// INSTALL-MIRROR1: when getkriya.in cannot be reached or is blocked, the installers (install.sh, install-app.sh,
// install.ps1, install-app.ps1), the updater (desktop/updater.mjs, server/oneversion.ts, server/nativeupdater.ts)
// and the kriya-host/kriya-clicker launchers try kriya-ai.web.app by themselves, once, and say so in one line.
// Same checks on both addresses: wrong or missing SHA-256 is refused; a firewall's HTTP 200 HTML block page is
// recognised as not our file; only HTTPS and only the pinned hosts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { freePort, tmpDir } from './harness.ts';
import * as oneVersion from '../server/oneversion.ts';
import * as nativeUpdater from '../server/nativeupdater.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const INSTALL_SH = path.join(REPO, 'deploy', 'one', 'install.sh');
const INSTALL_APP_SH = path.join(REPO, 'deploy', 'one', 'install-app.sh');
const INSTALL_PS1 = path.join(REPO, 'deploy', 'one', 'install.ps1');
const INSTALL_APP_PS1 = path.join(REPO, 'deploy', 'one', 'install-app.ps1');
const updater: any = await import(pathToFileURL(path.join(REPO, 'desktop', 'updater.mjs')).href);
const hostLib: any = await import(pathToFileURL(path.join(REPO, 'npm', 'kriya-host', 'lib', 'platform.js')).href);

const ROOT = tmpDir('kriya-install-mirror-');
const BLOCK_HTML = '<!DOCTYPE html><html><head><title>Access Denied</title></head><body>Blocked by Corporate Firewall</body></html>';
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

type TlsCert = { key: Buffer; cert: Buffer; certFile: string };
let TLS: TlsCert;

function makeMirrorCert(dir: string): TlsCert {
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  const r = spawnSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
      '-subj', '/CN=getkriya.in',
      '-addext', 'subjectAltName=DNS:getkriya.in,DNS:kriya-ai.web.app,IP:127.0.0.1,DNS:localhost',
      '-keyout', key, '-out', cert,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert), certFile: cert };
}

type Mode =
  | { kind: 'ok'; files: Map<string, Buffer> }
  | { kind: 'blocked'; status?: number }
  | { kind: 'block-page'; contentType?: string }
  | { kind: 'redirect-evil'; target?: string }
  | { kind: 'stall' };

type StandIn = {
  port: number;
  hits: string[];
  setMode: (m: Mode) => void;
  close: () => Promise<void>;
};

const servers: StandIn[] = [];

async function startStandIn(initial: Mode): Promise<StandIn> {
  const port = await freePort(1);
  let mode = initial;
  const hits: string[] = [];
  const openSockets = new Set<{ destroy: () => void }>();
  const srv = https.createServer({ key: TLS.key, cert: TLS.cert }, (req, res) => {
    const p = new URL(req.url || '/', 'https://getkriya.in').pathname;
    hits.push(`${req.method} ${p}`);
    if (mode.kind === 'stall') {
      // Accept the request and never send response headers/body (simulates firewall drop/time-out).
      return;
    }
    if (mode.kind === 'blocked') {
      res.writeHead(mode.status ?? 403, { 'content-type': 'text/plain' });
      return void res.end('Forbidden by policy');
    }
    if (mode.kind === 'block-page') {
      const buf = Buffer.from(BLOCK_HTML, 'utf8');
      res.writeHead(200, { 'content-type': mode.contentType ?? 'text/html; charset=utf-8', 'content-length': buf.length });
      return void res.end(buf);
    }
    if (mode.kind === 'redirect-evil') {
      res.writeHead(302, { location: mode.target ?? 'https://evil.example/blocked' });
      return void res.end();
    }
    const buf = mode.files.get(p);
    if (!buf) {
      res.writeHead(404);
      return void res.end('not found');
    }
    const rg = String(req.headers.range || '').match(/^bytes=(\d+)-(\d*)$/);
    if (rg) {
      const a = Number(rg[1]);
      const b = rg[2] ? Math.min(Number(rg[2]), buf.length - 1) : buf.length - 1;
      res.writeHead(206, { 'content-range': `bytes ${a}-${b}/${buf.length}`, 'content-length': b - a + 1, 'content-type': 'application/octet-stream' });
      return void res.end(buf.subarray(a, b + 1));
    }
    const ct = p.endsWith('.json') ? 'application/json' : p.endsWith('SHA256SUMS') ? 'text/plain' : 'application/octet-stream';
    res.writeHead(200, { 'content-type': ct, 'content-length': buf.length });
    res.end(buf);
  });
  srv.on('connection', (sock) => {
    openSockets.add(sock);
    sock.on('close', () => openSockets.delete(sock));
  });
  await new Promise<void>((resolve) => srv.listen(port, '127.0.0.1', resolve));
  const s: StandIn = {
    port,
    hits,
    setMode: (m) => {
      mode = m;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const sock of openSockets) sock.destroy();
        srv.close(() => resolve());
      }),
  };
  servers.push(s);
  return s;
}

/** Node fetchImpl that routes getkriya.in -> primaryPort and kriya-ai.web.app -> mirrorPort over real TLS. */
function makeTlsFetch(primaryPort: number, mirrorPort: number): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(rawUrl);
    let port: number;
    if (u.hostname === 'getkriya.in') port = primaryPort;
    else if (u.hostname === 'kriya-ai.web.app') port = mirrorPort;
    else throw new Error(`unexpected host in test fetch: ${u.hostname}`);
    return await new Promise<Response>((resolve, reject) => {
      const req = https.request(
        {
          host: '127.0.0.1',
          port,
          path: u.pathname + u.search,
          method: init?.method || 'GET',
          servername: u.hostname,
          ca: TLS.cert,
          headers: { host: u.hostname, ...(init?.headers as Record<string, string> | undefined) },
        },
        (r) => {
          const chunks: Buffer[] = [];
          r.on('data', (d) => chunks.push(d));
          r.on('end', () => {
            const body = [204, 304].includes(r.statusCode!) ? null : Buffer.concat(chunks);
            resolve(new Response(body, { status: r.statusCode, headers: r.headers as Record<string, string> }));
          });
        },
      );
      req.on('error', reject);
      if (init?.signal) {
        if (init.signal.aborted) {
          req.destroy(new DOMException('Aborted', 'AbortError'));
          return;
        }
        init.signal.addEventListener('abort', () => req.destroy(new DOMException('Aborted', 'AbortError')), { once: true });
      }
      req.end();
    });
  }) as unknown as typeof fetch;
}

/** Build a minimal Kriya tarball + latest.json + SHA256SUMS for install.sh / oneversion / nativeupdater. */
function makeCliRelease(version: string, opts: { host?: string; badSha?: boolean; omitSha?: boolean } = {}) {
  const host = opts.host ?? 'getkriya.in';
  const dir = fs.mkdtempSync(path.join(ROOT, 'clirel-'));
  const app = path.join(dir, 'src', `kriya-one-${version}`);
  fs.mkdirSync(path.join(app, 'server'), { recursive: true });
  fs.mkdirSync(path.join(app, 'deploy', 'one'), { recursive: true });
  fs.writeFileSync(path.join(app, 'server', 'main.ts'), '// app\n');
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'kriya-one', version }));
  fs.writeFileSync(path.join(app, 'deploy', 'one', 'kriya-native.sh'), '#!/bin/sh\necho "kriya-native $*" >>"$NATIVE_LOG"\n', { mode: 0o755 });
  const tgzName = `kriya-one-${version}-source.tar.gz`;
  const tgzPath = path.join(dir, tgzName);
  assert.equal(spawnSync('tar', ['-czf', tgzPath, '-C', path.join(dir, 'src'), `kriya-one-${version}`]).status, 0);
  const tgzBuf = fs.readFileSync(tgzPath);
  const digest = opts.badSha ? '0'.repeat(64) : sha(tgzBuf);
  const asset = { url: `https://${host}/rel/${tgzName}`, sha256: digest, size: tgzBuf.length, filename: tgzName };
  const manifest = {
    version,
    notes: 'Mirror test release',
    assets: Object.fromEntries(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64'].map((k) => [k, asset])),
  };
  const sums = opts.omitSha ? `${'1'.repeat(64)}  other.tar.gz\n` : `${digest}  ${tgzName}\n`;
  const files = new Map<string, Buffer>([
    ['/rel/latest.json', Buffer.from(JSON.stringify(manifest, null, 2))],
    ['/rel/SHA256SUMS', Buffer.from(sums)],
    [`/rel/${tgzName}`, tgzBuf],
  ]);
  return { files, tgzName, tgzBuf, digest, manifest };
}

function writeCurlHome(primaryPort: number, mirrorPort: number): string {
  const d = fs.mkdtempSync(path.join(ROOT, 'curlhome-'));
  fs.writeFileSync(
    path.join(d, '.curlrc'),
    `connect-to = "getkriya.in:443:127.0.0.1:${primaryPort}"\nconnect-to = "kriya-ai.web.app:443:127.0.0.1:${mirrorPort}"\n`,
  );
  return d;
}

function runAsync(cmd: string, args: string[], env: Record<string, string | undefined>, timeoutMs = 30_000): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const t = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => {
      clearTimeout(t);
      resolve({ status, stdout, stderr });
    });
  });
}

async function runInstallSh(primaryPort: number, mirrorPort: number, env: Record<string, string> = {}) {
  const home = fs.mkdtempSync(path.join(ROOT, 'home-'));
  const curlHome = writeCurlHome(primaryPort, mirrorPort);
  const log = path.join(home, 'native.log');
  const copy = path.join(home, 'install.sh');
  fs.copyFileSync(INSTALL_SH, copy);
  const r = await runAsync('sh', [copy, '--name', 't2-mirror', '--no-open'], {
    PATH: process.env.PATH,
    HOME: home,
    CURL_HOME: curlHome,
    CURL_CA_BUNDLE: TLS.certFile,
    NATIVE_LOG: log,
    KRIYA_NATIVE_OS: 'Linux',
    KRIYA_UPDATE_MANIFEST_URL: 'https://getkriya.in/rel/latest.json',
    KRIYA_POLL_S: '0',
    ...env,
  });
  return { ...r, home, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

before(() => {
  TLS = makeMirrorCert(ROOT);
});
after(async () => {
  for (const s of servers) await s.close();
});

describe('INSTALL-MIRROR1: deploy/one/install.sh fallback and verification', () => {
  test('blocked (403) on getkriya.in falls back to kriya-ai.web.app once, says so in one line, and installs', async () => {
    const rel = makeCliRelease('9.1.1');
    const primary = await startStandIn({ kind: 'blocked', status: 403 });
    const mirror = await startStandIn({ kind: 'ok', files: rel.files });
    const r = await runInstallSh(primary.port, mirror.port);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const out = r.stdout + r.stderr;
    assert.match(out, /kriya-ai\.web\.app/, 'tells the user it fell back to kriya-ai.web.app');
    assert.equal((out.match(/kriya-ai\.web\.app/g) || []).length, 1, 'says so in one line');
    assert.ok(primary.hits.length >= 1, 'tried primary first');
    assert.ok(mirror.hits.some((h) => h.includes('/rel/latest.json')), 'fetched latest.json from mirror');
    assert.ok(mirror.hits.some((h) => h.includes('/rel/SHA256SUMS')), 'fetched SHA256SUMS from mirror');
    assert.match(r.log, /kriya-native install/);
  });

  test('time-out on getkriya.in falls back to kriya-ai.web.app once and installs', async () => {
    const rel = makeCliRelease('9.1.2');
    const primary = await startStandIn({ kind: 'stall' });
    const mirror = await startStandIn({ kind: 'ok', files: rel.files });
    const r = await runInstallSh(primary.port, mirror.port, { KRIYA_STALL_S: '1', KRIYA_MAX_TIME_S: '2' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout + r.stderr, /kriya-ai\.web\.app/);
    assert.ok(mirror.hits.some((h) => h.includes('/rel/latest.json')));
  });

  test('firewall block page with HTTP 200 on getkriya.in is recognised and falls back to kriya-ai.web.app', async () => {
    const rel = makeCliRelease('9.1.3');
    const primary = await startStandIn({ kind: 'block-page' });
    const mirror = await startStandIn({ kind: 'ok', files: rel.files });
    const r = await runInstallSh(primary.port, mirror.port);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout + r.stderr, /kriya-ai\.web\.app/);
    assert.ok(mirror.hits.some((h) => h.includes('/rel/latest.json')));
  });

  test('firewall block page with HTTP 200 on BOTH addresses is refused and mirror is tried only once', async () => {
    const primary = await startStandIn({ kind: 'block-page' });
    const mirror = await startStandIn({ kind: 'block-page' });
    const r = await runInstallSh(primary.port, mirror.port);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /HTML|block/i);
    assert.equal(mirror.hits.length, 1, 'mirror tried once only');
    assert.equal(r.log, '', 'nothing installed');
  });

  test('wrong SHA-256 or missing SHA-256 is refused from primary AND from mirror', async () => {
    const bad = makeCliRelease('9.1.4', { badSha: true });
    const p1 = await startStandIn({ kind: 'ok', files: bad.files });
    const m1 = await startStandIn({ kind: 'ok', files: bad.files });
    const r1 = await runInstallSh(p1.port, m1.port);
    assert.notEqual(r1.status, 0);
    assert.match(r1.stderr, /SHA-256 doesn't match/);
    assert.equal(r1.log, '');

    // Blocked primary -> mirror with wrong SHA-256: refused!
    const p2 = await startStandIn({ kind: 'blocked', status: 403 });
    const m2 = await startStandIn({ kind: 'ok', files: bad.files });
    const r2 = await runInstallSh(p2.port, m2.port);
    assert.notEqual(r2.status, 0);
    assert.match(r2.stderr, /SHA-256 doesn't match/);
    assert.equal(r2.log, '');

    // Blocked primary -> mirror with missing SHA-256 line: refused!
    const miss = makeCliRelease('9.1.5', { omitSha: true });
    const p3 = await startStandIn({ kind: 'blocked', status: 403 });
    const m3 = await startStandIn({ kind: 'ok', files: miss.files });
    const r3 = await runInstallSh(p3.port, m3.port);
    assert.notEqual(r3.status, 0);
    assert.match(r3.stderr, /SHA256SUMS has no line/);
    assert.equal(r3.log, '');
  });

  test('both down: fails clearly and tries mirror once', async () => {
    const deadPort1 = await freePort(1);
    const deadPort2 = await freePort(1);
    const r = await runInstallSh(deadPort1, deadPort2);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /kriya-ai\.web\.app/);
    assert.equal(r.log, '');
  });

  test('unpinned redirect on mirror is refused (HTTPS + pinned hosts only)', async () => {
    const primary = await startStandIn({ kind: 'redirect-evil' });
    const mirror = await startStandIn({ kind: 'redirect-evil' });
    const r = await runInstallSh(primary.port, mirror.port);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /refused https:\/\/evil\.example/);
    assert.equal(r.log, '');
  });
});

describe('INSTALL-MIRROR1: deploy/one/install-app.sh fallback and verification', () => {
  async function runInstallAppSh(primaryPort: number, mirrorPort: number, env: Record<string, string> = {}) {
    const home = fs.mkdtempSync(path.join(ROOT, 'apphome-'));
    const apps = path.join(home, 'Applications');
    fs.mkdirSync(apps, { recursive: true });
    const curlHome = writeCurlHome(primaryPort, mirrorPort);
    const r = await runAsync('sh', [INSTALL_APP_SH, '--no-open', '--name', 't2-mirror'], {
      PATH: process.env.PATH,
      HOME: home,
      CURL_HOME: curlHome,
      CURL_CA_BUNDLE: TLS.certFile,
      KRIYA_NATIVE_OS: 'Darwin',
      KRIYA_NATIVE_ARCH: 'arm64',
      KRIYA_MACOS_VERSION: '14.5',
      KRIYA_APPLICATIONS: apps,
      KRIYA_CHANNEL: 'https://getkriya.in/rel',
      KRIYA_POLL_S: '0',
      ...env,
    });
    return { ...r, home, apps };
  }

  test('blocked / block-page / wrong SHA-256 / both down on install-app.sh', async () => {
    const zipBytes = Buffer.from('not-a-real-zip-for-sha-test');
    const goodSha = sha(zipBytes);
    const zipName = 'Kriya-One-9.2.0-arm64-unsigned.zip';
    const badFiles = new Map<string, Buffer>([
      ['/rel/latest.json', Buffer.from(JSON.stringify({ version: '9.2.0' }))],
      ['/rel/SHA256SUMS', Buffer.from(`${'0'.repeat(64)}  ${zipName}\n`)],
      [`/rel/${zipName}`, zipBytes],
    ]);
    // Primary returns 200 HTML block page, mirror has wrong SHA-256 -> falls back once, then refuses wrong SHA-256!
    const p1 = await startStandIn({ kind: 'block-page' });
    const m1 = await startStandIn({ kind: 'ok', files: badFiles });
    const r1 = await runInstallAppSh(p1.port, m1.port);
    assert.notEqual(r1.status, 0);
    assert.match(r1.stdout + r1.stderr, /kriya-ai\.web\.app/);
    assert.match(r1.stderr, /SHA-256 doesn't match/);
    assert.ok(m1.hits.some((h) => h.includes(`/rel/${zipName}`)), 'mirror downloaded file and checked SHA-256');

    // Primary blocked (403), mirror missing SHA-256 entry -> refused!
    const missFiles = new Map<string, Buffer>([
      ['/rel/latest.json', Buffer.from(JSON.stringify({ version: '9.2.0' }))],
      ['/rel/SHA256SUMS', Buffer.from(`${goodSha}  other-file.zip\n`)],
    ]);
    const p2 = await startStandIn({ kind: 'blocked', status: 403 });
    const m2 = await startStandIn({ kind: 'ok', files: missFiles });
    const r2 = await runInstallAppSh(p2.port, m2.port);
    assert.notEqual(r2.status, 0);
    assert.match(r2.stdout + r2.stderr, /kriya-ai\.web\.app/);
    assert.match(r2.stderr, /no Mac app for arm64 in its SHA256SUMS/);

    // Both return HTML block page -> refused, mirror tried once!
    const p3 = await startStandIn({ kind: 'block-page' });
    const m3 = await startStandIn({ kind: 'block-page' });
    const r3 = await runInstallAppSh(p3.port, m3.port);
    assert.notEqual(r3.status, 0);
    assert.match(r3.stderr, /HTML|block/i);
    assert.equal(m3.hits.length, 1);
  });
});

describe('INSTALL-MIRROR1: the check for a firewall page reads any bytes (install.sh, install-app.sh)', () => {
  // The Mac's own tr stops with "Illegal byte sequence" at bytes that are no text in the language of the terminal. This one
  // does the same everywhere, unless it is told to take bytes as bytes.
  const macTr = () => {
    const bin = fs.mkdtempSync(path.join(ROOT, 'mac-tr-'));
    const real = spawnSync('sh', ['-c', 'command -v tr'], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(bin, 'tr'), `#!${process.execPath}
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const bytes = readFileSync(0);
if ((process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG) !== 'C') {
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { console.error('tr: Illegal byte sequence'); process.exit(1); }
}
process.stdout.write(spawnSync(${JSON.stringify(real)}, process.argv.slice(2), { input: bytes }).stdout);
`, { mode: 0o755 });
    return bin;
  };
  const cases: [string, Buffer, boolean][] = [
    ['a package (gzip and random bytes)', Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0, 0xff, 0xfe, 0x80, 0]), Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 151 + 97) % 256))]), false],
    ['a disk image (zeros)', Buffer.alloc(2048), false],
    ['a package with a page’s words further inside', Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4, 0xe9, 0x80]), Buffer.from('<!DOCTYPE html>')]), false],
    ['a firewall page', Buffer.from(BLOCK_HTML), true],
    ['a firewall page in an old character set', Buffer.concat([Buffer.from('\r\n <!DOCTYPE HTML><title>Acc'), Buffer.from([0xe8]), Buffer.from('s refus'), Buffer.from([0xe9]), Buffer.from('</title>')]), true],
    ['a firewall page cut in the middle of a letter', Buffer.concat([Buffer.from(`<html><p>${'x'.repeat(502)}`), Buffer.from('é')]), true],
  ];
  for (const script of [INSTALL_SH, INSTALL_APP_SH])
    test(path.basename(script), () => {
      const check = fs.readFileSync(script, 'utf8').match(/^is_html_block\(\) \{\n[\s\S]*?^\}$/m)?.[0];
      assert.ok(check, 'the check is there');
      const bin = macTr();
      for (const [what, bytes, page] of cases) {
        const file = path.join(bin, 'download');
        fs.writeFileSync(file, bytes);
        const r: { status: number | null; stderr: string } = spawnSync('sh', ['-c', `${check}\nis_html_block "$1" "$2"`, 'sh', file, 'application/octet-stream'], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, LANG: 'en_US.UTF-8' } });
        assert.deepEqual([r.status === 0, r.stderr], [page, ''], what);
      }
      const typed = spawnSync('sh', ['-c', `${check}\nis_html_block "$1" "$2"`, 'sh', '/dev/null', 'Text/HTML; charset=utf-8'], { env: { PATH: `${bin}:${process.env.PATH}`, LANG: 'en_US.UTF-8' } });
      assert.equal(typed.status, 0, 'what the server says it is counts too');
    });
});

describe('INSTALL-MIRROR1: desktop/updater.mjs fallback and verification', () => {
  test('blocked, timeout, 200 HTML block page, both down, unpinned redirect', async () => {
    const zipName = 'Kriya-One-9.3.0-arm64-unsigned.zip';
    const okFiles = new Map<string, Buffer>([
      ['/ch/latest.json', Buffer.from(JSON.stringify({ version: '9.3.0', changes: ['Mirror'] }))],
      ['/ch/SHA256SUMS', Buffer.from(`${'a'.repeat(64)}  ${zipName}\n`)],
    ]);

    // 1. Blocked (403) -> falls back once and logs one line
    const p1 = await startStandIn({ kind: 'blocked', status: 403 });
    const m1 = await startStandIn({ kind: 'ok', files: okFiles });
    const notes1: string[] = [];
    const r1 = await updater.checkForUpdate({
      current: '0.5.0',
      channel: 'https://getkriya.in/ch',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: makeTlsFetch(p1.port, m1.port),
      log: (s: string) => notes1.push(s),
    });
    assert.equal(r1.available, true);
    assert.equal(r1.latest, '9.3.0');
    assert.equal(r1.sha256, 'a'.repeat(64));
    assert.equal(notes1.length, 1);
    assert.match(notes1[0]!, /kriya-ai\.web\.app/);

    // 2. Timeout -> falls back once
    const p2 = await startStandIn({ kind: 'stall' });
    const m2 = await startStandIn({ kind: 'ok', files: okFiles });
    const r2 = await updater.checkForUpdate({
      current: '0.5.0',
      channel: 'https://getkriya.in/ch',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: makeTlsFetch(p2.port, m2.port),
      timeoutMs: 300,
    });
    assert.equal(r2.available, true);

    // 3. HTTP 200 HTML block page -> recognised as not our file, falls back once
    const p3 = await startStandIn({ kind: 'block-page' });
    const m3 = await startStandIn({ kind: 'ok', files: okFiles });
    const r3 = await updater.checkForUpdate({
      current: '0.5.0',
      channel: 'https://getkriya.in/ch',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: makeTlsFetch(p3.port, m3.port),
    });
    assert.equal(r3.available, true);

    // 4. Both return 200 HTML block page -> refused, mirror tried once
    const p4 = await startStandIn({ kind: 'block-page' });
    const m4 = await startStandIn({ kind: 'block-page' });
    const r4 = await updater.checkForUpdate({
      current: '0.5.0',
      channel: 'https://getkriya.in/ch',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: makeTlsFetch(p4.port, m4.port),
    });
    assert.equal(r4.available, false);
    assert.match(r4.error!, /HTML|block/i);
    assert.equal(m4.hits.length, 1);

    // 5. Missing SHA-256 on mirror -> not available
    const noShaFiles = new Map<string, Buffer>([
      ['/ch/latest.json', Buffer.from(JSON.stringify({ version: '9.3.0' }))],
      ['/ch/SHA256SUMS', Buffer.from(`${'b'.repeat(64)}  unrelated.zip\n`)],
    ]);
    const p5 = await startStandIn({ kind: 'blocked', status: 403 });
    const m5 = await startStandIn({ kind: 'ok', files: noShaFiles });
    const r5 = await updater.checkForUpdate({
      current: '0.5.0',
      channel: 'https://getkriya.in/ch',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: makeTlsFetch(p5.port, m5.port),
    });
    assert.equal(r5.available, false);
    assert.match(r5.error!, /no download/);
  });
});

describe('INSTALL-MIRROR1: server/oneversion.ts + server/nativeupdater.ts fallback and verification', () => {
  test('manifest and asset download fall back from getkriya.in to kriya-ai.web.app and verify SHA-256', async () => {
    const rel = makeCliRelease('9.4.0');
    const p1 = await startStandIn({ kind: 'block-page' });
    const m1 = await startStandIn({ kind: 'ok', files: rel.files });
    const f1 = makeTlsFetch(p1.port, m1.port);

    const manifest = await oneVersion.fetchNativeManifest({
      url: 'https://getkriya.in/rel/latest.json',
      platform: 'linux',
      arch: 'arm64',
      fetchImpl: f1,
    });
    assert.equal(manifest.version, '9.4.0');
    assert.ok(manifest.asset);

    const dlDir = fs.mkdtempSync(path.join(ROOT, 'dl-'));
    const dl = await nativeUpdater.downloadAndVerify(manifest.asset!, dlDir, { fetchImpl: f1 });
    assert.equal(dl.sha256, rel.digest);

    // Wrong SHA-256 from mirror is refused
    const badAsset = { ...manifest.asset!, sha256: '0'.repeat(64) };
    await assert.rejects(
      () => nativeUpdater.downloadAndVerify(badAsset, dlDir, { fetchImpl: f1 }),
      (e: any) => e.code === 'sha256_mismatch',
    );

    // Both return HTML block page -> refused
    const p2 = await startStandIn({ kind: 'block-page' });
    const m2 = await startStandIn({ kind: 'block-page' });
    await assert.rejects(
      () => oneVersion.fetchNativeManifest({ url: 'https://getkriya.in/rel/latest.json', fetchImpl: makeTlsFetch(p2.port, m2.port) }),
      /HTML|block/i,
    );
  });

  test('refuses redirects to file:// and unpinned hosts (file: allowed only as caller initial URL)', async () => {
    assert.equal(oneVersion.isAllowedReleaseUrl('file:///etc/passwd'), false, 'file: must not be allowed by default / on redirects');
    assert.equal(oneVersion.isAllowedReleaseUrl('file:///etc/passwd', undefined, true), true, 'file: allowed only when explicitly initial URL');
    assert.equal(oneVersion.isAllowedReleaseUrl('https://evil.example/a.tar.gz'), false);

    // Redirect to file:///etc/passwd on both primary and mirror -> refused
    const pFile = await startStandIn({ kind: 'redirect-evil', target: 'file:///etc/passwd' });
    const mFile = await startStandIn({ kind: 'redirect-evil', target: 'file:///etc/passwd' });
    await assert.rejects(
      () => oneVersion.fetchWithMirror('https://getkriya.in/rel/latest.json', { fetchImpl: makeTlsFetch(pFile.port, mFile.port) }),
      /refused file:\/\/\/etc\/passwd/,
    );
    const dlDir = fs.mkdtempSync(path.join(ROOT, 'redir-dl-'));
    await assert.rejects(
      () => oneVersion.downloadToFileWithMirror('https://getkriya.in/rel/app.tar.gz', path.join(dlDir, 'app.part'), { fetchImpl: makeTlsFetch(pFile.port, mFile.port) }),
      /refused file:\/\/\/etc\/passwd/,
    );

    // Redirect to unpinned HTTPS host -> refused
    const pEvil = await startStandIn({ kind: 'redirect-evil', target: 'https://evil.example/payload.tar.gz' });
    const mEvil = await startStandIn({ kind: 'redirect-evil', target: 'https://evil.example/payload.tar.gz' });
    await assert.rejects(
      () => oneVersion.fetchWithMirror('https://getkriya.in/rel/latest.json', { fetchImpl: makeTlsFetch(pEvil.port, mEvil.port) }),
      /refused https:\/\/evil\.example/,
    );
  });

  test('streams update asset directly to partPath on disk without buffering whole body in memory', async () => {
    const chunk1 = Buffer.alloc(256 * 1024, 0x41); // 256 KiB 'A'
    const chunk2 = Buffer.alloc(256 * 1024, 0x42); // 256 KiB 'B'
    const full = Buffer.concat([chunk1, chunk2]);
    const digest = sha(full);

    let releaseChunk2!: () => void;
    const chunk2Gate = new Promise<void>((r) => {
      releaseChunk2 = r;
    });
    const port = await freePort(1);
    const srv = https.createServer({ key: TLS.key, cert: TLS.cert }, async (req, res) => {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(full.length) });
      res.write(chunk1);
      await chunk2Gate;
      res.end(chunk2);
    });
    await new Promise<void>((resolve) => srv.listen(port, '127.0.0.1', resolve));

    const streamingFetch: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(rawUrl);
      return await new Promise<Response>((resolve, reject) => {
        const req = https.request(
          {
            host: '127.0.0.1',
            port,
            path: u.pathname + u.search,
            method: init?.method || 'GET',
            servername: u.hostname,
            ca: TLS.cert,
            headers: { host: u.hostname },
          },
          (r) => {
            const webStream = new ReadableStream<Uint8Array>({
              start(controller) {
                r.on('data', (d: Buffer) => controller.enqueue(new Uint8Array(d)));
                r.on('end', () => controller.close());
                r.on('error', (err) => controller.error(err));
              },
              cancel() {
                r.destroy();
              },
            });
            resolve(new Response(webStream, { status: r.statusCode, headers: r.headers as Record<string, string> }));
          },
        );
        req.on('error', reject);
        req.end();
      });
    }) as unknown as typeof fetch;

    const dlDir = fs.mkdtempSync(path.join(ROOT, 'stream-dl-'));
    try {
      const dlPromise = nativeUpdater.downloadAndVerify(
        { url: 'https://getkriya.in/rel/big.tar.gz', sha256: digest, size: full.length, filename: 'big.tar.gz' },
        dlDir,
        { fetchImpl: streamingFetch },
      );

      // Prove chunk 1 reaches partPath on disk BEFORE the server sends chunk 2.
      let seenOnDisk = false;
      const deadline = Date.now() + 4_000;
      while (Date.now() < deadline) {
        const parts = fs.readdirSync(dlDir).filter((f) => f.endsWith('.part'));
        if (parts.length > 0 && fs.statSync(path.join(dlDir, parts[0]!)).size >= chunk1.length) {
          seenOnDisk = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      releaseChunk2();
      const res = await dlPromise;
      assert.equal(seenOnDisk, true, 'first chunk must be written to partPath on disk before server sends last chunk');
      assert.equal(res.sha256, digest);
      assert.equal(res.bytes, full.length);
      assert.equal(fs.readdirSync(dlDir).filter((f) => f.endsWith('.part')).length, 0, 'no leftover .part file');
    } finally {
      releaseChunk2();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});

describe('INSTALL-MIRROR1: npm/kriya-host + npm/kriya-clicker launcher fallback', () => {
  test('falls back from getkriya.in to kriya-ai.web.app on 403 and 200 HTML block page, refuses bad SHA', async () => {
    const binName = hostLib.binaryName('linux', 'arm64');
    const binBytes = Buffer.from('#!/bin/sh\necho ok\n');
    const files = new Map<string, Buffer>([
      ['/host/latest.json', Buffer.from(JSON.stringify({ version: '9.5.0' }))],
      ['/host/9.5.0/SHA256SUMS', Buffer.from(`${sha(binBytes)}  ${binName}\n`)],
      [`/host/9.5.0/${binName}`, binBytes],
    ]);
    const p = await startStandIn({ kind: 'block-page' });
    const m = await startStandIn({ kind: 'ok', files });
    const f = makeTlsFetch(p.port, m.port);
    const cache = fs.mkdtempSync(path.join(ROOT, 'hcache-'));
    const logs: string[] = [];
    const res = await hostLib.ensureBinary({
      version: '9.5.0',
      platform: 'linux',
      arch: 'arm64',
      env: { KRIYA_HOST_CACHE: cache },
      fetchImpl: f,
      log: (s: string) => logs.push(s),
    });
    assert.equal(res.downloaded, true);
    assert.ok(logs.some((l) => l.includes('kriya-ai.web.app')), 'logs fallback to mirror');
    assert.ok(
      fs.readFileSync(path.join(REPO, 'npm', 'kriya-host', 'lib', 'platform.js')).equals(
        fs.readFileSync(path.join(REPO, 'npm', 'kriya-clicker', 'lib', 'platform.js')),
      ),
      'kriya-clicker/lib/platform.js stays identical',
    );
  });
});

describe('INSTALL-MIRROR1: Windows PowerShell installers static checks', () => {
  test('install.ps1 uses .NET with manual redirects, system proxy (proxy-only creds), streaming and timeouts; install-app.ps1 reads only 512 bytes in Test-HtmlBlock', () => {
    for (const file of [INSTALL_PS1, INSTALL_APP_PS1]) {
      const text = fs.readFileSync(file, 'utf8');
      assert.match(text, /getkriya\.in/, path.basename(file));
      assert.match(text, /kriya-ai\.web\.app/, path.basename(file));
      assert.match(text, /text\/html|<!doctype|<html/i, `${path.basename(file)} detects HTML block page`);
      assert.ok(!/[^\x00-\x7F]/.test(text), `${path.basename(file)} stays ASCII-only for Windows PowerShell 5.1`);
    }
    const ps1Text = fs.readFileSync(INSTALL_PS1, 'utf8');
    assert.ok(!/Invoke-WebRequest/.test(ps1Text), 'install.ps1 must not use Invoke-WebRequest (auto-follows redirects)');
    assert.ok(!/curl\.exe/.test(ps1Text), 'install.ps1 must use .NET instead of curl.exe so Windows system proxy works');
    assert.match(ps1Text, /AllowAutoRedirect\s*=\s*\$false/, 'install.ps1 turns automatic redirects off');
    assert.match(ps1Text, /GetSystemWebProxy|DefaultWebProxy/, 'install.ps1 uses the system proxy');
    assert.match(ps1Text, /DefaultCredentials/, 'install.ps1 sets user default credentials for the proxy');
    assert.match(ps1Text, /UseDefaultCredentials\s*=\s*\$false/, 'install.ps1 never sends default credentials to the download host');
    assert.match(ps1Text, /\.Timeout\s*=/, 'install.ps1 sets a connection timeout');
    assert.match(ps1Text, /ReadWriteTimeout|ReadAsync/, 'install.ps1 sets a stall timeout while streaming');
    assert.match(ps1Text, /GetResponseStream/, 'install.ps1 streams the response body to file');

    const appPs1Text = fs.readFileSync(INSTALL_APP_PS1, 'utf8');
    assert.match(appPs1Text, /--max-redirs 0/, 'install-app.ps1 follows redirects manually');
    assert.ok(!/ReadAllBytes/.test(appPs1Text), 'install-app.ps1 Test-HtmlBlock must not read the whole file into memory');
    assert.match(appPs1Text, /OpenRead[\s\S]{0,200}Read\(/, 'install-app.ps1 Test-HtmlBlock reads only the first 512 bytes');
  });

  test('install.ps1 .NET download functions executed via pwsh through a stand-in proxy: proxy required, blocked, block page 200, wrong hash, both down, bad redirect', async (t) => {
    const pwsh = process.env.KRIYA_PWSH || (spawnSync('which', ['pwsh'], { encoding: 'utf8' }).stdout || '').trim();
    if (!pwsh) {
      t.skip('pwsh not available on PATH (set KRIYA_PWSH to run)');
      return;
    }

    /** Minimal HTTP CONNECT stand-in proxy routing getkriya.in -> primaryPort and kriya-ai.web.app -> mirrorPort. */
    const startProxy = async (routes: Record<string, number>) => {
      const port = await freePort(1);
      const hits: string[] = [];
      const sockets = new Set<net.Socket>();
      const srv = net.createServer((client) => {
        sockets.add(client);
        client.on('close', () => sockets.delete(client));
        let buf = '';
        const onData = (chunk: Buffer) => {
          buf += chunk.toString('latin1');
          const end = buf.indexOf('\r\n\r\n');
          if (end === -1) return;
          client.off('data', onData);
          const head = buf.slice(0, end);
          const rest = Buffer.from(buf.slice(end + 4), 'latin1');
          const m = head.match(/^CONNECT\s+([^:\s]+):(\d+)\s+HTTP\/1\.[01]/i);
          if (!m) {
            client.end('HTTP/1.1 405 Method Not Allowed\r\n\r\n');
            return;
          }
          const host = m[1]!.toLowerCase();
          hits.push(host);
          const targetPort = routes[host];
          if (!targetPort) {
            client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            return;
          }
          const upstream = net.connect(targetPort, '127.0.0.1', () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (rest.length) upstream.write(rest);
            client.pipe(upstream);
            upstream.pipe(client);
          });
          sockets.add(upstream);
          upstream.on('close', () => sockets.delete(upstream));
          upstream.on('error', () => {
            client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          });
          client.on('error', () => upstream.destroy());
        };
        client.on('data', onData);
      });
      await new Promise<void>((resolve) => srv.listen(port, '127.0.0.1', resolve));
      return {
        port,
        hits,
        close: () =>
          new Promise<void>((resolve) => {
            for (const s of sockets) s.destroy();
            srv.close(() => resolve());
          }),
      };
    };

    const runPs1 = async (proxyPort: number, url: string, expectedSha?: string) => {
      const outDir = fs.mkdtempSync(path.join(ROOT, 'ps1-exec-'));
      const outFile = path.join(outDir, 'payload.bin');
      const shaCheck = expectedSha
        ? `if ((Get-FileHash -Algorithm SHA256 -LiteralPath '${outFile.replace(/'/g, "''")}').Hash.ToLowerInvariant() -ne '${expectedSha}') { Die "the download's SHA-256 doesn't match the release: nothing was installed" }`
        : '';
      const harness = `
$ErrorActionPreference = 'Stop'
$tokens = $null; $errs = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile('${INSTALL_PS1.replace(/'/g, "''")}', [ref]$tokens, [ref]$errs)
if ($errs.Count) { throw "parse error: $($errs[0].Message)" }
$Pinned = @('github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'getkriya.in', 'kriya-ai.web.app')
$MirrorHost = 'kriya-ai.web.app'; $script:UsedMirror = $false
$manifestUrl = 'https://getkriya.in/rel/latest.json'
foreach ($fn in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
  if (@('Say','Die','HostOf','UrlOk','MirrorUrl','Test-HtmlBlock','Fetch-Once','Fetch-Checked') -contains $fn.Name) {
    Invoke-Expression $fn.Extent.Text
  }
}
Fetch-Checked '${url}' '${outFile.replace(/'/g, "''")}'
${shaCheck}
Write-Output 'PS1_OK'
`;
      const r = await runAsync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', harness], {
        PATH: process.env.PATH,
        HOME: ROOT,
        HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
        HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
        SSL_CERT_FILE: TLS.certFile,
      });
      return { ...r, outFile };
    };

    const payload = Buffer.from('kriya-win-payload-12345');
    const goodSha = sha(payload);
    const okFiles = new Map<string, Buffer>([['/rel/app.tar.gz', payload]]);

    // 0. Stand-in proxy required: primary reachable ONLY through the stand-in proxy
    const p0 = await startStandIn({ kind: 'ok', files: okFiles });
    const proxy0 = await startProxy({ 'getkriya.in': p0.port });
    try {
      const r0 = await runPs1(proxy0.port, 'https://getkriya.in/rel/app.tar.gz', goodSha);
      assert.equal(r0.status, 0, r0.stdout + r0.stderr);
      assert.match(r0.stdout, /PS1_OK/);
      assert.ok(proxy0.hits.includes('getkriya.in'), 'download went through the stand-in proxy');
      assert.equal(fs.readFileSync(r0.outFile).equals(payload), true);
    } finally {
      await proxy0.close();
    }

    // 1. Blocked (403) -> falls back to kriya-ai.web.app once through proxy and passes SHA-256
    const p1 = await startStandIn({ kind: 'blocked', status: 403 });
    const m1 = await startStandIn({ kind: 'ok', files: okFiles });
    const proxy1 = await startProxy({ 'getkriya.in': p1.port, 'kriya-ai.web.app': m1.port });
    try {
      const r1 = await runPs1(proxy1.port, 'https://getkriya.in/rel/app.tar.gz', goodSha);
      assert.equal(r1.status, 0, r1.stdout + r1.stderr);
      assert.match(r1.stdout, /kriya-ai\.web\.app/);
      assert.match(r1.stdout, /PS1_OK/);
      assert.ok(proxy1.hits.includes('kriya-ai.web.app'), 'mirror request went through proxy');
      assert.equal(fs.readFileSync(r1.outFile).equals(payload), true);
    } finally {
      await proxy1.close();
    }

    // 2. Block page with HTTP 200 -> falls back to mirror; both block page -> refused
    const p2 = await startStandIn({ kind: 'block-page' });
    const m2 = await startStandIn({ kind: 'ok', files: okFiles });
    const proxy2 = await startProxy({ 'getkriya.in': p2.port, 'kriya-ai.web.app': m2.port });
    try {
      const r2 = await runPs1(proxy2.port, 'https://getkriya.in/rel/app.tar.gz', goodSha);
      assert.equal(r2.status, 0, r2.stdout + r2.stderr);
      assert.match(r2.stdout, /kriya-ai\.web\.app/);
      assert.match(r2.stdout, /PS1_OK/);
    } finally {
      await proxy2.close();
    }

    const p2b = await startStandIn({ kind: 'block-page' });
    const m2b = await startStandIn({ kind: 'block-page' });
    const proxy2b = await startProxy({ 'getkriya.in': p2b.port, 'kriya-ai.web.app': m2b.port });
    try {
      const r2b = await runPs1(proxy2b.port, 'https://getkriya.in/rel/app.tar.gz');
      assert.notEqual(r2b.status, 0);
      assert.match(r2b.stdout + r2b.stderr, /HTML|block/i);
      assert.equal(m2b.hits.length, 1);
    } finally {
      await proxy2b.close();
    }

    // 3. Wrong hash from mirror -> refused
    const p3 = await startStandIn({ kind: 'blocked', status: 403 });
    const m3 = await startStandIn({ kind: 'ok', files: okFiles });
    const proxy3 = await startProxy({ 'getkriya.in': p3.port, 'kriya-ai.web.app': m3.port });
    try {
      const r3 = await runPs1(proxy3.port, 'https://getkriya.in/rel/app.tar.gz', '0'.repeat(64));
      assert.notEqual(r3.status, 0);
      assert.match(r3.stdout + r3.stderr, /SHA-256 doesn't match/);
    } finally {
      await proxy3.close();
    }

    // 4. Both down -> fails cleanly
    const dead1 = await freePort(1);
    const dead2 = await freePort(1);
    const proxy4 = await startProxy({ 'getkriya.in': dead1, 'kriya-ai.web.app': dead2 });
    try {
      const r4 = await runPs1(proxy4.port, 'https://getkriya.in/rel/app.tar.gz');
      assert.notEqual(r4.status, 0);
      assert.match(r4.stdout + r4.stderr, /kriya-ai\.web\.app/);
      assert.equal(fs.existsSync(r4.outFile), false);
    } finally {
      await proxy4.close();
    }

    // 5. Bad redirect -> refused BEFORE connecting to evil.example
    const p5 = await startStandIn({ kind: 'redirect-evil', target: 'https://evil.example/payload.tar.gz' });
    const m5 = await startStandIn({ kind: 'redirect-evil', target: 'https://evil.example/payload.tar.gz' });
    const proxy5 = await startProxy({ 'getkriya.in': p5.port, 'kriya-ai.web.app': m5.port });
    try {
      const r5 = await runPs1(proxy5.port, 'https://getkriya.in/rel/app.tar.gz');
      assert.notEqual(r5.status, 0);
      assert.match(r5.stdout + r5.stderr, /refused https:\/\/evil\.example/);
      assert.equal(proxy5.hits.includes('evil.example'), false, 'never connects to unpinned redirect host');
      assert.equal(fs.existsSync(r5.outFile), false);
    } finally {
      await proxy5.close();
    }
  });

  test('install-app.ps1 download functions executed via pwsh: blocked, block page 200, wrong hash, both down, bad redirect', async (t) => {
    const pwsh = process.env.KRIYA_PWSH || (spawnSync('which', ['pwsh'], { encoding: 'utf8' }).stdout || '').trim();
    if (!pwsh) {
      t.skip('pwsh not available on PATH (set KRIYA_PWSH to run)');
      return;
    }
    const runAppPs1 = async (primaryPort: number, mirrorPort: number, url: string, expectedSha?: string) => {
      const curlHome = writeCurlHome(primaryPort, mirrorPort);
      const outDir = fs.mkdtempSync(path.join(ROOT, 'appps1-exec-'));
      const outFile = path.join(outDir, 'setup.exe');
      const shaCheck = expectedSha
        ? `if ((Get-FileHash -Algorithm SHA256 -LiteralPath '${outFile.replace(/'/g, "''")}').Hash.ToLowerInvariant() -ne '${expectedSha}') { Remove-Item -LiteralPath '${outFile.replace(/'/g, "''")}' -Force; Die "the download's SHA-256 doesn't match the release's SHA256SUMS: nothing was installed" }`
        : '';
      const harness = `
$ErrorActionPreference = 'Stop'
$tokens = $null; $errs = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile('${INSTALL_APP_PS1.replace(/'/g, "''")}', [ref]$tokens, [ref]$errs)
if ($errs.Count) { throw "parse error: $($errs[0].Message)" }
$Channel = 'https://getkriya.in/rel'
$ReleaseBase = 'https://getkriya.in/rel'
$Pinned = @('github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'getkriya.in', 'kriya-ai.web.app')
$MirrorHost = 'kriya-ai.web.app'; $script:UsedMirror = $false
$Curl = 'curl'
$Progress = ''
$Tmp = '${outDir.replace(/'/g, "''")}'
foreach ($fn in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
  if (@('Esc','Step','Die','HostOf','MirrorUrl','Test-HtmlBlock','UrlOk','Resolve-UrlOnce','Resolve-Url','Fetch') -contains $fn.Name) {
    Invoke-Expression $fn.Extent.Text
  }
}
Fetch '${url}' '${outFile.replace(/'/g, "''")}'
${shaCheck}
Write-Output 'APP_PS1_OK'
`;
      const r = await runAsync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', harness], {
        PATH: process.env.PATH,
        HOME: ROOT,
        CURL_HOME: curlHome,
        CURL_CA_BUNDLE: TLS.certFile,
      });
      return { ...r, outFile };
    };

    const payload = Buffer.from('kriya-win-setup-exe-67890');
    const goodSha = sha(payload);
    const okFiles = new Map<string, Buffer>([['/rel/KriyaOne-Setup-9.9.9-x64-unsigned.exe', payload]]);
    const url = 'https://getkriya.in/rel/KriyaOne-Setup-9.9.9-x64-unsigned.exe';

    // 1. Blocked (403) -> falls back to mirror once and passes SHA-256
    const p1 = await startStandIn({ kind: 'blocked', status: 403 });
    const m1 = await startStandIn({ kind: 'ok', files: okFiles });
    const r1 = await runAppPs1(p1.port, m1.port, url, goodSha);
    assert.equal(r1.status, 0, r1.stdout + r1.stderr);
    assert.match(r1.stdout, /kriya-ai\.web\.app/);
    assert.match(r1.stdout, /APP_PS1_OK/);
    assert.equal(fs.readFileSync(r1.outFile).equals(payload), true);

    // 2. Block page with HTTP 200 -> falls back to mirror; both block page -> refused
    const p2 = await startStandIn({ kind: 'block-page' });
    const m2 = await startStandIn({ kind: 'ok', files: okFiles });
    const r2 = await runAppPs1(p2.port, m2.port, url, goodSha);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.match(r2.stdout, /kriya-ai\.web\.app/);
    assert.match(r2.stdout, /APP_PS1_OK/);

    const p2b = await startStandIn({ kind: 'block-page' });
    const m2b = await startStandIn({ kind: 'block-page' });
    const r2b = await runAppPs1(p2b.port, m2b.port, url);
    assert.notEqual(r2b.status, 0);
    assert.match(r2b.stdout + r2b.stderr, /HTML|block/i);
    assert.equal(m2b.hits.length, 1);

    // 3. Wrong hash from mirror -> refused and partial deleted
    const p3 = await startStandIn({ kind: 'blocked', status: 403 });
    const m3 = await startStandIn({ kind: 'ok', files: okFiles });
    const r3 = await runAppPs1(p3.port, m3.port, url, '0'.repeat(64));
    assert.notEqual(r3.status, 0);
    assert.match(r3.stdout + r3.stderr, /SHA-256 doesn't match/);
    assert.equal(fs.existsSync(r3.outFile), false);

    // 4. Both down -> fails cleanly
    const dead1 = await freePort(1);
    const dead2 = await freePort(1);
    const r4 = await runAppPs1(dead1, dead2, url);
    assert.notEqual(r4.status, 0);
    assert.match(r4.stdout + r4.stderr, /kriya-ai\.web\.app/);
    assert.equal(fs.existsSync(r4.outFile), false);

    // 5. Bad redirect -> refused
    const p5 = await startStandIn({ kind: 'redirect-evil', target: 'https://evil.example/setup.exe' });
    const m5 = await startStandIn({ kind: 'redirect-evil', target: 'https://evil.example/setup.exe' });
    const r5 = await runAppPs1(p5.port, m5.port, url);
    assert.notEqual(r5.status, 0);
    assert.match(r5.stdout + r5.stderr, /refused https:\/\/evil\.example/);
    assert.equal(fs.existsSync(r5.outFile), false);
  });
});

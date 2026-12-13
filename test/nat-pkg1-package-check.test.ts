// NAT-PKG1 · scripts/package-check.mjs: what a package must ship and an installed copy must serve
// (scripts/package-manifest.json). Against a fake Kriya One shaped like 0.5.0's native install (no Kriya Host builds,
// no portal fallback in its install script: NAT-HOST3's 404) it fails; with this tree's install script, whose fallback
// gets the portal's build checked against the portal's SHA256SUMS, it passes; a portal build with the wrong checksum
// fails. A release folder: every file, SHA256SUMS and latest.json agree. And this checkout, started as a package is,
// serves every route of the manifest.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
// @ts-expect-error: a plain .mjs script, no types
import * as pc from '../scripts/package-check.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const servers: http.Server[] = [];
after(() => servers.forEach((s) => s.close()));

async function serve(handler: http.RequestListener): Promise<string> {
  const port = await freePort();
  const s = http.createServer(handler);
  servers.push(s);
  await new Promise<void>((ok) => s.listen(port, '127.0.0.1', ok));
  return `http://127.0.0.1:${port}`;
}

const TARGETS = ['linux-amd64', 'linux-arm64', 'darwin-amd64', 'darwin-arm64', 'windows-amd64.exe', 'windows-arm64.exe'];

/** A fake Kriya portal: /host/latest.json, /host/<v>/SHA256SUMS, /host/<v>/kriya-host-* (one of them tampered). */
async function fakePortal(version: string, { tamper = '' } = {}) {
  const bins = Object.fromEntries(TARGETS.map((t) => [`kriya-host-${t}`, Buffer.from(`kriya-host ${version} ${t}\n`)]));
  const sums = Object.entries(bins).map(([n, b]) => `${sha(b)}  ${n}\n`).join('');
  const url = await serve((req, res) => {
    const p = req.url ?? '';
    if (p === '/host/latest.json') return void res.end(JSON.stringify({ version }));
    if (p === `/host/${version}/SHA256SUMS`) return void res.end(sums);
    const m = p.match(/^\/host\/([^/]+)\/(kriya-host-[\w.-]+)$/);
    if (m && m[1] === version && bins[m[2]]) return void res.end(m[2] === tamper ? Buffer.from('not the build') : bins[m[2]]);
    res.writeHead(404).end('not found');
  });
  return { url, bins };
}

/** An app folder with the files the manifest asks for, and install scripts of the given text. */
function fakeApp(sh: string, ps1: string) {
  const app = tmpDir('kriya-pkg1-app-');
  const put = (f: string, text: string) => (fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true }), fs.writeFileSync(path.join(app, f), text));
  put('package.json', JSON.stringify({ version: '0.5.1' }));
  put('server/main.ts', '');
  put('deploy/one/kriya-native.sh', '');
  put('deploy/one/kriya-native.ps1', '');
  put('host/install/install.sh', sh);
  put('host/install/install.ps1', ps1);
  put('web/help/guide.md', '# Help\n');
  put('web/help/img/chat.webp', 'webp');
  put('node_modules/marked/lib/marked.esm.js', 'export {}');
  return app;
}

/** A fake running Kriya One for an app folder: what server/hosts/hostlink.ts and server/http.ts serve. */
async function fakeKriya(app: string, portal: string) {
  let base = '';
  const fill = (t: string) => t.replaceAll('__KRIYA_URL__', base).replaceAll('__KRIYA_PORTAL__', portal).replaceAll('__KRIYA_HOST_VERSION__', '0.5.1');
  base = await serve((req, res) => {
    const p = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    const file = (f: string) => res.end(fs.readFileSync(path.join(app, f)));
    if (p === '/healthz') return void res.end(JSON.stringify({ ok: true, version: '0.5.1', build: '0.5.1+abc' }));
    if (p === '/setup' || p === '/manifest.webmanifest') return void res.end('<html>');
    if (p === '/login' || p === '/help') return void res.writeHead(303, { location: `${base}/setup` }).end();
    if (p === '/host/install.sh') return void res.end(fill(fs.readFileSync(path.join(app, 'host/install/install.sh'), 'utf8')));
    if (p === '/host/install.ps1') return void res.end(fill(fs.readFileSync(path.join(app, 'host/install/install.ps1'), 'utf8')));
    if (p === '/vendor/marked.js') return file('node_modules/marked/lib/marked.esm.js');
    if (p.startsWith('/ui/') && fs.existsSync(path.join(app, 'web', p.slice(4)))) return file(path.join('web', p.slice(4)));
    res.writeHead(404).end('not found');
  });
  return base;
}

// 0.5.0's install scripts: the download from this Kriya One only (no __KRIYA_PORTAL__, no fallback).
const SH_050 = '#!/bin/sh\nset -eu\nurl="__KRIYA_URL__"\ncurl -fsSL "$url/host/bin/kriya-host-$os-$arch" -o "$dir/kriya-host.new"\n';
const PS1_050 = 'param(\n  [string]$Url = "__KRIYA_URL__"\n)\nInvoke-WebRequest -Uri "$Url/host/bin/kriya-host-windows-$arch.exe"\n';
const SH_NOW = fs.readFileSync(path.join(REPO, 'host', 'install', 'install.sh'), 'utf8');
const PS1_NOW = fs.readFileSync(path.join(REPO, 'host', 'install', 'install.ps1'), 'utf8');
const byId = (rs: { id: string; status: string; detail: string }[], id: string) => rs.find((r) => r.id === id)!;

test('the served install scripts: their Kriya address, and whether they fall back to the portal (NAT-HOST3)', () => {
  assert.deepEqual(pc.scriptFacts(SH_050.replace('__KRIYA_URL__', 'http://k:1'), 'sh'), { url: 'http://k:1', fallback: null });
  assert.deepEqual(pc.scriptFacts(PS1_050.replace('__KRIYA_URL__', 'http://k:1'), 'ps1'), { url: 'http://k:1', fallback: null });
  const sh = SH_NOW.replace('__KRIYA_URL__', 'http://k:1').replace('__KRIYA_PORTAL__', 'https://portal.example').replace('__KRIYA_HOST_VERSION__', '0.5.1');
  assert.deepEqual(pc.scriptFacts(sh, 'sh'), { url: 'http://k:1', fallback: { portal: 'https://portal.example', version: '0.5.1' } });
  const ps1 = PS1_NOW.replace('__KRIYA_URL__', 'http://k:1').replace('__KRIYA_PORTAL__', 'https://portal.example').replace('__KRIYA_HOST_VERSION__', '0.5.1');
  assert.deepEqual(pc.scriptFacts(ps1, 'ps1'), { url: 'http://k:1', fallback: { portal: 'https://portal.example', version: '0.5.1' } });
  // Placeholders left unfilled: the script's own defaults (the public portal, its latest).
  assert.deepEqual(pc.scriptFacts(SH_NOW, 'sh'), { url: '', fallback: { portal: 'https://getkriya.in', version: '' } });
  assert.equal(pc.scriptMatchesTemplate(sh, SH_NOW, 'sh'), true);
  assert.equal(pc.scriptMatchesTemplate(sh.replace('set -eu', 'set -u'), SH_NOW, 'sh'), false, 'any other change is caught');
  assert.deepEqual([...pc.parseSums(`${'a'.repeat(64)}  x\n${'b'.repeat(64)} *y.exe\nnot a line\n`)], [['x', 'a'.repeat(64)], ['y.exe', 'b'.repeat(64)]]);
});

test("0.5.0's native install (no Kriya Host builds, no fallback): every Kriya Host build fails, as NAT-HOST3 did", async () => {
  const portal = await fakePortal('0.5.1');
  const app = fakeApp(SH_050, PS1_050);
  const url = await fakeKriya(app, portal.url);
  const rs = await pc.checkRoutes({ url, app, binaries: 'full' });
  for (const t of TARGETS) {
    const r = byId(rs, `host-binary:${t}`);
    assert.equal(r.status, 'fail', t);
    assert.match(r.detail, /HTTP 404, and \/host\/install\.(sh|ps1) has no fallback: Add machine can't install Kriya Host .*NAT-HOST3/);
  }
  assert.equal(pc.summarize(rs).ok, false);
  // The rest of that package is fine: only the Kriya Host lines fail.
  assert.deepEqual(rs.filter((r: { status: string }) => r.status === 'fail').map((r: { id: string }) => r.id), TARGETS.map((t) => `host-binary:${t}`));
});

test("this tree's install scripts: the portal's build, checked against its SHA256SUMS; a wrong one fails", async () => {
  const portal = await fakePortal('0.5.1');
  const app = fakeApp(SH_NOW, PS1_NOW);
  const url = await fakeKriya(app, portal.url);
  const rs = await pc.checkRoutes({ url, app, binaries: 'full' });
  assert.deepEqual(rs.filter((r: { status: string }) => r.status !== 'pass'), []);
  assert.match(byId(rs, 'host-binary:linux-amd64').detail, /via the portal fallback: .* Kriya Host 0\.5\.1, checksum OK/);
  assert.match(byId(rs, 'help-assets').detail, /2 files under \/ui\/help\/, checksums OK/);
  assert.match(byId(rs, 'host-install-sh').detail, /portal fallback/);

  const bad = await fakePortal('0.5.1', { tamper: 'kriya-host-darwin-arm64' });
  const url2 = await fakeKriya(app, bad.url);
  const rs2 = await pc.checkRoutes({ url: url2, app, binaries: 'full' });
  assert.equal(byId(rs2, 'host-binary:darwin-arm64').status, 'fail');
  assert.match(byId(rs2, 'host-binary:darwin-arm64').detail, /SHA-256 differs from the portal's SHA256SUMS/);
  assert.equal(byId(rs2, 'host-binary:darwin-amd64').status, 'pass');

  // A portal without this version: its latest, and the check says so.
  const older = await fakePortal('0.5.0');
  const url3 = await fakeKriya(app, older.url);
  const rs3 = await pc.checkRoutes({ url: url3, app, binaries: 'head' });
  assert.match(byId(rs3, 'host-binary:linux-arm64').detail, /Kriya Host 0\.5\.0 \(portal's latest; it has no 0\.5\.1\)/);
});

test('a page that 404s, a help file that differs, a changed install script: each caught', async () => {
  const portal = await fakePortal('0.5.1');
  const app = fakeApp(SH_NOW, PS1_NOW);
  const url = await fakeKriya(app, portal.url);
  fs.writeFileSync(path.join(app, 'web/help/guide.md'), '# Help, changed after the server read it\n');
  const m = pc.loadManifest();
  m.routes.push({ id: 'gone', path: '/gone', kind: 'page' });
  const rs = await pc.checkRoutes({ url, app, manifest: m, binaries: 'none' });
  assert.equal(byId(rs, 'gone').status, 'fail');
  assert.equal(byId(rs, 'help-assets').status, 'pass', 'the fake serves the changed file: same bytes');
  fs.writeFileSync(path.join(app, 'host/install/install.sh'), `${SH_NOW}\n# changed\n`);
  const served = SH_NOW.replace('__KRIYA_URL__', url);
  assert.equal(pc.scriptMatchesTemplate(served, `${SH_NOW}\n# changed\n`, 'sh'), false);
});

test('a release folder: every file there, SHA256SUMS complete and right, latest.json = SHA256SUMS', () => {
  const dir = tmpDir('kriya-pkg1-release-');
  const m = pc.loadManifest();
  const names = m.release.files.map((f: string) => f.replace('{version}', '0.5.1')).filter((f: string) => f !== 'SHA256SUMS' && f !== 'latest.json');
  for (const f of names) fs.writeFileSync(path.join(dir, f), `${f}\n`);
  const src = 'kriya-one-0.5.1-source.tar.gz';
  const asset = { url: `https://example.invalid/${src}`, sha256: sha(`${src}\n`), size: src.length + 1, filename: src };
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version: '0.5.1', assets: Object.fromEntries(m.release.platforms.map((k: string) => [k, asset])) }));
  const writeSums = () => fs.writeFileSync(path.join(dir, 'SHA256SUMS'), [...names, 'latest.json'].map((f) => `${sha(fs.readFileSync(path.join(dir, f)))}  ${f}\n`).join(''));
  writeSums();
  assert.deepEqual(pc.checkRelease(dir).filter((r: { status: string }) => r.status !== 'pass'), []);
  fs.appendFileSync(path.join(dir, 'install.sh'), 'tampered\n');
  assert.match(byId(pc.checkRelease(dir), 'release:SHA256SUMS:checksums').detail, /install\.sh: SHA-256 differs/);
  writeSums();
  fs.writeFileSync(path.join(dir, 'extra.bin'), 'x');
  assert.match(byId(pc.checkRelease(dir), 'release:SHA256SUMS:complete').detail, /not listed: extra\.bin/);
  fs.rmSync(path.join(dir, 'extra.bin'));
  fs.rmSync(path.join(dir, 'install.ps1'));
  assert.equal(byId(pc.checkRelease(dir), 'release:install.ps1').status, 'fail');
});

test('this checkout, started the way a package is: every route of the manifest', { timeout: 120_000 }, async () => {
  const portal = await fakePortal(JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version);
  const port = await freePort(2);
  const b = await pc.bootApp(REPO, { port, canvasPort: port + 1, env: { KRIYA_PORTAL_URL: portal.url } });
  try {
    const rs = [...pc.checkApp(REPO), ...(await pc.checkRoutes({ url: b.url, app: REPO, binaries: 'full' }))];
    // host-dist/ may hold a build made on this machine (host/build.sh): then that one is served; else the portal's.
    assert.deepEqual(rs.filter((r: { status: string }) => r.status === 'fail'), []);
    for (const t of TARGETS) assert.match(byId(rs, `host-binary:${t}`).detail, /served by this Kriya One|via the portal fallback/);
  } finally {
    await b.stop();
  }
});

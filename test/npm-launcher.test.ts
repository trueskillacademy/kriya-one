import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// Kriya Host's launchers served from the Kriya portal (npm/, scripts/portal-stage.mjs, docs/KRIYA-HOST-NPX.md): the
// binary's name and URL for every target (a dry run with another platform/arch standing in for this one), the portal
// address and the refusal of plain http except from this computer, SHA256SUMS parsing and checking, the cache, and
// against a stand-in portal on 127.0.0.1: a download checked and cached, the cache reused, a tampered cache fetched
// again, a binary that doesn't match SHA256SUMS refused, `update` to latest.json; kriya-clicker's translation to
// kriya-host commands; the package.json files agreeing with VERSION.

const REPO = path.resolve(import.meta.dirname, '..');
const NPM = path.join(REPO, 'npm');
const HOST_BIN = path.join(NPM, 'kriya-host', 'bin', 'kriya-host.js');
const CLICKER_BIN = path.join(NPM, 'kriya-clicker', 'bin', 'kriya-clicker.js');
const VERSION = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim();
const lib: any = await import(pathToFileURL(path.join(NPM, 'kriya-host', 'lib', 'platform.js')).href);
const { clickerArgs }: any = await import(pathToFileURL(path.join(NPM, 'kriya-clicker', 'lib', 'args.js')).href);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-npm-launcher-'));
const HERE = `${process.platform}-${process.arch}`;
const SUPPORTED_HERE = !!lib.PLATFORMS[HERE] && process.platform !== 'win32'; // the stand-in binary is a POSIX script
const needHere = { skip: SUPPORTED_HERE ? false : 'POSIX, supported platform' };

const TARGETS: Record<string, string> = {
  'darwin-arm64': 'kriya-host-darwin-arm64',
  'darwin-x64': 'kriya-host-darwin-amd64',
  'linux-arm64': 'kriya-host-linux-arm64',
  'linux-x64': 'kriya-host-linux-amd64',
  'win32-arm64': 'kriya-host-windows-arm64.exe',
  'win32-x64': 'kriya-host-windows-amd64.exe',
};

const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('KRIYA_HOST_') && k !== 'KRIYA_PORTAL_URL'));
/** A launcher run, async (the stand-in portal lives in this process). */
function node(bin: string, args: string[], env: Record<string, string> = {}): Promise<{ status: number | null; signal: string | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [bin, ...args], { env: { ...clean(), HOME: path.join(TMP, 'home'), ...env } });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

/** A stand-in kriya-host: prints its arguments as JSON, then exits with $FAKE_EXIT or kills itself with $FAKE_SIGNAL. */
const FAKE = Buffer.from(`#!${process.execPath}\nconsole.log(JSON.stringify({ fake: ${JSON.stringify(VERSION)}, launcher: process.env.KRIYA_HOST_LAUNCHER, args: process.argv.slice(2) }));\nif (process.env.FAKE_SIGNAL) process.kill(process.pid, process.env.FAKE_SIGNAL);\nelse process.exit(Number(process.env.FAKE_EXIT || 0));\n`);
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

// ---- the stand-in portal: /host/latest.json, /host/<v>/SHA256SUMS, /host/<v>/<binary>
const portal = { latest: VERSION, files: new Map<string, Buffer>(), hits: [] as string[] };
let server: http.Server | undefined;
let BASE = '';
function publish(version: string, body: Buffer, sumsBody = body) {
  const name = TARGETS[HERE]!;
  portal.files.set(`/host/${version}/${name}`, body);
  portal.files.set(`/host/${version}/SHA256SUMS`, Buffer.from(`${sha(sumsBody)}  ${name}\n${sha('other')}  kriya-host-plan9-amd64\n`));
}
before(async () => {
  server = http.createServer((req, res) => {
    portal.hits.push(req.url!);
    if (req.url === '/host/latest.json') return void res.end(JSON.stringify({ version: portal.latest }));
    const f = portal.files.get(req.url!);
    if (!f) return void res.writeHead(404).end('not found');
    res.end(f);
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => server?.close());

test('the binary for every supported platform/arch, and clear errors for the rest', () => {
  for (const [key, name] of Object.entries(TARGETS)) {
    const [p, a] = key.split('-');
    assert.equal(lib.binaryName(p, a), name);
  }
  assert.deepEqual(Object.keys(lib.PLATFORMS).sort(), Object.keys(TARGETS).sort());
  for (const [p, a] of [
    ['linux', 'ia32'],
    ['linux', 'arm'],
    ['win32', 'ia32'],
    ['freebsd', 'x64'],
    ['darwin', 'ppc64'],
    ['android', 'arm64'],
  ]) {
    assert.throws(() => lib.binaryName(p, a), (e: any) => e instanceof lib.PlatformError && e.message.includes(`${p}/${a}`) && e.message.includes('KRIYA_HOST_BINARY'), `${p}/${a}`);
  }
});

test('the portal address: https only, plain http only from this computer', () => {
  assert.equal(lib.portalBase({}), 'https://kriya-ai.web.app');
  assert.equal(lib.portalBase({ KRIYA_PORTAL_URL: 'https://portal.example/' }), 'https://portal.example');
  assert.equal(lib.portalBase({ KRIYA_PORTAL_URL: 'http://127.0.0.1:18787' }), 'http://127.0.0.1:18787');
  assert.equal(lib.portalBase({ KRIYA_PORTAL_URL: 'http://localhost:18787/' }), 'http://localhost:18787');
  assert.equal(lib.portalBase({ KRIYA_PORTAL_URL: 'http://[::1]:18787' }), 'http://[::1]:18787');
  for (const u of ['http://kriya-ai.web.app', 'http://10.0.0.20:8787', 'http://127.0.0.1.evil.example', 'ftp://127.0.0.1/', 'file:///tmp/x', 'not a url']) {
    assert.throws(() => lib.portalBase({ KRIYA_PORTAL_URL: u }), lib.PlatformError, u);
  }
  assert.deepEqual(lib.hostUrls('https://kriya-ai.web.app', '0.4.0', 'linux', 'arm64'), {
    name: 'kriya-host-linux-arm64',
    binary: 'https://kriya-ai.web.app/host/0.4.0/kriya-host-linux-arm64',
    sums: 'https://kriya-ai.web.app/host/0.4.0/SHA256SUMS',
  });
  assert.equal(lib.hostUrls('https://p.example', '1.2.3-rc.1', 'win32', 'x64').binary, 'https://p.example/host/1.2.3-rc.1/kriya-host-windows-amd64.exe');
  assert.throws(() => lib.hostUrls('https://p.example', '../x', 'linux', 'x64'), /not a version/);
});

test('SHA256SUMS: parsed as sha256sum writes it, a match passes, a mismatch or a missing line refuses', () => {
  const a = sha('a');
  const b = sha('b');
  const s = lib.parseSums(`${a}  kriya-host-linux-arm64\n${b.toUpperCase()} *kriya-host-windows-amd64.exe\r\n# a comment\nnot a line\n${sha('c')}  ./host/0.4.0/kriya-host-darwin-arm64\n\n`);
  assert.deepEqual(
    [...s.entries()],
    [
      ['kriya-host-linux-arm64', a],
      ['kriya-host-windows-amd64.exe', b],
      ['kriya-host-darwin-arm64', sha('c')],
    ],
  );
  assert.equal(lib.verify(Buffer.from('a'), 'kriya-host-linux-arm64', s), a);
  assert.throws(() => lib.verify(Buffer.from('tampered'), 'kriya-host-linux-arm64', s), (e: any) => e instanceof lib.PlatformError && /doesn't match SHA256SUMS.*refusing to run it/.test(e.message));
  assert.throws(() => lib.verify(Buffer.from('a'), 'kriya-host-linux-amd64', s), /doesn't list kriya-host-linux-amd64/);
});

test('the cache path, the versions', () => {
  assert.equal(lib.cachePath({}, '0.4.0', 'linux', 'x64'), path.join(os.homedir(), '.kriya', 'host', '0.4.0', 'kriya-host-linux-amd64'));
  assert.equal(lib.cachePath({ KRIYA_HOST_CACHE: '/tmp/kc' }, '0.4.0', 'win32', 'arm64'), path.join('/tmp/kc', '0.4.0', 'kriya-host-windows-arm64.exe'));
  assert.equal(lib.compareVersions('0.4.0', '0.4.0'), 0);
  assert.equal(lib.compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(lib.compareVersions('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(lib.compareVersions('0.4.0', '0.4.1'), -1);
  const cache = path.join(TMP, 'pick');
  assert.equal(lib.pickVersion('0.4.0', { KRIYA_HOST_CACHE: cache }), '0.4.0');
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, 'current'), '0.5.0\n');
  assert.equal(lib.pickVersion('0.4.0', { KRIYA_HOST_CACHE: cache }), '0.5.0'); // `update` moved on
  assert.equal(lib.pickVersion('0.6.0', { KRIYA_HOST_CACHE: cache }), '0.6.0'); // a newer launcher wins
  assert.equal(lib.pickVersion('0.4.0', { KRIYA_HOST_CACHE: cache, KRIYA_HOST_VERSION: '0.3.9' }), '0.3.9');
});

test('dry run: the URL, checksum list and cache path each target would use, without downloading', async () => {
  for (const [key, name] of Object.entries(TARGETS)) {
    const [p, a] = key.split('-');
    const r = await node(HOST_BIN, ['join', 'http://k:8810', 'ABCD-EFGH-JKLM'], { KRIYA_HOST_DRY_RUN: '1', KRIYA_HOST_PLATFORM: p!, KRIYA_HOST_ARCH: a!, KRIYA_HOST_CACHE: '/c' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), {
      platform: p,
      arch: a,
      version: VERSION,
      base: 'https://kriya-ai.web.app',
      name,
      url: `https://kriya-ai.web.app/host/${VERSION}/${name}`,
      sums: `https://kriya-ai.web.app/host/${VERSION}/SHA256SUMS`,
      binary: path.join('/c', VERSION, name),
      update: false,
      args: ['join', 'http://k:8810', 'ABCD-EFGH-JKLM'],
    });
  }
  const u = JSON.parse((await node(HOST_BIN, ['update'], { KRIYA_HOST_DRY_RUN: '1', KRIYA_PORTAL_URL: 'http://localhost:18787' })).stdout);
  assert.equal(u.update, true);
  assert.deepEqual(u.args, ['start']);
  assert.equal(u.base, 'http://localhost:18787');
  const bad = await node(HOST_BIN, ['version'], { KRIYA_HOST_DRY_RUN: '1', KRIYA_HOST_PLATFORM: 'freebsd', KRIYA_HOST_ARCH: 'x64' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /no prebuilt binary for freebsd\/x64/);
});

test('plain http to another computer is refused before anything is downloaded', async () => {
  const r = await node(HOST_BIN, ['version'], { KRIYA_PORTAL_URL: 'http://10.0.0.20:8787', KRIYA_HOST_CACHE: path.join(TMP, 'refused') });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /refusing http:\/\/10\.0\.0\.20:8787: kriya-host is downloaded over https only/);
  assert.equal(fs.existsSync(path.join(TMP, 'refused')), false);
});

test('from the portal: downloaded, checked, cached (0755), run with the arguments; the cache reused', needHere, async () => {
  publish(VERSION, FAKE);
  const cache = path.join(TMP, 'cache1');
  const env = { KRIYA_PORTAL_URL: BASE, KRIYA_HOST_CACHE: cache };
  const name = TARGETS[HERE]!;
  portal.hits = [];
  const r = await node(HOST_BIN, ['join', 'http://k:8810', 'ABCD-EFGH-JKLM', '--name', 'a b'], { ...env, FAKE_EXIT: '7' });
  assert.equal(r.status, 7, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { fake: VERSION, launcher: '1', args: ['join', 'http://k:8810', 'ABCD-EFGH-JKLM', '--name', 'a b'] }); // launcher: kriya-host start copies itself out of the cache
  assert.match(r.stderr, /downloading .*\/host\/.*\/kriya-host-/);
  const file = path.join(cache, VERSION, name);
  assert.ok(fs.readFileSync(file).equals(FAKE));
  assert.equal(fs.statSync(file).mode & 0o777, 0o755);
  assert.deepEqual(portal.hits, [`/host/${VERSION}/SHA256SUMS`, `/host/${VERSION}/${name}`]);
  assert.deepEqual(fs.readdirSync(path.join(cache, VERSION)).sort(), ['SHA256SUMS', name].sort(), 'no temporary files left');
  // Again: from the cache, no request at all.
  portal.hits = [];
  const again = await node(HOST_BIN, ['status'], env);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(JSON.parse(again.stdout).args, ['status']);
  assert.deepEqual(portal.hits, []);
  // `start` reads the portal's SHA256SUMS again (the binary still matches: not downloaded again).
  const st = await node(HOST_BIN, ['start'], env);
  assert.equal(st.status, 0, st.stderr);
  assert.deepEqual(portal.hits, [`/host/${VERSION}/SHA256SUMS`]);
  // The signal that ended kriya-host ends the launcher too.
  const sig = await node(HOST_BIN, ['run'], { ...env, FAKE_SIGNAL: 'SIGTERM' });
  assert.equal(sig.signal, 'SIGTERM');
  // A tampered cache is noticed and downloaded again.
  fs.writeFileSync(file, '#!/bin/sh\necho tampered\n');
  const t = await node(HOST_BIN, ['version'], env);
  assert.equal(t.status, 0, t.stderr);
  assert.match(t.stderr, /doesn't match its SHA256SUMS: downloading it again/);
  assert.ok(fs.readFileSync(file).equals(FAKE));
});

test('a binary that does not match SHA256SUMS is refused, and nothing is cached', needHere, async () => {
  const v = '9.9.1';
  publish(v, Buffer.concat([FAKE, Buffer.from('// tampered\n')]), FAKE);
  const cache = path.join(TMP, 'cache2');
  const env = { KRIYA_PORTAL_URL: BASE, KRIYA_HOST_CACHE: cache };
  const r = await node(HOST_BIN, ['version'], { ...env, KRIYA_HOST_VERSION: v });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '', 'nothing ran');
  assert.match(r.stderr, /doesn't match SHA256SUMS \(expected [0-9a-f]{64}, got [0-9a-f]{64}\): refusing to run it/);
  assert.equal(fs.existsSync(path.join(cache, v, TARGETS[HERE]!)), false);
  // Not listed at all; not there at all.
  portal.files.set('/host/9.9.2/SHA256SUMS', Buffer.from(`${sha('x')}  kriya-host-plan9-amd64\n`));
  const nl = await node(HOST_BIN, ['version'], { ...env, KRIYA_HOST_VERSION: '9.9.2' });
  assert.equal(nl.status, 1);
  assert.match(nl.stderr, /doesn't list kriya-host-/);
  const nf = await node(HOST_BIN, ['version'], { ...env, KRIYA_HOST_VERSION: '9.9.3' });
  assert.equal(nf.status, 1);
  assert.match(nf.stderr, /HTTP 404/);
});

test('update: to the version latest.json names, remembered; then kriya-host start', needHere, async () => {
  const next = '99.0.0';
  const body = Buffer.concat([FAKE, Buffer.from('// 99\n')]);
  publish(next, body);
  portal.latest = next;
  const cache = path.join(TMP, 'cache3');
  const env = { KRIYA_PORTAL_URL: BASE, KRIYA_HOST_CACHE: cache };
  try {
    const r = await node(HOST_BIN, ['update'], env);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).args, ['start']);
    assert.match(r.stderr, /kriya-host 99\.0\.0 \(the portal's latest: 99\.0\.0\)/);
    assert.equal(fs.readFileSync(path.join(cache, 'current'), 'utf8').trim(), next);
    assert.ok(fs.readFileSync(path.join(cache, next, TARGETS[HERE]!)).equals(body));
    // Later runs use it, from the cache.
    portal.hits = [];
    const s = await node(HOST_BIN, ['status'], env);
    assert.equal(s.status, 0, s.stderr);
    assert.deepEqual(portal.hits, []);
    assert.equal(JSON.parse((await node(HOST_BIN, ['status'], { ...env, KRIYA_HOST_DRY_RUN: '1' })).stdout).version, next);
    // kriya-clicker shares the cache and the update.
    const c = await node(CLICKER_BIN, ['join', 'http://k:8810', 'ABCD-EFGH-JKLM'], env);
    assert.equal(c.status, 0, c.stderr);
    assert.deepEqual(JSON.parse(c.stdout).args, ['join', 'http://k:8810', 'ABCD-EFGH-JKLM', '--clicker-only']);
  } finally {
    portal.latest = VERSION;
  }
});

test('KRIYA_HOST_BINARY: that binary, no download', { skip: process.platform === 'win32' ? 'POSIX stand-in' : false }, async () => {
  const f = path.join(TMP, 'own', 'kriya-host');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, FAKE, { mode: 0o755 });
  const r = await node(HOST_BIN, ['version'], { KRIYA_HOST_BINARY: f });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).args, ['version']);
  const gone = await node(HOST_BIN, ['version'], { KRIYA_HOST_BINARY: path.join(TMP, 'nope') });
  assert.equal(gone.status, 1);
  assert.match(gone.stderr, /KRIYA_HOST_BINARY=.*no such file/);
});

test('kriya-clicker: its commands as kriya-host commands', async () => {
  assert.deepEqual(clickerArgs(['join', 'http://k:8810', 'ABCD-EFGH-JKLM', '--name', 'N']), { args: ['join', 'http://k:8810', 'ABCD-EFGH-JKLM', '--name', 'N', '--clicker-only'] });
  assert.deepEqual(clickerArgs(['join', 'ABCD-EFGH-JKLM']), { args: ['join', 'ABCD-EFGH-JKLM', '--clicker-only'] });
  assert.deepEqual(clickerArgs(['join', 'ABCD-EFGH-JKLM', '--clicker-only']), { args: ['join', 'ABCD-EFGH-JKLM', '--clicker-only'] });
  assert.deepEqual(clickerArgs(['learn']), { args: ['clicker', 'learn'] });
  for (const c of ['start', 'stop', 'status', 'update', 'uninstall']) assert.deepEqual(clickerArgs([c]), { args: [c] });
  assert.deepEqual(clickerArgs(['uninstall', '--keep-config']), { args: ['uninstall', '--keep-config'] });
  assert.deepEqual(clickerArgs(['--version']), { args: ['version'] });
  assert.deepEqual(clickerArgs([]), { help: true });
  assert.match(clickerArgs(['join']).error, /join code/);
  assert.match(clickerArgs(['run']).error, /unknown command "run"/);
  const r = await node(CLICKER_BIN, ['learn'], { KRIYA_HOST_DRY_RUN: '1', KRIYA_HOST_PLATFORM: 'darwin', KRIYA_HOST_ARCH: 'arm64' });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.name, 'kriya-host-darwin-arm64');
  assert.deepEqual(j.args, ['clicker', 'learn']);
  const u = await node(CLICKER_BIN, ['bogus']);
  assert.equal(u.status, 2);
  assert.match(u.stderr, /usage: kriya-clicker join/);
  assert.equal((await node(CLICKER_BIN, ['--help'])).status, 0);
});

test('the package.json files: VERSION, bins, no dependencies, the shared lib', () => {
  assert.deepEqual(fs.readdirSync(NPM).sort(), ['kriya-clicker', 'kriya-host']);
  for (const [name, bin] of [
    ['kriya-host', 'bin/kriya-host.js'],
    ['kriya-clicker', 'bin/kriya-clicker.js'],
  ] as const) {
    const j = JSON.parse(fs.readFileSync(path.join(NPM, name, 'package.json'), 'utf8'));
    assert.equal(j.name, name);
    assert.equal(j.version, VERSION);
    assert.deepEqual(j.bin, { [name]: bin });
    for (const k of ['dependencies', 'optionalDependencies', 'peerDependencies', 'scripts']) assert.equal(j[k], undefined, `${name}: no ${k}`);
    assert.equal(j.type, 'module');
    for (const f of ['bin', 'lib']) assert.ok(j.files.includes(f));
    const src = fs.readFileSync(path.join(NPM, name, bin), 'utf8');
    assert.ok(src.startsWith('#!/usr/bin/env node\n'), `${bin} shebang`);
    assert.ok(fs.statSync(path.join(NPM, name, bin)).mode & 0o100, `${bin} executable`);
  }
  assert.equal(fs.readFileSync(path.join(NPM, 'kriya-clicker', 'lib', 'platform.js'), 'utf8'), fs.readFileSync(path.join(NPM, 'kriya-host', 'lib', 'platform.js'), 'utf8'), 'the launchers share lib/platform.js');
});

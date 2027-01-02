import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// KH1: install.sh as the automatic update runs it on a joined machine (a task job there, no --join):
//   install.sh --portal <portal> --version <v> --sha256 <hex> [--check-token <t> --wait <s>]
// downloads the portal's kriya-host <v>, refuses it unless its SHA-256 is the one Kriya One read from the portal's
// SHA256SUMS and it says it is <v>, keeps the running binary as kriya-host.prev, swaps and restarts the service; then
// it waits until Kriya One says the machine rejoined with <v> (GET <kriya>/host/update-check/<t>), else it puts the
// previous binary back, restarts it, and tells Kriya One why (POST {failed}). Here: a fake portal and Kriya One (one
// local HTTP server), the real curl and sh, and a fake kriya-host in a temp HOME that logs what it is asked to do.

const SCRIPT = path.resolve(import.meta.dirname, '..', 'host', 'install', 'install.sh');
const fakeHost = (version: string, log: string) => `#!/bin/sh\necho "${version} $*" >> "${log}"\n[ "$1" = version ] && echo "${version}"\nexit 0\n`;
const os = process.platform === 'darwin' ? 'darwin' : 'linux';
const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
const BIN = `kriya-host-${os}-${arch}`;

let binary = '';
let checks: { method: string; url: string; body: string }[] = [];
let rejoinAfter = 1; // how many GETs answer "waiting" before "ok" (Infinity: never)
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url === `/host/0.4.14/${BIN}`) return res.writeHead(200).end(binary);
    const m = req.url!.match(/^\/host\/update-check\/([0-9a-f]{32})$/);
    if (m) {
      checks.push({ method: req.method!, url: req.url!, body });
      if (req.method === 'POST') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      const gets = checks.filter((c) => c.method === 'GET').length;
      return gets > rejoinAfter ? res.writeHead(200).end('{"state":"ok"}') : res.writeHead(202).end('{"state":"waiting"}');
    }
    res.writeHead(404).end('nope');
  });
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
const URL = `http://127.0.0.1:${(srv.address() as any).port}`;
after(() => srv.close());

const TOKEN = 'c'.repeat(32);
async function run(o: { newVersion?: string; sha?: string | null; token?: boolean; wait?: number; portal?: string }) {
  const dir = tmpDir('kriya-kh1-install-');
  const khome = path.join(dir, '.kriya-host');
  fs.mkdirSync(path.join(khome, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(khome, 'config.json'), '{}');
  const log = path.join(dir, 'calls.log');
  const old = fakeHost('0.4.12', log);
  fs.writeFileSync(path.join(khome, 'bin', 'kriya-host'), old, { mode: 0o755 });
  binary = fakeHost(o.newVersion ?? '0.4.14', log);
  const good = crypto.createHash('sha256').update(binary).digest('hex');
  const args = ['--url', URL, '--portal', o.portal ?? URL, '--version', '0.4.14'];
  if (o.sha !== null) args.push('--sha256', o.sha ?? good);
  if (o.token !== false) args.push('--check-token', TOKEN, '--wait', String(o.wait ?? 20));
  checks = [];
  const child = spawn('sh', [SCRIPT, ...args], { env: { PATH: '/usr/bin:/bin', HOME: dir, KRIYA_HOST_HOME: khome, KRIYA_UPDATE_POLL_S: '1' } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const status = await new Promise<number>((r) => child.on('exit', (c) => r(c ?? -1)));
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  const bin = fs.readFileSync(path.join(khome, 'bin', 'kriya-host'), 'utf8');
  const prev = fs.existsSync(path.join(khome, 'bin', 'kriya-host.prev')) ? fs.readFileSync(path.join(khome, 'bin', 'kriya-host.prev'), 'utf8') : null;
  return { status, out, calls, bin, prev, old, good };
}

test('checked update: the new binary is in place, the old one kept as .prev, done once Kriya One sees it rejoin', async () => {
  rejoinAfter = 1;
  const r = await run({});
  assert.equal(r.status, 0, r.out);
  assert.equal(r.bin, binary);
  assert.equal(r.prev, r.old);
  assert.deepEqual(r.calls, ['0.4.14 version', '0.4.12 version', '0.4.14 install-service', '0.4.14 status'], 'the old one says its version for update.json (HOST-UPD1)');
  assert.deepEqual(checks.map((c) => c.method), ['GET', 'GET']);
  assert.match(r.out, /checksum OK/);
  assert.match(r.out, /rejoined with 0\.4\.14/);
});

test('red team: a bad checksum is refused: nothing replaced, nothing restarted, Kriya One told why', async () => {
  const r = await run({ sha: 'a'.repeat(64) });
  assert.notEqual(r.status, 0);
  assert.equal(r.bin, r.old, 'the running binary is untouched');
  assert.deepEqual(r.calls, [], 'the downloaded file is never run');
  assert.match(r.out, /checksum/);
  const post = checks.find((c) => c.method === 'POST');
  assert.ok(post, 'reported');
  assert.match(JSON.parse(post!.body).failed, /checksum mismatch/);
});

test('red team: --portal without --sha256 is refused (no unchecked download from a portal)', async () => {
  const r = await run({ sha: null });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /--sha256/);
  assert.equal(r.bin, r.old);
});

test('a binary that is not the version asked for is refused before anything is replaced', async () => {
  // its checksum matches (the test passes the right one), but it says 0.4.13
  const r = await run({ newVersion: '0.4.13' });
  assert.notEqual(r.status, 0);
  assert.equal(r.bin, r.old);
  assert.match(JSON.parse(checks.find((c) => c.method === 'POST')!.body).failed, /says 0\.4\.13, not 0\.4\.14/);
});

test('no rejoin within the wait: the previous binary goes back and is restarted; Kriya One told why', { timeout: 30_000 }, async () => {
  rejoinAfter = Infinity;
  const r = await run({ wait: 3 });
  assert.notEqual(r.status, 0);
  assert.equal(r.bin, r.old, 'rolled back');
  assert.deepEqual(r.calls.filter((c) => c.endsWith('install-service')), ['0.4.14 install-service', '0.4.12 install-service']);
  const post = checks.find((c) => c.method === 'POST');
  assert.match(JSON.parse(post!.body).failed, /did not rejoin within 3 s; rolled back to the previous Kriya Host/);
  assert.match(r.out, /rolled back/);
});

test('by hand (no check token): checked, swapped, restarted, no wait', async () => {
  const r = await run({ token: false });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.bin, binary);
  assert.equal(checks.length, 0);
});

test('install.ps1 (Windows) takes the same checked update: -Portal -Version -Sha256 -CheckToken, SHA-256, rollback', () => {
  const ps = fs.readFileSync(path.join(path.dirname(SCRIPT), 'install.ps1'), 'utf8');
  for (const p of ['Portal', 'Version', 'Sha256', 'CheckToken']) assert.match(ps, new RegExp(`\\[string\\]\\$${p} = ""`));
  assert.match(ps, /\$got = Get-Sum \$new\r?\n\s*if \(\$got -ne \$Sha256\) \{[^\n]*Fail-Update/);
  assert.match(ps, /rolled back to the previous Kriya Host/);
});

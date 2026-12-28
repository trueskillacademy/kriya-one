import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// HOST-UPD2 (27 Dec, a Mac): a test had written another Kriya's address into ~/.kriya-host/config.json while the running
// Kriya Host kept the right one in memory. The update Kriya started took ~/.kriya-host for another Kriya's, made an empty
// ~/.kriya-host-<address>, downloaded there and ended "not joined yet". Here: the very command Kriya sends (updateCommand),
// run by sh as a task job runs it (HW_STATE=<folder>/jobs/hwupd…), with the served install.sh and fake kriya-hosts.

const root = tmpDir('kriya-hostupd2-srv-');
process.env.HOSTS_ROOT = root;
fs.mkdirSync(path.join(root, '_launchpad'), { recursive: true });
const os = process.platform === 'darwin' ? 'darwin' : 'linux';
const NEW = '0.5.10';
const prog = (v: string) => `#!/bin/sh\necho "${v} home=\${KRIYA_HOST_HOME:-default} unit=\${KRIYA_HOST_UNIT:-none} heal=\${KRIYA_HOST_LAUNCHPAD_HEAL:-none} $*" >>"$HOME/calls.log"\n[ "$1" = version ] && echo ${v}\nexit 0\n`;
const bin = prog(NEW);
const sha256 = crypto.createHash('sha256').update(bin).digest('hex');
const TOKEN = 'c'.repeat(32);
let posts: string[] = [];
let downloads = 0;
let served = ''; // the address install.sh is filled in with: a proxy can make it differ from the machine's own
const srv = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const f = req.url!.match(/^\/host\/(install\.(?:sh|ps1))$/)?.[1];
    if (f) return void res.end(hostlink.installScript(f as 'install.sh', served || URL));
    if (/\/kriya-host-[\w.-]+$/.test(req.url!)) return void (downloads++, res.end(bin));
    if (req.url!.startsWith('/host/update-check/')) {
      if (req.method === 'POST') posts.push(JSON.parse(body).failed);
      return void res.end('{}');
    }
    res.writeHead(404).end();
  });
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
const URL = `http://127.0.0.1:${(srv.address() as any).port}`;
after(() => (srv.close(), srv.closeAllConnections()));
const hostlink = await import('../server/hosts/hostlink.ts');
const OTHER = 'http://127.0.0.1:41999';

const cfg = (url: string, more = '') => `{\n  "url": "${url}",\n  "machine": "mac",\n  "key": "kh_secret0123456789",\n  "root": "/x"${more}\n}`;
function host(home: string, name: string, config: string | null) {
  const d = path.join(home, name);
  fs.mkdirSync(path.join(d, 'bin'), { recursive: true });
  if (config !== null) fs.writeFileSync(path.join(d, 'config.json'), config, { mode: 0o600 });
  fs.writeFileSync(path.join(d, 'bin', 'kriya-host'), prog('0.5.8'), { mode: 0o755 });
  return d;
}
const snap = (dir: string): Record<string, string> => Object.fromEntries((fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
const hosts = (home: string) => fs.readdirSync(home).filter((f) => f.startsWith('.kriya-host')).sort();
const machine = { id: 'mac', label: 'Mac', info: { os, arch: 'arm64', root: '/x', url: URL } } as any;

/** Kriya's own update command, run as a task job of the Kriya Host in `khome`. */
async function update(home: string, khome: string, o: { name?: string; job?: string; env?: Record<string, string>; byHand?: boolean } = {}) {
  posts = [];
  downloads = 0;
  const u = hostlink.updateCommand(machine, o.name ?? '', { portal: URL, version: NEW, sha256, ...(o.byHand ? {} : { token: TOKEN, wait: 3 }) });
  const env: Record<string, string> = { PATH: '/usr/bin:/bin', HOME: home, KRIYA_UPDATE_POLL_S: '1', ...o.env };
  if (!o.byHand) env.HW_STATE = path.join(khome, 'jobs', o.job ?? 'hwupd0123456789');
  const c = spawn('sh', ['-c', u.script], { env });
  let out = '';
  c.stdout.on('data', (d) => (out += d));
  c.stderr.on('data', (d) => (out += d));
  const status = await new Promise<number>((r) => c.on('close', (s) => r(s ?? -1)));
  const calls = fs.existsSync(path.join(home, 'calls.log')) ? fs.readFileSync(path.join(home, 'calls.log'), 'utf8').trim().split('\n') : [];
  return { status, out, calls };
}

test('the Mac: config.json names another Kriya: stopped before any change, the reason told, no new folder', async () => {
  const home = tmpDir('kriya-hostupd2-');
  const own = host(home, '.kriya-host', cfg(OTHER));
  const before = snap(own);
  const r = await update(home, own);
  assert.notEqual(r.status, 0);
  assert.equal(posts.length, 1, r.out);
  assert.match(posts[0]!, /settings name another address \(http:\/\/127\.0\.0\.1:41999\)/);
  assert.match(posts[0]!, /nothing was changed/i);
  assert.match(posts[0]!, /join(ed)? .*again/i);
  assert.doesNotMatch(posts[0]! + r.out, /kh_secret/);
  assert.match(r.out, /^kriya-host update: .*another address/m);
  assert.deepEqual(snap(own), before, 'nothing changed');
  assert.deepEqual(hosts(home), ['.kriya-host'], 'no folder of its own');
  assert.equal(downloads, 0);
  assert.deepEqual(r.calls, [], 'nothing run, nothing restarted');
});

test('the settings are gone, revoked or without a key: stopped the same way', async () => {
  for (const c of [null, '{}', cfg(URL, ',\n  "revoked": true')]) {
    const home = tmpDir('kriya-hostupd2-');
    const own = host(home, '.kriya-host', c);
    const before = snap(own);
    const r = await update(home, own);
    assert.notEqual(r.status, 0);
    assert.match(posts.join(), /settings are missing, incomplete.*must be joined again/, r.out);
    assert.deepEqual(snap(own), before);
    assert.deepEqual(r.calls, []);
  }
});

test('the normal update, in ~/.kriya-host: in place, its service files as they were (no KRIYA_HOST_* given)', async () => {
  const home = tmpDir('kriya-hostupd2-');
  const own = host(home, '.kriya-host', cfg(URL));
  const r = await update(home, own);
  assert.equal(r.status, 0, r.out);
  assert.equal(fs.readFileSync(path.join(own, 'bin', 'kriya-host'), 'utf8'), bin);
  assert.ok(r.calls.includes(`${NEW} home=default unit=none heal=none install-service`), r.calls.join('\n'));
  assert.deepEqual(posts, []);
});

test('a second Kriya Host in a folder of its own: that one is updated, also when the server would guess another', async () => {
  for (const [folder, name] of [['.kriya-host-work', ''], ['my-own-place', ''], ['.kriya-host-work', 'professional'], ['.kriya-host', 'professional']] as const) {
    const home = tmpDir('kriya-hostupd2-');
    // The guesses: another folder joined to this Kriya too, and the one named after the instance.
    const others = ['.kriya-host', '.kriya-host-professional'].filter((f) => f !== folder).map((f) => host(home, f, cfg(URL)));
    const before = others.map(snap);
    const own = host(home, folder, cfg(URL, ',\n  "unit": "t2-own"'));
    const r = await update(home, own, { name });
    assert.equal(r.status, 0, r.out);
    assert.equal(fs.readFileSync(path.join(own, 'bin', 'kriya-host'), 'utf8'), bin, folder);
    assert.deepEqual(others.map(snap), before, 'the others are left alone');
    const def = folder === '.kriya-host';
    // unit=none: kriya-host takes the service's name from that folder's own config.json.
    assert.ok(r.calls.includes(`${NEW} home=${def ? 'default' : own} unit=none heal=${def ? 'none' : 'off'} install-service`), r.calls.join('\n'));
  }
});

test('the script is served with another spelling of the address (a proxy): the one the machine uses counts', async () => {
  const home = tmpDir('kriya-hostupd2-');
  const own = host(home, '.kriya-host', cfg(URL));
  served = URL.replace('127.0.0.1', 'localhost');
  try {
    const r = await update(home, own);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(hosts(home), ['.kriya-host']);
  } finally {
    served = '';
  }
});

test('only an update job of Kriya means the job’s own folder: a worker testing in a temp HOME never reaches its Kriya Host', async () => {
  const real = tmpDir('kriya-hostupd2-real-');
  const live = host(real, '.kriya-host', cfg(URL));
  const before = snap(live);
  const home = tmpDir('kriya-hostupd2-');
  const mine = host(home, '.kriya-host', cfg(URL));
  const r = await update(home, live, { job: 'hw3abcde', env: { KRIYA_HOST_JOB_HOME: live } });
  assert.equal(r.status, 0, r.out);
  assert.equal(fs.readFileSync(path.join(mine, 'bin', 'kriya-host'), 'utf8'), bin);
  assert.deepEqual(snap(live), before);
});

test('by hand, on a computer not joined to this Kriya: said at once, no folder left, nothing downloaded', async () => {
  for (const other of [OTHER, null]) {
    const home = tmpDir('kriya-hostupd2-');
    if (other) host(home, '.kriya-host', cfg(other));
    const was = hosts(home);
    const r = await update(home, '', { byHand: true });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /not joined .*--join <code>/, r.out);
    assert.deepEqual(hosts(home), was);
    assert.equal(downloads, 0);
  }
});

test('any other early end of a checked update is told to Kriya too (here: no build for this computer)', async () => {
  const home = tmpDir('kriya-hostupd2-');
  const own = host(home, '.kriya-host', cfg(URL));
  const fake = path.join(home, 'fakebin');
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, 'uname'), '#!/bin/sh\n[ "$1" = -m ] && echo sparc || echo Linux\n', { mode: 0o755 });
  const r = await update(home, own, { env: { PATH: `${fake}:/usr/bin:/bin` } });
  assert.notEqual(r.status, 0);
  assert.match(posts.join(), /no build for sparc/);
});

// ---------------------------------------------------------------- the original accident: a join over another one

async function join(home: string, env: Record<string, string>) {
  const f = path.join(home, 'install.sh');
  fs.writeFileSync(f, hostlink.installScript('install.sh', URL));
  const r = spawn('sh', [f, '--join', 'ABCD-EFGH'], { env: { PATH: '/usr/bin:/bin', HOME: home, ...env } });
  let out = '';
  r.stdout.on('data', (d) => (out += d));
  r.stderr.on('data', (d) => (out += d));
  return { status: await new Promise<number>((ok) => r.on('close', (s) => ok(s ?? -1))), out };
}

test('a join (not in a job) into the folder of a Kriya Host joined elsewhere: refused, nothing changed; on purpose it works', async () => {
  const home = tmpDir('kriya-hostupd2-');
  const own = host(home, '.kriya-host', cfg(OTHER));
  const before = snap(own);
  for (const env of [{ KRIYA_HOST_HOME: own }, { KRIYA_HOST_UNIT: 't2-x' }] as Record<string, string>[]) {
    const r = await join(home, env);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /is joined to http:\/\/127\.0\.0\.1:41999/);
    assert.match(r.out, /KRIYA_HOST_HOME_EXPLICIT=1/);
    assert.deepEqual(snap(own), before);
  }
  assert.equal((await join(home, { KRIYA_HOST_HOME: own, KRIYA_HOST_HOME_EXPLICIT: '1' })).status, 0);
});

test('the owner joins again to the same Kriya, or after a removal: as before', async () => {
  for (const c of [cfg(URL), cfg(URL + '/'), cfg(OTHER, ',\n  "revoked": true')]) {
    const home = tmpDir('kriya-hostupd2-');
    const own = host(home, '.kriya-host', c);
    const r = await join(home, { KRIYA_HOST_HOME: own });
    assert.equal(r.status, 0, r.out);
  }
});

// ---------------------------------------------------------------- install.ps1, in PowerShell when there is one (on Linux: up to the swap)

const pwshImage = process.env.KRIYA_TEST_PWSH_IMAGE || (process.arch === 'arm64' ? 'mcr.microsoft.com/powershell:7.5-azurelinux-3.0-arm64' : 'mcr.microsoft.com/powershell:latest');
const havePwsh = spawnSync('docker', ['image', 'inspect', pwshImage], { stdio: 'ignore' }).status === 0;
const skipPs = { skip: !havePwsh && 'no PowerShell image', timeout: 120_000 };
async function ps(home: string, args: string, env: Record<string, string>) {
  posts = [];
  downloads = 0;
  fs.writeFileSync(path.join(home, 'install.ps1'), hostlink.installScript('install.ps1', URL));
  const e = Object.entries({ USERPROFILE: home, HOME: home, PROCESSOR_ARCHITECTURE: 'AMD64', ...env }).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  const c = spawn('docker', ['run', '--rm', '--network', 'host', '-v', `${home}:${home}`, ...e, '-u', `${process.getuid!()}:${process.getgid!()}`, pwshImage, 'pwsh', '-NoProfile', '-Command', `& ${home}/install.ps1 ${args}`]);
  let out = '';
  c.stdout.on('data', (d) => (out += d));
  c.stderr.on('data', (d) => (out += d));
  const status = await new Promise<number>((r) => c.on('close', (s) => r(s ?? -1)));
  return { status, out };
}
const checked = `-Url ${URL} -Portal ${URL} -Version ${NEW} -Sha256 ${sha256} -CheckToken ${TOKEN} -Wait 3`;

test('install.ps1: the overwritten config: stopped before any change, told, no new folder', skipPs, async () => {
  const home = tmpDir('kriya-hostupd2-ps-');
  const own = host(home, '.kriya-host', cfg(OTHER));
  const before = snap(own);
  const r = await ps(home, checked, { HW_STATE: path.join(own, 'jobs', 'hwupd01') });
  assert.notEqual(r.status, 0);
  assert.equal(posts.length, 1, r.out);
  assert.match(posts[0]!, /settings name another address \(http:\/\/127\.0\.0\.1:41999\)/);
  assert.deepEqual(snap(own), before);
  assert.deepEqual(hosts(home), ['.kriya-host']);
  assert.equal(downloads, 0);
});

test('install.ps1: the job’s own folder is the one updated; an unforeseen error is told once', skipPs, async () => {
  const home = tmpDir('kriya-hostupd2-ps-');
  const other = host(home, '.kriya-host', cfg(URL));
  const before = snap(other);
  const own = host(home, 'my-own-place', cfg(URL));
  const r = await ps(home, checked, { HW_STATE: path.join(own, 'jobs', 'hwupd01') });
  // On Linux the fake .exe says nothing (or can't run): it ends there, after the checksum and before the swap.
  assert.notEqual(r.status, 0);
  assert.match(r.out, /checksum OK/, r.out);
  assert.equal(posts.length, 1, r.out);
  assert.deepEqual(snap(other), before);
  assert.deepEqual(hosts(home), ['.kriya-host']);
});

test('install.ps1: a join over a Kriya Host joined elsewhere is refused; not joined at all: no folder left', skipPs, async () => {
  const home = tmpDir('kriya-hostupd2-ps-');
  const own = host(home, '.kriya-host', cfg(OTHER));
  const before = snap(own);
  let r = await ps(home, '-Join ABCD-EFGH', { KRIYA_HOST_HOME: own });
  assert.notEqual(r.status, 0);
  assert.match(r.out.replace(/\x1b\[[0-9;]*m/g, '').replace(/\s*\n[\s|]*/g, ' '), /is joined to http:\/\/127\.0\.0\.1:41999/);
  assert.deepEqual(snap(own), before);
  r = await ps(home, '', {});
  assert.notEqual(r.status, 0);
  assert.match(r.out, /not joined/);
  assert.deepEqual(hosts(home), ['.kriya-host']);
});

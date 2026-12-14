import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-HOST3 (0.5.1, founder 13 Dec): "Add machine" on a native 0.5.0 Kriya One gave a join command that 404'd: the
// native install serves no Kriya Host binaries (/host/bin/… came from the Docker image's host-dist). And the install
// wrote ~/.kriya-host, so on a machine already joined to another Kriya it would take over that join.
// Here: the install.sh Kriya One serves (installScript: its address, the portal and its version filled in), run with
// the real sh and curl against a fake Kriya One (no /host/bin) and a fake Kriya portal (/host/<v>/…, SHA256SUMS,
// latest.json), for every platform (a fake uname), with a fake kriya-host that logs what it is asked to do.

// This Kriya One's own version: the Kriya Host version its scripts ask the portal for first.
const VERSION: string = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8')).version;
const PLATFORMS = [
  ['linux', 'amd64', 'x86_64', 'Linux'],
  ['linux', 'arm64', 'aarch64', 'Linux'],
  ['darwin', 'amd64', 'x86_64', 'Darwin'],
  ['darwin', 'arm64', 'arm64', 'Darwin'],
] as const;
const fakeHost = (version: string, tag: string) =>
  `#!/bin/sh\n# ${tag}\necho "${version} \${KRIYA_HOST_HOME:-default} \${KRIYA_HOST_UNIT:-default} $*" >> "$KH_LOG"\n[ "$1" = version ] && echo "${version}"\nexit 0\n`;
const bins: Record<string, string> = {};
for (const [os, arch] of PLATFORMS) bins[`kriya-host-${os}-${arch}`] = fakeHost(VERSION, `${os}/${arch}`);
for (const arch of ['amd64', 'arm64']) bins[`kriya-host-windows-${arch}.exe`] = fakeHost(VERSION, `windows/${arch}`);
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

const portal = {
  sums: () => Object.entries(bins).map(([n, b]) => `${sha(b)}  ${n}`).join('\n') + '\n',
  versioned: true, // the portal has Kriya Host <VERSION>; false: only latest.json's 0.4.99
  latest: '0.4.99',
  hits: [] as string[],
};
let localBin: string | null = null; // the fake Kriya One serves /host/bin/… (the Docker image) or not (native)
const srv = http.createServer((req, res) => {
  const u = req.url!;
  if (u.startsWith('/portal/')) portal.hits.push(u.slice('/portal/'.length));
  let m = u.match(/^\/portal\/host\/([^/]+)\/(SHA256SUMS|kriya-host-[\w.-]+)$/);
  if (m) {
    const ok = m[1] === VERSION ? portal.versioned : m[1] === portal.latest && !portal.versioned;
    if (!ok) return res.writeHead(404).end('no such version');
    if (m[2] === 'SHA256SUMS') return res.writeHead(200, { 'content-type': 'text/plain' }).end(portal.sums());
    return bins[m[2]!] ? res.writeHead(200).end(bins[m[2]!]) : res.writeHead(404).end();
  }
  if (u === '/portal/host/latest.json') return res.writeHead(200).end(JSON.stringify({ version: portal.versioned ? VERSION : portal.latest }));
  m = u.match(/^\/host\/bin\/(kriya-host-[\w.-]+)$/);
  if (m && localBin !== null) return res.writeHead(200).end(localBin);
  res.writeHead(404).end('not found');
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
const PORT = (srv.address() as any).port;
const KRIYA = `http://127.0.0.1:${PORT}`;
after(() => srv.close());

process.env.KRIYA_PORTAL_URL = `${KRIYA}/portal`;
const hostlink = await import('../server/hosts/hostlink.ts');
const { joinNotes } = await import('../server/onehosts.ts');

function script(name: 'install.sh' | 'install.ps1' = 'install.sh') {
  return hostlink.installScript(name, KRIYA);
}

type Run = { status: number; out: string; calls: string[]; home: string; log: string };
async function run(o: { os?: string; arch?: string; home?: string; env?: Record<string, string>; args?: string[]; text?: string } = {}): Promise<Run> {
  const [, , m, s] = PLATFORMS.find(([os, arch]) => os === (o.os ?? 'linux') && arch === (o.arch ?? 'amd64'))!;
  const home = o.home ?? tmpDir('kriya-host3-');
  const fake = path.join(home, '.fakebin');
  fs.mkdirSync(fake, { recursive: true });
  fs.writeFileSync(path.join(fake, 'uname'), `#!/bin/sh\n[ "$1" = -m ] && echo ${m} || echo ${s}\n`, { mode: 0o755 });
  const file = path.join(home, '.install.sh');
  fs.writeFileSync(file, o.text ?? script());
  const log = path.join(home, '.calls.log');
  fs.rmSync(log, { force: true });
  const child = spawn('sh', [file, ...(o.args ?? ['--join', 'ABCD-EFGH'])], { env: { PATH: `${fake}:/usr/bin:/bin`, HOME: home, KH_LOG: log, ...o.env } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const status = await new Promise<number>((r) => child.on('exit', (c) => r(c ?? -1)));
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  return { status, out, calls, home, log };
}
const read = (f: string) => fs.readFileSync(f, 'utf8');

test('the served scripts have the portal and the version filled in, no placeholder left', () => {
  for (const n of ['install.sh', 'install.ps1'] as const) {
    const t = script(n);
    assert.doesNotMatch(t, /__KRIYA_[A-Z_]+__/, n);
    assert.ok(t.includes(`${KRIYA}/portal`), n);
    assert.ok(t.includes(`"${hostlink.serverVersion()}"`), n);
  }
});

for (const [os, arch] of PLATFORMS) {
  test(`native Kriya One (no /host/bin): ${os}/${arch} gets the portal's kriya-host ${VERSION}, checksum verified, joins`, async () => {
    localBin = null;
    portal.versioned = true;
    portal.hits = [];
    const r = await run({ os, arch });
    assert.equal(r.status, 0, r.out);
    const name = `kriya-host-${os}-${arch}`;
    assert.equal(read(path.join(r.home, '.kriya-host', 'bin', 'kriya-host')), bins[name], 'the right platform binary');
    assert.match(r.out, new RegExp(`kriya-host ${VERSION}: checksum OK \\(${sha(bins[name]!)}\\)`));
    assert.deepEqual(portal.hits, [`host/${VERSION}/SHA256SUMS`, `host/${VERSION}/${name}`]);
    assert.deepEqual(
      r.calls.map((c) => c.replace(/^\S+ /, '')),
      ['default default version', `default default join --url ${KRIYA} --code ABCD-EFGH --no-start`, 'default default install-service', 'default default status'],
    );
  });
}

test('red team: a binary whose SHA-256 is not the one in SHA256SUMS is refused; nothing installed or run', async () => {
  localBin = null;
  portal.versioned = true;
  const keep = portal.sums;
  portal.sums = () => keep().replace(sha(bins['kriya-host-linux-amd64']!), 'f'.repeat(64));
  try {
    const r = await run();
    assert.notEqual(r.status, 0);
    assert.match(r.out, /checksum mismatch/);
    assert.equal(fs.existsSync(path.join(r.home, '.kriya-host', 'bin', 'kriya-host')), false);
    assert.deepEqual(r.calls, []);
  } finally {
    portal.sums = keep;
  }
});

test('red team: SHA256SUMS without this platform: refused (no unchecked download)', async () => {
  localBin = null;
  portal.versioned = true;
  const keep = portal.sums;
  portal.sums = () => keep().split('\n').filter((l) => !l.includes('linux-arm64')).join('\n');
  try {
    const r = await run({ arch: 'arm64' });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /SHA256SUMS lists no kriya-host-linux-arm64/);
    assert.deepEqual(r.calls, []);
  } finally {
    portal.sums = keep;
  }
});

test("a Kriya One whose version isn't on the portal (a dev build) gets the portal's latest, checked", async () => {
  localBin = null;
  portal.versioned = false;
  const was = { ...bins };
  bins['kriya-host-linux-amd64'] = fakeHost(portal.latest, 'linux/amd64');
  try {
    const r = await run();
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, new RegExp(`kriya-host ${portal.latest}: checksum OK`));
  } finally {
    Object.assign(bins, was);
    portal.versioned = true;
  }
});

test('a Kriya One that serves its own downloads (the Docker image) still uses them; the portal is not asked', async () => {
  localBin = fakeHost(VERSION, 'local');
  portal.hits = [];
  try {
    const r = await run();
    assert.equal(r.status, 0, r.out);
    assert.equal(read(path.join(r.home, '.kriya-host', 'bin', 'kriya-host')), localBin);
    assert.deepEqual(portal.hits, []);
  } finally {
    localBin = null;
  }
});

// ---------------------------------------------------------------- profile safety

const joined = (url: string, extra = '') => `{\n  "url": "${url}",\n  "root": "/somewhere/kriya-jobs",\n  "machine": "m1",\n  "key": "kh_secret"${extra}\n}`;
function withProfile(dir: string, url: string, extra = '') {
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), joined(url, extra));
  fs.writeFileSync(path.join(dir, 'bin', 'kriya-host'), '#!/bin/sh\necho other-kriya-binary\n', { mode: 0o755 });
}
const snapshot = (dir: string) => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).map(String).sort().map((f) => [f, fs.statSync(path.join(dir, f)).isFile() ? read(path.join(dir, f)) : 'dir']));

test('~/.kriya-host joined to ANOTHER Kriya: left alone; this one gets ~/.kriya-host-<host>-<port>, its own service', async () => {
  const home = tmpDir('kriya-host3-');
  const other = path.join(home, '.kriya-host');
  withProfile(other, 'https://other-kriya.example.net:18850');
  const before = snapshot(other);
  const r = await run({ home });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(snapshot(other), before, 'the other join: config, key and binary untouched');
  const slug = `127-0-0-1-${PORT}`;
  const own = path.join(home, `.kriya-host-${slug}`);
  assert.equal(hostlink.urlSlug(KRIYA), slug);
  assert.equal(read(path.join(own, 'bin', 'kriya-host')), bins['kriya-host-linux-amd64']);
  assert.match(r.out, /joined to https:\/\/other-kriya\.example\.net:18850 already: it is left alone/);
  assert.match(r.out, new RegExp(`gets a Kriya Host of its own: ${own.replace(/[.]/g, '\\.')} \\(service kriya-host-${slug}`));
  const tail = (c: string) => c.replace(/^\S+ /, '');
  assert.deepEqual(r.calls.map(tail), [
    `${own} kriya-host-${slug} version`,
    `${own} kriya-host-${slug} join --url ${KRIYA} --code ABCD-EFGH --no-start --root ${home}/kriya-jobs-${slug}`,
    `${own} kriya-host-${slug} install-service`,
    `${own} kriya-host-${slug} status`,
  ]);
});

test('~/.kriya-host joined to THIS Kriya: re-join and update in place', async () => {
  const home = tmpDir('kriya-host3-');
  withProfile(path.join(home, '.kriya-host'), `${KRIYA}/`);
  const r = await run({ home });
  assert.equal(r.status, 0, r.out);
  assert.equal(read(path.join(home, '.kriya-host', 'bin', 'kriya-host')), bins['kriya-host-linux-amd64']);
  assert.equal(fs.readdirSync(home).filter((f) => f.startsWith('.kriya-host-')).length, 0);
  assert.ok(r.calls.every((c) => c.split(' ')[1] === 'default'), r.calls.join('\n'));
});

test('an update (no --join) finds the folder already joined to this Kriya, beside one joined to another', async () => {
  const home = tmpDir('kriya-host3-');
  const other = path.join(home, '.kriya-host');
  withProfile(other, 'https://other-kriya.example.net');
  const mine = path.join(home, '.kriya-host-desk');
  withProfile(mine, KRIYA, ',\n  "unit": "kriya-host-desk"');
  const before = snapshot(other);
  const r = await run({ home, args: [] });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(snapshot(other), before);
  assert.equal(read(path.join(mine, 'bin', 'kriya-host')), bins['kriya-host-linux-amd64']);
  assert.match(r.out, /Using the Kriya Host already joined to/);
  assert.deepEqual(r.calls.map((c) => c.split(' ').slice(1, 3).join(' ')), Array(3).fill(`${mine} default`));
});

test('a revoked join in ~/.kriya-host does not count: the machine\'s own folder is reused', async () => {
  const home = tmpDir('kriya-host3-');
  withProfile(path.join(home, '.kriya-host'), 'https://other-kriya.example.net', ',\n  "revoked": true');
  const r = await run({ home });
  assert.equal(r.status, 0, r.out);
  assert.ok(r.calls.every((c) => c.split(' ')[1] === 'default'));
});

test('KRIYA_HOST_HOME given (a named instance\'s command): used as is', async () => {
  const home = tmpDir('kriya-host3-');
  withProfile(path.join(home, '.kriya-host'), 'https://other-kriya.example.net');
  const r = await run({ home, env: { KRIYA_HOST_HOME: `${home}/.kriya-host-work`, KRIYA_HOST_UNIT: 'kriya-host-work' } });
  assert.equal(r.status, 0, r.out);
  assert.ok(fs.existsSync(path.join(home, '.kriya-host-work', 'bin', 'kriya-host')));
  assert.doesNotMatch(r.out, /left alone/);
});

test("the folder name is kriya-host's own (urlSlug): install.sh, the server and host/joininstance_test.go agree", async () => {
  const cases: Record<string, string> = {
    'http://localhost:8850': 'localhost-8850',
    'https://Big-Box.tail1.ts.net:18850/x?y': 'big-box-18850',
    'https://big-box.tail1.ts.net:18870': 'big-box-18870',
    'http://10.0.0.20:8810': '10-0-0-20-8810',
    'https://kriya.example.com': 'kriya',
    'http://[::1]:8810': '1-8810',
  };
  for (const [u, want] of Object.entries(cases)) {
    assert.equal(hostlink.urlSlug(u), want, u);
    const fn = /^url_slug\(\) \{[\s\S]*?\n\}/m.exec(script())![0];
    const r = spawnSync('sh', ['-c', `matches() { printf '%s' "$1" | grep -Eq "$2"; }\n${fn}\nurl_slug "$1"`, 'sh', u.toLowerCase() === u ? u : u], { encoding: 'utf8' });
    assert.equal(r.stdout, want, `install.sh url_slug ${u}`);
  }
});

test('the Add machine dialog: where kriya-host comes from, and the folder a machine joined elsewhere gets', () => {
  const hl = { builtTargets: () => [] as string[], portalUrl: () => 'https://getkriya.in', serverVersion: () => '0.5.1', urlSlug: hostlink.urlSlug };
  assert.deepEqual(joinNotes(hl, 'https://big-box.tail1.ts.net:18870', false), {
    download: { from: 'portal', portal: 'https://getkriya.in', version: '0.5.1' },
    profile: { slug: 'big-box-18870', home: '~/.kriya-host-big-box-18870', unit: 'kriya-host-big-box-18870' },
  });
  assert.deepEqual(joinNotes({ ...hl, builtTargets: () => ['kriya-host-linux-amd64'] }, 'http://x:1', true), { download: { from: 'this', portal: 'https://getkriya.in', version: '0.5.1' } });
  const card = read(path.resolve(import.meta.dirname, '..', 'web', 'one', 'cards', 'machines.js'));
  assert.match(card, /data-join': 'profile'/);
  assert.match(card, /data-join': 'download'/);
  assert.doesNotMatch(card, /can’t fetch the program/);
});

// ---------------------------------------------------------------- install.ps1 (Windows), in PowerShell when there is one

// A local PowerShell image (KRIYA_TEST_PWSH_IMAGE, else Microsoft's for this CPU); none pulled here: skipped without.
const pwshImage = process.env.KRIYA_TEST_PWSH_IMAGE || (process.arch === 'arm64' ? 'mcr.microsoft.com/powershell:7.5-azurelinux-3.0-arm64' : 'mcr.microsoft.com/powershell:latest');
const havePwsh =
  spawnSync('docker', ['image', 'inspect', pwshImage], { stdio: 'ignore' }).status === 0 &&
  spawnSync('docker', ['run', '--rm', pwshImage, 'pwsh', '-NoProfile', '-Command', '1'], { stdio: 'ignore', timeout: 60_000 }).status === 0;

async function runPs(arch: 'amd64' | 'arm64', home: string, args: string) {
  fs.writeFileSync(path.join(home, 'install.ps1'), script('install.ps1'));
  const child = spawn('docker', ['run', '--rm', '--network', 'host', '-v', `${home}:${home}`, '-e', `USERPROFILE=${home}`, '-e', `HOME=${home}`, '-e', `PROCESSOR_ARCHITECTURE=${arch === 'arm64' ? 'ARM64' : 'AMD64'}`, '-u', `${process.getuid!()}:${process.getgid!()}`, pwshImage, 'pwsh', '-NoProfile', '-Command', `& ${home}/install.ps1 ${args}`]);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const status = await new Promise<number>((r) => child.on('exit', (c) => r(c ?? -1)));
  return { status, out };
}

for (const arch of ['amd64', 'arm64'] as const) {
  test(`install.ps1 on a native Kriya One: windows/${arch} resolves the portal's binary and verifies its checksum`, { skip: !havePwsh && 'no PowerShell image', timeout: 120_000 }, async () => {
    localBin = null;
    portal.versioned = true;
    const home = tmpDir('kriya-host3-ps-');
    const r = await runPs(arch, home, '-Join ABCD-EFGH');
    const name = `kriya-host-windows-${arch}.exe`;
    // On Linux the fake .exe can't be run, so the run ends at the "says … not 0.5.0" check, after the checksum.
    assert.match(r.out, new RegExp(`from ${KRIYA}/portal/host/${VERSION}/${name.replace('.', '\\.')}`), r.out);
    assert.match(r.out, new RegExp(`checksum OK \\(${sha(bins[name]!)}\\)`), r.out);
  });
}

test('install.ps1: ~/.kriya-host joined to another Kriya is left alone (its own folder and task)', { skip: !havePwsh && 'no PowerShell image', timeout: 120_000 }, async () => {
  const home = tmpDir('kriya-host3-ps-');
  withProfile(path.join(home, '.kriya-host'), 'https://other-kriya.example.net:18850');
  const before = snapshot(path.join(home, '.kriya-host'));
  const r = await runPs('amd64', home, '-Join ABCD-EFGH');
  const slug = `127-0-0-1-${PORT}`;
  assert.match(r.out, /joined to https:\/\/other-kriya\.example\.net:18850 already: it is left alone/, r.out);
  assert.match(r.out, new RegExp(`logon task kriya-host-${slug}`));
  assert.ok(fs.existsSync(path.join(home, `.kriya-host-${slug}`, 'bin')), r.out);
  assert.deepEqual(snapshot(path.join(home, '.kriya-host')), before);
});

test('install.ps1: a bad checksum is refused', { skip: !havePwsh && 'no PowerShell image', timeout: 120_000 }, async () => {
  const keep = portal.sums;
  portal.sums = () => keep().replace(sha(bins['kriya-host-windows-amd64.exe']!), '0'.repeat(64));
  try {
    const home = tmpDir('kriya-host3-ps-');
    const r = await runPs('amd64', home, '-Join ABCD-EFGH');
    assert.notEqual(r.status, 0);
    assert.match(r.out, /checksum mismatch/, r.out);
    assert.equal(fs.existsSync(path.join(home, '.kriya-host', 'bin', 'kriya-host.exe')), false);
  } finally {
    portal.sums = keep;
  }
});

// ---------------------------------------------------------------- NAT-SEC5: a join run inside a Kriya Host job

// Incident 14 Dec 2026: a job's shell carried the KRIYA_HOST_HOME of the Kriya Host running it, and a join for a test
// Kriya run there rewrote that Kriya Host. A join (--join) in a job of the Kriya Host it would act on is refused before
// anything is downloaded or written, unless KRIYA_HOST_HOME_EXPLICIT=1; a separate folder and updates still work.
test('NAT-SEC5: --join inside a job of the Kriya Host it would replace is refused; nothing changes', async () => {
  const home = tmpDir('kriya-sec5-');
  const own = path.join(home, '.kriya-host');
  withProfile(own, 'https://real-kriya.example.net:18850');
  const before = snapshot(own);
  const job = path.join(own, 'jobs', 'hw1');
  for (const env of [{ KRIYA_HOST_HOME: own, HW_STATE: job }, { KRIYA_HOST_HOME: own, KRIYA_HOST_JOB_HOME: own }] as Record<string, string>[]) {
    const r = await run({ home, env });
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /runs inside a job of the Kriya Host/, r.out);
    assert.match(r.out, /KRIYA_HOST_HOME_EXPLICIT=1/);
    assert.deepEqual(r.calls, []);
    assert.deepEqual(snapshot(own), before, 'config, key and binary untouched');
  }
});

test('NAT-SEC5: inside a job, a folder of its own (a test Kriya Host) or the explicit opt-in still joins', async () => {
  const home = tmpDir('kriya-sec5-');
  const own = path.join(home, '.kriya-host');
  withProfile(own, 'https://real-kriya.example.net:18850');
  const before = snapshot(own);
  const test1 = path.join(home, 'test-kh');
  let r = await run({ home, env: { KRIYA_HOST_HOME: test1, HW_STATE: path.join(own, 'jobs', 'hw1'), KRIYA_HOST_JOB_HOME: own } });
  assert.equal(r.status, 0, r.out);
  assert.ok(fs.existsSync(path.join(test1, 'bin', 'kriya-host')));
  assert.deepEqual(snapshot(own), before);
  r = await run({ home, env: { KRIYA_HOST_HOME: own, HW_STATE: path.join(own, 'jobs', 'hw1'), KRIYA_HOST_HOME_EXPLICIT: '1' } });
  assert.equal(r.status, 0, r.out);
});

test('NAT-SEC5: an update (no --join) run as a task job of the same Kriya Host still updates it in place (KH1)', async () => {
  const home = tmpDir('kriya-sec5-');
  const own = path.join(home, '.kriya-host');
  withProfile(own, KRIYA);
  const r = await run({ home, args: [], env: { HW_STATE: path.join(own, 'jobs', 'hwt1') } });
  assert.equal(r.status, 0, r.out);
  assert.equal(read(path.join(own, 'bin', 'kriya-host')), bins['kriya-host-linux-amd64']);
});

test('NAT-SEC5 install.ps1: -Join inside a job of the Kriya Host it would replace is refused', { skip: !havePwsh && 'no PowerShell image', timeout: 120_000 }, async () => {
  const home = tmpDir('kriya-sec5-ps-');
  const own = path.join(home, '.kriya-host');
  withProfile(own, 'https://real-kriya.example.net:18850');
  const before = snapshot(own);
  fs.writeFileSync(path.join(home, 'install.ps1'), script('install.ps1'));
  const child = spawnSync('docker', ['run', '--rm', '--network', 'host', '-v', `${home}:${home}`, '-e', `USERPROFILE=${home}`, '-e', `HOME=${home}`, '-e', `KRIYA_HOST_HOME=${own}`, '-e', `HW_STATE=${path.join(own, 'jobs', 'hw1')}`, '-u', `${process.getuid!()}:${process.getgid!()}`, pwshImage, 'pwsh', '-NoProfile', '-Command', `& ${home}/install.ps1 -Join ABCD-EFGH`], { encoding: 'utf8', timeout: 110_000 });
  const out = child.stdout + child.stderr;
  assert.notEqual(child.status, 0, out);
  assert.match(out, /runs inside a job of the Kriya Host/, out);
  assert.deepEqual(snapshot(own), before);
});

// NAT-HOST6: a config.json written on one line (as other tools or an older kriya-host leave it) still names the Kriya
// it is joined to ("left alone" printed an empty address), and an update finds the folder joined to this Kriya.
test('NAT-HOST6: one-line config.json: the other Kriya is named, and this Kriya\'s folder is found', async () => {
  const home = tmpDir('kriya-host6-');
  const other = path.join(home, '.kriya-host');
  fs.mkdirSync(path.join(other, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(other, 'config.json'), '{"url":"https://other-kriya.example.net:18850","root":"/x","machine":"m1","key":"kh_secret"}');
  let r = await run({ home });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\(~\/\.kriya-host\) is joined to https:\/\/other-kriya\.example\.net:18850 already: it is left alone/, r.out);
  const mine = path.join(home, '.kriya-host-mine');
  fs.mkdirSync(path.join(mine, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(mine, 'config.json'), `{"url":"${KRIYA}","root":"/y","machine":"m2","key":"kh_mine"}`);
  r = await run({ home, args: [] });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, new RegExp(`Using the Kriya Host already joined to ${KRIYA.replace(/[.]/g, '\\.')}: ${mine.replace(/[.]/g, '\\.')}`), r.out);
});

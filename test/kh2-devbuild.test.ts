import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// KH2: a joined machine with a development build of Kriya Host (built from the source, not published) says so plainly
// and offers the latest published one. It is never replaced by itself, and never by an older one (or one Kriya can't
// compare) without saying so and being told to go on.

const root = tmpDir('kriya-kh2-');
process.env.HOSTS_ROOT = root;
const state = path.join(root, '_launchpad');
fs.mkdirSync(state, { recursive: true });
const sum = (c: string) => c.repeat(64);
let latest: string | null = '0.5.11';
let published = ['0.5.10', '0.5.11'];
const portal = http.createServer((req, res) => {
  if (req.url === '/host/latest.json') return latest ? void res.end(JSON.stringify({ version: latest })) : void res.writeHead(503).end();
  const v = req.url!.match(/^\/host\/([^/]+)\/SHA256SUMS$/)?.[1];
  if (!v || !published.includes(v)) return void res.writeHead(404).end();
  res.end(`${sum(v === '0.5.11' ? 'b' : 'a')}  kriya-host-linux-arm64\n${sum('d')}  kriya-host-windows-arm64.exe\n`);
});
await new Promise<void>((r) => portal.listen(0, '127.0.0.1', () => r()));
process.env.KRIYA_PORTAL_URL = `http://127.0.0.1:${(portal.address() as any).port}`;
after(() => portal.close());

const mk = (id: string, version: string, os = 'linux', jobs = ['claude', 'task']) => ({ id, label: id, owner: 'u1', users: [], keyHash: 'sha256:x', createdAt: '2026-12-01T10:00:00.000Z', revokedAt: null, sudo: false, info: { version, hostname: id, os, arch: 'arm64', user: 'a', home: '/home/a', exe: '/home/a/.kriya-host/bin/kriya-host', root: '/home/a/k', stateRoot: '', url: 'https://kriya.example/' }, caps: { jobs }, lastSeen: null, guard: { allowAll: false, rw: [], ro: [], blocked: [], network: 'full', unguarded: false, updatedAt: '2026-12-01T10:00:00.000Z' } });
fs.writeFileSync(path.join(state, 'host-machines.json'), JSON.stringify({ machines: [mk('older', '0.5.10-4-gabc1234'), mk('newer', 'v0.5.11-7-gabc1234'), mk('hash', 'abc1234-dirty'), mk('dev', 'dev'), mk('win', 'dev', 'windows'), mk('old', '0.5.10'), mk('notask', 'dev', 'linux', ['claude'])], codes: [] }));

const hostlink = await import('../server/hosts/hostlink.ts');
const hu = await import('../server/hosts/hostupdate.ts');
let server = '0.5.11';
const online = new Set(['older', 'newer', 'hash', 'dev', 'win', 'old', 'notask']);
const calls: { id: string; args: any }[] = [];
const inbox: string[] = [];
let job: any = { exists: true, running: true };
let clock = Date.now();
hu.configure({ version: () => server, enabled: () => true, online: (id) => online.has(id), jobsOn: () => 0, now: () => clock, schedule: () => {}, notify: (t) => void inbox.push(t),
  call: async (id, op, args) => (op === 'jobstate' ? job : (calls.push({ id, args }), { ok: true })) });
const view = (id: string) => hu.view(hostlink.find(id)!);
const hello = (id: string, version: string) => { const m = hostlink.find(id)!; m.info = { ...m.info!, version }; hu.onHello(m); };
const portalAgain = async () => { hu._resetPortalCache(); await hu.refreshPortal(); };

test('what a development build is: built from the source; a release and a published pre-release are not', () => {
  assert.deepEqual(hu.devBuild('0.5.11-7-gabc1234'), { base: '0.5.11', ahead: true });
  assert.deepEqual(hu.devBuild('v0.5.11-7-gabc1234-dirty'), { base: '0.5.11', ahead: true });
  assert.deepEqual(hu.devBuild('0.5.11-dirty'), { base: '0.5.11', ahead: true });
  assert.deepEqual(hu.devBuild('0.4.15-dev.2-3-gabc1234'), { base: '0.4.15', ahead: false });
  assert.deepEqual(hu.devBuild('v0.5.11'), { base: '0.5.11', ahead: false });
  for (const v of ['dev', 'abc1234', 'abc1234-dirty', `ci-${'a'.repeat(40)}`]) assert.deepEqual(hu.devBuild(v), { base: null, ahead: false }, v);
  for (const v of ['0.5.11', '0.4.15-dev.2', '1.0.0-rc.1', '', null, undefined, '<b>', 'nightly']) assert.equal(hu.devBuild(v), null, String(v));
});

test('it says so plainly and offers the latest published one, with how the two compare', async () => {
  await hu.refreshPortal();
  const o = view('older');
  assert.equal(o.state, 'dev');
  assert.match(o.reason!, /^This is a development build of Kriya Host \(0\.5\.10-4-gabc1234\)\. .*0\.5\.11.* is newer/);
  assert.deepEqual(o.offer, { version: '0.5.11', change: 'newer', warning: null });
  assert.equal(o.canUpdateNow, true);
  for (const id of ['newer', 'hash', 'dev']) {
    const v = view(id);
    assert.equal(v.state, 'dev', id);
    assert.equal(v.offer!.version, '0.5.11');
    assert.equal(v.offer!.change, id === 'newer' ? 'older' : 'unknown', id);
  }
  assert.match(view('newer').offer!.warning!, /^This is a downgrade: /);
  assert.match(view('dev').offer!.warning!, /can’t tell .*may be a downgrade/);
  assert.equal(view('old').state, 'queued', 'a release goes on as before');
  assert.equal(view('old').offer, null);
});

test('never by itself: only the release is updated automatically, also when the numbers say "older"', async () => {
  await hu.tick();
  assert.deepEqual(calls.map((c) => c.id), ['old']);
  hello('old', '0.5.11');
  await hu.tick();
  assert.equal(calls.length, 1);
  assert.equal(view('old').state, 'up-to-date');
});

test('a downgrade, or one Kriya can’t compare, is refused until it is confirmed; so is a version other than the one shown', async () => {
  for (const id of ['newer', 'hash']) {
    for (const body of [undefined, {}, { version: '0.5.11' }, { version: '0.5.11', downgrade: 'yes' }]) await assert.rejects(hu.updateNow('cli', id, body), (e: any) => e.status === 409 && /downgrade/.test(e.message), id);
  }
  await assert.rejects(hu.updateNow('cli', 'newer', { version: '0.5.10', downgrade: true }), (e: any) => e.status === 409 && /0\.5\.11/.test(e.message));
  await assert.rejects(hu.updateNow('cli', 'older', { version: '0.5.10' }), (e: any) => e.status === 409);
  assert.equal(calls.length, 1, 'nothing was started');
});

test('confirmed: the published one, checked; done only when it reports exactly that version, not when the newer build is back', async () => {
  await hu.updateNow('cli', 'newer', { version: '0.5.11', downgrade: true });
  assert.match(calls.at(-1)!.args.script, new RegExp(`--version 0\\.5\\.11 --sha256 ${sum('b')} --check-token`));
  assert.equal(view('newer').state, 'updating');
  hello('newer', 'v0.5.11-7-gabc1234');
  assert.equal(view('newer').state, 'updating', 'still the old build: not finished');
  hello('newer', '0.5.11');
  assert.equal(view('newer').state, 'up-to-date');
});

test('it fails: said on that machine, the build is still offered; the other machines’ updates are not paused', async () => {
  await hu.updateNow('cli', 'dev', { version: '0.5.11', downgrade: true });
  hello('dev', 'dev');
  job = { exists: true, running: false, exit: { code: 1 }, output: 'kriya-host update: checksum mismatch\n' };
  clock += 60_000;
  await hu.tick();
  job = { exists: true, running: true };
  const v = view('dev');
  assert.equal(v.state, 'dev');
  assert.match(v.reason!, /The last try failed: checksum mismatch/);
  assert.equal(v.offer!.version, '0.5.11');
  assert.equal(hu.rolloutView().paused, null);
  assert.match(inbox.at(-1)!, /Kriya Host update failed on dev/);
  assert.doesNotMatch(inbox.at(-1)!, /paused/);
});

test('this Kriya One is not published itself: the latest published Kriya Host is still offered, from its own checksums', async () => {
  server = '0.5.12';
  await portalAgain();
  assert.equal(view('older').offer!.version, '0.5.11');
  await hu.updateNow('cli', 'older', { version: '0.5.11' });
  assert.match(calls.at(-1)!.args.script, new RegExp(`--version 0\\.5\\.11 --sha256 ${sum('b')}`));
  hello('older', '0.5.11');
  server = '0.5.11';
});

test('the portal doesn’t answer: says so, offers nothing, and can’t be started', async () => {
  latest = null;
  published = [];
  await portalAgain();
  const v = view('hash');
  assert.equal(v.state, 'dev');
  assert.equal(v.offer, null);
  assert.equal(v.canUpdateNow, false);
  assert.match(v.reason!, /can’t be read now/);
  await assert.rejects(hu.updateNow('cli', 'hash', { version: '0.5.11', downgrade: true }), (e: any) => e.status === 502);
  latest = '0.5.11';
  published = ['0.5.10', '0.5.11'];
  await portalAgain();
});

test('Windows and a Kriya Host without task jobs: the checked command by hand, with the same warning', async () => {
  const w = view('win');
  assert.equal(w.state, 'dev');
  assert.match(w.command!, /-Version 0\.5\.11 -Sha256 d{64}$/);
  assert.equal(w.canUpdateNow, true, 'the owner’s click runs it there, as for a release');
  const n = view('notask');
  assert.equal(n.canUpdateNow, false);
  assert.match(n.command!, /--version 0\.5\.11 --sha256 b{64}$/);
  assert.match(n.offer!.warning!, /may be a downgrade/);
});

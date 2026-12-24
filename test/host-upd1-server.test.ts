import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// HOST-UPD1, Kriya One's side: a machine that goes offline during its update is waited for by name, not declared
// failed; how it ended is said once it is back; and the owner can let the other machines go on meanwhile.

const root = tmpDir('kriya-hostupd1-');
process.env.HOSTS_ROOT = root;
fs.mkdirSync(path.join(root, '_launchpad'), { recursive: true });
const portal = http.createServer((req, res) => {
  if (req.url === '/host/latest.json') return void res.end('{"version":"0.5.9"}');
  res.end(['linux-arm64', 'darwin-arm64'].map((x) => `${'b'.repeat(64)}  kriya-host-${x}\n`).join(''));
});
await new Promise<void>((r) => portal.listen(0, '127.0.0.1', () => r()));
process.env.KRIYA_PORTAL_URL = `http://127.0.0.1:${(portal.address() as any).port}`;
after(() => portal.close());
const mk = (id: string, label: string, os = 'linux') => ({ id, label, owner: 'u1', users: [], keyHash: 'sha256:x', createdAt: '2026-12-01T10:00:00.000Z', revokedAt: null, sudo: false, info: { version: '0.5.8', hostname: id, os, arch: 'arm64', user: 'a', home: '/home/a', exe: '/home/a/.kriya-host/bin/kriya-host', root: '/home/a/k', stateRoot: '', url: 'https://kriya.example/' }, caps: { jobs: ['claude', 'task'] }, lastSeen: null, guard: { allowAll: false, rw: [], ro: [], blocked: [], network: 'full', unguarded: false, updatedAt: '2026-12-01T10:00:00.000Z' } });
fs.writeFileSync(path.join(root, '_launchpad', 'host-machines.json'), JSON.stringify({ machines: [mk('laptop', 'My laptop', 'darwin'), mk('box', 'Box')], codes: [] }));
const hostlink = await import('../server/hosts/hostlink.ts');
const hu = await import('../server/hosts/hostupdate.ts');

const online = new Set(['laptop', 'box']);
const started: { id: string; args: any }[] = [];
const inbox: string[] = [];
let job: any = { exists: true, running: true };
let clock = Date.now();
hu.configure({ version: () => '0.5.9', enabled: () => true, online: (id) => online.has(id), jobsOn: () => 0, now: () => clock, schedule: () => {}, notify: (t) => void inbox.push(t),
  call: async (id, op, args) => (op === 'jobstate' ? job : (started.push({ id, args }), { ok: true })) });
const view = (id: string) => hu.view(hostlink.find(id)!);
const hello = (id: string, version: string) => { online.add(id); const m = hostlink.find(id)!; m.info = { ...m.info!, version }; hu.onHello(m); };
const token = (i: number) => JSON.stringify(started[i]!.args).match(/check-token (?:\\?')?([0-9a-f]{32})/)![1]!;
const minutes = async (n: number) => { clock += n * 60_000; await hu.tick(); };

test('offline during its update: "Waiting for My laptop", for hours; said once; never "failed"', async () => {
  await hu.refreshPortal();
  await hu.updateNow('cli', 'laptop');
  assert.equal(view('laptop').state, 'updating');
  online.delete('laptop');
  await hu.tick();
  await minutes(2);
  assert.equal(view('laptop').state, 'waiting-back');
  assert.match(view('laptop').reason!, /^Waiting for My laptop: it went offline during the update from 0\.5\.8 to 0\.5\.9/);
  await minutes(15);
  await minutes(300);
  assert.equal(view('laptop').state, 'waiting-back');
  assert.equal(inbox.length, 1);
  assert.match(inbox[0]!, /My laptop went offline during its Kriya Host update/);
  assert.deepEqual(hu.rolloutView().waiting, { machine: 'laptop', label: 'My laptop' });
  assert.equal(started.length, 1, 'the others wait');
  assert.match(view('box').reason!, /Waiting for My laptop/);
});

test('the owner lets the others go on; the laptop is still waited for', async () => {
  hu.resume('cli');
  await hu.tick();
  assert.equal(started[1]?.id, 'box');
  hello('box', '0.5.9');
  assert.equal(view('laptop').state, 'waiting-back');
});

test('back with the old version: its job still runs → goes on; an unclear answer decides nothing; ended → its own reason', async () => {
  hello('laptop', '0.5.8');
  await hu.tick();
  assert.equal(view('laptop').state, 'updating');
  job = { ok: true };
  await hu.tick();
  assert.equal(view('laptop').state, 'updating');
  job = { exists: true, running: false, exit: { code: 1 }, output: 'x\nkriya-host update: the service did not start with kriya-host 0.5.9; rolled back to the previous Kriya Host\n' };
  await hu.tick();
  assert.equal(view('laptop').state, 'failed');
  assert.match(view('laptop').reason!, /the service did not start with kriya-host 0\.5\.9; rolled back/);
});

test('this server gave up on it, and it comes back late with the new version: finished', async () => {
  job = { exists: true, running: true };
  await hu.updateNow('cli', 'laptop');
  await minutes(11);
  assert.equal(view('laptop').state, 'failed');
  hello('laptop', '0.5.9');
  assert.equal(view('laptop').state, 'up-to-date');
  assert.equal(hu.rolloutView().paused, null);
});

test('this server gave up on it, and the machine says later why: its reason replaces the guess, no second message', async () => {
  hello('laptop', '0.5.8');
  await hu.updateNow('cli', 'laptop');
  await minutes(11);
  const n = inbox.length;
  const r = await hu.checkRoute(token(started.length - 1), 'POST', { failed: 'no network; rolled back to the previous Kriya Host' });
  assert.equal(r.status, 200);
  assert.match(view('laptop').reason!, /no network; rolled back/);
  assert.equal(inbox.length, n);
});

test('the machine is quicker than its answer: what it reports before the start call returned still counts; a start that fails leaves nothing', async () => {
  hello('box', '0.5.8');
  const call = async (id: string, op: string, args: any) => {
    if (op === 'jobstate') return job;
    started.push({ id, args });
    assert.equal((await hu.checkRoute(token(started.length - 1), 'POST', { failed: 'checksum mismatch; nothing was installed' })).status, 200, 'known already');
    return { ok: true };
  };
  hu.configure({ call });
  await hu.updateNow('cli', 'box');
  assert.equal(view('box').state, 'failed');
  assert.match(view('box').reason!, /checksum mismatch/);
  hu.configure({ call: async () => { throw new Error('the connection to Box was lost'); } });
  await assert.rejects(hu.updateNow('cli', 'box'), /connection to Box was lost/);
  assert.match(view('box').reason!, /checksum mismatch/, 'as it was before');
});

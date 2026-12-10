import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// HS1 rollout: a Kriya One that updates to the guard must not cut off the machines already joined with an older
// Kriya Host. Those (records from before the guard: no `guard` settings) move to "Guard pending: update Kriya Host",
// a yellow badge, and their host workers keep running unguarded; one click updates Kriya Host there, and once it
// reports the guard, the guard is on by itself. A machine joined from now on starts guard-required.

const root = tmpDir('kriya-hs1-rollout-');
process.env.HOSTS_ROOT = root;
const state = path.join(root, '_launchpad');
fs.mkdirSync(state, { recursive: true });
const file = path.join(state, 'host-machines.json');
const old = (id: string, os = 'linux') => ({ id, label: id, owner: 'u1', users: [], keyHash: 'sha256:x', createdAt: '2026-11-20T10:00:00.000Z', revokedAt: null, sudo: false, info: { version: '0.4.10', hostname: id, os, arch: 'arm64', user: 'a', home: '/home/a', exe: '/home/a/.kriya-host/bin/kriya-host', root: '/home/a/kriya-jobs', stateRoot: '', url: 'https://kriya.example.ts.net:18814/' }, caps: { jobs: ['claude', 'task'] }, lastSeen: null });
fs.writeFileSync(file, JSON.stringify({ machines: [old('desk'), old('lab-pc'), { ...old('set-by-owner'), guard: { allowAll: false, rw: ['~/site'], ro: [], blocked: [], network: 'full', unguarded: false, updatedAt: '2026-12-04T09:00:00.000Z' } }], codes: [] }));

const g = await import('../server/hosts/guard.ts');
const hostlink = await import('../server/hosts/hostlink.ts');
const CAPS = { available: true, backend: 'landlock', reason: '', hint: '', network: true, landlockAbi: 8, bwrap: 'blocked', blocked: ['~/.ssh'] };

test('existing machines (older Kriya Host): guard pending, yellow badge, workers keep running unguarded; saved', () => {
  const desk = hostlink.find('desk')!;
  assert.equal(desk.guard?.pending, true, 'migrated to pending');
  const st = g.guardStatus(desk);
  assert.equal(st.state, 'pending');
  assert.equal(st.badge, 'yellow');
  assert.match(st.label, /Guard pending/);
  assert.match(st.line, /update Kriya Host/i);
  assert.match(st.line, /unguarded/);
  // Not refused: Kriya Host gets "unguarded" (an older one ignores the argument anyway).
  assert.deepEqual(g.policyFor(desk), { mode: 'unguarded' });
  // Written back, so a restart keeps it (and a machine joined later is never mistaken for an old one).
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).machines;
  assert.equal(saved.find((m: any) => m.id === 'lab-pc').guard.pending, true);
  // A record that already had guard settings (HS1 server) is left as it was.
  assert.equal(hostlink.find('set-by-owner')!.guard!.pending, undefined);
  assert.deepEqual(hostlink.find('set-by-owner')!.guard!.rw, ['~/site']);
  // The view the Machines card and list_machines get.
  assert.equal(hostlink.view(desk).guard.state, 'pending');
});

test('one click: the update command for the machine (its own Kriya address; Windows: PowerShell)', async () => {
  const desk = hostlink.find('desk')!;
  const u = hostlink.updateCommand(desk);
  assert.equal(u.shell, 'sh');
  assert.equal(u.script, 'curl -fsSL https://kriya.example.ts.net:18814/host/install.sh | sh');
  assert.equal(u.folder, '/home/a/kriya-jobs/.kriya-host-update');
  const win = hostlink.updateCommand({ ...desk, info: { ...desk.info!, os: 'windows', root: 'C:\\Users\\a\\kriya-jobs' } });
  assert.equal(win.shell, 'powershell');
  assert.match(win.script, /irm https:\/\/kriya\.example\.ts\.net:18814\/host\/install\.ps1/);
  assert.doesNotMatch(win.script, /-Join/);
  assert.equal(win.folder, 'C:\\Users\\a\\kriya-jobs\\.kriya-host-update');
  // Several Kriya Ones on one machine: this one's Kriya Host folder and service.
  const named = hostlink.updateCommand(desk, 'professional');
  assert.equal(named.script, 'curl -fsSL https://kriya.example.ts.net:18814/host/install.sh | KRIYA_HOST_HOME=~/.kriya-host-professional KRIYA_HOST_UNIT=kriya-host-professional KRIYA_HOST_LAUNCHPAD_HEAL=off sh');
  // Offline: refused with why (nothing to run it).
  await assert.rejects(hostlink.updateHost('cli', 'desk'), /offline/);
});

test('after the update: the machine reports the guard → the guard is on by itself (green), saved', () => {
  const desk = hostlink.find('desk')!;
  desk.caps = hostlink.cleanCaps({ jobs: ['claude', 'task'], guard: CAPS });
  assert.equal(hostlink.settleGuard(desk), true);
  assert.equal(desk.guard!.pending, undefined);
  assert.equal(g.guardStatus(desk).state, 'guarded');
  assert.deepEqual(g.policyFor(desk), { mode: 'guard', rw: [], ro: [], blocked: [], network: 'full', docker: true });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).machines.find((m: any) => m.id === 'desk').guard.pending, undefined);
  // A later downgrade doesn't quietly run unguarded again: refused (amber), like any machine that can't guard.
  desk.caps = hostlink.cleanCaps({ jobs: ['claude', 'task'] });
  assert.equal(g.guardStatus(desk).state, 'unavailable');
  assert.throws(() => g.policyFor(desk), /guard is unavailable/);
});

test('the owner can require the guard now (pending off): then it is refused until Kriya Host can guard', () => {
  const b = hostlink.update('cli', 'lab-pc', { guard: { pending: false } });
  assert.equal(b.guard!.pending, undefined);
  assert.equal(g.guardStatus(b).state, 'unavailable');
  // Pending can't be switched back on from Settings (only the migration sets it).
  assert.equal(hostlink.update('cli', 'lab-pc', { guard: { pending: true } }).guard!.pending, undefined);
});

test('a machine joined from now on: guard required from the start (no pending)', () => {
  const { code } = hostlink.createCode('cli', { label: 'new-box' });
  const r = hostlink.join({ code, info: { hostname: 'new-box', os: 'linux', arch: 'arm64' } }, '10.0.0.9');
  const m = hostlink.find(r.machine.id)!;
  assert.ok(m.guard, 'settings written at join');
  assert.equal(m.guard!.pending, undefined);
  const st = g.guardStatus(m);
  assert.equal(st.state, 'unavailable'); // no caps yet: refused until it reports the guard
  assert.throws(() => g.policyFor(m), /guard is unavailable/);
  // Reloaded from the file (another process wrote it): still not migrated to pending.
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(hostlink.find(r.machine.id)!.guard!.pending, undefined);
});

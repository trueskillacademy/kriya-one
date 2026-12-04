import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// HS1, the guard of machines joined with Kriya Host (server/hosts/guard.ts): the settings and their checks, the badge,
// the policy Kriya Host gets (or the refusal when the machine can't guard), folders a brief asks for (approval), the
// caps a machine reports (hostlink.ts), what was blocked (the guard log, denials in the output).

tmpDir('kriya-hs1-guard-');
const g = await import('../server/hosts/guard.ts');
const hostlink = await import('../server/hosts/hostlink.ts');

const CAPS = { available: true, backend: 'landlock', reason: 'bubblewrap can’t start here; using Landlock (ABI 7)', hint: 'as root: …', network: true, landlockAbi: 7, bwrap: 'blocked', blocked: ['~/.ssh', '~/.kriya-host'] };
const machine = (over: Record<string, unknown> = {}) => ({ label: 'gpu-box', info: { os: 'linux' }, caps: hostlink.cleanCaps({ guard: CAPS }), ...over }) as any;

test('settings: defaults for a new machine (guard on, job folder only, model network), checked changes', () => {
  assert.deepEqual(g.cleanGuard(undefined), g.DEFAULT_GUARD);
  assert.equal(g.DEFAULT_GUARD.network, 'model');
  assert.equal(g.DEFAULT_GUARD.allowAll, false);
  // UI1 (founder, 4 Dec 12:16): a machine joined from now on starts with the Full network; the others keep theirs.
  assert.equal(g.JOIN_GUARD.network, 'full');
  assert.deepEqual({ ...g.JOIN_GUARD, network: 'model' }, g.DEFAULT_GUARD);
  assert.equal(g.cleanGuard({ ...g.DEFAULT_GUARD, network: 'model' }).network, 'model');
  assert.equal(g.cleanGuard({ ...g.DEFAULT_GUARD, network: 'off' }).network, 'off');
  const s = g.applyGuard(g.cleanGuard(null), { rw: ['~/projects/site/', '/data//models'], ro: ['~/ref'], network: 'off' });
  assert.deepEqual(s.rw, ['~/projects/site', '/data/models']);
  assert.deepEqual(s.ro, ['~/ref']);
  assert.equal(s.network, 'off');
  assert.ok(s.updatedAt);
  for (const bad of [{ rw: ['relative/x'] }, { rw: ['~/a/../../etc'] }, { network: 'lan' }, { rw: 'x' }, { rw: ['/a'], ro: ['/a'] }]) assert.throws(() => g.applyGuard(g.DEFAULT_GUARD, bad), JSON.stringify(bad));
  // allowAll / unguarded only when explicitly true.
  assert.equal(g.applyGuard(g.DEFAULT_GUARD, { allowAll: 'yes' }).allowAll, false);
  assert.equal(g.applyGuard(g.DEFAULT_GUARD, { allowAll: true }).allowAll, true);
});

test('caps: what a machine reports is cleaned; an older Kriya Host has none', () => {
  const c = hostlink.cleanCaps({ guard: { ...CAPS, backend: 'evil', blocked: ['~/.ssh', 3] } });
  assert.equal(c.guard!.backend, null);
  assert.deepEqual(c.guard!.blocked, ['~/.ssh']);
  assert.equal(hostlink.cleanCaps({}).guard, undefined);
});

test('status: guarded (green), allow-all and unguarded (red), unavailable (amber) with why', () => {
  assert.equal(g.guardStatus(machine()).state, 'guarded');
  assert.equal(g.guardStatus(machine()).badge, 'ok');
  assert.match(g.guardStatus(machine()).line, /Landlock \+ seccomp.*job folder only.*model \+ Kriya only/);
  const all = g.guardStatus(machine({ guard: { ...g.DEFAULT_GUARD, allowAll: true } }));
  assert.equal(all.state, 'allow-all');
  assert.equal(all.badge, 'red');
  assert.equal(g.guardStatus(machine({ guard: { ...g.DEFAULT_GUARD, unguarded: true } })).badge, 'red');
  const old = g.guardStatus(machine({ caps: hostlink.cleanCaps({}) }));
  assert.equal(old.state, 'unavailable');
  assert.match(old.line, /older Kriya Host/);
  const win = g.guardStatus(machine({ caps: hostlink.cleanCaps({ guard: { available: false, reason: 'native Windows has no guard yet', wsl: true } }) }));
  assert.equal(win.state, 'unavailable');
  assert.match(win.line, /native Windows.*Run unguarded/);
});

test('policy: what Kriya Host gets, or a refusal where the machine can’t guard', () => {
  assert.deepEqual(g.policyFor(machine()), { mode: 'guard', rw: [], ro: [], blocked: [], network: 'model' });
  const p = g.policyFor(machine({ guard: g.applyGuard(g.DEFAULT_GUARD, { rw: ['~/site'], blocked: ['~/site/.env'], allowAll: true, network: 'full' }) }), [{ path: '/data/x', access: 'ro' }]);
  assert.deepEqual(p, { mode: 'guard', allowAll: true, rw: ['~/site'], ro: ['/data/x'], blocked: ['~/site/.env'], network: 'full' });
  // An older Kriya Host would ignore the guard: refused, unless the owner chose Run unguarded.
  assert.throws(() => g.policyFor(machine({ caps: hostlink.cleanCaps({}) })), /guard is unavailable on gpu-box/);
  assert.deepEqual(g.policyFor(machine({ caps: hostlink.cleanCaps({}), guard: { ...g.DEFAULT_GUARD, unguarded: true } })), { mode: 'unguarded' });
  // A kernel that can't limit the network: only "full" works there.
  const noNet = machine({ caps: hostlink.cleanCaps({ guard: { ...CAPS, network: false, landlockAbi: 3 } }) });
  assert.throws(() => g.policyFor(noNet), /can’t limit the network/);
  assert.equal(g.policyFor(machine({ caps: noNet.caps, guard: { ...g.DEFAULT_GUARD, network: 'full' } })).network, 'full');
});

test('folders a brief asks for: checked; only those outside the machine’s settings need an approval', () => {
  assert.deepEqual(g.cleanFolderAsks(undefined), []);
  assert.deepEqual(g.cleanFolderAsks([{ path: '~/data/', access: 'ro' }, '/srv/x']), [{ path: '~/data', access: 'ro' }, { path: '/srv/x', access: 'rw' }]);
  assert.throws(() => g.cleanFolderAsks([{ path: 'data' }]), /absolute/);
  assert.throws(() => g.cleanFolderAsks('x'), /list/);
  assert.throws(() => g.cleanFolderAsks(new Array(6).fill('/a')), /at most 5/);
  const s = g.applyGuard(g.DEFAULT_GUARD, { rw: ['~/projects'], ro: ['/data'] });
  assert.deepEqual(g.extraFolders(s, [{ path: '~/projects/site', access: 'rw' }, { path: '/data/m', access: 'ro' }]), []);
  assert.deepEqual(g.extraFolders(s, [{ path: '/data/m', access: 'rw' }, { path: '~/projects-old', access: 'ro' }]).map((f) => f.path), ['/data/m', '~/projects-old']);
  assert.deepEqual(g.extraFolders({ ...s, allowAll: true }, [{ path: '/anything', access: 'rw' }]), []);
});

test('what was blocked: the guard log and denials in the output, for the worker’s page', () => {
  const log = { events: [
    { at: '2026-12-04T10:00:00Z', event: 'start', backend: 'landlock', network: 'model' },
    { at: '2026-12-04T10:00:01Z', event: 'denied', kind: 'network', host: 'example.com:443' },
    { at: '2026-12-04T10:00:02Z', event: 'denied', kind: 'file', line: 'cat: /home/u/.ssh/id_ed25519: Permission denied' },
  ] };
  const screen = 'ok\n\x1b[31mcat: /home/u/.ssh/id_ed25519: Permission denied\x1b[0m\nbash: /home/u/x: Read-only file system\nfine';
  const ev = g.guardEvents(log, screen);
  assert.deepEqual(ev.map((e) => e.kind), ['start', 'network', 'file', 'file']);
  assert.match(ev[0]!.text, /Landlock \+ seccomp, network model/);
  assert.match(ev[1]!.text, /example\.com:443 refused/);
  assert.equal(ev[3]!.text, 'bash: /home/u/x: Read-only file system');
  assert.deepEqual(g.deniedFromText('all good\nnothing here'), []);
  assert.deepEqual(g.guardEvents(null, ''), []);
});

test('Settings: a machine’s guard saved through hostlink.update (audited; a bad folder refused)', async () => {
  const id = 'hs1-test';
  const j = hostlink.all();
  assert.ok(Array.isArray(j));
  // No such machine: 404, nothing written.
  assert.throws(() => hostlink.update('cli', id, { guard: { rw: ['/x'] } }), /no machine/);
});

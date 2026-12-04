import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// HS1b: per-host-worker exceptions to a machine's guard, with ONE approval (the brief's, as machine_folders):
// network "full" and Docker (~/.docker read and the daemon's socket, which are always blocked otherwise). What needs
// the approval (only what the machine's settings don't already give), what Kriya Host gets with the start, what the
// approval card says, and the line in the worker's brief that names the guard and how to ask for more.

tmpDir('kriya-hs1b-');
const g = await import('../server/hosts/guard.ts');
const hostlink = await import('../server/hosts/hostlink.ts');

const CAPS = { available: true, backend: 'landlock', reason: '', hint: '', network: true, landlockAbi: 7, bwrap: 'blocked', blocked: ['~/.ssh'] };
const machine = (over: Record<string, unknown> = {}) => ({ label: 'spark-c', info: { os: 'linux' }, caps: hostlink.cleanCaps({ guard: CAPS }), ...over }) as any;

test('the exceptions a brief asks for: checked', () => {
  assert.deepEqual(g.cleanGuardExtras({}), {});
  assert.deepEqual(g.cleanGuardExtras({ network: 'full', docker: true }), { network: 'full', docker: true });
  assert.deepEqual(g.cleanGuardExtras({ docker: false }), {});
  assert.throws(() => g.cleanGuardExtras({ network: 'off' }), /network.*full/);
  assert.throws(() => g.cleanGuardExtras({ docker: 'yes' }), /docker/);
});

test('only what the machine does not already give needs the approval', () => {
  const model = g.DEFAULT_GUARD;
  assert.deepEqual(g.extrasNeeded(model, { network: 'full', docker: true }), { network: 'full', docker: true });
  assert.deepEqual(g.extrasNeeded({ ...model, network: 'full' }, { network: 'full' }), {}, 'the machine is on full network already');
  // Docker is always blocked, even with "Allow everything": it always needs the approval.
  assert.deepEqual(g.extrasNeeded({ ...model, allowAll: true, network: 'full' }, { docker: true }), { docker: true });
  assert.deepEqual(g.extrasNeeded({ ...model, unguarded: true }, { network: 'full', docker: true }), {}, 'unguarded: nothing to lift');
  assert.match(g.extrasText({ network: 'full', docker: true }), /full network.*Docker.*root/);
});

test('what Kriya Host gets: the approved exceptions on top of the machine’s settings', () => {
  const p = g.policyFor(machine(), [], { network: 'full', docker: true });
  assert.deepEqual(p, { mode: 'guard', rw: [], ro: [], blocked: [], network: 'full', docker: true });
  assert.deepEqual(g.policyFor(machine()), { mode: 'guard', rw: [], ro: [], blocked: [], network: 'model' }, 'none asked: as before');
  // A kernel that can't limit the network is fine with "full".
  const noNet = machine({ caps: hostlink.cleanCaps({ guard: { ...CAPS, network: false, landlockAbi: 3 } }) });
  assert.throws(() => g.policyFor(noNet), /can’t limit the network/);
  assert.equal(g.policyFor(noNet, [], { network: 'full' }).network, 'full');
});

test('the worker’s brief names the guard and how to ask for an exception', () => {
  const line = g.guardBriefLine(g.guardStatus(machine()));
  assert.match(line, /guard/i);
  for (const w of ['ask_master', 'machine_folders', 'network: "full"', 'docker: true', 'Kriya guard']) assert.ok(line.includes(w), `${w} missing: ${line}`);
  assert.equal(g.guardBriefLine(g.guardStatus(machine({ guard: { ...g.DEFAULT_GUARD, unguarded: true } }))), '', 'unguarded: no guard line');
});

test('get_host_worker: a refusal says it was the guard and how to request the exception', () => {
  const ev = g.guardEvents({ events: [{ at: '2026-12-04T10:00:01Z', event: 'denied', kind: 'network', host: 'pypi.org:443' }] }, 'cat: /home/u/.docker/config.json: Permission denied');
  assert.match(ev[0]!.text, /pypi\.org:443 refused by the machine’s Kriya guard/);
  const h = g.guardHint(ev)!;
  for (const w of ['Kriya guard', 'network: "full"', 'machine_folders', 'docker: true']) assert.ok(h.includes(w), `${w} missing: ${h}`);
  assert.equal(g.guardHint([{ at: '', kind: 'start', text: 'guarded' }]), null, 'nothing refused: no hint');
});

test('the brief says what this worker’s approval added', () => {
  const line = g.guardBriefLine(g.guardStatus(machine()), { network: 'full', docker: true });
  assert.match(line, /approval also gives it: full network.*Docker/);
  assert.doesNotMatch(g.guardBriefLine(g.guardStatus(machine())), /approval also gives/);
});

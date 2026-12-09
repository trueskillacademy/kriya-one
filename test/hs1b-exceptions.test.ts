import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// HS1b: per-host-worker exceptions to a machine's guard. Until 9 Dec 2026 a brief could ask for network "full" and
// Docker with one approval; the founder's decisions removed both (the network and Docker are always open), so only
// folders (machine_folders) are an exception now. What the worker's brief and get_host_worker say about it.
// test/host-open.test.ts covers the rest of the decisions.

tmpDir('kriya-hs1b-');
const g = await import('../server/hosts/guard.ts');
const hostlink = await import('../server/hosts/hostlink.ts');

const CAPS = { available: true, backend: 'landlock', reason: '', hint: '', landlockAbi: 7, bwrap: 'blocked', blocked: ['~/.ssh'] };
const machine = (over: Record<string, unknown> = {}) => ({ label: 'gpu-box', info: { os: 'linux' }, caps: hostlink.cleanCaps({ guard: CAPS }), ...over }) as any;

test('no network / Docker exceptions: nothing to check, approve or send beyond the folders', () => {
  for (const f of ['cleanGuardExtras', 'extrasNeeded', 'extrasText']) assert.equal((g as any)[f], undefined, f);
  assert.deepEqual(g.policyFor(machine(), [{ path: '/data/x', access: 'ro' }]), { mode: 'guard', rw: [], ro: ['/data/x'], blocked: [], network: 'full', docker: true });
});

test('the worker’s brief names the guard and how to ask for a folder', () => {
  const line = g.guardBriefLine(g.guardStatus(machine()));
  for (const w of ['ask_master', 'machine_folders', 'Kriya guard', 'Docker']) assert.ok(line.includes(w), `${w} missing: ${line}`);
  assert.equal(g.guardBriefLine(g.guardStatus(machine({ guard: { ...g.DEFAULT_GUARD, unguarded: true } }))), '', 'unguarded: no guard line');
});

test('get_host_worker: a refusal says it was the guard and how to request a folder', () => {
  const ev = g.guardEvents({ events: [{ at: '2026-12-04T10:00:01Z', event: 'denied', kind: 'network', host: 'pypi.org:443' }] }, 'cat: /home/u/notes/x: Permission denied');
  assert.match(ev[0]!.text, /pypi\.org:443 refused by an older Kriya Host’s guard: update Kriya Host/);
  const h = g.guardHint(ev)!;
  for (const w of ['Kriya guard', 'machine_folders', '"~"']) assert.ok(h.includes(w), `${w} missing: ${h}`);
  assert.equal(g.guardHint([{ at: '', kind: 'start', text: 'guarded' }]), null, 'nothing refused: no hint');
});

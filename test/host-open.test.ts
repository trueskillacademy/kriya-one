import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// The founder's host worker decisions (9 Dec 2026, "open by default, hide only real secrets"), server side: no network
// setting (a saved one is dropped, a brief's network is accepted and ignored), Docker with no approval, the folders
// the only thing a brief asks the user for; the key files named the same everywhere (the machine's card, the worker's
// brief, spawn_host_worker); "~" (the home minus the key files) a plain grant. Kriya Host's side: host/sandbox_open*.

tmpDir('kriya-host-open-');
const g = await import('../server/hosts/guard.ts');
const hostlink = await import('../server/hosts/hostlink.ts');

// caps.network false: what a Kriya Host before 0.4.17-dev.4 on an old kernel reported ("can't limit the network").
const CAPS = { available: true, backend: 'landlock', reason: '', hint: '', network: false, landlockAbi: 3, bwrap: 'blocked', blocked: ['~/.ssh'] };
const machine = (over: Record<string, unknown> = {}) => ({ label: 'gpu-box', info: { os: 'linux' }, caps: hostlink.cleanCaps({ guard: CAPS }), ...over }) as any;
const src = (f: string) => fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8');

test('no network setting: the defaults have none, a saved one is dropped, a change to it is ignored', () => {
  assert.equal('network' in g.DEFAULT_GUARD, false);
  assert.equal('network' in g.JOIN_GUARD, false);
  for (const network of ['model', 'off', 'full']) assert.equal('network' in g.cleanGuard({ ...g.DEFAULT_GUARD, network }), false, network);
  const s = g.applyGuard(g.DEFAULT_GUARD, { network: 'lan', rw: ['~/x'] });
  assert.equal('network' in s, false);
  assert.deepEqual(s.rw, ['~/x']);
});

test('Kriya Host gets the network open and Docker on, whatever the machine had saved (an older Kriya Host reads both)', () => {
  const want = { mode: 'guard', rw: [], ro: [], blocked: [], network: 'full', docker: true };
  assert.deepEqual(g.policyFor(machine()), want);
  assert.deepEqual(g.policyFor(machine({ guard: { ...g.DEFAULT_GUARD, network: 'model' } })), want, 'a machine saved on "model + Kriya only"');
  assert.deepEqual(g.policyFor(machine({ guard: { ...g.DEFAULT_GUARD, network: 'off' } })), want, 'a machine saved on "off"');
  assert.deepEqual(g.policyFor(machine({ guard: { ...g.DEFAULT_GUARD, unguarded: true } })), { mode: 'unguarded' });
  // The home folder: a plain grant (the home minus the key files), approved like any folder.
  assert.deepEqual(g.policyFor(machine(), [{ path: '~', access: 'rw' }]).rw, ['~']);
  assert.deepEqual(g.cleanFolderAsks(['~']), [{ path: '~', access: 'rw' }]);
});

test('the machine’s line names no network; Allow everything = all but the key files', () => {
  assert.doesNotMatch(g.guardStatus(machine()).line, /network/i);
  const all = g.guardStatus(machine({ guard: { ...g.DEFAULT_GUARD, allowAll: true } }));
  assert.doesNotMatch(all.line, /network/i);
  assert.match(all.line, /key files/);
  for (const k of ['SSH', 'GPG', 'Claude Code', 'git', 'Kriya', 'browser', 'cloud', 'password']) assert.ok(g.KEY_FILES_TEXT.includes(k), `${k} missing: ${g.KEY_FILES_TEXT}`);
  assert.ok(g.ALLOW_ALL_WARNING.includes(g.KEY_FILES_TEXT), g.ALLOW_ALL_WARNING);
  assert.match(g.DOCKER_NOTE, /Docker.*root/);
});

test('the worker’s brief: the guard is about files; no network or Docker to ask for; the key files named', () => {
  const line = g.guardBriefLine(g.guardStatus(machine()));
  for (const w of ['machine_folders', 'ask_master', '"~"', g.KEY_FILES_TEXT, 'Docker']) assert.ok(line.includes(w), `${w} missing: ${line}`);
  for (const w of ['network: "full"', 'docker: true', 'is not allowed']) assert.ok(!line.includes(w), `${w} still there: ${line}`);
});

test('get_host_worker: a refusal points at folders only', () => {
  const ev = g.guardEvents({ events: [{ at: '', event: 'start', backend: 'landlock', allowAll: false, docker: true }] }, 'cat: /home/u/notes/x: Permission denied');
  assert.doesNotMatch(ev[0]!.text, /network/);
  const h = g.guardHint(ev)!;
  assert.ok(h.includes('machine_folders'), h);
  for (const w of ['network: "full"', 'docker: true']) assert.ok(!h.includes(w), `${w} still there: ${h}`);
});

test('the approval card and spawn_host_worker: no network / Docker exceptions any more', () => {
  assert.equal((g as any).extrasNeeded, undefined);
  assert.equal((g as any).extrasText, undefined);
  assert.doesNotMatch(src('server/hostworkers.ts'), /BEYOND THE MACHINE'S GUARD/);
  const verbs = src('server/verbs.ts');
  // Still accepted (an older brief doesn't fail), said to be ignored.
  assert.match(verbs, /network: z\.[^\n]*optional\(\)\.describe\('Ignored/);
  assert.match(verbs, /docker: z\.[^\n]*optional\(\)\.describe\('Ignored/);
  assert.doesNotMatch(verbs, /usually the model endpoint and Kriya only/);
  assert.doesNotMatch(verbs, /the guard always blocks ~\/\.docker/);
});

test('the assistant’s host-worker reference and list_machines: the guard is about files; "~"; network and Docker open', () => {
  const s = src('server/hostworkers.ts');
  const at = s.indexOf('const ONE_SECTION');
  const one = s.slice(at, s.indexOf('\n`;', at));
  for (const w of ['guard', 'machine_folders', '"~"', 'full network', 'Docker', 'With Docker, workers can reach everything', 'key files']) assert.ok(one.includes(w), `${w} missing from reference/host-workers.md`);
  assert.doesNotMatch(one, /network: "full"|docker: true/);
  const verbs = src('server/verbs.ts');
  const lm = verbs.slice(verbs.indexOf('  list_machines: {'), verbs.indexOf('input:', verbs.indexOf('  list_machines: {')));
  assert.match(lm, /guard \(/, 'list_machines names its guard field');
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpDir } from './harness.ts';

// JAIL3 (a): the server's half of "workers can't stop their own background processes". The jail's half (a later
// command stops what an earlier one started, never another session's; `kriya-jail reap`) is tested in jail/ with Go
// (proc_linux_test.go) and in the real image by docker/jail/redteam.sh. Here: the server runs the reaper, as the
// session user, when a worker finishes or is stopped, when the master starts a new conversation, and every so often
// for orphans (jailed processes of a session it no longer runs, older than KRIYA_JAIL_ORPHAN_HOURS).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = tmpDir('kriya-jail3-');
const calls = path.join(HOME, 'jail-calls.jsonl');
const bin = path.join(HOME, 'kriya-jail');
// A stand-in kriya-jail: `status` says the jail is on, `reap` records its arguments and answers as the real one does.
fs.writeFileSync(
  bin,
  `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === 'status') { console.log(JSON.stringify({ available: true, abi: 8, network: true, seccomp: true, policy: 'ok' })); process.exit(0); }
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + '\\n');
const s = a[a.indexOf('--session') + 1] || 'w-old';
console.log(JSON.stringify({ reaped: [{ pid: 4242, session: s, cmd: 'python3 -m http.server 8471', signal: 'TERM' }], left: [] }));
`,
  { mode: 0o755 },
);
for (const k of ['KRIYA_JAIL_NET', 'KRIYA_JAIL_PASS_ENV', 'KRIYA_JAIL_HOSTS', 'UPA_SESSION_USER', 'KRIYA_JAIL_ORPHAN_HOURS']) delete process.env[k];
Object.assign(process.env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_AGENT_NAME: 'Asha', KRIYA_JAIL: 'on', KRIYA_JAIL_BIN: bin });
const jail = await import('../server/jail.ts');
const { store } = await import('../server/store.ts');
const workers = await import('../server/workers.ts');

const OFF = { wanted: false, on: false, abi: 0, network: false, reason: 'off' };
const recorded = (): string[][] => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const reset = () => fs.rmSync(calls, { force: true });
const until = async (f: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end && !f(); ) await new Promise((r) => setTimeout(r, 50));
  return f();
};

function addWorker(id: string, status: 'running' | 'done' | 'stopped' = 'running') {
  const w = { id, name: `job ${id}`, task: 't', approach: '', verification: '', folder: path.join(HOME, 'workspaces', id), model: 'm', effort: 'high', tools: [], extraDirs: [], status, progress: [], result: null, pending: [], briefSent: true, nudges: 0, costUsd: 0, createdAt: new Date().toISOString(), finishedAt: null };
  store.update((s) => s.workers.push(w as never));
  return w;
}

test("reapSession: `kriya-jail reap --session NAME`, as the session user, the processes it ended returned; nothing when the jail is off", async () => {
  reset();
  assert.equal(jail.jailStatus(true).on, true);
  const r = await jail.reapSession('w-abc');
  assert.deepEqual(recorded(), [['reap', '--session', 'w-abc']]);
  assert.equal(r[0]?.pid, 4242);
  reset();
  assert.deepEqual(await jail.reapSession('w-abc', OFF), []);
  assert.deepEqual(await jail.reapSession(''), []);
  assert.deepEqual(recorded(), []);
});

test('reapOrphans: the sessions still running are named, the age limit from KRIYA_JAIL_ORPHAN_HOURS (default 6 h)', async () => {
  reset();
  await jail.reapOrphans(['master', 'w-1']);
  process.env.KRIYA_JAIL_ORPHAN_HOURS = '0.5';
  await jail.reapOrphans(['master']);
  delete process.env.KRIYA_JAIL_ORPHAN_HOURS;
  assert.deepEqual(recorded(), [
    ['reap', '--orphans', '--live', 'master,w-1', '--older-than', '21600s'],
    ['reap', '--orphans', '--live', 'master', '--older-than', '1800s'],
  ]);
});

test('the sessions the server still runs: the master and every worker not ended', () => {
  addWorker('live1');
  addWorker('done1', 'done');
  addWorker('stop1', 'stopped');
  const live = workers.liveSessionNames();
  assert.ok(live.includes('master') && live.includes('w-live1'), live.join(','));
  assert.ok(!live.includes('w-done1') && !live.includes('w-stop1'), live.join(','));
});

test("stopping a worker ends what its commands left running", async () => {
  reset();
  addWorker('stopme');
  await workers.stopWorker('stopme');
  assert.ok(await until(() => recorded().some((a) => a.join(' ') === 'reap --session w-stopme')), JSON.stringify(recorded()));
});

test('a worker that finishes (outside a turn: the report goes now) has its leftovers ended too', async () => {
  reset();
  addWorker('fin1');
  workers.finish('fin1', { status: 'done', summary: 'ok' });
  assert.ok(await until(() => recorded().some((a) => a.join(' ') === 'reap --session w-fin1')), JSON.stringify(recorded()));
});

test("the master's new conversation (compaction, clear) ends what its commands left running; the server sweeps orphans", () => {
  const master = fs.readFileSync(path.join(REPO, 'server/master.ts'), 'utf8');
  const resets = master.match(/await masterSession\.reset\(\);\n\s*void reapSession\('master'\);/g) ?? [];
  assert.equal(resets.length, 2, 'compaction and clear both reap the master session');
  const main = fs.readFileSync(path.join(REPO, 'server/main.ts'), 'utf8');
  assert.match(main, /startOrphanReaper\(liveSessionNames\)/);
});

test('the jail docs say how a command stops what an earlier one started', () => {
  const doc = fs.readFileSync(path.join(REPO, 'docs/kriya-one/COMMAND-JAIL.md'), 'utf8');
  assert.match(doc, /kriya-jail stop/);
  assert.match(doc, /kriya-jail reap/);
});

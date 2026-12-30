import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// AU1 · Stopping a worker ends its automation run: state "stopped", one report, no second try, and the next run starts.
// Before, the run stayed "running" (until its max runtime, then it was tried again) and every later run was skipped.
// Real workers.ts and automations.ts; the engine is a program that ends at once.

const ROOT = tmpDir('t2-au1-');
const AGENT = path.join(ROOT, 'agent');
const PORT = await freePort(2);
for (const k of Object.keys(process.env)) if (/^(KRIYA|UPA)_/.test(k) && !k.startsWith('KRIYA_TEST')) delete process.env[k];
Object.assign(process.env, { HOME: path.join(ROOT, 'home'), UPA_HOME: AGENT, ...agentPorts(PORT), UPA_CLAUDE_BIN: '/bin/true', UPA_TMUX_SOCKET: `t2-au1-${PORT}`, TMUX_TMPDIR: ROOT, UPA_GUARD_LLM_SCAN: '0' });
for (const d of ['home', 'agent']) fs.mkdirSync(path.join(ROOT, d), { recursive: true });

const { store } = await import('../server/store.ts');
const workers = await import('../server/workers.ts');
const auto = await import('../server/automations.ts');
const canvas = await import('../server/canvas.ts');
store.load();
auto.startAutomations();
after(async () => {
  auto.stopAutomations();
  // A worker stopped as it starts can still open its session a moment later: wait for it, then end them all.
  await new Promise((r) => setTimeout(r, 1500));
  spawnSync('tmux', ['-L', `t2-au1-${PORT}`, 'kill-server'], { stdio: 'ignore' });
});

let n = 0;
const make = (more: object = {}) => auto.createAutomation({ name: `t2 stop ${++n}`, when: 'Every weekday 10:00 IST', task: 'x', tools: [], ...more } as Parameters<typeof auto.createAutomation>[0]);
const runs = (id: string) => auto.history(id);
const reports = (name: string) => store.state.inbox.filter((x) => x.from.includes(name));
const start = async (id: string) => {
  const r = await auto.runNow(id);
  assert.equal(r.status, 'running', JSON.stringify(r));
  return runs(id).find((x) => x.id === r.run_id)!;
};
beforeEach(() => void (auto.clock.now = () => Date.now()));

test('stopped by the user or the assistant: state "stopped", one report, not tried again, the next run starts', async () => {
  const a = make();
  const r = await start(a.id);
  await workers.stopWorker(r.workerId!);
  await workers.stopWorker(r.workerId!); // twice: nothing more
  const [run, ...rest] = runs(a.id);
  assert.equal(rest.length, 0);
  assert.equal(run!.status, 'stopped');
  assert.equal(run!.attempt, 1);
  assert.equal(run!.workerIds.length, 1, 'no second worker');
  assert.ok(run!.endedAt);
  const said = reports(a.name);
  assert.equal(said.length, 1, JSON.stringify(said));
  assert.match(said[0]!.from, /· stopped$/);
  assert.match(said[0]!.text, /worker was stopped/i);
  assert.equal(auto.getAutomation(a.id).lastResult?.status, 'stopped');

  const next = await start(a.id);
  assert.notEqual(next.id, run!.id);
  await workers.stopWorker(next.workerId!);
});

test('a scheduled run after a stop is not skipped', async () => {
  const a = make();
  await workers.stopWorker((await start(a.id)).workerId!);
  const res = auto.fire(auto.getAutomation(a.id), 'schedule');
  assert.equal(res.status, 'running', JSON.stringify(res));
  await workers.stopWorker(runs(a.id).find((x) => x.id === res.run_id)!.workerId!);
});

test('stopped while it waits for an approval: the run ends and its card is withdrawn; no message goes to the stopped worker', async () => {
  const a = make();
  const r = await start(a.id);
  const ap = auto.requestRunApproval(r.workerId, { title: 'Send it' });
  await workers.stopWorker(r.workerId!);
  assert.equal(runs(a.id)[0]!.status, 'stopped');
  assert.equal(canvas.getApproval(ap.approval_id).status, 'cancelled');
  assert.equal(workers.getWorker(r.workerId!).status, 'stopped');
  assert.ok(!workers.getWorker(r.workerId!).pending.some((m) => /CANCELLED/.test(m)));
  assert.equal(reports(a.name).filter((x) => /· stopped$/.test(x.from)).length, 1);
});

test('it had finished already when it was stopped: the result counts, once', async () => {
  const a = make();
  const r = await start(a.id);
  workers.finish(r.workerId!, { status: 'done', summary: 'All fine' });
  await workers.stopWorker(r.workerId!);
  for (let i = 0; i < 50 && runs(a.id)[0]!.status === 'running'; i++) await new Promise((res) => setTimeout(res, 50));
  await new Promise((res) => setTimeout(res, 200));
  assert.equal(runs(a.id)[0]!.status, 'done');
  assert.equal(reports(a.name).length, 1);
});

test('stopped by Kriya for its time or cost, or with its automation deleted: as before, not "stopped"', async () => {
  const late = make({ max_runtime_min: 1, retry: false });
  const r = await start(late.id);
  const t = Date.now() + 10 * 60_000;
  auto.clock.now = () => t;
  await auto.tick(t);
  assert.equal(runs(late.id).find((x) => x.id === r.id)!.status, 'timeout');
  assert.equal(reports(late.name).length, 1);
  auto.clock.now = () => Date.now();

  const gone = make();
  const g = await start(gone.id);
  await auto.deleteAutomation(gone.id);
  assert.equal(reports(gone.name).length, 0, 'quiet');
  assert.equal(workers.getWorker(g.workerId!).status, 'stopped');
});

test('stopped, and Kriya ended before the run was: at the next start it ends as stopped, not tried again', async () => {
  const a = make();
  const r = await start(a.id);
  const w = workers.getWorker(r.workerId!);
  const hooks = workers.workerHooks.stopped.splice(0);
  await workers.stopWorker(w.id);
  assert.equal(runs(a.id)[0]!.status, 'running');
  workers.workerHooks.stopped.push(...hooks);
  auto.stopAutomations();
  const ends = workers.workerHooks.end.length;
  auto.startAutomations();
  workers.workerHooks.end.length = ends;
  workers.workerHooks.stopped.length = hooks.length;
  assert.equal(runs(a.id)[0]!.status, 'stopped');
  assert.equal(runs(a.id)[0]!.workerIds.length, 1);
  assert.equal(reports(a.name).length, 1);
});

test('an ordinary worker that is stopped sends no report, as before', async () => {
  const before = store.state.inbox.length;
  const w = workers.spawnWorker({ name: 't2-plain', task: 'x', harness: 'claude', tools: [] } as Parameters<typeof workers.spawnWorker>[0]);
  await workers.stopWorker(w.worker_id);
  assert.equal(store.state.inbox.length, before);
});

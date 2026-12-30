import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// WORKERSTOP1: a worker stopped while its question was open does not go on showing "Needs you", an answer its shell never
// took is kept for it, and a worker stopped the moment it starts leaves no terminal session open.
// Real workers.ts and host workers; the engine is a program that ends at once (its terminal stays open, as Claude's does).

const ROOT = tmpDir('t2-wstop-');
const PORT = await freePort(2);
const SOCK = `t2-wstop-${PORT}`;
for (const k of Object.keys(process.env)) if (/^(KRIYA|UPA)_/.test(k) && !k.startsWith('KRIYA_TEST')) delete process.env[k];
Object.assign(process.env, { HOME: path.join(ROOT, 'home'), UPA_HOME: path.join(ROOT, 'agent'), HOSTS_ROOT: path.join(ROOT, 'hosts'), ...agentPorts(PORT), UPA_CLAUDE_BIN: '/bin/true', UPA_TMUX_SOCKET: SOCK, TMUX_TMPDIR: ROOT, UPA_GUARD_LLM_SCAN: '0' });
for (const d of ['home', 'agent', 'hosts']) fs.mkdirSync(path.join(ROOT, d), { recursive: true });

const { store } = await import('../server/store.ts');
const workers = await import('../server/workers.ts');
const hw = await import('../server/hosts/hostworkers.ts');
const { paths: hostPaths } = await import('../server/hosts/config.ts');
store.load();
after(() => {
  hw.shutdown();
  spawnSync('tmux', ['-L', SOCK, 'kill-server'], { stdio: 'ignore' });
});

let n = 0;
const spawn = () => workers.spawnWorker({ name: `t2 stop ${++n}`, task: 'x', tools: [] } as unknown as Parameters<typeof workers.spawnWorker>[0]) as unknown as Promise<{ id?: string; worker_id?: string }>;
const idOf = async (r: ReturnType<typeof spawn>) => { const x = await r; return (x.id ?? x.worker_id)!; };
const view = (id: string) => workers.workersView().find((w) => w.id === id)! as { awaitingAnswer?: boolean; status: string };

test('stopped while its question is open: it asks nothing any more, and can not ask again', async () => {
  const id = await idOf(spawn());
  workers.askMaster(id, 'Blue or green?');
  assert.equal(view(id).awaitingAnswer, true);
  await workers.stopWorker(id);
  assert.equal(view(id).status, 'stopped');
  assert.equal(view(id).awaitingAnswer, false);
  assert.throws(() => workers.askMaster(id, 'And now?'), /stopped/);
  assert.equal(view(id).awaitingAnswer, false);
});

test('stopped while its shell waits (kriya ask): the wait ends, and an answer it never took is kept', async () => {
  const id = await idOf(spawn());
  const waits = workers.askMasterWait(id, { question: 'Blue or green?', timeout_s: 1 });
  await waits;
  workers.messageWorker(id, 'Green.');
  const r = (await workers.stopWorker(id)) as { queued?: number };
  const w = store.state.workers.find((x) => x.id === id)!;
  assert.ok(w.pending.some((p) => /Green\./.test(p)), JSON.stringify(w.pending));
  assert.equal(r.queued, w.pending.length);
  await assert.rejects(() => workers.askMasterWait(id, { timeout_s: 1 }), /no question is waiting/);
  assert.equal(view(id).awaitingAnswer, false);
});

test('a worker stopped as it starts leaves no terminal session open', { timeout: 60_000 }, async () => {
  const ids: string[] = [];
  for (const ms of [0, 0, 1, 2, 5, 10, 20, 60]) {
    const id = await idOf(spawn());
    if (ms) await new Promise((r) => setTimeout(r, ms));
    await workers.stopWorker(id);
    ids.push(id);
  }
  await new Promise((r) => setTimeout(r, 4000));
  const open = spawnSync('tmux', ['-L', SOCK, 'list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' }).stdout;
  assert.deepEqual(open.split('\n').filter((s) => ids.some((id) => s.includes(id))), []);
});

test('a host worker stopped while its question is open: the same', async () => {
  const at = new Date().toISOString();
  const w = { id: 'hwstop01', agent: 'one', approvalId: '', name: 'x', task: 't', approach: '', verification: '', folder: ROOT, extraDirs: [], model: 'sonnet', effort: 'low', allow: [], status: 'working', progress: [], result: null, pending: [], briefSent: true, nudges: 0, awaitingAnswer: false, finishedThisTurn: false, turn: null, sessionId: 's', token: 't-x', createdAt: at, finishedAt: null };
  fs.mkdirSync(path.dirname(hostPaths.hostWorkers), { recursive: true });
  fs.writeFileSync(hostPaths.hostWorkers, JSON.stringify({ workers: [w], relays: [], usedApprovals: [] }));
  hw._reset();
  const own = hw.find('hwstop01')!;
  let said = '';
  const res = { writeHead: () => res, end: (b: string) => void (said = b) };
  await hw.handleMcp({ method: 'POST', headers: { authorization: 'Bearer t-x' } } as never, res as never, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_master_wait', arguments: { question: 'Blue or green?', timeout_s: 1 } } });
  assert.match(said, /No answer yet/);
  assert.equal(hw.view(own).awaitingAnswer, true);
  await hw.message('hwstop01', 'one', 'Green.');
  await hw.stop('hwstop01', { user: true });
  assert.equal(hw.view(hw.find('hwstop01')!).awaitingAnswer, false);
  assert.ok(hw.find('hwstop01')!.pending.some((p) => /Green\./.test(p)), JSON.stringify(hw.find('hwstop01')!.pending));
});

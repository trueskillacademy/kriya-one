import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The watchdog in the real server with the stub master (agents off): a check while work is in flight wakes the master
// with one [watchdog] item; a WATCHDOG_OK reply leaves the chat and the updates untouched and is only logged; a stuck
// worker gets a normal reply in the chat (and a background update).

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-wd-server-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
let server: ChildProcess;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
const ui = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await r.json()) as any;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await sleep(50);
  }
}

const worker = (id: string, name: string, progressAgoMin: number) => ({
  id, name, task: 't', approach: '', verification: '', folder: path.join(HOME, 'ws', name), model: 'sonnet', effort: 'medium', tools: [], extraDirs: [],
  status: 'working', progress: [{ ts: new Date(Date.now() - progressAgoMin * 60_000).toISOString(), text: 'working on it' }], result: null, pending: [],
  briefSent: true, nudges: 0, costUsd: 0, createdAt: new Date(Date.now() - 60 * 60_000).toISOString(), finishedAt: null,
});

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ workers: [worker('wfine01', 'fine', 2)] }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '30', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-wd-${PORT}` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-wd-${PORT}`, 'kill-server']);
});

test('all fine: the watchdog turn is silent (no chat, no update), only logged', async () => {
  const chat0 = (await ui('/api/state')).chat.length;
  const r = await ui('/api/watchdog', { check: true });
  assert.equal(r.tick.result, 'injected');
  assert.equal(r.tick.items, 1);
  const log = await until(async () => (await ui('/api/watchdog')).log[0]);
  assert.equal(log.result, 'ok');
  assert.equal(log.note, 'all OK');
  await sleep(100);
  const s = await ui('/api/state');
  assert.equal(s.chat.length, chat0, JSON.stringify(s.chat.slice(chat0)));
  assert.deepEqual(s.updates, []);
  assert.equal(s.watchdog.pending, false);
});

test('a stuck worker: the master\'s report is posted like any message and becomes a background update', async () => {
  // Add a worker that hasn't reported for 45 minutes (a second server state, via the stub's own store: restart).
  server.kill();
  await new Promise((r) => server.once('exit', r));
  const st = JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8'));
  st.workers.push(worker('wstuck1', 'website', 45));
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify(st));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '30', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-wd-${PORT}` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve) => server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve()));
  const r = await ui('/api/watchdog', { check: true });
  assert.equal(r.tick.result, 'injected');
  const msg = await until(async () => (await ui('/api/state')).chat.find((m: any) => m.role === 'assistant' && /^Watchdog: 1 stuck/.test(m.text)));
  assert.match(msg.text, /worker "website" \(wstuck1\): working .* last progress 45 min ago/);
  assert.equal(msg.meta.background, true);
  const s = await ui('/api/state');
  assert.equal(s.updates.length, 1);
  assert.equal(s.updates[0].source, 'Watchdog');
  assert.equal(s.watchdog.log[0].result, 'reported');
  // The digest itself never shows as a chat bubble.
  assert.ok(!s.chat.some((m: any) => /Watchdog check:/.test(m.text)));
});

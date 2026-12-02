import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Kriya One 0.4.5 (N9), through the real server with the stub master (agents off): "build a dinosaur game" is a long
// job, so the master spawns a worker first and replies at once with what is happening; it does not build it in its own
// turn. A fake `claude` (it just waits) stands in for the worker's engine.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-delegate-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-delegate-${PORT}`;
let server: ChildProcess;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && k !== 'KRIYA_MODE'));
const ui = async (p: string, body?: unknown) => {
  const r = await fetch(BASE + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await r.json()) as any;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const state = () => ui('/api/state');

before(async () => {
  const fake = path.join(HOME, 'fake-claude.sh');
  fs.writeFileSync(fake, '#!/bin/sh\nexec sleep 600\n', { mode: 0o755 });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: path.join(HOME, 'home'), ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '30', UPA_PASSWORD: '', UPA_TMUX_SOCKET: SOCKET, UPA_CLAUDE_BIN: fake },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

test('"build a dinosaur game": a worker is spawned and the reply comes at once, saying what is happening', async () => {
  const t0 = Date.now();
  await ui('/api/chat', { text: 'Build me a dinosaur game I can play in the browser' });
  let reply: any = null;
  for (let i = 0; i < 100 && !reply; i++) {
    await sleep(50);
    reply = (await state()).chat.findLast((m: any) => m.role === 'assistant' && !m.meta?.progress) ?? null;
  }
  const ms = Date.now() - t0;
  assert.ok(reply, 'the master replied');
  assert.ok(ms < 3000, `it replied quickly (${ms} ms)`);
  assert.match(reply.text, /worker \("dinosaur-game"\) is on the dinosaur game/);
  const st = await state();
  const w = st.workers.find((x: any) => x.name === 'dinosaur-game');
  assert.ok(w, 'a worker was spawned');
  assert.match(w.task, /dinosaur game/);
  // The worker was started before the reply (the "Worker … started" line comes first in the chat).
  const chat = st.chat as any[];
  const started = chat.findIndex((m) => m.meta?.kind === 'worker' && m.meta?.workerId === w.id);
  assert.ok(started >= 0 && started < chat.findIndex((m) => m.id === reply.id), 'spawned first, then the reply');
});

test('a quick question is answered in the turn itself, no worker', async () => {
  const before_ = (await state()).workers.length;
  await ui('/api/chat', { text: 'what time is it in Pune?' });
  await sleep(600);
  const st = await state();
  assert.equal(st.workers.length, before_);
  assert.ok(st.chat.findLast((m: any) => m.role === 'assistant' && !m.meta?.progress).text.includes('stub master'), 'answered itself');
});

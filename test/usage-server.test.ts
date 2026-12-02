import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The real server (agents off): Claude Code's rate_limits in the master's status.json reach the panel's API
// (/api/state → master.rateLimits), sanitized; without them rateLimits is null and the cost still comes through.

const REPO = path.resolve(import.meta.dirname, '..');
const HOME = tmpDir('upa-usage-server-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const STATUS = path.join(HOME, 'state', 'sessions', 'master', 'status.json');
let server: ChildProcess;

const state = async () => (await (await fetch(`${BASE}/api/state`)).json()) as any;

before(async () => {
  fs.mkdirSync(path.dirname(STATUS), { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_')));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-usage-${PORT}`, UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(() => {
  server?.kill();
  spawnSync('tmux', ['-L', `upa-usage-${PORT}`, 'kill-server']);
});

test('rate_limits from status.json reach /api/state, only the two numbers per window', async () => {
  fs.writeFileSync(STATUS, JSON.stringify({
    session_id: 's1', transcript_path: '/home/u/t.jsonl', model: { display_name: 'Opus' }, cost: { total_cost_usd: 2.5 }, context_window: { used_percentage: 12 },
    rate_limits: { five_hour: { used_percentage: 10, resets_at: 1793370600, note: 'not passed on' }, seven_day: { used_percentage: 1.2, resets_at: 1793606400 } },
  }));
  const m = (await state()).master;
  assert.deepEqual(m.rateLimits, { fiveHour: { usedPct: 10, resetsAt: 1793370600 }, sevenDay: { usedPct: 1.2, resetsAt: 1793606400 } });
  assert.equal(m.costUsd, 2.5);
  assert.equal(m.contextPct, 12);
});

test('no rate_limits (an API-key login): rateLimits is null, the cost is still there', async () => {
  fs.writeFileSync(STATUS, JSON.stringify({ cost: { total_cost_usd: 0.75 } }));
  const m = (await state()).master;
  assert.equal(m.rateLimits, null);
  assert.equal(m.costUsd, 0.75);
});

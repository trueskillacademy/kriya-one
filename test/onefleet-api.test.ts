import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// FG1: GET /api/one/fleet end to end: a real Kriya One server (KRIYA_MODE=one), machines joined over the real
// /host/join and /host/connect (kriya-host's protocol), services saved through Settings' API. The machine that reaches
// Kriya One on loopback is the one its container runs on; each machine serves the services at its address; the offline
// one says so; the latest Kriya Host is KH1's target; no token leaves. And a worker's taskLine in GET /api/state.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-fg1-api-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-fg1-${PORT}`;
const PASSWORD = 'kriya fg1 fleet password';

let server: ChildProcess;
let out = '';
let cookie = '';
let panelToken = '';
const sockets: WebSocket[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const api = async (p: string, body?: unknown, o: { auth?: boolean } = {}) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.auth !== false) Object.assign(headers, { cookie, 'x-upa-panel': panelToken });
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};

async function join(name: string, o: { version: string; os?: string; url?: string; connect?: boolean; gpus?: { name: string }[] }) {
  const c = await api('/api/one/machines/join-code', { label: name, base: BASE });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const info = { hostname: name, os: o.os ?? 'linux', arch: 'arm64', version: o.version, url: o.url ?? 'http://10.9.8.7:8080', root: '/home/u/kriya-jobs' };
  const r = await fetch(`${BASE}/host/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.body.code, name, info }) });
  const j = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(j));
  if (o.connect !== false) {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/host/connect`, { headers: { authorization: `Bearer ${j.key}` } } as any);
    await new Promise<void>((resolve, reject) => ((ws.onopen = () => resolve()), (ws.onerror = () => reject(new Error('ws refused')))));
    ws.send(JSON.stringify({ t: 'hello', info, caps: { cpus: 4, jobs: ['claude', 'task'], tmux: true, gpus: o.gpus ?? [], claude: { found: true, path: '/u/claude', login: 'credentials', version: '2.1.322' } } }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.t === 'call') ws.send(JSON.stringify({ t: 'result', id: m.id, ok: true, result: { ok: true } }));
    };
    sockets.push(ws);
  }
  return j.machine.id as string;
}

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  const ago = new Date(Date.now() - 5 * 60_000).toISOString();
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    workers: [{ id: 'w1', name: 'keys', task: '## Rotate the key sk-ant-api03-abcdefghijklmnopqrstuvwx\nthen the rest', approach: '', verification: '', folder: '/agent/master/drafts/keys', model: 'sonnet', effort: 'medium', tools: [], extraDirs: [], status: 'working', progress: [], result: null, pending: [], briefSent: true, nudges: 0, createdAt: ago, finishedAt: null }],
  }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', KRIYA_ONE_VERSION: '0.4.14', KRIYA_ONE_NAME: 'professional', KRIYA_PORTAL_URL: 'http://127.0.0.1:1', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_HOST_DIST: path.join(ROOT, 'dist') });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((out += d), String(d).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const html = await new Promise<string>((resolve, reject) =>
    http.get(`${BASE}/setup`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' } }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => resolve(t));
    }).on('error', reject));
  panelToken = html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': panelToken }, body: JSON.stringify({ code, password: PASSWORD }) });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
});

after(async () => {
  for (const ws of sockets) ws.close();
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('GET /api/one/fleet: Kriya One, the latest Kriya Host, the machines with what they serve', { timeout: 60_000 }, async () => {
  const master = await join('server-main', { version: '0.4.11', url: `http://127.0.0.1:${PORT}`, gpus: [{ name: 'NVIDIA GB10' }] });
  const c = await join('server-c', { version: '0.4.14' });
  const mac = await join('mac-laptop', { version: '0.4.11', os: 'darwin', connect: false });
  for (const s of [
    { label: 'Qwen', kind: 'llm', url: 'http://server-c:8310', model: 'Qwen4-35B-A3B', token: 'sk-fleet-secret-token-123456', probe: false },
    { label: 'Flux', kind: 'image', url: 'http://localhost:7860', probe: false },
    { label: 'Elsewhere', kind: 'llm', url: 'http://10.0.0.99:8000', model: 'far', probe: false },
  ]) assert.equal((await api('/api/one/services', s)).status, 200);

  assert.equal((await api('/api/one/fleet', undefined, { auth: false })).status, 401, 'signed in only');
  let v: any;
  for (let i = 0; i < 50; i++) {
    v = (await api('/api/one/fleet')).body;
    if (v?.machines?.filter((m: any) => m.online).length === 2) break;
    await sleep(100);
  }
  assert.deepEqual(v.master, { instance: 'professional', version: '0.4.14', runsOn: master, runsOnName: 'server-main' });
  assert.equal(v.latestHost, '0.4.14');
  const byId = Object.fromEntries(v.machines.map((m: any) => [m.id, m]));
  assert.deepEqual(Object.keys(byId).sort(), [master, c, mac].sort());
  assert.deepEqual(byId[master], { id: master, name: 'server-main', os: 'linux', arch: 'arm64', hw: 'GB10', online: true, lastSeen: byId[master].lastSeen, hostVersion: '0.4.11', serves: [{ name: 'Flux', kind: 'image', for: '', endpoint: ':7860' }] });
  assert.deepEqual(byId[c].serves, [{ name: 'Qwen4-35B-A3B', kind: 'LLM', engine: 'local', for: 'local workers', endpoint: ':8310' }]);
  assert.equal(byId[mac].online, false);
  assert.equal(byId[mac].os, 'mac');
  assert.ok(!JSON.stringify(v).includes('sk-fleet-secret'), 'no token');
});

test('a worker carries its task line, redacted (GET /api/state)', async () => {
  const s = (await api('/api/state')).body;
  const w = s.workers.find((x: any) => x.id === 'w1');
  assert.equal(w.taskLine, 'Rotate the key [REDACTED]');
});

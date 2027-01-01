import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// MC1 red team: a Meeting Coach device token (`upac_…`) against the REAL Kriya One server (server/main.ts,
// KRIYA_MODE=one, signed up with a password). The token must open /api/coach/ws and nothing else: for every route the
// server names (every `p === '/…'` and `p.startsWith('/…')` in server/), GET and POST with the token as a Bearer
// header, as x-upa-panel, as a cookie and as ?token= answer exactly what they answer with no credentials at all (and
// never 2xx where the panel's own cookie is needed); the other WebSockets (voice session, phone link, a machine's
// link) refuse it; MCP and /api/agent refuse it. And the coach's own endpoints don't take the panel's cookie instead.

const REPO = path.join(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-coach-red-');
const HOME = path.join(ROOT, 'agent');
const PASSWORD = 'coach red team password';
let PORT = 0;
let BASE = '';
let SOCKET = '';
let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let panel = '';
let token = '';
let deviceId = '';

const navigate = (p: string): Promise<string> =>
  new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
async function post(p: string, body: unknown, method = 'POST') {
  panel = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': panel, 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  const text = await r.text();
  assert.ok(r.status < 300, `${p}: ${r.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

before(async () => {
  PORT = await freePort(2);
  BASE = `http://127.0.0.1:${PORT}`;
  SOCKET = `upa-test-coachred-${PORT}`;
  const FAKE = path.join(ROOT, 'fake-claude.mjs');
  const CLAUDE_DIR = path.join(ROOT, 'claude');
  fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: CLAUDE_DIR, UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  await post('/api/one/setup/password', { code, password: PASSWORD });
  await post('/api/one/setup/finish', {});
  // Pair a Mac the way the founder will: Settings makes the code, the Mac posts it.
  const c = await post('/api/one/coach/code', {});
  assert.match(c.code, /^\d{6}$/);
  const r = await fetch(`${BASE}/api/coach/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c.code, device: 'Red team Mac' }) });
  assert.equal(r.status, 200, await r.clone().text());
  const b = (await r.json()) as any;
  token = b.token;
  deviceId = b.deviceId;
  assert.match(token, /^upac_/);
});
after(async () => {
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

/** Every path the server names, from its source: exact routes, and a made-up child of each prefix. */
function routes(): string[] {
  const src = [...fs.readdirSync(path.join(REPO, 'server')).filter((f) => f.endsWith('.ts')).map((f) => path.join(REPO, 'server', f)), ...fs.readdirSync(path.join(REPO, 'server', 'hosts')).filter((f) => f.endsWith('.ts')).map((f) => path.join(REPO, 'server', 'hosts', f))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const exact = [...src.matchAll(/p === '(\/[^']*)'/g)].map((m) => m[1]!);
  const prefix = [...src.matchAll(/p\.startsWith\('(\/[^']*)'\)/g)].map((m) => m[1]!.replace(/\/?$/, '/') + 'x1');
  const extra = ['/', '/api/state', '/api/workers', '/api/chat', '/api/events', '/api/one/state', '/api/one/coach', '/api/one/coach/sessions/x', `/api/one/coach/devices/${deviceId}`, '/api/one/phones', '/api/device/agents', '/files/x', '/mcp', '/hw/mcp', '/api/agent/list_workers', '/api/agent/coach_pack_list', '/api/agent/coach_pack_get', '/api/agent/coach_pack_save', '/api/agent/coach_pack_delete', '/api/one/coach/packs/p00000000'];
  // Not probed: the pairing itself (it counts tries), the sign-in (it counts wrong passwords), and the coach's own
  // routes, where the token is meant to work (COACH_ROUTES: the test below holds them to exactly that list).
  return [...new Set([...exact, ...prefix, ...extra])].filter((p) => !['/api/coach/pair', '/login', ...COACH_ROUTES].includes(p)).sort();
}
/** The routes a coach device token opens: the WebSocket and (0.4.17-dev.3) the Mac's list of context packs. */
const COACH_ROUTES = ['/api/coach/packs', '/api/coach/ws'];

async function hit(p: string, method: string, how: 'none' | 'bearer' | 'panel' | 'cookie' | 'query' | 'owner', ms = 4000) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (how === 'bearer') headers.authorization = `Bearer ${token}`;
  if (how === 'panel') headers['x-upa-panel'] = token;
  if (how === 'cookie') headers.cookie = `upa=${token}; kriya=${token}; ${cookie.split('=')[0]}=${token}`;
  if (how === 'owner') (headers.cookie = cookie), (headers['x-upa-panel'] = panel);
  const url = BASE + p + (how === 'query' ? `${p.includes('?') ? '&' : '?'}token=${token}` : '');
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { method, headers, body: method === 'POST' ? '{}' : undefined, redirect: 'manual', signal: ac.signal });
    const text = await r.text().catch(() => '');
    return { status: r.status, text };
  } catch {
    return { status: 0, text: '' }; // a stream that stayed open (an SSE) without credentials: see below
  } finally {
    clearTimeout(t);
  }
}

test('red team: the coach token reaches no other route (every route the server names, GET and POST, 5 ways to send it)', { timeout: 240_000 }, async () => {
  const list = routes();
  assert.ok(list.length > 150, `routes found: ${list.length}`);
  const leaks: string[] = [];
  let compared = 0;
  for (const p of list) {
    for (const method of ['GET', 'POST']) {
      const none = await hit(p, method, 'none');
      for (const how of ['bearer', 'panel', 'cookie', 'query'] as const) {
        const got = await hit(p, method, how);
        compared++;
        // The same answer as with no credentials at all: the token adds nothing anywhere.
        if (got.status !== none.status) leaks.push(`${method} ${p} [${how}]: ${got.status} (no credentials: ${none.status}) ${got.text.slice(0, 120)}`);
        else if (got.status >= 200 && got.status < 300 && got.text !== none.text && !/"(ts|at|now|lag|uptime)"/.test(got.text)) leaks.push(`${method} ${p} [${how}]: a different 2xx body`);
      }
    }
  }
  console.log(`red team: ${list.length} routes × GET/POST × 4 ways = ${compared} requests compared with no credentials; leaks: ${leaks.length}`);
  assert.deepEqual(leaks, []);
});

test('red team: the coach routes are exactly the WebSocket, the pairing and the pack list; the pack list takes the token as a Bearer header only', async () => {
  // Every /api/coach/ route the server names: a new one has to be added here (and to the sweep's exceptions) on purpose.
  const src = fs.readdirSync(path.join(REPO, 'server')).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(REPO, 'server', f), 'utf8')).join('\n');
  const named = [...new Set([...src.matchAll(/'(\/api\/coach\/[^']*)'/g)].map((m) => m[1]!))].sort();
  assert.deepEqual(named, ['/api/coach/', '/api/coach/browse', '/api/coach/engines', '/api/coach/layouts', '/api/coach/layouts/', '/api/coach/packs', '/api/coach/pair', '/api/coach/prefs', '/api/coach/ws']);
  const p = '/api/coach/packs';
  const made = await post('/api/one/coach/packs', { name: 'Red team pack', techniques: 'Never in the list' });
  const ok = await hit(p, 'GET', 'bearer');
  assert.equal(ok.status, 200, ok.text);
  const body = JSON.parse(ok.text);
  assert.deepEqual(body.packs.map((x: any) => [x.id, x.name, x.techniques, x.documents]), [[made.id, 'Red team pack', 1, 0]]);
  assert.ok(!ok.text.includes('Never in the list'));
  for (const x of body.packs) assert.deepEqual(Object.keys(x).sort(), ['documents', 'id', 'name', 'techniques', 'updatedAt']);
  // Every other way of sending it, the owner's cookie, nothing at all: 401. And GET only.
  for (const how of ['none', 'panel', 'cookie', 'query', 'owner'] as const) assert.equal((await hit(p, 'GET', how)).status, 401, `${p} [${how}]`);
  for (const how of ['none', 'bearer', 'owner'] as const) assert.ok([401, 405].includes((await hit(p, 'POST', how)).status), `POST ${p} [${how}]`);
  assert.equal((await hit(p, 'POST', 'bearer')).status, 405);
});

test('red team (0.5.9): the meeting window’s routes are the signed-in panel’s only; a paired Mac’s token gets 401 and can’t name a path', async () => {
  for (const p of ['/api/coach/engines', '/api/coach/layouts', '/api/coach/prefs', '/api/coach/browse', '/api/coach/browse?path=/']) {
    if (p !== '/api/coach/browse?path=/') assert.equal((await hit(p, 'GET', 'owner', 15_000)).status, 200, p);
    for (const how of ['none', 'bearer', 'panel', 'cookie', 'query'] as const) assert.equal((await hit(p, 'GET', how)).status, 401, `${p} [${how}]`);
    // The token beside the owner's cookie is still the Mac's.
    assert.equal((await fetch(BASE + p, { headers: { cookie, authorization: `Bearer ${token}` } })).status, 401, p);
  }
  for (const [method, p] of [['PUT', '/api/coach/prefs'], ['PUT', '/api/coach/layouts/new'], ['DELETE', '/api/coach/layouts/y00000000']] as const) {
    assert.equal((await hit(p, method, 'bearer')).status, 401, `${method} ${p}`);
    assert.equal((await fetch(BASE + p, { method, headers: { cookie } })).status, 403, `${method} ${p}: the cookie without the panel's token`);
  }
  for (const p of ['/etc', HOME, path.join(HOME, '.one'), path.join(HOME, 'state')]) assert.ok([400, 403].includes((await hit(`/api/coach/browse?path=${encodeURIComponent(p)}`, 'GET', 'owner')).status), p);
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/coach/ws`, { headers: { authorization: `Bearer ${token}` } } as any);
  const msgs: any[] = [];
  await new Promise<void>((r, j) => ((ws.onopen = () => r()), (ws.onerror = () => j(new Error('ws')))));
  ws.onmessage = (e) => msgs.push(JSON.parse(String(e.data)));
  const cards = ['c1', 'c2', 'c3'].map((id) => ({ id, title: id, icon: 'star', instruction: 'x', every: 'update', sources: [{ type: 'file', path: '/etc/passwd' }] }));
  ws.send(JSON.stringify({ type: 'session.start', sessionId: 'dddddddd-0000-4000-8000-000000000000', layout: { v: 1, count: 3, cards } }));
  for (let i = 0; i < 100 && !msgs.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.match(msgs[0]?.message ?? '', /a paired Mac can’t/);
  ws.close();
});

test('red team: where the panel cookie gets in, the coach token gets 401/403/303 (never the data)', async () => {
  for (const p of ['/api/state', '/api/one/state', '/api/one/coach', '/api/one/phones', '/api/vocab', '/api/tools']) {
    // 10 s, not the sweep's 4 s: the cold first /api/one/state takes ~3.6 s on a loaded machine (a 0 here was that).
    const own = await hit(p, 'GET', 'owner', 10_000);
    assert.equal(own.status, 200, `${p} with the owner's cookie: ${own.status}`);
    const t = await hit(p, 'GET', 'bearer');
    assert.ok([401, 403, 303].includes(t.status), `${p} with the coach token: ${t.status}`);
  }
  // Changes in Settings (make a code, revoke this very Mac) with the token: refused, and the Mac stays paired.
  assert.ok([401, 403].includes((await hit('/api/one/coach/code', 'POST', 'bearer')).status));
  assert.ok([401, 403].includes((await hit(`/api/one/coach/devices/${deviceId}`, 'DELETE', 'bearer')).status));
  const v = (await (await fetch(`${BASE}/api/one/coach`, { headers: { cookie } })).json()) as any;
  assert.equal(v.devices.length, 1);
  // MCP and the agents' REST verbs.
  const mcp = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(mcp.status, 401);
  assert.equal((await fetch(`${BASE}/api/agent/list_workers`, { headers: { authorization: `Bearer ${token}` } })).status, 401);
  assert.equal((await fetch(`${BASE}/api/voice/upload`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-filename': 'a.txt' }, body: 'x' })).status, 401);
});

/** A raw WebSocket upgrade: the status line the server answers. */
function upgradeStatus(p: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const s = net.connect(PORT, '127.0.0.1', () => {
      s.write(`GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`);
    });
    let buf = '';
    s.on('data', (d) => {
      buf += d;
      const m = buf.match(/^HTTP\/1\.1 (\d{3})/);
      if (m) (resolve(Number(m[1])), s.destroy());
    });
    s.on('error', () => resolve(0));
    s.on('close', () => resolve(0));
  });
}

test('red team: the other WebSockets refuse the coach token; the coach WebSocket takes it (and not the panel cookie alone)', async () => {
  const bearer = { authorization: `Bearer ${token}` };
  for (const p of ['/api/voice/session', `/api/voice/session?token=${token}`, '/api/device/phone-link', '/host/connect']) {
    const st = await upgradeStatus(p, bearer);
    assert.notEqual(st, 101, `${p} upgraded with the coach token`);
  }
  assert.equal(await upgradeStatus('/api/coach/ws', bearer), 101);
  assert.equal(await upgradeStatus('/api/coach/ws', { authorization: 'Bearer upac_' + 'x'.repeat(43) }), 401);
  // Through the real server: auth, ping → pong; the owner's cookie alone gets "authenticate first" and 4401.
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/coach/ws`, { headers: bearer } as any);
  const msgs: any[] = [];
  await new Promise<void>((r, j) => ((ws.onopen = () => r()), (ws.onerror = () => j(new Error('ws')))));
  ws.onmessage = (e) => msgs.push(JSON.parse(String(e.data)));
  ws.send(JSON.stringify({ type: 'ping' }));
  for (let i = 0; i < 50 && !msgs.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(msgs, [{ type: 'pong' }]);
  ws.close();
  const ck = new WebSocket(`ws://127.0.0.1:${PORT}/api/coach/ws`, { headers: { cookie } } as any);
  const closed = new Promise<number>((r) => (ck.onclose = (e) => r(e.code)));
  await new Promise<void>((r) => (ck.onopen = () => r()));
  ck.send(JSON.stringify({ type: 'session.start', sessionId: 'aaaaaaaa-0000-4000-8000-000000000000', model: 'sonnet', effort: 'low' }));
  assert.equal(await closed, 4401);
});

test('red team (MC2): the pack verbs are the master’s only; the coach token gets none of them; Suggest now and pause stay on the device’s own session', async () => {
  // In the source: every coach_* verb is masterOnly and Kriya One only.
  const src = fs.readFileSync(path.join(REPO, 'server', 'coachverbs.ts'), 'utf8');
  const verbs = [...src.matchAll(/^  (coach_\w+): \{/gm)].map((m) => m[1]!);
  assert.deepEqual(verbs.sort(), ['coach_layout_choose', 'coach_layout_get', 'coach_layout_list', 'coach_layout_save', 'coach_pack_delete', 'coach_pack_get', 'coach_pack_list', 'coach_pack_save']);
  assert.equal([...src.matchAll(/roles: masterOnly,\n\s+enabled: oneMode,/g)].length, 8, 'each one: roles masterOnly, enabled oneMode');
  // Over HTTP with the coach token, every way: 401 (it is not an agent's token).
  for (const v of verbs) {
    for (const how of ['bearer', 'panel', 'cookie', 'query'] as const) {
      const r = await hit(`/api/agent/${v}`, 'POST', how);
      assert.equal(r.status, 401, `${v} [${how}]: ${r.status}`);
    }
  }
  // MCP with the coach token: 401 (no tools list at all).
  const mcp = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'coach_pack_save', arguments: { name: 'x', markdown: 'x' } } }) });
  assert.equal(mcp.status, 401);
  // The Settings view of a pack's Markdown: the owner's cookie, never the coach token.
  const made = await post('/api/one/coach/packs', { name: 'MC2 red pack', techniques: 'Secret technique text' });
  const own = await hit(`/api/one/coach/packs/${made.id}`, 'GET', 'owner');
  assert.equal(own.status, 200);
  assert.match(own.text, /Secret technique text/);
  for (const how of ['bearer', 'panel', 'cookie', 'query'] as const) {
    const r = await hit(`/api/one/coach/packs/${made.id}`, 'GET', how);
    assert.ok([401, 403, 303].includes(r.status), `GET pack markdown [${how}]: ${r.status}`);
    assert.ok(!r.text.includes('Secret technique text'));
  }
  // The new messages through the real server: an unknown session is refused (no turn, the socket stays up).
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/coach/ws`, { headers: { authorization: `Bearer ${token}` } } as any);
  const msgs: any[] = [];
  await new Promise<void>((r, j) => ((ws.onopen = () => r()), (ws.onerror = () => j(new Error('ws')))));
  ws.onmessage = (e) => msgs.push(JSON.parse(String(e.data)));
  for (const m of [{ type: 'nudge.request', sessionId: 'cccccccc-0000-4000-8000-000000000000', seq: 1 }, { type: 'session.pause' }, { type: 'session.resume' }, { type: 'nudge.request' }]) ws.send(JSON.stringify(m));
  ws.send(JSON.stringify({ type: 'ping' }));
  for (let i = 0; i < 100 && !msgs.some((m) => m.type === 'pong'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(msgs.filter((m) => m.type === 'error' && /no such session/.test(m.message)).length, 4, JSON.stringify(msgs));
  assert.ok(msgs.some((m) => m.type === 'pong'));
  ws.close();
});

test('red team: a revoked token is refused at once', async () => {
  const del = await fetch(`${BASE}/api/one/coach/devices/${deviceId}`, { method: 'DELETE', headers: { cookie, 'x-upa-panel': (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '' } });
  assert.equal(del.status, 200);
  assert.equal(await upgradeStatus('/api/coach/ws', { authorization: `Bearer ${token}` }), 401);
  assert.equal((await hit('/api/coach/packs', 'GET', 'bearer')).status, 401);
});

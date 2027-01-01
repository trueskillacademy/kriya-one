import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// Kriya One and Kriya Desktop (gap 2, server/onedesktop.ts): the real server in KRIYA_MODE=one. /api/brand says what
// Kriya Desktop checks (product, kind "one"); Kriya One settings → Kriya Desktop makes a one-time pairing code that
// /one/pair turns into the panel cookie (once, in time, desk params kept); Kriya Desktop's health and incidents
// (POST /api/desk-health, as to the launchpad) land in the settings view and the inbox.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-one-desktop-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-onedesk-${PORT}`;
const PASSWORD = 'correct horse battery';

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let token = '';

before(async () => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    UPA_HOME: path.join(ROOT, 'agent'), ...ownHome(path.join(ROOT, 'agent')),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_CLAUDE_BIN: '/bin/false',
    CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude'),
    UPA_TMUX_SOCKET: SOCKET,
  };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_BUSINESS_BRAND_DIR', 'UPA_AGENT_NAME', 'UPA_LAUNCHPAD_URL', 'UPA_INBOUND_TOKEN']) delete env[k];
  const s = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  s.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    s.stdout!.on('data', (d) => ((out += d), String(d).includes('upa: http') && resolve()));
    s.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  server = s;
});
after(async () => {
  if (server) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  spawnSync('tmux', ['-L', 'kriya-signin-' + SOCKET, 'kill-server']);
});

function navigate(p: string, c = cookie): Promise<{ status: number; location: string | null; set: string | null; html: string }> {
  return new Promise((resolve, reject) =>
    http
      .get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(c ? { cookie: c } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (x) => (s += x));
        r.on('end', () => resolve({ status: r.statusCode ?? 0, location: (r.headers.location as string) ?? null, set: (r.headers['set-cookie'] ?? [])[0] ?? null, html: s }));
      })
      .on('error', reject),
  );
}
async function api(p: string, body?: unknown, o: { panel?: boolean; cookie?: string } = {}) {
  const c = o.cookie ?? cookie;
  const headers: Record<string, string> = { ...(c ? { cookie: c } : {}), ...(o.panel !== false && token ? { 'x-upa-panel': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
}
const fresh = async (p = '/setup') => (token = (await navigate(p)).html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '');

test('set up (code from the log, password, finish); /api/brand tells Kriya Desktop this is Kriya One', async () => {
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  await fresh();
  const r = await api('/api/one/setup/password', { code, password: PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  await fresh();
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const b = (await api('/api/brand', undefined, { cookie: '' })).body;
  // "Kriya": what the Android app requires (ws/one-phone); Kriya Desktop names the product from kind "one".
  assert.equal(b.product, 'Kriya');
  assert.equal(b.kind, 'one');
  assert.equal(b.pairing, 'code');
  assert.ok(b.name);
});

test('pairing: a code from the settings page (panel token only) signs Kriya Desktop in once, desk params kept', async () => {
  assert.equal((await api('/api/one/desktop/pair', {}, { panel: false })).status, 403);
  assert.equal((await api('/api/one/desktop/pair', {}, { cookie: '' })).status, 401);
  const r = await api('/api/one/desktop/pair', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(r.body.server, `http://127.0.0.1:${PORT}/`);
  const link = new URL(r.body.link);
  assert.equal(link.protocol, 'kriya:');
  assert.equal(link.searchParams.get('server'), r.body.server);
  assert.equal(link.searchParams.get('code'), r.body.code);

  const bad = await navigate('/one/pair?code=AAAA-AAAA', '');
  assert.equal(bad.status, 303);
  assert.equal(bad.location, '/login?pair=bad');
  assert.equal(bad.set, null);
  assert.match((await navigate('/login?pair=bad', '')).html, /pairing code is not right/);

  // lower case, no dash: still the code
  const ok = await navigate(`/one/pair?code=${r.body.code.toLowerCase().replace('-', '')}&desk=1&clickerToken=tok123&evil=x`, '');
  assert.equal(ok.status, 303);
  assert.equal(ok.location, '/?desk=1&clickerToken=tok123');
  assert.ok(ok.set, 'sets the panel cookie');
  const paired = ok.set!.split(';')[0]!;
  assert.equal((await api('/api/state', undefined, { cookie: paired, panel: false })).status, 200);
  assert.equal((await api('/api/state', undefined, { cookie: '', panel: false })).status, 401);
  // one use
  assert.equal((await navigate(`/one/pair?code=${r.body.code}`, '')).location, '/login?pair=bad');
});

test('pairing: a new code replaces the old; too many tries a minute are refused', async () => {
  const a = (await api('/api/one/desktop/pair', {})).body.code;
  const b = (await api('/api/one/desktop/pair', {})).body.code;
  assert.notEqual(a, b);
  assert.equal((await navigate(`/one/pair?code=${a}`, '')).location, '/login?pair=bad');
  let last = '';
  for (let i = 0; i < 20; i++) last = (await navigate('/one/pair?code=ZZZZ-ZZZZ', '')).location ?? '';
  assert.equal(last, '/login?pair=slow_down');
  // even the right code waits now
  assert.equal((await navigate(`/one/pair?code=${b}`, '')).location, '/login?pair=slow_down');
});

test('Kriya Desktop health and incidents: with the cookie only; in the settings view and the inbox, once', async () => {
  const body = { host: 'desk-pc', os: 'linux', version: '0.1.8', health: { rendererMB: 312.44, state: 'dot', recovery: { state: 'ok' }, argv: ['--secret'] }, incidents: [{ id: 'inc-2026-11-28-1', kind: 'hang', at: '2026-11-28T20:00:00Z', line: 'renderer hung 15 s, recovered by reload', outcome: 'recovered' }, { id: 'x' }] };
  assert.equal((await api('/api/desk-health', body, { cookie: '' })).status, 401);
  const r = await api('/api/desk-health', body, { panel: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.incidents.length, 1);
  assert.ok(r.body.incidents[0].inbox_id);
  const again = await api('/api/desk-health', body, { panel: false });
  assert.equal(again.body.incidents.length, 0, 'an incident is delivered once');
  assert.equal((await api('/api/desk-health', { host: 'bad host!' }, { panel: false })).status, 400);
  const v = (await api('/api/one/desktop')).body;
  assert.equal(v.connected, false);
  assert.equal(v.desktops.length, 1);
  assert.equal(v.desktops[0].host, 'desk-pc');
  assert.equal(v.desktops[0].up, true);
  assert.equal(v.desktops[0].rendererMB, 312.4);
  assert.equal(v.desktops[0].state, 'dot');
  assert.doesNotMatch(JSON.stringify(v), /secret/);
  const st = (await api('/api/state', undefined, { panel: false })).body;
  assert.match(JSON.stringify(st), /Kriya Desktop on desk-pc: renderer hung 15 s/);
});

test('the settings no longer list desktop pairing as missing', async () => {
  const s = (await api('/api/one/state')).body;
  assert.ok(!s.deferred.some((d: string) => /desktop/.test(d)), s.deferred.join(', '));
});

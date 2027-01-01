import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// Kriya One's webhook triggers (server/onehooks.ts): POST /hooks/<au_…> with the automation's secret starts it; a
// wrong or missing secret is refused and counted; the settings pick the public address (off, Tailscale Funnel, own
// URL) and show each webhook's URL and, on request, its secret. deploy/one/kriya-native.sh funnel on|off turns the
// Funnel on with a fake tailscale CLI (by explicit path), and reports back through server/onereach-cli.ts.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onehooks-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const CODE = 'HOOK-0001';
const MASTER_TOKEN = 'master-token-for-the-test-0123456789';
let proc: ChildProcess | null = null;
let out = '';
let cookie = '';
let token = '';

async function start() {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    KRIYA_ONE_SETUP_CODE: CODE,
    KRIYA_ONE_URL: BASE,
    UPA_HOME: HOME, ...ownHome(HOME),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_CLAUDE_BIN: '/bin/false',
    UPA_TMUX_SOCKET: `upa-test-onehooks-${PORT}`,
  };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_BUSINESS_BRAND_DIR', 'UPA_AGENT_NAME', 'UPA_LAUNCHPAD_URL', 'KRIYA_ONE_CONTAINER', 'UPA_SHARED_DIR']) delete env[k];
  const s = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  out = '';
  s.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    s.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    s.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  proc = s;
}
function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http
      .get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve(s));
      })
      .on('error', reject),
  );
}
async function api(p: string, body?: unknown, o: { method?: string; panel?: boolean } = {}) {
  const method = o.method ?? (body === undefined ? 'GET' : 'POST');
  const headers: Record<string, string> = { ...(cookie ? { cookie } : {}), ...(o.panel !== false && token ? { 'x-upa-panel': token } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
}
// The master's verbs (automation_create, automation_history), with the master session's token seeded in state.json.
const verb = async (name: string, body: unknown) => (await fetch(`${BASE}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
const inbound = (b: { op: string; id?: string; input?: Record<string, unknown> }) => (b.op === 'create' ? verb('automation_create', b.input) : verb('automation_history', { id: b.id }));
const hook = (id: string, o: { token?: string; body?: string; type?: string; method?: string; via?: 'header' | 'bearer' | 'query'; path?: string } = {}) => {
  const headers: Record<string, string> = { 'content-type': o.type ?? 'application/json' };
  let q = '';
  if (o.token !== undefined) {
    if ((o.via ?? 'header') === 'header') headers['x-kriya-token'] = o.token;
    else if (o.via === 'bearer') headers.authorization = `Bearer ${o.token}`;
    else q = `?token=${encodeURIComponent(o.token)}`;
  }
  return fetch(`${BASE}${o.path ?? `/hooks/${id}`}${q}`, { method: o.method ?? 'POST', headers, body: o.method === 'GET' ? undefined : (o.body ?? '{"order":42}') });
};

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER_TOKEN, configHash: null, turn: null } } }));
  await start();
  token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code: CODE, password: 'webhook test password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = (r.set ?? '').split(';')[0]!;
  token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  assert.equal((await api('/api/one/brand', { name: 'Hooky', org: '' })).status, 200);
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
});
after(async () => {
  const s = proc;
  if (s) await new Promise<void>((r) => (s.once('exit', () => r()), s.kill()));
  spawnSync('tmux', ['-L', `upa-test-onehooks-${PORT}`, 'kill-server']);
});

let id = '';
let secret = '';

test('a webhook automation: its URL in the settings; the secret only on request, from the settings page', async () => {
  const a = await inbound({ op: 'create', input: { name: 'New order', trigger: { type: 'webhook' }, task: null } });
  id = a.id ?? a.automation?.id;
  assert.match(id, /^au_[a-f0-9]{10}$/, JSON.stringify(a));
  const v = (await api('/api/one/state')).body;
  const mine = v.automations.find((x: any) => x.id === id);
  assert.equal(mine.webhook.url, `${BASE}/hooks/${id}`);
  assert.equal(mine.webhook.public, false);
  assert.deepEqual({ mode: v.hooks.mode, base: v.hooks.base }, { mode: 'off', base: null });
  assert.doesNotMatch(JSON.stringify(v), /"secret"/);
  assert.equal((await api(`/api/one/automations/${id}/secret`, {}, { panel: false })).status, 403);
  const s = await api(`/api/one/automations/${id}/secret`, {});
  assert.equal(s.status, 200);
  secret = s.body.secret;
  assert.ok(secret.length >= 24);
  assert.ok(mine.webhook.tokenHint.endsWith(secret.slice(-4)));
});

test('the right secret starts it (header, bearer or ?token); a wrong or missing one is refused', async () => {
  let r = await hook(id, { token: secret });
  assert.equal(r.status, 202);
  const j = (await r.json()) as any;
  assert.match(j.run_id, /^ar[a-z0-9]+$/);
  assert.equal(j.status, 'done'); // a notification-only automation: done at once with the payload
  assert.equal((await hook(id, { token: secret, via: 'bearer', body: 'order=43', type: 'application/x-www-form-urlencoded' })).status, 202);
  assert.equal((await hook(id, { token: secret, via: 'query' })).status, 202);
  assert.equal((await hook(id, { token: secret, path: `/hooks/automations/hooky/${id}` })).status, 202);
  const runs = (await inbound({ op: 'history', id })).runs;
  assert.equal(runs.filter((x: any) => x.source === 'webhook').length, 4);
  // The history gives the payload as text (form fields became an object).
  assert.ok(runs.some((x: any) => x.payload === '{"order":"43"}'), JSON.stringify(runs.map((x: any) => x.payload)));
  // Refused: wrong secret, no secret, another id, GET, a bad shape. None of them ran.
  assert.equal((await hook(id, { token: 'wrong-secret-wrong-secret' })).status, 401);
  assert.equal((await hook(id)).status, 401);
  assert.equal((await hook('au_0000000000', { token: secret })).status, 404);
  assert.equal((await hook(id, { token: secret, method: 'GET' })).status, 405);
  assert.equal((await hook(id, { token: secret, path: '/hooks/../api/one/state' })).status !== 202, true);
  assert.equal((await hook(id, { token: secret, body: '{not json' })).status, 400);
  assert.equal((await inbound({ op: 'history', id })).runs.filter((x: any) => x.source === 'webhook').length, 4);
  // Not on the canvas origin.
  const viaCanvas = await fetch(`http://127.0.0.1:${PORT + 1}/hooks/${id}`, { method: 'POST', headers: { 'x-kriya-token': secret }, body: '{}' });
  assert.notEqual(viaCanvas.status, 202);
});

test('a new secret: the old one stops working', async () => {
  const r = await api(`/api/one/automations/${id}/rotate`, {});
  assert.equal(r.status, 200);
  assert.notEqual(r.body.secret, secret);
  assert.equal((await hook(id, { token: secret })).status, 401);
  secret = r.body.secret;
  assert.equal((await hook(id, { token: secret })).status, 202);
});

test('the webhook address: off, own URL (https only), Funnel (public once kriya-native.sh reports it)', async () => {
  assert.equal((await api('/api/one/hooks', { mode: 'url', url: 'http://hooks.example.com' })).status, 400);
  assert.equal((await api('/api/one/hooks', { mode: 'url', url: 'https://hooks.example.com/k?x=1' })).status, 400);
  assert.equal((await api('/api/one/hooks', { mode: 'url', url: 'https://hooks.example.com/k/' }, { panel: false })).status, 403);
  let v = (await api('/api/one/hooks', { mode: 'url', url: 'https://hooks.example.com/k/' })).body;
  assert.equal(v.hooks.base, 'https://hooks.example.com/k');
  assert.equal(v.automations.find((x: any) => x.id === id).webhook.url, `https://hooks.example.com/k/${id}`);
  v = (await api('/api/one/hooks', { mode: 'funnel' })).body;
  assert.equal(v.hooks.base, null, 'not public until the host turned the Funnel on');
  assert.equal(v.automations.find((x: any) => x.id === id).webhook.public, false);

  // deploy/one/kriya-native.sh funnel with a fake tailscale, by explicit path (nothing real is touched). Its instance
  // folder's agent/ is this server's UPA_HOME (a link), as an installed Kriya One's is.
  const log = path.join(ROOT, 'ts.log');
  const fakeTs = path.join(ROOT, 'fake-tailscale');
  fs.writeFileSync(fakeTs, `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\ncase "$1" in\n  status) printf '{\\n  "BackendState": "Running",\\n  "Self": {\\n    "ID": "n1",\\n    "DNSName": "box.tail1234.ts.net.",\\n    "Online": true\\n  }\\n}\\n' ;;\n  funnel) [ -n "$FAIL" ] && { echo "Funnel not available; visit https://login.tailscale.com/f/funnel"; exit 1; }; echo ok ;;\nesac\n`, { mode: 0o755 });
  const data = path.join(ROOT, 'kriya-data');
  fs.mkdirSync(path.join(data, 'hooky'), { recursive: true });
  fs.symlinkSync(HOME, path.join(data, 'hooky', 'agent'));
  const reach = (args: string[], extra: Record<string, string> = {}) => spawnSync('sh', [path.join(REPO, 'deploy/one/kriya-native.sh'), ...args, '--name', 'hooky', '--data', data, '--port', String(PORT), '--app-root', REPO], { env: { ...process.env, KRIYA_NODE_BIN: process.execPath, KRIYA_TAILSCALE: fakeTs, ...extra }, encoding: 'utf8' }); // KRIYA_NODE_BIN: no Node download mid-test
  // A failure is reported to the settings page too.
  let r = reach(['funnel', 'on'], { FAIL: '1' });
  assert.notEqual(r.status, 0);
  v = (await api('/api/one/state')).body;
  assert.match(v.hooks.funnel.error, /Funnel not available/);
  r = reach(['funnel', 'on']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(fs.readFileSync(log, 'utf8'), new RegExp(`funnel --yes --bg --https=10000 --set-path=/kriya-hooky/hooks http://127\\.0\\.0\\.1:${PORT}/hooks`));
  v = (await api('/api/one/state')).body;
  assert.equal(v.hooks.base, 'https://box.tail1234.ts.net:10000/kriya-hooky/hooks');
  assert.equal(v.automations.find((x: any) => x.id === id).webhook.url, `https://box.tail1234.ts.net:10000/kriya-hooky/hooks/${id}`);
  assert.equal(v.automations.find((x: any) => x.id === id).webhook.public, true);
  // Only the server's user can report: the file is its own, 0600.
  assert.equal(fs.statSync(path.join(HOME, '.one', 'reach-host.json')).mode & 0o777, 0o600);
  assert.equal(reach(['funnel', 'on'], { KRIYA_FUNNEL_PORT: '8080' }).status, 1, 'Funnel serves only 443, 8443, 10000');
  r = reach(['funnel', 'off']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(log, 'utf8'), /funnel --yes --https=10000 --set-path=\/kriya-hooky\/hooks off/);
  assert.equal((await api('/api/one/state')).body.hooks.base, null);
  // The plan kriya-native.sh reads never carries a secret.
  const plan = spawnSync(process.execPath, [path.join(REPO, 'server', 'onereach-cli.ts'), 'plan'], { env: { ...process.env, UPA_HOME: HOME }, encoding: 'utf8' });
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /"hooks":\{"mode":"funnel"/);
});

test('too many bad calls from one address: 429', async () => {
  let last = 0;
  for (let i = 0; i < 25; i++) last = (await hook(id, { token: `bad-${i}-xxxxxxxxxxxxxxxxxxxx` })).status;
  assert.equal(last, 429);
  assert.ok(!(await api('/api/one/state')).body.deferred.some((d: string) => /webhook/i.test(d)));
});

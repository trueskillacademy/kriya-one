import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { hashToken, newDeviceToken } from '../server/devices.ts';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

const FAKE_PHONE = '../tools/android-device/test/fake-phone.mjs';
const { fakePhone } = await import(FAKE_PHONE);

// Kriya One's phones (server/onephones.ts, KRIYA_MODE=one): the real server, set up over HTTP as web/one.js does,
// with the stub master and a fake speech server. A phone is paired in Settings → Phone (a QR code of
// kriya://setup?server=<https address>&token=upad_…), then the test speaks the Kriya app's protocol exactly as the
// app does (kriya-android SetupActivity / Launchpad.kt / SessionClient.kt): GET /api/brand, GET /api/device/agents
// with the token, the voice session with `Authorization: Bearer`, a typed message and its reply, a spoken take, a
// background update with an approval decided from the phone, a phone action; a phone bridge links over
// /api/device/phone-link (tools/android-device/test/fake-phone.mjs) and phone_link drives it; revoking cuts all of it.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-one-phone-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-onephone-${PORT}`;
const PASSWORD = 'phone pairing password';
const MASTER = 'one-phone-master-token';
const ADDRESS = 'https://desk.example-tailnet.ts.net';

const speechHits: string[] = [];
const speech = http.createServer((req, res) => {
  speechHits.push(`${req.method} ${req.url}`);
  if (req.url === '/health') return void res.writeHead(200).end('ok');
  if (req.url === '/v1/tts' && req.method === 'POST') {
    req.resume();
    return void req.on('end', () => res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(Buffer.from('MP3:fake')));
  }
  if (req.url === '/v1/transcribe' && req.method === 'POST') {
    req.resume();
    return void req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"what is on my list today"}'));
  }
  res.writeHead(404).end();
});
await new Promise<void>((r) => speech.listen(0, '127.0.0.1', () => r()));
const SPEECH = `http://127.0.0.1:${(speech.address() as { port: number }).port}`;

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let panel = '';

async function start() {
  out = '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    UPA_HOME: HOME, ...ownHome(HOME),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_STUB_MASTER: '1',
    UPA_STUB_DELAY_MS: '100',
    UPA_TOOLS: 'none',
    UPA_TMUX_SOCKET: SOCKET,
    UPA_ACTION_TIMEOUT_MS: '3000',
  };
  for (const k of ['UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_BUSINESS_BRAND_DIR', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_DEVICES_FILE', 'UPA_PEERS_FILE', 'KRIYA_ONE_PAIR_MS']) delete env[k];
  const s = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  s.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    s.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
    s.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  server = s;
}
async function stop() {
  if (!server) return;
  const s = server;
  server = null;
  await new Promise<void>((r) => (s.once('exit', () => r()), s.kill()));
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
async function api(p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', usePanel = true) {
  const headers: Record<string, string> = { ...(cookie ? { cookie } : {}), ...(usePanel && panel ? { 'x-upa-panel': panel } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
  const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
}
const freshPanel = async () => (panel = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`timed out: ${what}`);
}

// ---- the Kriya app's side, as kriya-android does it ----

/** The app's HTTP calls with the device token (Launchpad.kt deviceAgents, the voice upload). */
const device = (p: string, token: string | null) => fetch(BASE + p, { headers: token ? { authorization: `Bearer ${token}` } : {} });

type Ev = Record<string, any> & { type: string };
/** SessionClient.kt: the voice session, the token as a bearer header (OkHttp). */
class App {
  ws: WebSocket;
  events: Ev[] = [];
  closed: Promise<number>;
  opened: Promise<void>;
  private head: Ev | null = null;
  private waiters: { pred: (e: Ev) => boolean; resolve: (e: Ev) => void }[] = [];
  constructor(token: string, config: Record<string, unknown> = {}) {
    this.ws = new (WebSocket as any)(`ws://127.0.0.1:${PORT}/api/voice/session`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.binaryType = 'arraybuffer';
    this.opened = new Promise((resolve, reject) => {
      this.ws.onopen = () => (this.send({ type: 'config', reply_format: 'mp3', ...config }), resolve());
      this.ws.onerror = () => reject(new Error('websocket error'));
    });
    this.closed = new Promise((r) => this.ws.addEventListener('close', (e) => r((e as CloseEvent).code)));
    this.ws.onmessage = (m) => {
      if (typeof m.data !== 'string') {
        const ev = this.head!;
        this.head = null;
        return this.push({ ...ev, bytes: (m.data as ArrayBuffer).byteLength });
      }
      const ev = JSON.parse(m.data) as Ev;
      if (ev.audio) this.head = ev;
      else this.push(ev);
    };
  }
  private push(ev: Ev) {
    this.events.push(ev);
    for (const w of [...this.waiters]) if (w.pred(ev)) (this.waiters.splice(this.waiters.indexOf(w), 1), w.resolve(ev));
  }
  send(m: object | Buffer) {
    this.ws.send(Buffer.isBuffer(m) ? m : JSON.stringify(m));
  }
  wait(pred: (e: Ev) => boolean, ms = 8000): Promise<Ev> {
    const seen = this.events.find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout; events so far: ${this.events.map((e) => e.type).join(' ')}`)), ms);
      this.waiters.push({ pred, resolve: (e) => (clearTimeout(timer), resolve(e)) });
    });
  }
  close() {
    this.ws.close();
  }
}

/** The upgrade's HTTP answer (a refused one). */
function rawUpgrade(pathname: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } }); // gitleaks:allow (a test value, not a secret)
    req.on('upgrade', (res, socket) => (socket.destroy(), resolve(res.statusCode!)));
    req.on('response', (res) => (res.resume(), resolve(res.statusCode!)));
    req.on('error', reject);
    req.end();
  });
}

const verb = async (name: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  return { status: r.status, body: (await r.json()) as any };
};

before(async () => {
  // The master's session token, as the real master has one (verbs over /api/agent/…: phone_action).
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER, configHash: null, turn: null } } }));
  await start();
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  await freshPanel();
  assert.equal((await api('/api/one/setup/password', { code, password: PASSWORD })).status, 200);
  await freshPanel();
  assert.equal((await api('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' })).status, 200);
  assert.equal((await api('/api/one/voice', { mode: 'servers', asr: { url: SPEECH }, tts: { url: SPEECH } })).status, 200);
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
});
after(async () => {
  await stop();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  speech.close();
});

let TOKEN = '';
let PHONE_ID = '';

test('pairing needs the https address the phone uses; the QR code is kriya://setup with the server and a token', async () => {
  const st = (await api('/api/one/state')).body;
  assert.deepEqual(st.phones, { address: null, phones: [] });
  assert.ok(!st.deferred.some((d: string) => /phone/.test(d)), 'phone pairing is no longer deferred');
  assert.equal((await api('/api/one/phones', { name: 'Pixel 8' })).status, 409, 'no address yet');
  assert.equal((await api('/api/one/phones/address', { address: 'http://pc.local:8810' })).status, 400);
  assert.equal((await api('/api/one/phones/address', { address: 'https://desk.example/x' })).status, 400);
  assert.equal((await api('/api/one/phones/address', { address: ADDRESS + '/' }, 'POST', false)).status, 403, 'only the settings page itself');
  const a = await api('/api/one/phones/address', { address: 'desk.example-tailnet.ts.net' });
  assert.equal(a.body.address, ADDRESS);
  const p = await api('/api/one/phones', { name: 'Pixel 8' });
  assert.equal(p.status, 200);
  TOKEN = p.body.token;
  PHONE_ID = p.body.device.id;
  assert.match(TOKEN, /^upad_[\w-]{40,}$/);
  const link = new URL(p.body.link);
  assert.equal(link.protocol, 'kriya:');
  assert.equal(link.host, 'setup');
  assert.equal(link.searchParams.get('server'), ADDRESS);
  assert.equal(link.searchParams.get('token'), TOKEN);
  assert.equal(p.body.bridge, `kriya-host phone-bridge install --url ${ADDRESS} --token ${TOKEN}`);
  assert.equal(p.body.device.pending, true);
  assert.ok(Date.parse(p.body.expiresAt) - Date.now() > 14 * 60_000);
  // Only its hash is kept, in the server's own folder (0600), never in the state the page reads again.
  const file = path.join(HOME, '.one', 'phones.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const saved = fs.readFileSync(file, 'utf8');
  assert.ok(!saved.includes(TOKEN));
  assert.ok(saved.includes(hashToken(TOKEN)));
  assert.ok(!JSON.stringify((await api('/api/one/state')).body).includes(TOKEN));
  assert.equal((await api('/api/one/phones')).body.phones[0].name, 'Pixel 8');
});

test('the app’s setup: the brand, then this assistant from /api/device/agents with the token; the phone is claimed', async () => {
  const brand = await fetch(`${BASE}/api/brand`);
  assert.equal(brand.status, 200);
  const b = (await brand.json()) as any;
  assert.equal(b.name, 'Asha');
  // What the app's BrandInfo.parse needs (kriya-android Brand.kt): product "Kriya" (else "not a Kriya server"), logos.
  assert.equal(b.product, 'Kriya');
  assert.deepEqual([b.logo.light, b.logo.dark], ['/brand/logo/light', '/brand/logo/dark']);
  assert.equal((await fetch(`${BASE}/brand/logo/light`)).status, 200);
  const none = await device('/api/device/agents', null);
  assert.equal(none.status, 401);
  const bad = await device('/api/device/agents', newDeviceToken());
  assert.equal(bad.status, 401);
  // The app tells a revoked token from "not a launchpad" by these words (Launchpad.kt).
  assert.match(await bad.text(), /device token/);
  const r = await device('/api/device/agents', TOKEN);
  assert.equal(r.status, 200);
  const j = (await r.json()) as any;
  assert.equal(j.agents.length, 1);
  assert.deepEqual({ name: j.agents[0].name, status: j.agents[0].status, url: j.agents[0].url, mine: j.agents[0].mine }, { name: 'Asha', status: 'running', url: ADDRESS, mine: true });
  assert.equal(j.active, j.agents[0].id);
  const ph = (await api('/api/one/phones')).body.phones[0];
  assert.equal(ph.pending, false);
  assert.ok(ph.claimedAt && ph.lastSeen);
});

test('chat from the phone: a typed message gets its reply; a spoken take is transcribed and answered with audio', async () => {
  const app = new App(TOKEN);
  await app.opened;
  const hello = await app.wait((e) => e.type === 'hello');
  assert.deepEqual(hello.device, { id: PHONE_ID, name: 'Pixel 8' });
  assert.equal(hello.agent.name, 'Asha');
  assert.equal((await until('app connected', async () => (await api('/api/one/phones')).body.phones[0].app && true)), true);
  app.send({ type: 'text', text: 'hello from the phone' });
  const reply = await app.wait((e) => e.type === 'reply');
  assert.match(reply.text, /stub master/);
  await app.wait((e) => e.type === 'done' && e.turn === reply.turn);
  // A spoken take: 16 kHz PCM, as the app's Recorder sends it.
  app.send({ type: 'start', format: 'pcm16', rate: 16000 });
  for (let i = 0; i < 5; i++) app.send(Buffer.alloc(3200, 1));
  app.send({ type: 'stop' });
  const heard = await app.wait((e) => e.type === 'transcript' && e.turn !== reply.turn);
  assert.equal(heard.text, 'what is on my list today');
  const said = await app.wait((e) => e.type === 'reply' && e.turn === heard.turn);
  assert.match(said.say, /You said: what is on my list today/);
  const part = await app.wait((e) => e.type === 'reply_part' && e.turn === heard.turn && e.bytes > 0);
  assert.ok(part.bytes > 0);
  assert.ok(speechHits.some((h) => h.startsWith('POST /v1/transcribe')) && speechHits.some((h) => h.startsWith('POST /v1/tts')));
  // The chat in the panel has them too.
  const chat = (await api('/api/state')).body.chat as any[];
  assert.ok(chat.some((m) => m.role === 'user' && m.text === 'hello from the phone'));
  app.close();
});

test('approvals on the phone: one asked for in the panel reaches the phone, which decides it', async () => {
  const app = new App(TOKEN, { reply_window: 0 });
  await app.opened;
  await app.wait((e) => e.type === 'hello');
  await sleep(300);
  assert.equal((await api('/api/chat', { text: 'publish the weekend post' })).status, 200);
  const ap = await app.wait((e) => e.type === 'approval_pending', 10_000);
  assert.equal(ap.title, 'Publish the weekend post');
  assert.equal((await api('/api/state')).body.approvals.filter((a: any) => a.status === 'pending').length, 1);
  // The app's Approve (Protocol.kt answer): decided, and the master hears it.
  app.send({ type: 'answer', id: ap.id, decision: 'approve' });
  const answered = await app.wait((e) => e.type === 'answered');
  assert.deepEqual([answered.id, answered.decision], [ap.id, 'approve']);
  await until('approval decided', async () => ((await api('/api/state')).body.approvals as any[]).every((a) => a.id !== ap.id || a.status !== 'pending'));
  await app.wait((e) => e.type === 'reply' && /Approved, publishing it now/.test(e.say ?? e.text ?? ''), 10_000);
  app.close();
});

test('a notification on the phone: an automation that ran by itself is an update; acked, it clears', async () => {
  const app = new App(TOKEN, { reply_window: 0 });
  await app.opened;
  await app.wait((e) => e.type === 'hello');
  await sleep(300);
  // An automation with no job (task null: it only notifies), run now from Kriya One settings: nobody asked for it.
  const made = await verb('automation_create', { name: 'Gold check', when: 'every day 10:00', task: null });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const id = made.body.id ?? made.body.automation?.id;
  assert.equal((await api(`/api/one/automations/${id}/run`, {})).status, 200);
  const u = await app.wait((e) => e.type === 'update', 10_000);
  assert.equal(u.title, 'Asha');
  assert.match(u.source, /Gold check/);
  assert.ok(u.text);
  app.send({ type: 'update_ack', ids: [u.id] });
  assert.deepEqual((await app.wait((e) => e.type === 'update_cleared')).ids, [u.id]);
  app.close();
});

test('a phone action from the master goes to the app on the phone', async () => {
  const app = new App(TOKEN, { actions: ['alarm', 'timer', 'reminder', 'call', 'message', 'open_app'] });
  await app.opened;
  await app.wait((e) => e.type === 'hello');
  await sleep(150);
  const pending = verb('phone_action', { action: 'alarm', params: { time: '06:30', label: 'Gym' } });
  const a = await app.wait((e) => e.type === 'action').catch(async (e) => { throw new Error(`${e.message}; the verb: ${JSON.stringify(await pending)}`); });
  assert.equal(a.action, 'alarm');
  app.send({ type: 'action_result', id: a.id, status: 'done', say: 'Alarm set for 6:30.' });
  const r = await pending;
  assert.equal(r.body.ok, true);
  assert.equal(r.body.device, 'Pixel 8');
  assert.equal(r.body.say, 'Alarm set for 6:30.');
  app.close();
});

test('a phone bridge links to Kriya One and phone_link drives it (device_* verbs)', async () => {
  const p = await api('/api/one/phones', { name: 'Phone via desk' });
  const bridgeToken = p.body.token;
  assert.equal(await rawUpgrade('/api/device/phone-link', { authorization: `Bearer ${newDeviceToken()}`, 'sec-websocket-protocol': 'kriya-phone-link.v1' }), 401);
  const ph = fakePhone({ url: BASE, token: bridgeToken, bridge: { state: 'connected', line: 'connected over USB' } });
  try {
    await ph.ready;
    assert.equal(ph.welcome.phone.id, p.body.device.id);
    const row = await until('the bridge shows', async () => (await api('/api/one/phones')).body.phones.find((x: any) => x.id === p.body.device.id && x.link));
    assert.equal(row.link.kind, 'bridge');
    assert.equal(row.pending, false);
    assert.equal(row.link.bridge.line, 'connected over USB');
    // The verb the android-device tool calls (tools only; over the master's token it isn't listed, so in-process
    // tests in onephones.test.ts call it directly). Here: the agent-mode switch from the settings page.
    const off = await api(`/api/one/phones/${p.body.device.id}/agent-mode`, { on: false });
    assert.equal(off.status, 200);
    await ph.next((e: any) => e.kind === 'agent_mode' && e.on === false);
  } finally {
    ph.close();
  }
});

test('revoking a phone cuts its voice session at once; its token stops working', async () => {
  const app = new App(TOKEN);
  await app.opened;
  await app.wait((e) => e.type === 'hello');
  assert.equal((await api(`/api/one/phones/${PHONE_ID}`, undefined, 'DELETE')).status, 200);
  assert.equal(await app.closed, 4401);
  assert.equal((await device('/api/device/agents', TOKEN)).status, 401);
  assert.equal(await rawUpgrade('/api/voice/session', { authorization: `Bearer ${TOKEN}` }), 401);
  assert.equal((await api(`/api/one/phones/${PHONE_ID}`, undefined, 'DELETE')).status, 404);
  assert.ok(!(await api('/api/one/phones')).body.phones.some((x: any) => x.id === PHONE_ID));
});

test('only Kriya One’s own paired phones: a token planted in state/devices.json is not taken', async () => {
  const planted = newDeviceToken();
  fs.writeFileSync(path.join(HOME, 'state', 'devices.json'), JSON.stringify({ devices: [{ id: 'dbad00001', name: 'planted', hash: hashToken(planted), createdAt: new Date().toISOString() }] }));
  assert.equal((await device('/api/device/agents', planted)).status, 401);
  assert.equal(await rawUpgrade('/api/voice/session', { authorization: `Bearer ${planted}` }), 401);
});

test('phones survive a restart', async () => {
  const before = (await api('/api/one/phones')).body;
  await stop();
  await start();
  const r = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  await freshPanel();
  const now = (await api('/api/one/phones')).body;
  assert.equal(now.address, ADDRESS);
  assert.deepEqual(now.phones.map((x: any) => x.id), before.phones.map((x: any) => x.id));
});

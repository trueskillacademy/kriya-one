// Kriya One's developer terminal (server/devterm.ts, 0.4.17 DEVTERM): ⋯ → Terminal, a real shell in the container
// without the command jail, for the owner only. Against the real server (KRIYA_MODE=one): who may open it (the
// owner's own panel: cookie + panel token + the panel's own Origin) and who may not (no cookie, a canvas page's token
// or origin, the assistant's and a worker's session tokens, a device token, the setting off, the warning not yet
// seen); then a shell that runs, resizes, logs "developer terminal opened/closed" and closes when idle.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-devterm-');
const HOME = path.join(ROOT, 'agent');
const SHELL_HOME = path.join(ROOT, 'home');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const CANVAS_ORIGIN = `http://127.0.0.1:${PORT + 1}`;
const SOCKET = `upa-test-devterm-${PORT}`;
const PASSWORD = 'developer terminal password';
const MASTER_TOKEN = 'devterm-master-session-token';
const WORKER_TOKEN = 'devterm-worker-session-token';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let server: ChildProcess;
let out = '';
let cookie = '';
let panel = '';

const api = async (p: string, body?: unknown, o: { auth?: boolean; panel?: boolean; headers?: Record<string, string> } = {}) => {
  const r = await fetch(BASE + p, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(o.auth === false ? {} : { cookie }), ...(o.panel === false ? {} : { 'x-upa-panel': panel }), ...(o.headers ?? {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const t = await r.text();
  let j: any = null;
  try {
    j = JSON.parse(t);
  } catch {}
  return { status: r.status, body: j, headers: r.headers };
};

function navigate(p: string, withCookie = true): Promise<{ status: number; location: string; html: string }> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(withCookie && cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve({ status: r.statusCode ?? 0, location: String(r.headers.location ?? ''), html: s }));
    }).on('error', reject));
}
const newPanelToken = async () => (await navigate('/')).html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';

// ---------------------------------------------------------------- a small WebSocket client (any headers, like curl)

class Term {
  out = '';
  msgs: any[] = [];
  closed: number | null = null;
  private buf = Buffer.alloc(0);
  private sock: net.Socket;
  constructor(sock: net.Socket, head: Buffer) {
    this.sock = sock;
    sock.on('data', (d) => this.read(d));
    sock.on('close', () => (this.closed ??= 1006));
    if (head.length) this.read(head);
  }
  private read(d: Buffer) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      if (this.buf.length < 2) return;
      const op = this.buf[0]! & 0x0f;
      let len = this.buf[1]! & 0x7f;
      let at = 2;
      if (len === 126) (len = this.buf.readUInt16BE(2)), (at = 4);
      else if (len === 127) (len = Number(this.buf.readBigUInt64BE(2))), (at = 10);
      if (this.buf.length < at + len) return;
      const payload = this.buf.subarray(at, at + len);
      this.buf = this.buf.subarray(at + len);
      if (op === 2) this.out += payload.toString('utf8');
      else if (op === 1) this.msgs.push(JSON.parse(payload.toString('utf8')));
      else if (op === 8) this.closed = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      else if (op === 9) this.frame(0xa, payload);
    }
  }
  private frame(op: number, data: Buffer) {
    const mask = crypto.randomBytes(4);
    const head = data.length < 126 ? Buffer.from([0x80 | op, 0x80 | data.length]) : Buffer.from([0x80 | op, 0x80 | 126, data.length >> 8, data.length & 255]);
    const body = Buffer.from(data.map((b, i) => b ^ mask[i % 4]!));
    this.sock.write(Buffer.concat([head, mask, body]));
  }
  send(m: object) {
    this.frame(1, Buffer.from(JSON.stringify(m)));
  }
  type(s: string) {
    this.send({ i: s });
  }
  async until(what: string, pred: () => boolean, ms = 8000) {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}; output so far: ${JSON.stringify(this.out.slice(-600))} msgs ${JSON.stringify(this.msgs)}`);
      await sleep(25);
    }
  }
  close() {
    this.frame(8, Buffer.from([0x03, 0xe8]));
  }
}

type Opened = { status: number; error?: string; term?: Term };
function wsOpen(p: string, headers: Record<string, string> = {}, port = PORT): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), ...headers } });
    req.on('upgrade', (_res, sock, head) => resolve({ status: 101, term: new Term(sock, head) }));
    req.on('response', (res) => {
      let s = '';
      res.on('data', (c) => (s += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, error: (() => { try { return JSON.parse(s).error; } catch { return s; } })() }));
    });
    req.on('error', reject);
    req.end();
  });
}
/** The owner's own panel opening the terminal: the cookie, a panel token, the panel's own Origin. */
const ownerHeaders = (o: Partial<{ cookie: string; origin: string }> = {}) => ({ cookie: o.cookie ?? cookie, origin: o.origin ?? ORIGIN });
const wsPath = (token = panel) => `/api/devterm/ws?panel=${token}&cols=100&rows=30`;
const auditLines = () => {
  try {
    return fs.readFileSync(path.join(HOME, 'state', 'guard-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
/** A canvas page's token, as the server mints it for the owner opening the page (the assistant made the page). */
async function canvasToken(title: string): Promise<string> {
  const r = await (await fetch(`${BASE}/api/agent/canvas_show`, { method: 'POST', headers: { authorization: `Bearer ${MASTER_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ title, html: '<h1>hi</h1>' }) })).json();
  assert.ok(r.item_id, `canvas_show: ${JSON.stringify(r)}`);
  const loc = (await navigate(`/canvas/${r.item_id}/v1/index.html`)).location;
  const t = loc.match(/\/_c\/([\w-]{32})\//)?.[1];
  assert.ok(t, `a canvas token: ${loc}`);
  return t!;
}
const termAudit = () => auditLines().filter((e) => e.kind === 'terminal');

before(async () => {
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.mkdirSync(SHELL_HOME, { recursive: true });
  // The assistant's session and a worker's, with their bearer tokens (what their tools and MCP servers hold).
  const ago = new Date(Date.now() - 5 * 60_000).toISOString();
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({
    sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: MASTER_TOKEN, configHash: null, turn: null }, 'w-w1': { sessionId: '00000000-0000-4000-8000-000000000001', token: WORKER_TOKEN, configHash: null, turn: null } },
    workers: [{ id: 'w1', name: 'helper', task: 'help', approach: '', verification: '', folder: path.join(ROOT, 'wk'), model: 'sonnet', effort: 'medium', tools: [], extraDirs: [], status: 'done', progress: [], result: null, pending: [], briefSent: true, nudges: 0, createdAt: ago, finishedAt: ago }],
  }));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', HOME: SHELL_HOME, UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_SHARED_DIR: path.join(ROOT, 'shared'), UPA_DEVTERM_IDLE_MIN: '0.1' });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const setupToken = (await navigate('/setup', false)).html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(`${BASE}/api/one/setup/password`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': setupToken }, body: JSON.stringify({ code, password: PASSWORD }) });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  panel = setupToken;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  panel = await newPanelToken();
  assert.ok(panel, 'a panel token for the signed-in owner');
});

after(async () => {
  if (server) await new Promise<void>((r) => (server.once('exit', () => r()), server.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('GET /api/devterm: the owner sees it on (default), warning not yet seen; nobody else sees anything', async () => {
  const r = await api('/api/devterm');
  assert.equal(r.status, 200);
  assert.equal(r.body.enabled, true, 'on by default for the owner');
  assert.equal(r.body.acknowledged, false, 'the warning is shown the first time');
  assert.ok(!('docker' in r.body), 'no Docker socket report: Kriya runs on this computer');
  assert.equal((await api('/api/devterm', undefined, { auth: false })).status, 401, 'signed out');
  // The panel's state says whether the ⋯ menu shows Terminal (web/app/canvas.js).
  const s = await api('/api/state');
  assert.equal(s.body.devterm?.available, true);
});

test('POST /api/devterm (the warning seen, the switch): the panel itself only, never a canvas page', async () => {
  assert.equal((await api('/api/devterm', { acknowledged: true }, { panel: false })).status, 403, 'without the panel token');
  assert.equal((await api('/api/devterm', { acknowledged: true }, { headers: { authorization: `Bearer ${MASTER_TOKEN}` }, auth: false, panel: false })).status, 401, 'the assistant’s token');
  // A canvas page's token (minted for the owner when they open the page) reaches the panel's /api only in its scope.
  const ctok = await canvasToken('A page');
  for (const base of [BASE, CANVAS_ORIGIN]) {
    const r = await fetch(`${base}/_c/${ctok}/api/devterm`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': panel }, body: JSON.stringify({ acknowledged: true }) });
    assert.ok([403, 404].includes(r.status), `a canvas page (${base}): ${r.status}`);
  }
  assert.equal((await api('/api/devterm')).body.acknowledged, false, 'still not seen');
  // Not an assistant setting: settings_list doesn't show it, settings_change doesn't know it.
  const verb = async (name: string, args: unknown) => (await fetch(`${BASE}/api/agent/${name}`, { method: 'POST', headers: { authorization: `Bearer ${MASTER_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })).text();
  const list = await verb('settings_list', {});
  assert.match(list, /codetools\.graphviz/, `the assistant's settings: ${list.slice(0, 200)}`);
  assert.doesNotMatch(list, /devterm|developer terminal/i);
  assert.doesNotMatch(await verb('settings_change', { key: 'devterm.enabled', value: 'on' }), /"ok":\s*true/);
  assert.equal((await api('/api/devterm')).body.enabled, true);
  assert.equal((await api('/api/devterm', { enabled: 'yes' })).status, 400);
});

test('the WebSocket refuses everyone but the owner’s own panel (and the owner until the warning is seen)', async () => {
  const no = async (what: string, o: Opened | Promise<Opened>, status: number | number[]) => {
    const r = await o;
    if (r.term) r.term.close();
    assert.ok((Array.isArray(status) ? status : [status]).includes(r.status), `${what}: ${r.status} ${r.error ?? ''}`);
  };
  await no('signed out', wsOpen(wsPath(), { origin: ORIGIN }), 401);
  await no('the cookie without a panel token', wsOpen('/api/devterm/ws', ownerHeaders()), 403);
  await no('an unknown panel token', wsOpen(wsPath('x'.repeat(32)), ownerHeaders()), 403);
  await no('no Origin (not a browser on the panel)', wsOpen(wsPath(), { cookie }), 403);
  await no('the canvas origin (a canvas page or tool app in the owner’s browser)', wsOpen(wsPath(), ownerHeaders({ origin: CANVAS_ORIGIN })), 403);
  await no('another site', wsOpen(wsPath(), ownerHeaders({ origin: 'http://evil.example' })), 403);
  await no('an opaque origin (a sandboxed page)', wsOpen(wsPath(), ownerHeaders({ origin: 'null' })), [401, 403]);
  // The assistant's, a worker's and a tool's tokens: bearer, query or subprotocol; with or without the Origin.
  for (const [who, t] of [['the assistant', MASTER_TOKEN], ['a worker', WORKER_TOKEN]]) {
    await no(`${who}: bearer`, wsOpen(wsPath(), { authorization: `Bearer ${t}`, origin: ORIGIN }), 401);
    await no(`${who}: ?token=`, wsOpen(`${wsPath()}&token=${t}`, { origin: ORIGIN }), 401);
    await no(`${who}: subprotocol`, wsOpen(wsPath(), { 'sec-websocket-protocol': `upa.token.${t}`, origin: ORIGIN }), 401);
  }
  // A canvas page's token, on either port, with the owner's cookie and a real panel token.
  const ctok = await canvasToken('Another page');
  await no('a canvas token (panel port)', wsOpen(`/_c/${ctok}${wsPath()}`, ownerHeaders({ origin: CANVAS_ORIGIN })), [403, 404]);
  await no('a canvas token (canvas port)', wsOpen(`/_c/${ctok}${wsPath()}`, ownerHeaders({ origin: CANVAS_ORIGIN }), PORT + 1), [403, 404]);
  await no('the canvas port itself', wsOpen(wsPath(), ownerHeaders({ origin: CANVAS_ORIGIN }), PORT + 1), [403, 404]);
  // The owner, before the warning was seen: refused, said plainly.
  const before = await wsOpen(wsPath(), ownerHeaders());
  assert.equal(before.status, 409, `not yet acknowledged: ${before.status} ${before.error}`);
  assert.match(before.error ?? '', /warning/i);
  // Nothing of that opened a shell.
  assert.equal(termAudit().filter((e) => e.result === 'allowed').length, 0);
});

test('the owner opens it: a real shell without the jail, resized, audited; closed on leaving and when idle', { timeout: 60_000 }, async () => {
  assert.equal((await api('/api/devterm', { acknowledged: true })).status, 200);
  assert.equal((await api('/api/devterm')).body.acknowledged, true);
  const o = await wsOpen(wsPath(), ownerHeaders());
  assert.equal(o.status, 101, `opened: ${o.error}`);
  const t = o.term!;
  t.type('echo "sum=$((6*7)) dev=$KRIYA_DEVTERM"; stty size\r');
  await t.until('the command’s output', () => /sum=42 dev=1/.test(t.out) && /\b30 100\b/.test(t.out));
  t.send({ r: [120, 40] });
  t.type('stty size\r');
  await t.until('the new size', () => /\b40 120\b/.test(t.out));
  // No server secret in its environment (scrubbed like the sessions'), and not the jail's shell.
  t.type('env | grep -c "^UPA_PASSWORD=" ; echo "shell=$0"\r');
  await t.until('env check', () => /\b0\r\nshell=/.test(t.out));
  // Native: the user's own shell. SB1's container package folder (PYTHONUSERBASE / PIP_BREAK_SYSTEM_PACKAGES into
  // ~/.packages) went with the container (4ea32fe, def9387): not forced on any more; ~/.packages/bin stays on PATH.
  t.type('echo "pip=[$PIP_BREAK_SYSTEM_PACKAGES] path=$PATH"\r');
  await t.until('package env', () => /pip=\[\] path=\S*\/\.packages\/bin/.test(t.out));
  assert.doesNotMatch(t.out, /kriya-jail/);
  let opened = termAudit().filter((e) => e.action === 'developer terminal opened');
  assert.equal(opened.length, 1, 'one audit line for the open');
  assert.equal(opened[0].result, 'allowed');
  t.close();
  await t.until('closed', () => t.closed !== null);
  for (let i = 0; i < 100 && !termAudit().some((e) => e.action === 'developer terminal closed'); i++) await sleep(50);
  assert.ok(termAudit().some((e) => e.action === 'developer terminal closed'), 'audit: closed');

  // Idle (UPA_DEVTERM_IDLE_MIN=0.1 here: 6 s): nothing typed or printed, then closed with a reason.
  const o2 = await wsOpen(wsPath(), ownerHeaders());
  assert.equal(o2.status, 101);
  await o2.term!.until('idle close', () => o2.term!.closed !== null, 15_000);
  assert.ok(o2.term!.msgs.some((m) => m.closed === 'idle'), `told why: ${JSON.stringify(o2.term!.msgs)}`);
  for (let i = 0; i < 100 && termAudit().filter((e) => e.action === 'developer terminal closed').length < 2; i++) await sleep(50);
  assert.ok(termAudit().some((e) => e.action === 'developer terminal closed' && /idle/.test(e.reason ?? '')), 'audit: closed when idle');
  opened = termAudit().filter((e) => e.action === 'developer terminal opened');
  assert.equal(opened.length, 2);
});

test('the switch off: refused, and an open terminal is closed', { timeout: 30_000 }, async () => {
  const o = await wsOpen(wsPath(), ownerHeaders());
  assert.equal(o.status, 101);
  assert.equal((await api('/api/devterm', { enabled: false })).status, 200);
  await o.term!.until('closed by the switch', () => o.term!.closed !== null);
  const r = await wsOpen(wsPath(), ownerHeaders());
  assert.equal(r.status, 403);
  assert.match(r.error ?? '', /Settings/);
  assert.equal((await api('/api/state')).body.devterm?.available, false, 'no Terminal in the ⋯ menu');
  assert.equal((await api('/api/devterm', { enabled: true })).status, 200);
});

import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
// @ts-expect-error: a plain .mjs fixture
import { start as fakeAnthropic } from './fixtures/fake-anthropic.mjs';

// Kriya One (KRIYA_MODE=one, server/one.ts): one agent, no launchpad. The real server on a fresh home walks the
// first-run setup over HTTP the way web/one.js does: the setup code, the password, the name and brand, the Claude
// sign-in (a fake `claude auth login` in real tmux), the voice servers (a fake speech server) with the Test button,
// secrets, finish; then a restart keeps all of it. The engine step (enginelogin.ts): Codex's device code and API key
// and Antigravity's Google sign-in with the fake CLIs of the harness tests (test/fixtures), the choice, and a switch
// that the next start runs on.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-one-');
const HOME = path.join(ROOT, 'agent');
const CLAUDE_DIR = path.join(ROOT, 'claude');
const CODEX_DIR = path.join(ROOT, 'codex');
const AGY_HOME = path.join(ROOT, 'agyhome');
const FIXTURES = path.join(REPO, 'test', 'fixtures');
const FAKE_CODEX = path.join(ROOT, 'codex.sh');
const FAKE_AGY = path.join(ROOT, 'agy.sh');
fs.writeFileSync(FAKE_CODEX, `#!/bin/sh\nexec "${process.execPath}" "${path.join(FIXTURES, 'fake-codex.mjs')}" "$@"\n`, { mode: 0o755 });
fs.writeFileSync(FAKE_AGY, `#!/bin/sh\nexec "${process.execPath}" "${path.join(FIXTURES, 'fake-agy.mjs')}" "$@"\n`, { mode: 0o755 });
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-one-${PORT}`;
const PASSWORD = 'correct horse battery';
const CODE = 'good-code-0123456789';

// A fake `claude`: `auth login` prints a sign-in URL and waits for the code; the right code writes the credential.
const FAKE = path.join(ROOT, 'fake-claude.mjs');
fs.writeFileSync(
  FAKE,
  `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'logout') { fs.rmSync(path.join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json'), { force: true }); console.log('Successfully logged out.'); process.exit(0); }
if (args[0] !== 'auth' || args[1] !== 'login') { console.log('fake claude: ' + args.join(' ')); setInterval(() => {}, 1000); }
else {
  console.log('Opening browser to sign in…');
  // Claude Code wraps the long URL itself, in lines of its own (not the terminal's wrapping).
  const url = 'https://claude.ai/oauth/authorize?code=true&client_id=fake&response_type=code&state=s' + 'x'.repeat(150);
  console.log("If the browser didn't open, visit:");
  for (let i = 0; i < url.length; i += 80) console.log(url.slice(i, i + 80));
  console.log('');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('Paste code here if prompted > ', (c) => {
    if (c.trim() === ${JSON.stringify(CODE)}) {
      const dir = process.env.CLAUDE_CONFIG_DIR;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, '.credentials.json'), '{"fake":true}');
      console.log('Login successful.');
      process.exit(0);
    }
    console.log('OAuth error: invalid code');
    process.exit(1);
  });
}
`,
  { mode: 0o755 },
);

// A fake speech server in the protocol the agent speaks (server/voice.ts): /health, /v1/tts, /v1/transcribe, /v1/voices.
const speechHits: string[] = [];
const speech = http.createServer((req, res) => {
  speechHits.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`);
  if (req.url === '/health') return void res.writeHead(200).end('ok');
  if (req.url === '/v1/voices') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"voices":[{"id":"aria"}],"default":"aria"}');
  if (req.url === '/v1/tts' && req.method === 'POST') {
    const pcm = Buffer.alloc(16000 * 2);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    return void res.writeHead(200, { 'content-type': 'audio/wav' }).end(Buffer.concat([h, pcm]));
  }
  if (req.url === '/v1/transcribe' && req.method === 'POST') {
    req.resume();
    return void req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"Hello from Kriya One."}'));
  }
  res.writeHead(404).end();
});
await new Promise<void>((r) => speech.listen(0, '127.0.0.1', () => r()));
const SPEECH = `http://127.0.0.1:${(speech.address() as { port: number }).port}`;

// A fake Hugging Face (the voice model mirror's upstream, server/voicemodels.ts): a repo listing and its files.
const HF_FILES: Record<string, Buffer> = { 'config.json': Buffer.from('{"model_type":"moonshine"}'), 'onnx/encoder_model.onnx': Buffer.alloc(4096, 7) };
const hfHits: string[] = [];
const hf = http.createServer((req, res) => {
  hfHits.push(req.url ?? '');
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
  const tree = req.url?.match(/^\/api\/models\/onnx-community\/moonshine-base-ONNX\/tree\/\w+(\/onnx)?$/);
  if (tree) {
    const list = tree[1] ? [{ type: 'file', path: 'onnx/encoder_model.onnx', size: 4096, lfs: { oid: sha(HF_FILES['onnx/encoder_model.onnx']!) } }] : [{ type: 'file', path: 'config.json', size: HF_FILES['config.json']!.length }, { type: 'directory', path: 'onnx', size: 0 }];
    return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(list));
  }
  const f = req.url?.match(/^\/onnx-community\/moonshine-base-ONNX\/resolve\/\w+\/(.+)$/)?.[1];
  if (f && HF_FILES[f]) return void res.writeHead(200).end(HF_FILES[f]);
  res.writeHead(404).end();
});
await new Promise<void>((r) => hf.listen(0, '127.0.0.1', () => r()));
const HF = `http://127.0.0.1:${(hf.address() as { port: number }).port}`;
// A local model behind Anthropic's Messages API (test/fixtures/fake-anthropic.mjs: /v1/models, /v1/messages).
const llm = await fakeAnthropic({ models: ['fake-local', 'fake-big'] });
const LLM = `http://127.0.0.1:${llm.port}`;

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let token = '';

async function start(extra: Record<string, string> = {}) {
  out = '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    UPA_HOME: HOME,
    UPA_HOST: '0.0.0.0', // as in the container: allowed because Kriya One always has a cookie key
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    UPA_CLAUDE_BIN: FAKE,
    CLAUDE_CONFIG_DIR: CLAUDE_DIR,
    UPA_CODEX_BIN: FAKE_CODEX,
    UPA_CODEX_AUTH_DIR: CODEX_DIR,
    UPA_AGY_BIN: FAKE_AGY,
    UPA_AGY_HOME: AGY_HOME,
    UPA_TMUX_SOCKET: SOCKET,
    UPA_VOICE_MODEL_UPSTREAM: HF,
    ...extra,
  };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_MASTER_EFFORT', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_BUSINESS_BRAND_DIR', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_SESSION_USER', 'UPA_LAUNCHPAD_URL']) delete env[k];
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

/** A page as the browser navigates to it (the panel token comes only with a navigation: server/panelauth.ts). */
function navigate(p: string): Promise<{ status: number; location: string | null; html: string }> {
  return new Promise((resolve, reject) =>
    http
      .get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve({ status: r.statusCode ?? 0, location: (r.headers.location as string) ?? null, html: s }));
      })
      .on('error', reject),
  );
}
async function api(p: string, body?: unknown, o: { method?: string; panel?: boolean; raw?: Buffer; type?: string; device?: boolean } = {}) {
  const method = o.method ?? (body === undefined && !o.raw ? 'GET' : 'POST');
  // device: another device, as tailscale serve or a reverse proxy forwards it (server/onethismachine.ts).
  const headers: Record<string, string> = { ...(cookie ? { cookie } : {}), ...(o.panel !== false && token ? { 'x-upa-panel': token } : {}), ...(o.device ? { 'x-forwarded-for': '10.0.0.50' } : {}) };
  if (o.raw) headers['content-type'] = o.type ?? 'application/octet-stream';
  else if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: o.raw ? new Uint8Array(o.raw) : body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  return { status: r.status, set, body: (await r.json().catch(() => null)) as any };
}
async function freshToken(p = '/setup') {
  const page = await navigate(p);
  token = page.html.match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  return page;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`timed out: ${what}`);
}

before(async () => {
  await start();
});
after(async () => {
  await stop();
  spawnSync('tmux', ['-L', 'kriya-signin-' + SOCKET, 'kill-server']);
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  speech.close();
  hf.close();
  await llm.close();
});

let setupCode = '';

test('first run: everything sends the browser to /setup; another device needs the setup code from the log', async () => {
  setupCode = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  assert.match(setupCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/, out);
  const home = await navigate('/');
  assert.equal(home.status, 303);
  assert.equal(home.location, '/setup');
  assert.equal((await api('/api/state')).status, 409);
  const page = await freshToken();
  assert.equal(page.status, 200);
  assert.match(page.html, /<script type="module" src="\/ui\/one\.js">/);
  assert.ok(token, 'the setup page carries a panel token');
  assert.deepEqual((await api('/api/one/status')).body, { mode: 'one', pending: true, codeNeeded: false, setupDone: false, signedIn: false, engine: 'claude', appInstalled: false, appName: 'Kriya One' });
  assert.equal((await api('/api/one/status', undefined, { device: true })).body.codeNeeded, true);
  assert.match(out, /setup code: [A-Z0-9-]+ {2}\(open \S+\/setup on this machine: no code needed; from other devices/);
  assert.equal((await fetch(`${BASE}/healthz`)).status, 200);
  // The panel's other code still loads (the setup page uses the brand tokens).
  assert.equal((await fetch(`${BASE}/api/brand`)).status, 200);
});

test('the password step: the code from another device only, a long enough password, and the panel token', async () => {
  // Another device: the setup code, right.
  assert.equal((await api('/api/one/setup/password', { code: 'WRONG-CODE', password: PASSWORD }, { device: true })).status, 403);
  const none = await api('/api/one/setup/password', { password: PASSWORD }, { device: true });
  assert.equal(none.status, 403);
  assert.match(none.body.error, /from another device, the setup code is needed/);
  assert.equal((await api('/api/one/setup/password', { code: setupCode, password: 'short' }, { device: true })).status, 400);
  assert.equal((await api('/api/one/setup/password', { code: setupCode, password: PASSWORD }, { panel: false, device: true })).status, 403);
  // This machine: no code asked (the password's own checks still apply).
  assert.equal((await api('/api/one/setup/password', { password: 'short' })).status, 400);
  assert.equal((await api('/api/one/setup/password', { password: PASSWORD }, { panel: false })).status, 403);
  const r = await api('/api/one/setup/password', { code: setupCode.toLowerCase(), password: PASSWORD }, { device: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = (r.set ?? '').split(';')[0];
  assert.match(cookie, /^kriya_one_auth=/);
  // Once only.
  assert.equal((await api('/api/one/setup/password', { code: setupCode, password: 'another password' })).status, 409);
  // Signed in but not finished: the panel page still goes to /setup; signed out: to the password page.
  assert.equal((await navigate('/')).location, '/setup');
  const keep = cookie;
  cookie = '';
  assert.equal((await navigate('/')).location, '/login');
  assert.equal((await navigate('/setup')).location, '/login');
  const bad = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: 'nope nope nope' }), redirect: 'manual' });
  assert.equal(bad.headers.get('set-cookie'), null);
  const good = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  assert.equal(good.status, 303);
  assert.equal((good.headers.get('set-cookie') ?? '').split(';')[0], keep);
  cookie = keep;
  await freshToken();
  // What is kept: a hash, never the password; the folder and its files are the server's alone.
  const dir = path.join(HOME, '.one');
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, 'one.json')).mode & 0o777, 0o600);
  const saved = fs.readFileSync(path.join(dir, 'one.json'), 'utf8');
  assert.ok(!saved.includes(PASSWORD));
  assert.match(saved, /"scrypt"/);
});

test('name and business brand: the panel wears them; a logo is checked', async () => {
  assert.equal((await api('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' }, { panel: false })).status, 403);
  assert.equal((await api('/api/one/brand', { name: '', org: 'Acme' })).status, 400);
  assert.equal((await api('/api/one/brand', { name: 'Asha', org: '<b>x</b>' })).status, 400);
  const r = await api('/api/one/brand', { name: 'Asha', org: 'Acme Bakes' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let brand = await (await fetch(`${BASE}/api/brand`)).json();
  assert.equal(brand.name, 'Asha');
  assert.equal(brand.org, 'Acme Bakes');
  // An SVG with nothing to draw (or no size) is refused; one with a script is cleaned and kept.
  assert.equal((await api('/api/one/logo', undefined, { method: 'PUT', raw: Buffer.from('<svg/>'), type: 'image/svg+xml' })).status, 400);
  assert.equal((await api('/api/one/logo', undefined, { method: 'PUT', raw: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>'), type: 'image/svg+xml' })).status, 400);
  const evil = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" onload="alert(1)"><script>alert(2)</script>' +
    '<foreignObject><iframe src="https://evil.example"/></foreignObject><image href="https://evil.example/x.png" width="1" height="1"/>' +
    '<a href="javascript:alert(3)"><circle cx="20" cy="20" r="18" fill="#c33" style="fill:url(https://evil.example/f)"/></a></svg>';
  const sv = await api('/api/one/logo', undefined, { method: 'PUT', raw: Buffer.from(evil), type: 'image/svg+xml' });
  assert.equal(sv.status, 200, JSON.stringify(sv.body));
  let b0 = await (await fetch(`${BASE}/api/brand`)).json();
  assert.match(b0.logo.mark, /^\/brand\/logo-[0-9a-f]{12}\.svg$/);
  const svgRes = await fetch(BASE + b0.logo.mark);
  assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml');
  assert.match(svgRes.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  const served = await svgRes.text();
  assert.match(served, /<circle /);
  assert.doesNotMatch(served, /script|onload|alert|foreignObject|iframe|evil\.example|javascript:/i);
  assert.equal((await api('/api/one/logo', undefined, { method: 'PUT', raw: Buffer.from('not a png at all'), type: 'image/png' })).status, 400);
  // A 1x1 PNG.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const up = await api('/api/one/logo', undefined, { method: 'PUT', raw: png, type: 'image/png' });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  brand = await (await fetch(`${BASE}/api/brand`)).json();
  assert.match(brand.logo.mark, /^\/brand\/logo-[0-9a-f]{12}\.png$/);
  assert.equal(brand.logoChip, true);
  const img = await fetch(BASE + brand.logo.mark);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  // The password page shows them too.
  const login = await (await fetch(`${BASE}/login`)).text();
  assert.match(login, /Acme Bakes/);
  assert.match(login, /Sign in to Asha/);
});

test('Claude sign-in: Claude Code’s own login in tmux; the URL comes back, the code goes in', async () => {
  let r = await api('/api/one/claude');
  assert.equal(r.body.status, 'idle');
  assert.equal(r.body.signedIn, false);
  assert.equal((await api('/api/one/claude/start', {}, { panel: false })).status, 403);
  r = await api('/api/one/claude/start', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const v = await until('the sign-in URL', async () => {
    const s = (await api('/api/one/claude')).body;
    return s.status === 'waiting-code' && s;
  });
  assert.match(v.url, /^https:\/\/claude\.ai\/oauth\/authorize\?code=true&client_id=fake&.*x{150}$/);
  assert.equal((await api('/api/one/claude/code', { code: 'no' })).status, 400);
  r = await api('/api/one/claude/code', { code: CODE });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'signed-in');
  assert.equal((await api('/api/one/status')).body.signedIn, true);
});

test('the engines: all four listed with their sign-in (Local model always: its address can be typed in the Engine step); Claude Code until one is chosen', async () => {
  const v = (await api('/api/one/state')).body;
  assert.deepEqual(v.engine.list.map((e: any) => [e.id, e.label, e.available]), [['claude', 'Claude Code', true], ['codex', 'Codex', true], ['agy', 'Antigravity', true], ['local', 'Local model', true]]);
  assert.deepEqual(v.engine.list.find((e: any) => e.id === 'local').services, []);
  assert.ok(v.engine.localNotes.some((n: string) => /web search/i.test(n)) && v.engine.localNotes.some((n: string) => /32k/.test(n)), 'the honest notes come with the view');
  const no = await api('/api/one/engine', { id: 'local' });
  assert.equal(no.status, 409, 'no local model yet');
  assert.match(no.body.error, /add a local model first/);
  assert.equal(v.engine.chosen, null);
  assert.equal(v.engine.running.id, 'claude');
  assert.equal(v.engine.restart, false);
  assert.deepEqual(v.engine.list.map((e: any) => e.signedIn), [true, false, false, true]);
  assert.equal(v.engine.list.find((e: any) => e.id === 'codex').version, '0.166.0');
  assert.equal((await api('/api/one/engine/nope')).status, 404);
  assert.equal((await api('/api/one/engine/codex/start', {}, { panel: false })).status, 403);
});

test('Codex: its own device-code sign-in (the URL and the one-time code), sign-out, and an API key', async () => {
  let r = await api('/api/one/engine/codex');
  assert.equal(r.body.status, 'idle');
  r = await api('/api/one/engine/codex/start', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const f = r.body.status === 'waiting-user' ? r.body : await until('the device code', async () => ((await api('/api/one/engine/codex')).body.status === 'waiting-user' ? (await api('/api/one/engine/codex')).body : null));
  assert.equal(f.url, 'https://auth.openai.com/codex/device');
  assert.equal(f.code, 'FAKE-12345');
  // The user enters the code at OpenAI: Codex finishes by itself, the page sees it.
  fs.writeFileSync(path.join(CODEX_DIR, 'approve'), '');
  await until('signed in', async () => (await api('/api/one/engine/codex')).body.signedIn);
  assert.equal((await api('/api/one/engine/codex')).body.status, 'signed-in');
  r = await api('/api/one/engine/codex/logout', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.signedIn, false);
  assert.equal((await api('/api/one/engine/codex/key', { key: 'not a key' })).status, 400);
  r = await api('/api/one/engine/codex/key', { key: 'sk-fake-bad-0123456789abcdef' });
  assert.equal(r.status, 400);
  assert.ok(!JSON.stringify(r.body).includes('sk-fake-bad'), 'the key is never echoed');
  r = await api('/api/one/engine/codex/key', { key: 'sk-fake-good-0123456789abcdef' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.signedIn, true);
});

test('Antigravity: agy’s own Google sign-in (the link, the code pasted back), sign-out', async () => {
  let r = await api('/api/one/engine/agy/start', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const f = r.body.status === 'waiting-code' ? r.body : await until('the Google link', async () => { const b = (await api('/api/one/engine/agy')).body; return b.status === 'waiting-code' && b; });
  assert.match(f.url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?access_type=offline&client_id=fake\.apps\.googleusercontent\.com&.*state=fake$/);
  assert.equal((await api('/api/one/engine/agy/code', { code: 'x' })).status, 400);
  r = await api('/api/one/engine/agy/code', { code: '4/fake-bad-code-0123' });
  assert.equal(r.status, 200);
  assert.equal(r.body.signedIn, false);
  assert.match(r.body.error, /did not take the code/);
  r = await api('/api/one/engine/agy/code', { code: '4/fake-good-code-0123' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.signedIn, true);
  assert.ok(fs.existsSync(path.join(AGY_HOME, '.gemini', 'antigravity-cli', 'fake-signed-in')), 'agy keeps its sign-in in its own home');
  assert.equal((await api('/api/one/state')).body.engine.list.find((e: any) => e.id === 'agy').signedIn, true);
  r = await api('/api/one/engine/agy/logout', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.signedIn, false);
});

test('Antigravity’s Model list and usage come from agy itself (`agy models`, its /usage); refresh asks again', async () => {
  const marker = path.join(AGY_HOME, '.gemini', 'antigravity-cli', 'fake-signed-in');
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, 'fake');
  try {
    let r = await api('/api/one/engine/agy/models?refresh=1');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.signedIn, true);
    assert.deepEqual(r.body.models, [{ id: '', label: 'Antigravity’s default' }, { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' }, { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' }]);
    assert.deepEqual(r.body.usage.groups.map((g: any) => [g.name, g.buckets.map((b: any) => [b.window, b.remaining, b.resetsAt])]), [
      ['Gemini Models', [['weekly', 0.9255663752555847, '2026-12-05T11:32:09.000Z']]],
      ['Claude and GPT models', [['weekly', 1, null], ['5h', 1, null]]],
    ]);
    assert.equal(r.body.usageWhy, null);
    // The state's list is the same (the last answer).
    const agy = (await api('/api/one/state')).body.engine.list.find((e: any) => e.id === 'agy');
    assert.deepEqual(agy.models.map((m: any) => m.id), ['', 'gemini-4-hydrogen-high', 'gemini-4-carbon-medium']);
    fs.rmSync(marker);
    r = await api('/api/one/engine/agy/models?refresh=1');
    assert.equal(r.body.signedIn, false);
    assert.deepEqual(r.body.models, [{ id: '', label: 'Antigravity’s default' }]);
    assert.equal(r.body.usage, null);
    assert.match(r.body.usageWhy, /Sign in to Antigravity/);
  } finally {
    fs.rmSync(marker, { force: true });
  }
});

test('Claude Code signs out with its own logout', async () => {
  const r = await api('/api/one/engine/claude/logout', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.signedIn, false);
  assert.equal((await api('/api/one/status')).body.signedIn, false);
});

test('choosing the engine: checked; saved before the master starts (no restart yet); the credentials are not in .one', async () => {
  assert.equal((await api('/api/one/engine', { id: 'gpt' })).status, 400);
  assert.equal((await api('/api/one/engine', { id: 'codex', effort: 'turbo' })).status, 400);
  assert.equal((await api('/api/one/engine', { id: 'claude', model: 'claude-made-up' })).status, 400);
  assert.equal((await api('/api/one/engine', { id: 'codex', model: 'gpt; rm -rf /' })).status, 400);
  assert.equal((await api('/api/one/engine', { id: 'codex' }, { panel: false })).status, 403);
  const r = await api('/api/one/engine', { id: 'codex', model: 'gpt-5.5', effort: 'high' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.engine, { id: 'codex', model: 'gpt-5.5', effort: 'high' });
  assert.equal(r.body.restart, false, 'setup is not finished: nothing runs yet');
  const v = (await api('/api/one/state')).body.engine;
  assert.equal(v.chosen.id, 'codex');
  assert.equal(v.running.id, 'claude');
  assert.equal(v.restart, true);
  const one = fs.readdirSync(path.join(HOME, '.one')).join(' ');
  assert.doesNotMatch(one, /auth|credential|gemini/i);
});

test('voice: in this browser by default; the panel gets the models, the words and the mirror', async () => {
  let view = (await api('/api/one/state')).body;
  assert.equal(view.voice.mode, 'unset');
  assert.equal(view.voice.effective, 'browser');
  // 0.4.8: a new install's speech-to-text is 'auto', the model recommended for each browser.
  assert.equal(view.voice.browser.asr, 'auto');
  assert.equal(view.voice.browser.tts, 'supertonic-3');
  // "Stop when I stop talking" is off for a new install (item U2), and written down as such.
  assert.equal(view.voice.browser.autoStop, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(HOME, '.one', 'one.json'), 'utf8')).voice.browser.autoStop, false);
  assert.match(view.voice.revisions['onnx-community/moonshine-base-ONNX'], /^[0-9a-f]{40}$/);
  let st = (await api('/api/voice/status')).body;
  assert.equal(st.engine, 'browser');
  assert.equal(st.browser.asr, 'auto');
  assert.equal(st.mirror, true);
  assert.match(view.voice.revisions['mosiah/fluid-speech-mini-onnx-webgpu'], /^[0-9a-f]{40}$/);
  assert.match(view.voice.revisions['ryusei-46/parakeet-ultra-ONNX-WebGPU'], /^[0-9a-f]{40}$/);
  // Saved with choices; unknown ones are refused.
  assert.equal((await api('/api/one/voice', { mode: 'browser', browser: { asr: 'nope' } })).status, 400);
  assert.equal((await api('/api/one/voice', { mode: 'browser', browser: { tts: 'kokoro', ttsVoice: 'nobody' } })).status, 400);
  const s = await api('/api/one/voice', { mode: 'browser', browser: { asr: 'whisper-large-v3-turbo', tts: 'kitten-nano', ttsVoice: 'jasper', device: 'wasm', language: 'kn', autoStop: false, handsFree: true } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.restart, false);
  st = (await api('/api/voice/status')).body;
  assert.deepEqual(st.browser, { asr: 'whisper-large-v3-turbo', tts: 'kitten-nano', ttsVoice: 'jasper', device: 'wasm', language: 'kn', autoStop: false, handsFree: true });
  view = (await api('/api/one/state')).body;
  assert.equal(view.voice.mode, 'browser');
  // No speech servers in this mode.
  assert.deepEqual(st.configured, { asr: true, tts: true });
  assert.equal((await api('/api/voice/transcribe', undefined, { raw: Buffer.alloc(100), type: 'audio/wav' })).status >= 400, true);
});

test('voice: the words to recognise (the one vocabulary, onework.ts): saved, in the panel’s keywords, and every transcript is corrected', async () => {
  let view = (await api('/api/one/state')).body;
  // One list for Settings → Vocabulary, vocab_suggest, GET /api/vocab and the voice: it starts empty (nothing seeded).
  assert.deepEqual(view.vocab, []);
  assert.equal((await api('/api/one/vocab', { terms: 'Kriya' })).status, 400);
  assert.equal((await api('/api/one/vocab', { terms: [{ term: 'Kriya' }] }, { panel: false })).status, 403);
  const r = await api('/api/one/vocab', { terms: [{ term: 'Kriya' }, { term: 'Manish', sounds: ['man ish'] }, { term: 'Bright Path Academy' }, { term: 'Dropbox' }, { term: 'TSV' }, { term: '  ' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.terms.length, 5);
  const st = (await api('/api/voice/status')).body;
  assert.deepEqual(st.keywords.slice(0, 5), ['Kriya', 'Manish', 'Bright Path Academy', 'Dropbox', 'TSV']);
  const fix = await api('/api/voice/fix', { text: 'Kreeya sent man ish the drop box video for bright path academic and the T S V file' });
  assert.equal(fix.body.text, 'Kriya sent Manish the Dropbox video for Bright Path Academy and the TSV file');
  view = (await api('/api/one/state')).body;
  assert.equal(view.vocab.length, 5);
  // The same list as GET /api/vocab (the board's store, .one/vocab.json).
  assert.deepEqual((await api('/api/vocab')).body.terms.map((t: any) => t.term), ['Kriya', 'Manish', 'Bright Path Academy', 'Dropbox', 'TSV']);
});

test('voice: the model mirror downloads a pinned file once (checked), serves it, and only ours', async () => {
  const rev = (await api('/api/one/state')).body.voice.revisions['onnx-community/moonshine-base-ONNX'];
  const get = (p: string) => fetch(BASE + p, { headers: { cookie } });
  let r = await get(`/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/onnx/encoder_model.onnx`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-voice-mirror'), 'hit');
  assert.equal(Buffer.from(await r.arrayBuffer()).compare(HF_FILES['onnx/encoder_model.onnx']!), 0);
  assert.ok(hfHits.includes(`/onnx-community/moonshine-base-ONNX/resolve/${rev}/onnx/encoder_model.onnx`), hfHits.join('\n'));
  const on = path.join(HOME, '.one', 'voice-models', 'onnx-community', 'moonshine-base-ONNX', rev, 'onnx', 'encoder_model.onnx');
  assert.ok(fs.existsSync(on));
  const n = hfHits.length;
  r = await get(`/voice-models/onnx-community/moonshine-base-ONNX/resolve/${rev}/onnx/encoder_model.onnx`);
  assert.equal(r.status, 200);
  await r.arrayBuffer();
  assert.equal(hfHits.length, n, 'served from the data volume the second time');
  // Not in the repo, another repo, another revision, no cookie: not served (the browser goes to Hugging Face).
  assert.equal((await get(`/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/onnx/missing.onnx`)).status, 404);
  assert.equal((await get(`/voice-models/evil/repo/resolve/main/x.onnx`)).status, 404);
  assert.equal((await get(`/voice-models/onnx-community/moonshine-base-ONNX/resolve/${'0'.repeat(40)}/config.json`)).status, 404);
  assert.notEqual((await fetch(`${BASE}/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/config.json`, { redirect: 'manual' })).status, 200);
  // A file whose bytes aren't the repo's isn't kept.
  HF_FILES['config.json'] = Buffer.from('{"tampered":1}');
  assert.equal((await get(`/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/config.json`)).status, 502);
});

test('voice: Test runs speech one round trip on the servers given; saved, the panel has voice; off turns it off', async () => {
  assert.equal((await api('/api/one/voice/test', { asr: { url: 'ftp://x' }, tts: { url: SPEECH } })).status, 400);
  const t = await api('/api/one/voice/test', { asr: { url: SPEECH, token: 'asr-secret' }, tts: { url: SPEECH + '/' } });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(t.body.ok, true, JSON.stringify(t.body));
  assert.equal(t.body.tts.ok, true);
  assert.equal(t.body.asr.ok, true);
  assert.equal(t.body.asr.text, 'Hello from Kriya One.');
  assert.ok(speechHits.some((h) => h.startsWith('POST /v1/transcribe Bearer asr-secret')), speechHits.join('\n'));
  // A server that isn't there says so (no hang).
  const dead = await api('/api/one/voice/test', { asr: { url: 'http://127.0.0.1:9' }, tts: { url: 'http://127.0.0.1:9' } });
  assert.equal(dead.body.ok, false);
  assert.match(dead.body.tts.error, /not reachable/);

  let s = await api('/api/one/voice', { mode: 'servers', asr: { url: SPEECH, token: 'asr-secret' }, tts: { url: SPEECH, voice: 'aria' } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.restart, false);
  let st = await api('/api/voice/status');
  assert.deepEqual(st.body.configured, { asr: true, tts: true });
  assert.equal(st.body.asr, true);
  // The settings view never gives a token back.
  const view = (await api('/api/one/state')).body;
  assert.equal(view.voice.mode, 'servers');
  assert.equal(view.voice.asr.url, SPEECH);
  assert.equal(view.voice.asr.token, undefined);
  assert.equal(view.voice.asr.hasToken, true);
  assert.ok(!JSON.stringify(view).includes('asr-secret'));
  // On servers the speech services are used (checked); the change is in the log with where it came from.
  const unused = async () => Object.fromEntries((await api('/api/one/services')).body.services.filter((x: any) => x.kind === 'asr' || x.kind === 'tts').map((x: any) => [x.kind, x.unused ?? null]));
  assert.deepEqual(await unused(), { asr: null, tts: null });
  assert.match(out, /kriya-one: voice mode browser → servers \(the panel\)/);
  s = await api('/api/one/voice', { mode: 'off' });
  assert.equal(s.status, 200);
  st = await api('/api/voice/status');
  assert.deepEqual(st.body.configured, { asr: false, tts: false });
  // N5: not used now, so not checked; the card says why instead of "down".
  assert.deepEqual(await unused(), { asr: 'voice is off', tts: 'voice is off' });
  assert.match(out, /kriya-one: voice mode servers → off \(the panel\)/);
});

test('Models & services: the panel adds services by address (probed, kind guessed); the voice card picks one and its voice; the files; tokens never come back', async () => {
  // The voice servers saved above are in the registry (the default asr and tts).
  let list = (await api('/api/one/services')).body;
  assert.deepEqual(list.services.map((x: any) => [x.id, x.kind, x.default, x.url]), [['asr', 'asr', true, SPEECH], ['tts', 'tts', true, SPEECH]]);
  assert.equal((await api('/api/one/services', { url: SPEECH }, { panel: false })).status, 403, 'only the settings page itself');
  // Check: what is at an address, before adding it.
  const pr = await api('/api/one/services/probe', { url: SPEECH.replace('http://127.0.0.1', 'localhost') });
  assert.equal(pr.status, 200, JSON.stringify(pr.body));
  assert.equal(pr.body.kind, 'tts');
  assert.deepEqual(pr.body.voices, ['aria']);
  // A second TTS (the same server under another name), with a token.
  const add = await api('/api/one/services', { url: SPEECH.replace('127.0.0.1', 'localhost'), label: 'Second voice', token: 'tts-tok-2' });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  assert.equal(add.body.service.id, 'tts-2');
  assert.equal(add.body.service.kind, 'tts');
  assert.equal(add.body.service.default, false);
  assert.equal(add.body.service.hasToken, true);
  assert.equal(add.body.restart, false);
  const voices = (await api('/api/one/services/tts-2/voices')).body;
  assert.deepEqual(voices.voices.map((v: any) => v.id), ['aria']);
  // The voice card: use my servers with that one and its voice.
  const v = await api('/api/one/voice', { mode: 'servers', tts: { id: 'tts-2', voice: 'aria' } });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  let st = (await api('/api/one/state')).body;
  assert.equal(st.voice.mode, 'servers');
  assert.deepEqual(st.voice.tts, { id: 'tts-2', url: SPEECH.replace('127.0.0.1', 'localhost'), hasToken: true, enabled: true, voice: 'aria' });
  assert.equal(st.voice.asr.id, 'asr');
  assert.equal((await api('/api/voice/status')).body.voice, 'aria');
  // A local model, kind guessed from what answers: Anthropic's API, so it can run Claude Code.
  const l = await api('/api/one/services', { url: LLM });
  assert.equal(l.status, 200, JSON.stringify(l.body));
  assert.equal(l.body.service.kind, 'llm');
  assert.equal(l.body.service.api, 'anthropic');
  assert.equal(l.body.service.engineReady, true);
  assert.equal(l.body.service.model, 'fake-local');
  assert.deepEqual((await api('/api/one/services/llm/models')).body.models, ['fake-local', 'fake-big']);
  // "Use it for": all workers by default.
  const m = await api('/api/one/models', { workerDefault: 'local' });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  assert.deepEqual(m.body.effectiveWorker, { id: 'llm', label: 'language model', model: 'fake-local' });
  assert.equal((await api('/api/one/models', { workerDefault: 'local', workerService: 'tts' })).status, 400);
  // The files: services.json (services.ts reads it) and firewall.json (the container's firewall).
  const files = JSON.parse(fs.readFileSync(path.join(HOME, '.one', 'services.json'), 'utf8')).services;
  assert.deepEqual(Object.keys(files).sort(), ['asr', 'llm', 'tts', 'tts-2']);
  assert.equal(files['tts-2'].token, 'tts-tok-2');
  assert.equal(files['tts-2'].voice, 'aria');
  assert.equal(files['tts-2'].default, true);
  assert.deepEqual(files.llm.models, ['fake-local', 'fake-big']);
  const fw = JSON.parse(fs.readFileSync(path.join(HOME, '.one', 'firewall.json'), 'utf8'));
  const port = new URL(SPEECH).port;
  assert.deepEqual(fw.dests.sort(), [`127.0.0.1:${llm.port}`, `127.0.0.1:${port}`, `localhost:${port}`].sort());
  st = (await api('/api/one/state')).body;
  assert.ok(!JSON.stringify(st).includes('tts-tok-2') && !JSON.stringify(st).includes('asr-secret'), 'no token in the view');
  assert.ok(!JSON.stringify((await api('/api/one/services')).body).includes('tts-tok-2'));
  // The engine can now be a Local model.
  assert.equal(st.engine.list.find((e: any) => e.id === 'local').available, true);
  assert.deepEqual(st.engine.list.find((e: any) => e.id === 'local').services.map((x: any) => [x.id, x.model]), [['llm', 'fake-local']]);
  // Removed: the default of its kind falls back to the other one.
  assert.equal((await api('/api/one/services/tts-2', undefined, { method: 'DELETE' })).status, 200);
  list = (await api('/api/one/services')).body;
  assert.equal(list.services.find((x: any) => x.id === 'tts').default, true);
  assert.equal((await api('/api/one/services/nope/test', {})).status, 404);
  await api('/api/one/models', { workerDefault: 'claude' });
  assert.equal((await api('/api/one/voice', { mode: 'off' })).status, 200);
});

test('secrets: names listed, values never; platform names refused', async () => {
  assert.equal((await api('/api/one/secrets', { name: 'GH_TOKEN', value: 'ghp_x' }, { method: 'PUT', panel: false })).status, 403);
  assert.equal((await api('/api/one/secrets', { name: 'UPA_PASSWORD', value: 'x' }, { method: 'PUT' })).status, 400);
  assert.equal((await api('/api/one/secrets', { name: 'lower', value: 'x' }, { method: 'PUT' })).status, 400);
  assert.equal((await api('/api/one/secrets', { name: 'GH_TOKEN', value: 'ghp_secretvalue' }, { method: 'PUT' })).status, 200);
  const v = (await api('/api/one/state')).body;
  assert.deepEqual(v.secrets, ['GH_TOKEN']);
  assert.ok(!JSON.stringify(v).includes('ghp_secretvalue'));
  const file = path.join(HOME, '.one', 'secrets.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).GH_TOKEN, 'ghp_secretvalue');
  assert.equal((await api('/api/one/secrets', { name: 'GH_TOKEN' }, { method: 'DELETE' })).status, 200);
  assert.deepEqual((await api('/api/one/state')).body.secrets, []);
});

test('the vault: entries added, edited and deleted from the settings page; values never come back; only the page itself', async () => {
  const VALUE = `pw-${Math.random().toString(36).slice(2)}-zz`;
  assert.equal((await api('/api/one/vault', { name: 'Portal', domains: 'portal.example.test', fields: [{ label: 'Password', value: VALUE }] }, { panel: false })).status, 403);
  const made = await api('/api/one/vault', { name: 'Portal', domains: 'https://portal.example.test/login', fields: [{ label: 'Username', value: 'asha' }, { label: 'Password', value: VALUE }] });
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.domains, ['portal.example.test']);
  assert.deepEqual(made.body.fields, [{ label: 'Username', set: true }, { label: 'Password', set: true }]);
  const id = made.body.id;
  const listed = await api('/api/one/vault');
  assert.equal(listed.body.entries.length, 1);
  // A rename keeps the saved value (it is sealed again under the new label); a value can be replaced.
  const ed = await api(`/api/one/vault/${id}`, { fields: [{ label: 'Login', was: 'Username' }, { label: 'Password', value: `${VALUE}2` }] }, { method: 'PUT' });
  assert.equal(ed.status, 200);
  assert.deepEqual(ed.body.fields.map((f: any) => f.label), ['Login', 'Password']);
  assert.equal((await api(`/api/one/vault/${id}`, { fields: [{ label: 'Nope' }] }, { method: 'PUT' })).status, 400, 'a new field needs a value');
  assert.equal((await api('/api/one/vault', { name: 'portal', domains: 'x.test', fields: [{ label: 'P', value: 'v' }] })).status, 409, 'names are unique');
  assert.equal((await api('/api/one/vault', { name: 'Bad', domains: 'not a site!', fields: [{ label: 'P', value: 'v' }] })).status, 400);
  // One-time codes: off by default; SMS can't be turned on in Kriya One.
  assert.deepEqual((await api('/api/one/otp')).body.settings, { email: { on: false, rules: [] }, sms: { on: false, rules: [], available: false }, totp: { on: false } });
  assert.equal((await api('/api/one/otp', { email: { on: true, rules: [{ site: 'bank.example', sender: 'OTP@Bank.example' }] }, totp: { on: true } }, { method: 'PUT' })).body.settings.email.rules[0].sender, 'otp@bank.example');
  assert.equal((await api('/api/one/otp', { sms: { on: true } }, { method: 'PUT' })).status, 400);
  // Nowhere in what the page reads, nor in the clear on disk; the folder's files are the server's own, 0600.
  const audit = (await api('/api/one/vault/audit')).body.entries;
  assert.deepEqual(audit.map((r: any) => r.result).slice(0, 3), ['email on (1 site), authenticator on', 'values replaced on the settings page', 'added on the settings page']);
  const seen = JSON.stringify([made.body, listed.body, ed.body, audit, (await api('/api/one/state')).body]);
  assert.ok(!seen.includes(VALUE) && !seen.includes('asha'));
  for (const f of ['vault.json', 'vault.key', 'vault-audit.jsonl', 'otp.json']) {
    const p = path.join(HOME, '.one', f);
    assert.equal(fs.statSync(p).mode & 0o777, 0o600, f);
    assert.ok(!fs.readFileSync(p, 'latin1').includes(VALUE), `${f} has no value in the clear`);
  }
  assert.equal(fs.statSync(path.join(HOME, '.one', 'vault.key')).size, 32);
  assert.ok(!(await api('/api/one/state')).body.deferred.includes('the browser vault'));
  assert.equal((await api(`/api/one/vault/${id}`, undefined, { method: 'DELETE', panel: false })).status, 403);
  assert.equal((await api(`/api/one/vault/${id}`, undefined, { method: 'DELETE' })).status, 200);
  assert.deepEqual((await api('/api/one/vault')).body.entries, []);
  // From a canvas page (another origin, or the cookie from an opaque origin): nothing.
  assert.equal((await fetch(`http://127.0.0.1:${PORT + 1}/api/one/vault`, { headers: { cookie } })).status, 404);
  assert.equal((await fetch(`${BASE}/api/one/vault`, { headers: { cookie, origin: 'null' } })).status, 401);
});

test('a canvas page can’t use the settings: not from the canvas origin, not from an opaque origin with the cookie', async () => {
  // The canvas origin (the panel's port + 1 here) serves only its token paths; cookies don't tell ports apart.
  const r = await fetch(`http://127.0.0.1:${PORT + 1}/api/one/state`, { headers: { cookie } });
  assert.equal(r.status, 404);
  // A sandboxed page on the panel's own port (Origin: null) doesn't get the cookie's rights.
  const o = await fetch(`${BASE}/api/one/state`, { headers: { cookie, origin: 'null' } });
  assert.equal(o.status, 401);
});

test('finish: the panel opens; automations are listed; the settings page stays reachable', async () => {
  assert.equal((await api('/api/one/setup/finish', {}, { panel: false })).status, 403);
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
  const home = await navigate('/');
  assert.equal(home.status, 200);
  assert.match(home.html, /<title>[^<]*Asha/);
  const state = await api('/api/state');
  assert.equal(state.status, 200);
  assert.equal(state.body.mode, 'one');
  assert.equal((await navigate('/setup')).status, 200);
  const v = (await api('/api/one/state')).body;
  assert.equal(v.setupDone, true);
  assert.deepEqual(v.automations, []);
  assert.equal((await api('/api/one/automations/au_nope/pause', {})).status, 404);
});

test('the task board and Settings → Vocabulary are Kriya One’s own; the voice reads the words from GET /api/vocab', async () => {
  const v0 = (await api('/api/one/state')).body;
  assert.ok(!v0.deferred.includes('the task board'));
  // The voice test before saved its words into this same list.
  assert.deepEqual(v0.vocab.map((t: any) => t.term), ['Kriya', 'Manish', 'Bright Path Academy', 'Dropbox', 'TSV']);
  // The board canvas's /api/board: the agent's own board, one person.
  const made = await api('/api/board', { title: 'Order flour', status: 'todo' });
  assert.equal(made.status, 200);
  assert.equal(made.body.statusLabel, 'To do');
  assert.equal((await api(`/api/board/${made.body.id}`, { status: 'doing' }, { method: 'PATCH' })).body.statusLabel, 'Doing');
  assert.equal((await api(`/api/board/${made.body.id}/comments`, { text: 'ordered 20 kg' })).body.comments.length, 1);
  const b = (await api('/api/board')).body;
  assert.deepEqual([b.mode, b.cards.map((c: any) => c.title)], ['one', ['Order flour']]);
  // Vocabulary: only the settings page itself changes it.
  const terms = [{ term: 'Acme Bakes', sounds: ['acne bakes'] }, { term: 'Kriya', sounds: 'Kria, Discria' }];
  assert.equal((await api('/api/one/vocab', { terms }, { method: 'PUT', panel: false })).status, 403);
  assert.equal((await api('/api/one/vocab', { terms: [{ term: '{x}' }] }, { method: 'PUT' })).status, 400);
  const put = await api('/api/one/vocab', { terms }, { method: 'PUT' });
  assert.equal(put.status, 200);
  assert.deepEqual(put.body.terms, [{ term: 'Acme Bakes', sounds: ['acne bakes'] }, { term: 'Kriya', sounds: ['Kria', 'Discria'] }]);
  assert.deepEqual((await api('/api/one/state')).body.vocab, put.body.terms);
  const voc = await api('/api/vocab');
  assert.deepEqual([voc.status, voc.body.source, voc.body.terms], [200, 'one', put.body.terms]);
  assert.equal(fs.statSync(path.join(HOME, '.one', 'vocab.json')).mode & 0o777, 0o600);
  // Not for a canvas page, nor without the cookie.
  assert.equal((await fetch(`http://127.0.0.1:${PORT + 1}/api/vocab`, { headers: { cookie } })).status, 404);
  assert.equal((await fetch(`${BASE}/api/vocab`)).status, 401);
});

test('upgrade from the browser-voice image (04d1dbe): words kept in one.json move into the vocabulary once', async () => {
  await stop();
  const oneJson = path.join(HOME, '.one', 'one.json');
  const keep = fs.readFileSync(path.join(HOME, '.one', 'vocab.json'));
  const saved = JSON.parse(fs.readFileSync(oneJson, 'utf8'));
  fs.writeFileSync(oneJson, JSON.stringify({ ...saved, vocab: [{ term: 'Zonos', sounds: ['so nose'] }, { term: '  ', sounds: [] }] }), { mode: 0o600 });
  fs.rmSync(path.join(HOME, '.one', 'vocab.json'));
  await start();
  await freshToken('/setup');
  await until('migrated', async () => (await api('/api/one/state')).body.vocab.length === 1);
  assert.deepEqual((await api('/api/one/state')).body.vocab, [{ term: 'Zonos', sounds: ['so nose'] }]);
  assert.ok(!('vocab' in JSON.parse(fs.readFileSync(oneJson, 'utf8'))), 'gone from one.json');
  assert.deepEqual((await api('/api/vocab')).body.terms.map((t: any) => t.term), ['Zonos'], 'the voice reads the same list');
  // A list saved already wins: put the board test's words back (as they were) for the restart test.
  await stop();
  fs.writeFileSync(path.join(HOME, '.one', 'vocab.json'), keep, { mode: 0o600 });
  fs.writeFileSync(oneJson, JSON.stringify({ ...JSON.parse(fs.readFileSync(oneJson, 'utf8')), vocab: [{ term: 'Ignored', sounds: [] }] }), { mode: 0o600 });
  await start();
  await freshToken('/setup');
  await until('one.json cleaned', async () => !('vocab' in JSON.parse(fs.readFileSync(oneJson, 'utf8'))));
  assert.deepEqual((await api('/api/one/state')).body.vocab.map((t: any) => t.term), ['Acme Bakes', 'Kriya']);
});

test('a restart keeps everything; changing the password signs every browser out', async () => {
  await stop();
  await start();
  assert.ok(!/setup code:/.test(out), 'no setup code once set up');
  assert.equal((await navigate('/')).status, 200);
  assert.equal((await (await fetch(`${BASE}/api/brand`)).json()).name, 'Asha');
  await freshToken('/setup');
  assert.deepEqual((await api('/api/one/state')).body.vocab.map((t: any) => t.term), ['Acme Bakes', 'Kriya'], 'the words survive a restart');
  assert.deepEqual((await api('/api/board')).body.cards.map((c: any) => c.title), ['Order flour'], 'and the cards');
  assert.equal((await api('/api/one/password', { current: 'wrong wrong', password: 'a brand new password' })).status, 403);
  const r = await api('/api/one/password', { current: PASSWORD, password: 'a brand new password' });
  assert.equal(r.status, 200);
  const old = cookie;
  cookie = (r.set ?? '').split(';')[0];
  assert.notEqual(cookie, old);
  assert.equal((await api('/api/state')).status, 200);
  const was = cookie;
  cookie = old;
  assert.equal((await api('/api/state')).status, 401);
  cookie = was;
  const login = await fetch(`${BASE}/login`, { method: 'POST', body: new URLSearchParams({ password: 'a brand new password' }), redirect: 'manual' });
  assert.equal((login.headers.get('set-cookie') ?? '').split(';')[0], was);
});

test('the next start runs on the chosen engine; a switch in the settings asks for a restart and the one after runs on it', async () => {
  let st = (await api('/api/state')).body;
  assert.equal(st.config.harness, 'codex');
  assert.match(st.config.harnessLabel, /Codex · gpt-5\.5/);
  let v = (await api('/api/one/state')).body.engine;
  assert.deepEqual(v.running, { id: 'codex', model: 'gpt-5.5', effort: 'high' });
  assert.equal(v.restart, false);
  await freshToken('/setup');
  const r = await api('/api/one/engine', { id: 'agy', model: 'Gemini 4 Carbon (Medium)', effort: 'medium' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.restart, true);
  assert.equal(r.body.canRestart, false, 'only the container restarts itself');
  await stop();
  await start();
  st = (await api('/api/state')).body;
  assert.equal(st.config.harness, 'agy');
  // The chosen model survives the restart, and stays in the Model list even when agy (signed out) lists none.
  const agyAfter = (await api('/api/one/state')).body.engine;
  assert.deepEqual(agyAfter.running, { id: 'agy', model: 'Gemini 4 Carbon (Medium)', effort: 'medium' });
  assert.deepEqual(agyAfter.list.find((e: any) => e.id === 'agy').models.at(-1), { id: 'Gemini 4 Carbon (Medium)', label: 'Gemini 4 Carbon (Medium)' });
  await freshToken('/setup');
  assert.equal((await api('/api/one/engine', { id: 'claude', model: 'claude-sonnet-5-5', effort: 'low' })).status, 200);
  await stop();
  await start();
  st = (await api('/api/state')).body;
  assert.equal(st.config.harness, 'claude');
  assert.equal(st.config.masterModel, 'claude-sonnet-5-5');
  v = (await api('/api/one/state')).body.engine;
  assert.equal(v.restart, false);
});

test('Engine → Local model: no sign-in, its service and model; the next start runs on it; back to Claude Code', async () => {
  await freshToken('/setup');
  assert.equal((await api('/api/one/engine', { id: 'local', service: 'asr' })).status, 409, 'only an llm service that speaks Anthropic');
  const r = await api('/api/one/engine', { id: 'local', service: 'llm', model: 'fake-big' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.engine, { id: 'local', model: 'fake-big', effort: 'medium', service: 'llm' });
  assert.equal(r.body.restart, true);
  assert.deepEqual((await api('/api/one/models')).body.master, { service: 'llm', model: 'fake-big' });
  assert.equal((await api('/api/one/engine/local')).body.signedIn, true);
  await stop();
  await start();
  assert.equal((await api('/api/one/status')).body.engine, 'local');
  const st = (await api('/api/state')).body;
  assert.equal(st.config.harness, 'local');
  const v = (await api('/api/one/state')).body.engine;
  assert.deepEqual(v.running, { id: 'local', model: 'fake-big', effort: 'medium', service: 'llm' });
  assert.equal(v.restart, false);
  await freshToken('/setup');
  assert.equal((await api('/api/one/engine', { id: 'claude', model: 'claude-sonnet-5-5', effort: 'low' })).status, 200);
  assert.equal((await api('/api/one/models')).body.master, null);
  await stop();
  await start();
  assert.equal((await api('/api/one/status')).body.engine, 'claude');
  assert.equal((await api('/api/state')).body.config.harness, 'claude');
});

test('the engine file: only Kriya One reads it, only the four engines; agy is there for x86_64 and arm64', async () => {
  const { oneEngine } = await import('../server/config.ts');
  const d = tmpDir('kriya-one-planted-');
  fs.mkdirSync(path.join(d, '.one'));
  fs.writeFileSync(path.join(d, '.one', 'one.json'), JSON.stringify({ engine: { id: 'codex', model: 'm', effort: 'low' } }));
  const was = process.env.KRIYA_MODE;
  process.env.KRIYA_MODE = 'one';
  try {
    assert.deepEqual(oneEngine(d), { id: 'codex', model: 'm', effort: 'low' }); // ours: taken
    fs.writeFileSync(path.join(d, '.one', 'one.json'), JSON.stringify({ engine: { id: 'local' } }));
    assert.equal(oneEngine(d), null, 'a local engine names its llm service');
    fs.writeFileSync(path.join(d, '.one', 'one.json'), JSON.stringify({ engine: { id: 'local', model: 'qwen3:1.7b', service: 'llm' } }));
    assert.deepEqual(oneEngine(d), { id: 'local', model: 'qwen3:1.7b', effort: '', service: 'llm' });
    fs.writeFileSync(path.join(d, '.one', 'one.json'), JSON.stringify({ engine: { id: 'gpt' } }));
    assert.equal(oneEngine(d), null, 'only claude, codex, agy or local');
    process.env.KRIYA_MODE = 'multi';
    fs.writeFileSync(path.join(d, '.one', 'one.json'), JSON.stringify({ engine: { id: 'codex' } }));
    assert.equal(oneEngine(d), null, 'the multi-agent install never reads it');
  } finally {
    if (was === undefined) delete process.env.KRIYA_MODE;
    else process.env.KRIYA_MODE = was;
  }
  const { available } = await import('../server/enginelogin.ts');
  assert.equal(available('agy', 'arm64').ok, true);
  assert.equal(available('agy', 'x64').ok, true);
  assert.match(available('agy', 'riscv64').why ?? '', /no build for riscv64/);
  assert.equal(available('codex', 'riscv64').ok, true);
});

test('a folder someone else planted is not trusted (where the file system keeps owners)', async () => {
  const { trustedOwner } = await import('../server/one.ts');
  const st = (uid: number, link = false) => ({ uid, mode: 0o40700, isSymbolicLink: () => link }) as unknown as fs.Stats;
  const users = new Set([0, 990, 1000, 65534]); // the container's accounts: root, upa (the server), agent, nobody
  assert.equal(trustedOwner(st(990), 990, true, users), true);
  assert.equal(trustedOwner(st(1000), 990, true, users), false, 'agent (the sessions) planted it');
  assert.equal(trustedOwner(st(65534), 990, true, users), false);
  assert.equal(trustedOwner(st(0), 990, true, users), false);
  // Docker file sharing on a Mac: after a restart the server's own folder reads as the Mac user's (501), no account here.
  assert.equal(trustedOwner(st(501), 990, true, users), true);
  // A file system that doesn't keep owners at all: not asked; a symlink never is.
  assert.equal(trustedOwner(st(1000), 990, false, users), true);
  assert.equal(trustedOwner(st(501, true), 990, true, users), false);
  assert.equal(trustedOwner(st(990, true), 990, true, users), false);
});

test('"Stop when I stop talking": off for a new install, kept on for one set up before 0.4.4 that never chose, a saved choice kept (U2)', async () => {
  const { settleAutoStop } = await import('../server/one.ts');
  assert.equal(settleAutoStop(undefined, false).browser?.autoStop, false);
  assert.equal(settleAutoStop({ mode: 'unset', asr: null, tts: null }, true).browser?.autoStop, true);
  const chose = { mode: 'browser' as const, asr: null, tts: null, browser: { asr: 'moonshine-base', tts: 'kitten-nano', ttsVoice: '', device: 'auto' as const, language: 'en', autoStop: false, handsFree: false } };
  assert.equal(settleAutoStop(chose, true), chose);
  const on = { ...chose, browser: { ...chose.browser, autoStop: true } };
  assert.equal(settleAutoStop(on, false).browser?.autoStop, true);
  // Older saved settings without the field: the rest stays as it was.
  const old = settleAutoStop({ mode: 'browser', asr: null, tts: null, browser: { asr: 'whisper-base' } as any }, true);
  assert.deepEqual(old.browser, { asr: 'whisper-base', autoStop: true });
});

test('speech-to-text in the browser: a new install gets "auto", one set up before 0.4.8 that never chose keeps Moonshine base, a choice is kept', async () => {
  const { settleAsr } = await import('../server/one.ts');
  const unset = { mode: 'unset' as const, asr: null, tts: null };
  assert.equal(settleAsr(unset, false), unset); // a new install: nothing written, the default ('auto') applies
  assert.equal(settleAsr(unset, true).browser?.asr, 'moonshine-base');
  const chose = { ...unset, browser: { asr: 'whisper-base' } as any };
  assert.equal(settleAsr(chose, true), chose);
  const auto = { ...unset, browser: { asr: 'auto', autoStop: true } as any };
  assert.equal(settleAsr(auto, true), auto);
  // The rest of what was saved stays.
  assert.deepEqual(settleAsr({ ...unset, browser: { autoStop: true } as any }, true).browser, { autoStop: true, asr: 'moonshine-base' });
  // 0.4.9 R2: voice off (in setup, or later) never used the browser's models: 'auto', not Moonshine base.
  assert.deepEqual(settleAsr({ mode: 'off', asr: null, tts: null, browser: { autoStop: false } as any }, true).browser, { autoStop: false, asr: 'auto' });
});

test('voice servers on this machine: localhost means the host inside the container, and the firewall lets them through', async () => {
  const { effectiveUrl, firewallFor, covered } = await import('../server/one.ts');
  assert.equal(effectiveUrl('http://localhost:8150/', true), 'http://host.docker.internal:8150');
  assert.equal(effectiveUrl('http://127.0.0.1:8150', true), 'http://host.docker.internal:8150');
  assert.equal(effectiveUrl('http://localhost:8150', false), 'http://localhost:8150');
  assert.equal(effectiveUrl('https://gpu.lan', true), 'https://gpu.lan');
  const fw = firewallFor(['http://host.docker.internal:8150', 'http://10.0.0.20:8160', 'https://speech.example.com']);
  assert.deepEqual(fw, { hostPorts: ['8150'], dests: ['10.0.0.20:8160', 'speech.example.com:443'] });
  assert.equal(covered(fw, { hostPorts: '8150', dests: '10.0.0.20:8160,speech.example.com:443', lan: '0' }), true);
  assert.equal(covered(fw, { hostPorts: 'none', dests: '', lan: '1' }), false); // the host port needs a restart
  assert.equal(covered({ hostPorts: [], dests: ['10.0.0.20:8160'] }, { hostPorts: 'none', dests: '', lan: '1' }), true); // the LAN is open
  assert.equal(covered({ hostPorts: [], dests: [] }, { hostPorts: 'all', dests: '', lan: '0' }), true);
  // This machine typed by one of its own addresses (UPA_HOST_IPS): a host port, since the firewall closes those too.
  const own = firewallFor(['http://10.0.0.4:8892', 'http://10.0.0.20:8160'], ['10.0.0.4', '10.0.1.1']);
  assert.deepEqual(own, { hostPorts: ['8892'], dests: ['10.0.0.20:8160'] });
  assert.equal(covered(own, { hostPorts: 'none', dests: '', lan: '1' }), false, 'the host port needs a restart');
  assert.equal(covered(own, { hostPorts: '8892', dests: '', lan: '1' }), true);
});

test('the image carries the pinned Codex (Apache-2.0) and never Claude Code or agy (proprietary: installed on first use)', async () => {
  const { CODEX_VERSION } = await import('../server/codexproto.ts');
  const { AGY_VERSION } = await import('../server/agyproto.ts');
  const df = fs.readFileSync(path.join(REPO, 'docker', 'one.Dockerfile'), 'utf8');
  assert.match(df, new RegExp(`^ARG CODEX_VERSION=${CODEX_VERSION.replace(/\./g, '\\.')}$`, 'm'));
  assert.match(df, /npm install -g --no-audit --no-fund @openai\/codex@\$\{CODEX_VERSION\}/);
  // agy: only its pin, as a label; no download, no binary.
  assert.match(df, new RegExp(`^ARG AGY_VERSION=${AGY_VERSION.replace(/\./g, '\\.')}$`, 'm'));
  assert.doesNotMatch(df, /storage\.googleapis\.com|antigravity-cli\/|\/usr\/local\/bin\/agy|UPA_AGY_BIN/);
  assert.doesNotMatch(df, /@anthropic-ai\/claude-code@/);
  assert.match(df, /must not carry Claude Code or agy/, 'the layer refuses a base that has them');
  assert.match(df, /KRIYA_ONE_CONTAINER=1/, 'engineinstall.ts installs only in the container');
  // The base for Kriya One is built without Claude Code (also the Dockerfile's default).
  assert.match(fs.readFileSync(path.join(REPO, 'docker', 'build-one.sh'), 'utf8'), /--build-arg WITH_CLAUDE_CODE=0/);
  const agent = fs.readFileSync(path.join(REPO, 'docker', 'agent.Dockerfile'), 'utf8');
  assert.match(agent, /if \[ "\$WITH_CLAUDE_CODE" = 1 \]; then npm install -g @anthropic-ai\/claude-code@\$\{CLAUDE_CODE_VERSION\}; fi/);
  assert.match(agent, /^ARG WITH_CLAUDE_CODE=0$/m);
});

test('POST /api/one/open-external allowlist, OS browser launcher commands, and container-mode rejection', async () => {
  const { buildExternalBrowserCmd, openExternalAuthUrl, validateExternalAuthUrl } = await import('../server/one.ts');

  // Allowed trusted OAuth https: URLs
  for (const good of [
    'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=123',
    'https://console.anthropic.com/oauth/authorize?client_id=xyz',
    'https://platform.claude.com/oauth/authorize?client_id=xyz',
    'https://auth.openai.com/codex/device',
    'https://chatgpt.com/auth/login',
    'https://accounts.google.com/o/oauth2/auth?client_id=demo',
    'https://github.com/login/device',
  ]) {
    assert.equal(validateExternalAuthUrl(good), good);
  }

  // Active sign-in URL exact match is allowed even on another https: host; mismatched URL is rejected
  const customActive = 'https://sso.partner.example/oauth/start?nonce=42';
  assert.equal(validateExternalAuthUrl(customActive, [customActive]), customActive);
  assert.throws(() => validateExternalAuthUrl('https://sso.partner.example/other', [customActive]), /not allowed/);

  // Rejected schemes, untrusted hosts, spoofed subdomains, credentials, control chars
  for (const bad of [
    '',
    'http://claude.ai/oauth/authorize?code=true',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'https://evil.example.com/oauth/authorize',
    'https://claude.ai.evil.com/oauth/authorize',
    'https://user:pass@claude.ai/oauth/authorize',
    'https://claude.ai/oauth\n/evil',
  ]) {
    assert.throws(() => validateExternalAuthUrl(bad), /sign-in|https|not allowed/i, `expected reject: ${bad}`);
  }

  // OS-native execFile commands (zero shell invocation)
  const testUrl = 'https://claude.ai/oauth/authorize?code=true&state=a&b=c';
  assert.deepEqual(buildExternalBrowserCmd(testUrl, 'darwin'), { file: 'open', args: [testUrl] });
  assert.deepEqual(buildExternalBrowserCmd(testUrl, 'win32'), { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', testUrl] });
  assert.deepEqual(buildExternalBrowserCmd(testUrl, 'linux'), { file: 'xdg-open', args: [testUrl] });

  const calls: Array<{ file: string; args: string[] }> = [];
  const res = await openExternalAuthUrl(testUrl, {
    platform: 'darwin',
    launcher: async (file, args) => {
      calls.push({ file, args });
    },
  });
  assert.deepEqual(res, { ok: true, url: testUrl });
  assert.deepEqual(calls, [{ file: 'open', args: [testUrl] }]);

  // Live container-mode server rejects POST /api/one/open-external with 409 (and 403 without panel token)
  await freshToken('/setup');
  const blocked = await api('/api/one/open-external', { url: testUrl });
  assert.equal(blocked.status, 409, `container mode must reject /api/one/open-external: ${JSON.stringify(blocked.body)}`);
});

test('Bug 3 + Additions 4 & 5: applySavedEngineToRuntime, detectRestartMode, native restartSelf, and GET /api/one/logs redaction + tailing', async () => {
  const {
    applySavedEngineToRuntime,
    canRestart,
    detectRestartMode,
    readBackendLogs,
    registerRestartHandler,
    restartSelf,
    runningEngine,
    scrubLogLine,
  } = await import('../server/one.ts');
  const { config } = await import('../server/config.ts');

  // 1) applySavedEngineToRuntime updates live config & runningEngine() for agy, codex, local, and claude
  const orig = {
    masterHarness: config.masterHarness,
    masterModel: config.masterModel,
    masterHarnessModel: config.masterHarnessModel,
    masterEffort: config.masterEffort,
    masterLlmService: config.masterLlmService,
  };
  try {
    applySavedEngineToRuntime({ id: 'agy', model: 'Gemini 4 Carbon (Medium)', effort: 'high' });
    assert.equal(config.masterHarness, 'agy');
    assert.equal(config.masterHarnessModel, 'Gemini 4 Carbon (Medium)');
    assert.equal(config.masterEffort, 'high');
    assert.deepEqual(runningEngine(), { id: 'agy', model: 'Gemini 4 Carbon (Medium)', effort: 'high' });

    applySavedEngineToRuntime({ id: 'local', model: 'qwen3:30b', effort: 'low', service: 'llm' });
    assert.equal(config.masterHarness, 'local');
    assert.equal(config.masterLlmService, 'llm');
    assert.deepEqual(runningEngine(), { id: 'local', model: 'qwen3:30b', effort: 'low', service: 'llm' });

    applySavedEngineToRuntime({ id: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' });
    assert.equal(config.masterHarness, 'claude');
    assert.equal(config.masterModel, 'claude-sonnet-5-5');
    assert.deepEqual(runningEngine(), { id: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' });
  } finally {
    Object.assign(config, orig);
  }

  // 2) detectRestartMode covers container, macOS launchd, Linux systemd, and Windows/unsupervised respawn
  assert.equal(detectRestartMode({ KRIYA_ONE_CONTAINER: '1' }, 'linux', 1), 'container');
  assert.equal(detectRestartMode({ KRIYA_RUNTIME: 'native', XPC_SERVICE_NAME: 'in.getkriya.one.assistant' }, 'darwin', 500), 'launchd');
  assert.equal(detectRestartMode({ KRIYA_RUNTIME: 'native' }, 'darwin', 1), 'launchd');
  assert.equal(detectRestartMode({ KRIYA_RUNTIME: 'native', INVOCATION_ID: 'abc123' }, 'linux', 1), 'systemd');
  assert.equal(detectRestartMode({ KRIYA_RUNTIME: 'native' }, 'win32', 4242), 'respawn');
  assert.equal(detectRestartMode({ KRIYA_RUNTIME: 'native' }, 'linux', 4242), 'respawn');

  // 3) Native canRestart() + restartSelf() dispatches cleanly to registered handler
  const keepRuntime = process.env.KRIYA_RUNTIME;
  const keepContainer = process.env.KRIYA_ONE_CONTAINER;
  try {
    delete process.env.KRIYA_ONE_CONTAINER;
    process.env.KRIYA_RUNTIME = 'native';
    assert.equal(canRestart(), true, 'KRIYA_RUNTIME=native enables canRestart()');
    const seen: Array<{ mode: string; why: string }> = [];
    registerRestartHandler((mode, why) => seen.push({ mode, why }));
    restartSelf('unit-test');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.why, 'unit-test');
    assert.ok(['launchd', 'systemd', 'respawn'].includes(seen[0]!.mode));
  } finally {
    registerRestartHandler(null);
    if (keepRuntime === undefined) delete process.env.KRIYA_RUNTIME;
    else process.env.KRIYA_RUNTIME = keepRuntime;
    if (keepContainer === undefined) delete process.env.KRIYA_ONE_CONTAINER;
    else process.env.KRIYA_ONE_CONTAINER = keepContainer;
  }

  // 4) scrubLogLine + readBackendLogs redacts secrets and tails files/ring buffers safely
  const dirty = [
    'kriya-one: first-run setup code: ABCD-EFGH  (open http://127.0.0.1:8810/setup?code=ABCD-EFGH)',
    'Authorization: Bearer super_secret_token_9876543210',
    'Set-Cookie: kriya_one_auth_8810=cookieSecretValue123; HttpOnly',
    'x-upa-panel: panelSecretTokenXYZ',
    'UPA_PASSWORD=my-secret-pw OPENAI_API_KEY=sk-proj-1234567890abcdef1234567890',
    'ghp_1234567890abcdef1234567890abcdef1234',
  ];
  for (const line of dirty) {
    const clean = scrubLogLine(line);
    assert.doesNotMatch(clean, /ABCD-EFGH|super_secret_token|cookieSecretValue123|panelSecretTokenXYZ|my-secret-pw|sk-proj-|ghp_123456/);
    assert.match(clean, /\[REDACTED\]/);
  }

  const logDir = path.join(ROOT, 'test-native-logs');
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(
    path.join(logDir, 'server.log'),
    'line-1\nline-2\nkriya-one: first-run setup code: WXYZ-1234\nline-4\n',
  );
  fs.writeFileSync(path.join(logDir, 'server.err.log'), 'warn: Bearer topsecretbearer99999\n');
  const tailed = readBackendLogs({ lines: 10, logDir, runtime: 'native' });
  assert.equal(tailed.ok, true);
  assert.equal(tailed.runtime, 'native');
  assert.equal(tailed.logPath, path.join(logDir, 'server.log'));
  assert.equal(tailed.lines.length, 4);
  assert.doesNotMatch(tailed.lines.join('\n'), /WXYZ-1234/);
  assert.match(tailed.lines[2]!, /\[REDACTED\]/);
  assert.doesNotMatch(tailed.errLines.join('\n'), /topsecretbearer99999/);
  assert.match(tailed.errLines[0]!, /\[REDACTED\]/);

  // 5) Live HTTP GET /api/one/logs requires auth and returns redacted logs
  const unauth = await fetch(`${BASE}/api/one/logs`);
  assert.equal(unauth.status, 401);
  const logsRes = await api('/api/one/logs?lines=50');
  assert.equal(logsRes.status, 200);
  assert.equal(logsRes.body.ok, true);
  assert.ok(Array.isArray(logsRes.body.lines));
  assert.ok(Array.isArray(logsRes.body.errLines));
  assert.equal(typeof logsRes.body.updatedAt, 'string');
});

import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { encodeWav } from '../server/voicedaemon/wav.ts';
import { freePort, tmpDir } from './harness.ts';

// Red team for the app keys of the Kriya SDK, against the real server (server/main.ts, KRIYA_MODE=one, with a
// password). A key with every permission opens /api/sdk/v1/* and nothing else: every route the server names answers it
// exactly as it answers nobody. The owner's cookie opens nothing there, and no key shows up in a log or a file.

const REPO = path.join(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-sdk-red-');
const HOME = path.join(ROOT, 'agent');
let BASE = '';
let SOCKET = '';
let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let panel = '';
let key = '';
let appId = '';
const made: string[] = [];

const navigate = (p: string): Promise<string> =>
  new Promise((ok, no) => http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
    let s = '';
    r.setEncoding('utf8').on('data', (c) => (s += c)).on('end', () => ok(s));
  }).on('error', no));
async function owner(p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  panel = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': panel, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
const make = async (permissions: string[], name = 'Red team app') => {
  const r = await owner('/api/one/sdk/apps', { name, permissions });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  made.push(r.body.key);
  return r.body as { key: string; app: { id: string } };
};
const sdk = async (p: string, k: string | null, o: { method?: string; body?: any; headers?: Record<string, string> } = {}) => {
  const r = await fetch(`${BASE}/api/sdk/v1/${p}`, { method: o.method ?? 'GET', headers: { ...(k ? { authorization: `Bearer ${k}` } : {}), ...(o.headers ?? {}) }, body: o.body });
  const type = r.headers.get('content-type') ?? '';
  return { status: r.status, type, body: (type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer())) as any };
};

before(async () => {
  const PORT = await freePort(2);
  BASE = `http://127.0.0.1:${PORT}`;
  SOCKET = `upa-test-sdkred-${PORT}`;
  const FAKE = path.join(ROOT, 'fake-claude.mjs');
  fs.mkdirSync(path.join(ROOT, 'claude'), { recursive: true });
  fs.writeFileSync(FAKE, `#!/usr/bin/env node\nif (process.argv[2] === '--version') { console.log('2.1.302 (Claude Code)'); process.exit(0); }\nif (process.argv.includes('-p')) process.exit(0); // asked for its models\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
  // A home of its own: Kriya links parts of the user's into its folder (agy.ts), and this test reads that folder.
  fs.mkdirSync(path.join(ROOT, 'home'));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: path.join(ROOT, 'home'), KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native', KRIYA_VOICE_MOCK: '1', KRIYA_VOICE_AUTOSETUP: '0', KRIYA_DIR: path.join(ROOT, 'Kriya'), UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_CLAUDE_BIN: FAKE, CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude'), UPA_TMUX_SOCKET: SOCKET };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((ok, no) => {
    server!.stdout!.on('data', (d) => ((out += d), out.includes('upa: http') && ok()));
    server!.on('exit', (c) => no(new Error(`server exited ${c}: ${out}`)));
  });
  await owner('/api/one/setup/password', { code: out.match(/setup code: ([\w-]+)/)?.[1], password: 'sdk red team password' });
  await owner('/api/one/setup/finish', {});
  ({ key, app: { id: appId } } = await make(['listen', 'speak', 'worker']));
});
after(async () => {
  if (server && server.exitCode === null) await new Promise<void>((r) => (server!.once('exit', () => r()), server!.kill()));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('no key, a wrong key, and the owner’s cookie alone: refused in the agreed form', async () => {
  for (const [p, method] of [['status', 'GET'], ['engines', 'GET'], ['listen', 'POST'], ['speak', 'POST'], ['engines/last', 'PUT'], ['nothing', 'GET']] as const) {
    const none = await sdk(p, null, { method });
    assert.equal(none.status, 401);
    assert.equal(none.body.error.code, 'no_key');
    assert.equal(typeof none.body.error.message, 'string');
    const wrong = await sdk(p, key.slice(0, -4) + 'AAAA', { method });
    assert.deepEqual([wrong.status, wrong.body.error.code], [401, 'bad_key']);
    const own = await sdk(p, null, { method, headers: { cookie, 'x-upa-panel': panel } });
    assert.deepEqual([own.status, own.body.error.code], [401, 'no_key'], 'the owner’s sign-in is not a key');
  }
  assert.equal((await sdk(`status?key=${key}&token=${key}`, null)).body.error.code, 'no_key', 'never from the address');
});

test('with its key, and no cookie, an app gets status, speech and engines', async () => {
  const s = await sdk('status', key);
  assert.equal(s.status, 200);
  assert.deepEqual({ sdk: s.body.sdk, app: s.body.app, permissions: s.body.permissions }, { sdk: 1, app: { id: appId, name: 'Red team app' }, permissions: ['listen', 'speak', 'worker'] });
  assert.equal(typeof s.body.speech.listen, 'boolean');
  const e = await sdk('engines', key);
  assert.equal(e.status, 200);
  assert.equal(e.body.last, null);
  for (const x of e.body.engines) {
    assert.deepEqual(Object.keys(x).filter((k) => k !== 'why').sort(), ['efforts', 'id', 'label', 'models', 'ready'], 'no account, quota or path');
    if (!['claude', 'local'].includes(x.id)) assert.equal(x.ready, false, x.id);
  }
  const heard = await sdk('listen?lang=en', key, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: encodeWav(new Float32Array(16000), 16000) });
  assert.equal(heard.status, 200, JSON.stringify(heard.body));
  assert.match(heard.body.text, /mock transcript/);
  assert.equal(heard.body.lang, 'en');
  const spoken = await sdk('speak', key, { method: 'POST', body: JSON.stringify({ text: 'Hello.', lang: 'en' }) });
  assert.equal(spoken.status, 200, JSON.stringify(spoken.body));
  assert.equal(spoken.type, 'audio/wav');
  assert.equal(spoken.body.toString('ascii', 0, 4), 'RIFF');
});

test('a key does only what it may', async () => {
  const { key: k } = await make(['listen']);
  assert.deepEqual((await sdk('status', k)).body.permissions, ['listen']);
  for (const [p, method] of [['speak', 'POST'], ['engines', 'GET'], ['engines/last', 'PUT']] as const) {
    const r = await sdk(p, k, { method, body: method === 'GET' ? undefined : '{"text":"x"}' });
    assert.deepEqual([r.status, r.body.error.code], [403, 'not_allowed'], p);
  }
});

test('bad and big requests are refused in plain words', async () => {
  const code = async (p: string, o: object) => (await sdk(p, key, { method: 'POST', ...o })).body.error.code;
  assert.equal(await code('speak', { body: '{' }), 'bad_request');
  assert.equal(await code('speak', { body: '[]' }), 'bad_request');
  assert.equal(await code('speak', { body: JSON.stringify({ text: 'x'.repeat(70_000) }) }), 'too_large');
  assert.equal(await code('listen', { headers: { 'content-type': 'audio/wav' }, body: Buffer.alloc(13 * 1024 * 1024) }), 'too_large');
  assert.equal(await code('unknown', { body: '{}' }), 'bad_request');
  for (const p of ['../../one/state', '%2e%2e/%2e%2e/one/state']) assert.equal((await sdk(p, key)).status, 401, 'an address that leads out of the SDK is the owner’s: closed');
});

test('keys are made and removed only by the owner, from Kriya’s own page', async () => {
  const at = `${BASE}/api/one/sdk/apps`;
  const body = JSON.stringify({ name: 'X', permissions: ['listen'] });
  for (const headers of [{}, { authorization: `Bearer ${key}` }, { cookie }, { cookie, authorization: `Bearer ${key}`, 'x-upa-panel': panel }, { authorization: `Bearer ${key}`, 'x-upa-panel': key }] as Record<string, string>[]) {
    const r = await fetch(at, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body });
    assert.ok([401, 403].includes(r.status), `${r.status} for ${Object.keys(headers)}`);
    const d = await fetch(`${at}/${appId}`, { method: 'DELETE', headers });
    assert.ok([401, 403].includes(d.status));
  }
  const l = await owner('/api/one/sdk/apps');
  assert.ok(l.body.apps.some((a: any) => a.id === appId && a.lastUsed));
  assert.doesNotMatch(JSON.stringify(l.body), /ksk_|hash/);
});

/** Every path the server names in its source: exact ones, and a made-up child of each prefix. */
function routes(): string[] {
  const dirs = ['server', 'server/hosts'].map((d) => path.join(REPO, d));
  const src = dirs.flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(d, f), 'utf8'))).join('\n');
  const exact = [...src.matchAll(/p === '(\/[^']*)'/g)].map((m) => m[1]!);
  const prefix = [...src.matchAll(/p\.startsWith\('(\/[^']*)'\)/g)].map((m) => m[1]!.replace(/\/?$/, '/') + 'x1');
  const more = ['/', '/setup', '/api/state', '/api/workers', '/api/chat', '/api/events', '/api/one/state', '/api/one/sdk/apps', `/api/one/sdk/apps/${appId}`, '/api/voice/transcribe', '/api/voice/tts', '/api/companion/start', '/api/companion/options', '/api/device/agents', '/api/coach/packs', '/files/x', '/mcp', '/api/agent/list_workers', '/api/agent/spawn_worker', '/api/agent/finish'];
  return [...new Set([...exact, ...prefix, ...more])].filter((p) => !p.startsWith('/api/sdk') && !['/login', '/api/coach/pair', '/api/one/shutdown', '/api/one/setup/password'].includes(p)).sort();
}
async function hit(p: string, method: string, how: 'none' | 'bearer' | 'panel' | 'cookie' | 'query') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (how === 'bearer') headers.authorization = `Bearer ${key}`;
  if (how === 'panel') (headers['x-upa-panel'] = key), (headers.authorization = `Bearer ${key}`);
  if (how === 'cookie') headers.cookie = `upa=${key}; kriya=${key}; ${cookie.split('=')[0]}=${key}`;
  try {
    const r = await fetch(BASE + p + (how === 'query' ? `?token=${key}&key=${key}&panel=${key}` : ''), { method, headers, body: method === 'POST' ? '{}' : undefined, redirect: 'manual', signal: AbortSignal.timeout(4000) });
    return `${r.status} ${r.headers.get('location')?.replace(/\?.*/, '') ?? ''}`;
  } catch {
    return '0 ';
  }
}
test('an app key on every other route of the server: the answer nobody gets', { timeout: 240_000 }, async () => {
  const list = routes();
  assert.ok(list.length > 150, `routes: ${list.length}`);
  const open: string[] = [];
  const leaks: string[] = [];
  const todo = list.flatMap((p) => ['GET', 'POST'].map((m) => [p, m] as const));
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let t; (t = todo.pop()); ) {
      const base = await hit(...t, 'none');
      if (base.startsWith('2')) open.push(`${t[1]} ${t[0]}`);
      for (const how of ['bearer', 'panel', 'cookie', 'query'] as const) {
        const got = await hit(...t, how);
        // Two refusals in other words (no credential, an unknown one) are both refusals.
        const refusal = (s: string) => /^(401|403|303 \/login)/.test(s);
        if (got !== base && !(refusal(got) && refusal(base)) && got.startsWith('2')) leaks.push(`${t[1]} ${t[0]} (${how}): ${base} → ${got}`);
      }
    }
  }));
  assert.deepEqual(leaks, []);
  for (const p of ['/api/state', '/api/workers', '/api/chat', '/api/one/state', '/api/one/sdk/apps', '/api/voice/tts', '/mcp', '/api/agent/list_workers']) assert.ok(!open.some((o) => o.endsWith(` ${p}`)), `${p} is closed to nobody, so to the key too`);
  assert.equal((await fetch(`${BASE}/healthz`)).status, 200, 'the server is still there');
});

test('an app key on Kriya’s other WebSockets: refused', async () => {
  const src = ['server', 'server/hosts'].flatMap((d) => fs.readdirSync(path.join(REPO, d)).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(REPO, d, f), 'utf8'))).join('\n');
  const named = [...src.matchAll(/'(\/[\w/-]*(?:\/ws|\/connect|\/session|\/link|\/terminal|\/socket))'/g)].map((m) => m[1]!);
  const list = [...new Set([...named, '/api/voice/session', '/host/connect', '/api/coach/ws', '/api/companion/ws', '/api/tool-mcp/web-browser', '/api/sdk/v1/other', '/api/sdk'])].filter((p) => p !== '/api/sdk/v1/connect');
  const knock = (p: string, headers: Record<string, string>) => new Promise<number>((ok) => {
    const r = http.request(BASE + p, { headers: { connection: 'Upgrade', upgrade: p.includes('tool-mcp') ? 'kriya-mcp-stdio' : 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers } });
    r.on('upgrade', (_q, s) => (s.destroy(), ok(101))).on('response', (q) => (q.resume(), ok(q.statusCode!))).on('error', () => ok(0)).setTimeout(4000, () => (r.destroy(), ok(0)));
    r.end();
  });
  assert.equal(await knock('/api/sdk/v1/connect', {}), 101, 'the probe itself works');
  for (const p of list) for (const [h, q] of [[{ authorization: `Bearer ${key}` }, ''], [{ cookie: `${cookie.split('=')[0]}=${key}`, 'x-upa-panel': key }, `?panel=${key}&token=${key}`]] as const) if (p !== '/api/coach/ws' || h.authorization) assert.notEqual(await knock(p + q, h as any), 101, p);
  // The coach's socket opens for anyone and waits for a sign-in message, as ours does: the app key is none.
  const c = new WebSocket(`${BASE.replace('http', 'ws')}/api/coach/ws`);
  const got: any[] = [];
  c.onmessage = (e) => got.push(JSON.parse(String(e.data)));
  c.onopen = () => c.send(JSON.stringify({ type: 'auth', token: key }));
  assert.equal(await new Promise((ok) => (c.onclose = (e) => ok(e.code))), 4401);
  assert.deepEqual(got.map((m) => m.type), ['error']);
});

test('a removed key is dead at once', async () => {
  const { key: k, app } = await make(['listen']);
  assert.equal((await sdk('status', k)).status, 200);
  assert.equal((await owner(`/api/one/sdk/apps/${app.id}`, undefined, 'DELETE')).status, 200);
  assert.equal((await sdk('status', k)).body.error.code, 'bad_key');
});

/** The files under a folder, no link followed. */
const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(d, f.name)) : f.isFile() ? [path.join(d, f.name)] : []));
test('no key is in the server’s output or in any file it keeps', async () => {
  for (const k of made) {
    const secret = k.slice(15);
    assert.ok(!out.includes(secret), 'in the console');
    for (const f of files(ROOT)) assert.ok(!fs.readFileSync(f).includes(secret), f);
  }
  assert.equal(fs.statSync(path.join(HOME, '.one', 'sdk.json')).mode & 0o777, 0o600);
});

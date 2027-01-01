import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';
// @ts-expect-error: a plain .mjs fixture
import { start as fakeAnthropic } from './fixtures/fake-anthropic.mjs';
import { ownHome } from './ownhome.ts';

// Kriya One with no cloud account (server/one.ts connectLocal, web/one/cards/engine.js localModelBox): first-run setup on a Local
// model typed right in the Engine step — its models, Test (a real message and a tool call), Test and use (the same
// Models & services registry entry Settings shows, and the engine on it), Finish, and the next start runs the master
// on it; Claude is never signed in. An endpoint with only the OpenAI API is refused with what it needs. And the
// installer's --model-url / --model (KRIYA_ONE_MODEL_URL / KRIYA_ONE_MODEL): saved at the first start, preselected.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-one-local-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'local model only';

const llmLog = path.join(ROOT, 'llm.jsonl');
const llm = await fakeAnthropic({ models: ['tiny-coder', 'big-coder'], log: llmLog, text: 'ready' });
const LLM = `http://127.0.0.1:${llm.port}`;
// An OpenAI-only server: /v1/models and /v1/chat/completions, no /v1/messages.
const oai = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/v1/models') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'gpt-local' }] }));
  if (req.url === '/v1/chat/completions' && req.method === 'POST') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hi' } }] }));
  res.writeHead(404).end();
});
await new Promise<void>((r) => oai.listen(0, '127.0.0.1', () => r()));
const OAI = `http://127.0.0.1:${(oai.address() as { port: number }).port}`;

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let token = '';

async function start(home: string, extra: Record<string, string> = {}) {
  out = '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KRIYA_MODE: 'one',
    UPA_HOME: home, ...ownHome(home),
    UPA_PORT: String(PORT),
    UPA_CANVAS_PORT: String(PORT + 1),
    UPA_NO_AGENTS: '1',
    UPA_TOOLS: 'none',
    CLAUDE_CONFIG_DIR: path.join(home, 'claude-never'),
    UPA_TMUX_SOCKET: `upa-test-onelocal-${PORT}`,
    KRIYA_ONE_HEALTH_MS: '0',
    ...extra,
  };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SERVICES_FILE', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'KRIYA_ONE_CONTAINER']) delete env[k];
  if (!extra.KRIYA_ONE_MODEL_URL) delete env.KRIYA_ONE_MODEL_URL;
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
async function api(p: string, body?: unknown) {
  const headers: Record<string, string> = { ...(cookie ? { cookie } : {}), ...(token ? { 'x-upa-panel': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
  const r = await fetch(BASE + p, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
}
async function freshToken() {
  token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
}
/** A fresh Kriya One up to the Engine step: the setup code from the log, a password, the cookie. */
async function toEngineStep() {
  cookie = '';
  await freshToken();
  const code = out.match(/setup code: ([A-Z0-9-]+)/)?.[1] ?? '';
  const r = await api('/api/one/setup/password', { code, password: PASSWORD });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = (r.set ?? '').split(';')[0]!;
  await freshToken();
}
const llmCalls = () => (fs.existsSync(llmLog) ? fs.readFileSync(llmLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

before(async () => {
  await start(path.join(ROOT, 'a'));
});
after(async () => {
  await stop();
  await llm.close();
  oai.close();
});

test('first run on a Local model: models, Test, Test and use, Finish; no Claude sign-in anywhere', async () => {
  await toEngineStep();
  const st = (await api('/api/one/state')).body;
  const local = st.engine.list.find((e: any) => e.id === 'local');
  assert.equal(local.available, true, 'a Local model is offered before any is added');
  assert.equal(local.signedIn, true, 'it needs no sign-in');
  assert.equal(st.engine.preset, undefined, 'no installer preset here');
  assert.equal(st.signedIn, false, 'Claude is not signed in, and stays so');

  // Its models (GET /v1/models at an address not saved yet); a trailing /v1 is taken off.
  const m = await api('/api/one/engine/local/models', { url: `${LLM}/v1/` });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  assert.deepEqual(m.body.models, ['tiny-coder', 'big-coder']);

  // Test: the probe, then a real message and a tool call; nothing saved.
  const t = await api('/api/one/engine/local/test', { url: `${LLM}/v1`, protocol: 'anthropic', model: 'big-coder' });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(t.body.ok, true, JSON.stringify(t.body));
  assert.equal(t.body.url, LLM);
  assert.equal(t.body.model, 'big-coder');
  assert.equal(t.body.probe.api, 'anthropic');
  assert.equal(t.body.check.ok, true);
  assert.equal(t.body.check.reply, 'ready');
  assert.equal(t.body.check.tools.ok, false, 'the fake answers in text: a warning, not a failure');
  assert.ok(t.body.notes.some((n: string) => /adds \/v1\/messages/.test(n)));
  assert.ok(t.body.notes.some((n: string) => /tool calling/.test(n)));
  assert.equal((await api('/api/one/services')).body.services.length, 0, 'Test alone saves nothing');
  const posts = llmCalls().filter((c) => c.method === 'POST' && c.path === '/v1/messages');
  assert.ok(posts.length >= 3, 'the probe, the message and the tool call reached the model');
  assert.ok(posts.every((c) => !c.oauth), 'no Claude login reached the local model');

  // An endpoint with only the OpenAI API: refused, with what it needs.
  const o = await api('/api/one/engine/local/test', { url: OAI, protocol: 'openai', model: 'gpt-local' });
  assert.equal(o.body.ok, false);
  assert.equal(o.body.probe.api, 'openai');
  assert.ok(o.body.notes.some((n: string) => /LiteLLM/.test(n) && /no built-in OpenAI translator/.test(n)), JSON.stringify(o.body.notes));
  const os = await api('/api/one/engine/local/test', { url: OAI, protocol: 'openai', model: 'gpt-local', save: true });
  assert.equal(os.status, 409);
  assert.match(os.body.error, /^not saved: it speaks only the OpenAI API/);
  // `anyway` is only for an address the firewall closes until a restart: not this one.
  assert.equal((await api('/api/one/engine/local/test', { url: 'http://127.0.0.1:9', model: 'x', save: true, anyway: true })).status, 409);

  // Test and use: the registry entry Settings → Models & services shows, and the engine on it.
  const u = await api('/api/one/engine/local/test', { url: LLM, protocol: 'anthropic', model: 'big-coder', token: 'sk-local-1', effort: 'high', save: true });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  const svc = u.body.saved.service;
  assert.equal(svc.kind, 'llm');
  assert.equal(svc.api, 'anthropic');
  assert.equal(svc.model, 'big-coder');
  assert.equal(svc.hasToken, true);
  assert.equal(svc.token, undefined, 'the key never comes back');
  assert.deepEqual(u.body.saved.engine, { id: 'local', model: 'big-coder', effort: 'high', service: svc.id });
  const services = (await api('/api/one/services')).body.services;
  assert.deepEqual(services.map((x: any) => [x.id, x.kind, x.url, x.engineReady]), [[svc.id, 'llm', LLM, true]]);
  // Again: the same entry, not a second one.
  await api('/api/one/engine/local/test', { url: LLM, model: 'big-coder', save: true });
  assert.equal((await api('/api/one/services')).body.services.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'a', '.one', 'registry.json'), 'utf8')).services[0].token, 'sk-local-1', 'the saved key is kept when none is typed');
  assert.deepEqual((await api('/api/one/models')).body.master, { service: svc.id, model: 'big-coder' });

  // Voice off, Finish: no sign-in asked.
  assert.equal((await api('/api/one/voice', { mode: 'off' })).status, 200);
  const f = await api('/api/one/setup/finish', {});
  assert.equal(f.status, 200, JSON.stringify(f.body));
  const st2 = (await api('/api/one/state')).body;
  assert.equal(st2.setupDone, true);
  assert.equal(st2.signedIn, false);
  assert.equal(st2.engine.preset, undefined);

  // The next start runs the master on it (UPA_NO_AGENTS: the config says so) and workers follow it.
  await stop();
  await start(path.join(ROOT, 'a'));
  await freshToken();
  const s = (await api('/api/state')).body;
  assert.equal(s.config.harness, 'local');
  const v = (await api('/api/one/state')).body.engine;
  assert.deepEqual(v.running, { id: 'local', model: 'big-coder', effort: 'high', service: svc.id });
  assert.equal(v.restart, false);
  assert.equal((await api('/api/one/status')).body.engine, 'local');
  // 0.4.9 R2: voice was set Off in setup: the browser's speech-to-text stays 'auto' (the recommendation), not a model
  // written for it at the next start as if an older install had chosen one.
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'a', '.one', 'one.json'), 'utf8')).voice.browser.asr, 'auto');
  assert.equal((await api('/api/one/state')).body.voice.browser.asr, 'auto');
  assert.equal((await api('/api/one/state')).body.voice.mode, 'off');
  const { localEnv } = await import('../server/localproto.ts');
  const env = localEnv({ url: LLM, model: 'big-coder', token: 'sk-local-1' }, '/x');
  assert.deepEqual([env.ANTHROPIC_BASE_URL, env.ANTHROPIC_AUTH_TOKEN, env.ANTHROPIC_MODEL, env.ANTHROPIC_SMALL_FAST_MODEL], [LLM, 'sk-local-1', 'big-coder', 'big-coder']);
});

test('the installer’s --model-url / --model: saved at the first start and preselected; no sign-in', async () => {
  await stop();
  fs.rmSync(llmLog, { force: true });
  await start(path.join(ROOT, 'b'), { KRIYA_ONE_MODEL_URL: `${LLM}/v1`, KRIYA_ONE_MODEL: 'tiny-coder' });
  await toEngineStep();
  const st = await (async () => {
    for (let i = 0; i < 100; i++) {
      const v = (await api('/api/one/state')).body;
      if (v.engine.chosen) return v;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`the preset was not saved: ${out}`);
  })();
  assert.deepEqual(st.engine.preset, { url: `${LLM}/v1`, model: 'tiny-coder' });
  assert.equal(st.engine.chosen.id, 'local');
  assert.equal(st.engine.chosen.model, 'tiny-coder');
  assert.deepEqual(st.services.map((x: any) => [x.kind, x.url, x.model, x.api]), [['llm', LLM, 'tiny-coder', 'anthropic']]);
  assert.match(out, /the installer's local model .* is the engine/);
  assert.equal(st.signedIn, false);
});

test('the installer passes --model-url / --model to the native service, and checks them', () => {
  const sh = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'install.sh'), 'utf8');
  assert.match(sh, /--model-url URL/);
  assert.match(sh, /KRIYA_ONE_MODEL_URL="\$MODEL_URL" KRIYA_ONE_MODEL="\$MODEL_NAME" sh "\$NATIVE" install/);
  assert.match(sh, /--model-url: an http\(s\) address/);
  const native = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.sh'), 'utf8');
  assert.match(native, /echo "KRIYA_ONE_MODEL_URL=\$\(env_quote "\$KRIYA_ONE_MODEL_URL"\)"/);
  const ps = fs.readFileSync(path.join(REPO, 'deploy', 'one', 'install.ps1'), 'utf8');
  assert.match(ps, /\[string\]\$ModelUrl/);
  assert.match(ps, /\$env:KRIYA_ONE_MODEL_URL = \$ModelUrl/);
  assert.match(fs.readFileSync(path.join(REPO, 'deploy', 'one', 'kriya-native.ps1'), 'utf8'), /KRIYA_ONE_MODEL_URL=\$env:KRIYA_ONE_MODEL_URL/);
});

import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// 0.4.7 U10 + U11, on a real Kriya One server:
//   U10: `kriya-one services list|add|test|default|remove` and `kriya-one voice --mode … --fallback …` go through
//   server/onecli-run.ts → the server's socket (server/onecli.ts, one.ts cliRoute), which makes the calls Settings makes:
//   what the command changes is what Settings → Models & services and Settings → Voice show, and the other way round.
//   U11: with voice on "Voice servers", /api/voice/status carries the browser fallback (names, which half is down), the
//   title-bar chip says "Using this browser's voice: … is down", and Settings → Voice's switch (or --fallback off)
//   turns it off. Nothing about it reaches the inbox (N4).
// The exit codes and the words of the command itself (run() with a stub server) are tested at the end.

const REPO = path.resolve(import.meta.dirname, '..');
const ROOT = tmpDir('kriya-onecli-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TMUX = `upa-onecli-${PORT}`;
const SOCK = path.join(ROOT, 'c.sock'); // (a Unix socket path is at most ~107 bytes: the runner's temp folders are short)
const CLI = path.join(REPO, 'server', 'onecli-run.ts');
const DEAD = await freePort(1); // nothing listens there (port 1 is one fetch refuses outright)
let server: ChildProcess;
let out = '';
let cookie = '';
let panelToken = '';
const fakes: http.Server[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}\n--- server ---\n${out.slice(-2000)}`);
}
const api = async (p: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
  const r = await fetch(BASE + p, { method, headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, set: r.headers.get('set-cookie'), body: (await r.json().catch(() => null)) as any };
};
/** The command as install.sh runs it in the container (here: the same node, the socket by KRIYA_ONE_CLI_SOCK). */
// (Async: the fake speech servers live in this process, so it must not block while the command runs.)
const kriya = (args: string[], input?: string) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, KRIYA_ONE_CLI_SOCK: SOCK }, stdio: ['pipe', 'pipe', 'pipe'] });
    let o = '';
    p.stdout.on('data', (d) => (o += d));
    p.stderr.on('data', (d) => (o += d));
    p.on('close', (code) => resolve({ code, out: o }));
    p.stdin.end(input ?? '');
  });
/** A speech server as Granite (asr) or Magpie (tts) answers, on a free port. */
async function fake(kind: 'asr' | 'tts', port = 0): Promise<number> {
  const s = http.createServer((req, res) => {
    const j = (b: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    if (req.url === '/health') return j({ status: 'ok' });
    if (kind === 'tts' && req.url === '/v1/voices') return j({ voices: [{ id: 'Aria' }, { id: 'Leo' }], default: 'Aria' });
    if (kind === 'tts' && req.url === '/v1/tts') return void req.resume().on('end', () => res.writeHead(200, { 'content-type': 'audio/wav' }).end(Buffer.alloc(4000)));
    if (kind === 'asr' && req.url === '/v1/transcribe') return void req.resume().on('end', () => j({ text: '' }));
    if (kind === 'asr' && req.url === '/v1/models') return j({ data: [{ id: 'en' }] });
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => s.listen(port, '127.0.0.1', () => r()));
  fakes.push(s);
  return (s.address() as { port: number }).port;
}
const close = (s: http.Server) => new Promise<void>((r) => (s.close(() => r()), s.closeAllConnections?.()));

let asrPort = 0;
let ttsPort = 0;

before(async () => {
  asrPort = await fake('asr');
  ttsPort = await fake('tts');
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('UPA_') && !k.startsWith('LP_') && k !== 'KRIYA_DATA'));
  Object.assign(env, { KRIYA_MODE: 'one', UPA_HOME: HOME, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', UPA_TMUX_SOCKET: TMUX, UPA_SHARED_DIR: path.join(ROOT, 'shared'), KRIYA_ONE_HEALTH_MS: '300', KRIYA_ONE_CLI_SOCK: SOCK });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => {
      out += d;
      if (String(d).includes('upa: http')) resolve();
    });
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
  const r = await api('/api/one/setup/password', { code, password: 'kriya command line password' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = r.set!.split(';')[0]!;
  assert.equal((await api('/api/one/setup/finish', {})).status, 200);
});

after(async () => {
  if (server) await new Promise<void>((r) => (server.exitCode !== null ? r() : (server.once('exit', () => r()), server.kill())));
  await Promise.all(fakes.map(close));
  spawnSync('tmux', ['-L', TMUX, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('the socket is the server uid’s alone (0600), and a stranger’s file in its place is left alone', async () => {
  const st = fs.lstatSync(SOCK);
  assert.ok(st.isSocket());
  assert.equal(st.mode & 0o777, 0o600);
  assert.equal(st.uid, process.getuid!());
  const { serve } = await import('../server/onecli.ts');
  const plain = path.join(ROOT, 'not-a-socket');
  fs.writeFileSync(plain, 'mine');
  assert.equal(await serve(async () => false, plain), null);
  assert.equal(fs.readFileSync(plain, 'utf8'), 'mine', 'not replaced');
});

test('U10: services add / list / test / default / remove and voice --mode match Settings', { timeout: 120_000 }, async () => {
  const empty = await kriya(['services', 'list']);
  assert.equal(empty.code, 0, empty.out);
  assert.match(empty.out, /No services yet/);
  assert.match(empty.out, /Voice: In this browser|in effect: In this browser/);

  // Add the speech-to-text with its kind, the text-to-speech without (found by the test, as Settings' Add does).
  const a = await kriya(['services', 'add', `127.0.0.1:${asrPort}`, '--kind', 'asr', '--label', 'Granite']);
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, /Added asr: Granite \(speech-to-text\) at http:\/\/127\.0\.0\.1:\d+, the default of its kind/);
  assert.match(a.out, /Test passed/);
  assert.match(a.out, /it transcribed a second of silence/);
  const t = await kriya(['services', 'add', `http://127.0.0.1:${ttsPort}`, '--label', 'Magpie']);
  assert.equal(t.code, 0, t.out);
  assert.match(t.out, /Added tts: Magpie \(text-to-speech\)/);
  assert.match(t.out, /it looks like text-to-speech \(tts\)/);
  assert.match(t.out, /Not used now: voice is set to “In this browser”/);

  // What Settings shows: the same entries; in browser mode, "not used".
  let view = (await api('/api/one/services')).body.services as any[];
  assert.deepEqual(view.map((s) => [s.id, s.kind, s.label, s.default, s.voice ?? null]), [['asr', 'asr', 'Granite', true, null], ['tts', 'tts', 'Magpie', true, 'Aria']]);
  const ls = await kriya(['services', 'list']);
  assert.match(ls.out, /^ID +KIND +STATUS +DEFAULT +ADDRESS +LABEL$/m);
  assert.match(ls.out, /^asr +speech-to-text +not used +yes +http:\/\/127\.0\.0\.1:\d+ +Granite$/m);
  assert.match(ls.out, /asr: not used: voice is set to “In this browser”/);
  assert.match(ls.out, /tts: not used: voice is set to “In this browser”; voice Aria/);

  // voice --mode servers: Settings → Voice shows it, the services are checked and up.
  const v = await kriya(['voice', '--mode', 'servers']);
  assert.equal(v.code, 0, v.out);
  assert.match(v.out, /Voice is now Voice servers\./);
  assert.match(v.out, /speech-to-text: asr \(http:\/\/127\.0\.0\.1:\d+\)/);
  assert.match(v.out, /when a voice server is down, use this browser’s voice: on/);
  assert.match(v.out, /Firewall: the services in use need 127\.0\.0\.1:\d+, 127\.0\.0\.1:\d+; this machine's ports open now: all\./);
  const state = (await api('/api/one/state')).body;
  assert.equal(state.voice.mode, 'servers');
  assert.equal(state.voice.fallback, true, 'the fallback is on by default');
  assert.equal(state.voice.asr.id, 'asr');
  await until('both up', async () => ((await api('/api/one/services')).body.services as any[]).every((s) => s.lastCheck?.ok));
  assert.match((await kriya(['services'])).out, /^tts +text-to-speech +up · \d+ ms +yes/m);
  assert.match(out, /kriya-one: voice mode unset → servers \(the kriya-one command\)/, 'logged with its source');

  const te = await kriya(['services', 'test', 'tts']);
  assert.equal(te.code, 0, te.out);
  assert.match(te.out, /Test passed \(\d+ ms\)\n  it spoke a test line/);

  // A second speech-to-text, down (nothing listens), not tested: not the default until made one.
  const d = await kriya(['services', 'add', `http://127.0.0.1:${DEAD}`, '--kind', 'asr', '--no-test']);
  assert.equal(d.code, 0, d.out);
  assert.match(d.out, /Added asr-2: speech-to-text \(speech-to-text\) at http:\/\/127\.0\.0\.1:\d+\./);
  const df = await kriya(['services', 'default', 'asr-2']);
  assert.equal(df.code, 0, df.out);
  assert.match(df.out, /asr-2 is the default speech-to-text: voice uses it now\./);
  assert.equal((await api('/api/one/state')).body.voice.asr.id, 'asr-2', 'Settings → Voice uses it');
  const bad = await kriya(['services', 'test', 'asr-2']);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /Test failed: nothing listens at http:\/\/127\.0\.0\.1:\d+ \(connection refused\)/);

  // Removing the default: the other one of its kind is the default again (as Settings' Remove).
  const rm = await kriya(['services', 'remove', 'asr-2']);
  assert.equal(rm.code, 0, rm.out);
  assert.match(rm.out, /Removed asr-2\./);
  view = (await api('/api/one/services')).body.services as any[];
  assert.deepEqual(view.map((s) => [s.id, s.default]), [['asr', true], ['tts', true]]);
  // And a change in Settings shows in the command.
  assert.equal((await api('/api/one/services', { id: 'asr', label: 'Granite Speech', probe: false })).status, 200);
  assert.match((await kriya(['services', 'show', 'asr'])).out, /^Granite Speech \(speech-to-text, http:\/\/127\.0\.0\.1:\d+\)$/m);

  // Refusals: the server's words, exit 1; a usage mistake, exit 2.
  const no = await kriya(['services', 'remove', 'nope']);
  assert.equal(no.code, 1);
  assert.match(no.out, /kriya-one: no service nope/);
  const nok = await kriya(['services', 'add', 'http://127.0.0.1:9', '--kind', 'robot', '--no-test']);
  assert.equal(nok.code, 1);
  assert.match(nok.out, /the kind is one of asr, tts/);
  assert.equal((await kriya(['voice', '--mode', 'loud'])).code, 2);
  assert.equal((await kriya(['services', 'frob'])).code, 2);
  assert.equal((await kriya(['voice', '--asr', 'asr'])).code, 2, '--asr goes with --mode servers');

  // A token from stdin only: saved, never shown.
  const tok = await kriya(['services', 'add', `http://127.0.0.1:${ttsPort}`, '--kind', 'tts', '--token-stdin', '--no-test', '--json'], 'sekrit-token-123\n');
  assert.equal(tok.code, 0, tok.out);
  assert.doesNotMatch(tok.out, /sekrit/);
  assert.equal(JSON.parse(tok.out).service.hasToken, true);
  const reg = JSON.parse(fs.readFileSync(path.join(HOME, '.one', 'registry.json'), 'utf8'));
  assert.equal(reg.services.find((s: any) => s.id === 'tts').token, 'sekrit-token-123');
  assert.doesNotMatch((await kriya(['services', 'list', '--json'])).out, /sekrit/);
  assert.equal((await kriya(['services', 'add', 'http://127.0.0.1:9', '--token-stdin'], '')).code, 2, 'no token on stdin');

  // voice --mode browser / off and back: the speech services are "not used" in both.
  assert.match((await kriya(['voice', '--mode', 'off'])).out, /Voice is now Off\./);
  assert.match((await kriya(['services'])).out, /asr: not used: voice is off/);
  assert.match((await kriya(['voice', '--mode', 'browser'])).out, /Voice: In this browser/);
  assert.equal((await api('/api/one/state')).body.voice.mode, 'browser');
  assert.equal((await kriya(['voice', '--mode', 'servers', '--asr', 'asr', '--tts', 'tts'])).code, 0);
});

test('0.4.8: an OpenAI-compatible speech-to-text (POST /v1/audio/transcriptions): add --protocol openai, detected without it, a take goes through it', { timeout: 120_000 }, async () => {
  // faster-whisper-server-like: a model is required; it answers {text}.
  const got: string[] = [];
  const s = http.createServer((req, res) => {
    const j = (code: number, b: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    if (req.url === '/health') return j(200, { status: 'ok' });
    if (req.url === '/v1/models') return j(200, { data: [{ id: 'whisper-large-v3' }] });
    if (req.url === '/v1/audio/transcriptions' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      return void req.on('end', () => {
        const body = Buffer.concat(chunks).toString('latin1');
        got.push(body);
        if (!/name="model"\r\n\r\nwhisper-large-v3\r\n/.test(body)) return j(400, { error: { message: 'model is required' } });
        j(200, { text: body.length > 40_000 ? 'hello from the take' : '' });
      });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  fakes.push(s);
  const port = (s.address() as { port: number }).port;

  const a = await kriya(['services', 'add', `127.0.0.1:${port}`, '--kind', 'asr', '--protocol', 'openai', '--model', 'whisper-large-v3', '--label', 'Whisper']);
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, /Added (asr-\d+): Whisper \(speech-to-text\)/);
  assert.match(a.out, /Test passed/);
  assert.match(a.out, /it transcribed a second of silence in \d+ ms \(OpenAI-compatible \(POST \/v1\/audio\/transcriptions\), model whisper-large-v3\)/);
  const id = a.out.match(/Added (asr-\d+)/)![1]!;
  // Settings shows the same: protocol and model.
  let e = ((await api('/api/one/services')).body.services as any[]).find((x) => x.id === id);
  assert.equal(e.protocol, 'openai');
  assert.equal(e.model, 'whisper-large-v3');
  assert.match((await kriya(['services', 'list'])).out, new RegExp(`${id}: .*OpenAI-compatible \\(POST /v1/audio/transcriptions\\); model whisper-large-v3`));
  // Without --protocol (Settings' Add with "Detect automatically"): found, and the model from /v1/models.
  const auto = await api('/api/one/services', { url: `http://localhost:${port}`, kind: 'asr' });
  assert.equal(auto.status, 200, JSON.stringify(auto.body));
  assert.equal(auto.body.probe.protocol, 'openai');
  assert.equal(auto.body.service.protocol, 'openai');
  assert.equal(auto.body.service.model, 'whisper-large-v3');
  assert.equal((await api(`/api/one/services/${auto.body.service.id}`, undefined, 'DELETE')).status, 200);
  // services test, and a take through the server's own path (/api/voice/transcribe → voice.ts → asrclient.ts).
  const te = await kriya(['services', 'test', id]);
  assert.equal(te.code, 0, te.out);
  assert.equal((await kriya(['voice', '--mode', 'servers', '--asr', id])).code, 0);
  const pcm = Buffer.alloc(16000 * 2 * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  const r = await fetch(`${BASE}/api/voice/transcribe`, { method: 'POST', headers: { cookie, 'x-upa-panel': panelToken, 'content-type': 'audio/wav' }, body: Buffer.concat([h, pcm]) });
  const tj = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(tj));
  assert.equal(tj.text, 'hello from the take');
  assert.match(got.at(-1)!, /name="response_format"\r\n\r\njson\r\n/);
  // Switched to Kriya's protocol in Settings: Test says what /v1/transcribe answered.
  assert.equal((await api('/api/one/services', { id, protocol: 'kriya', probe: false })).status, 200);
  const k = await kriya(['services', 'test', id]);
  assert.equal(k.code, 1);
  assert.match(k.out, /Test failed: POST \/v1\/transcribe: HTTP 404/);
  e = ((await api('/api/one/services')).body.services as any[]).find((x) => x.id === id);
  assert.equal(e.protocol, 'kriya');
  // As it was for what follows.
  assert.equal((await kriya(['voice', '--mode', 'servers', '--asr', 'asr'])).code, 0);
  assert.equal((await kriya(['services', 'remove', id])).code, 0);
});

test('U11: the browser fallback in /api/voice/status, the chip’s words, and the switch (Settings and --fallback)', { timeout: 120_000 }, async () => {
  assert.equal((await api('/api/one/state')).body.voice.mode, 'servers');
  let st = (await api('/api/voice/status')).body;
  assert.equal(st.engine, 'servers');
  assert.ok(st.fallback, 'the fallback block is there while the setting is on');
  assert.deepEqual(st.fallback.down, { asr: false, tts: false });
  assert.match(st.fallback.names.asr, /^Granite Speech \(127\.0\.0\.1:\d+\)$/);
  assert.equal(typeof st.fallback.browser.asr, 'string', 'the "In this browser" models to use');
  assert.ok(Array.isArray(st.fallback.keywords));

  // The speech-to-text goes down: status says which half; the chip says what happens instead.
  const asr = fakes[0]!;
  await close(asr);
  st = await until('ASR down in the status', async () => ((await api('/api/voice/status')).body.fallback?.down.asr ? (await api('/api/voice/status')).body : null));
  assert.equal(st.fallback.down.tts, false);
  const warn = await until('the chip', async () => (await api('/api/one/voice/warn')).body.warn);
  assert.match(warn.text, /^Using this browser’s voice: Granite Speech \(127\.0\.0\.1:\d+\) is down$/);
  assert.equal(warn.fallback, true);

  // Off (Settings → Voice's switch): no fallback block, the old words.
  assert.deepEqual((await api('/api/one/voice/fallback', { on: false })).body, { fallback: false });
  assert.equal((await api('/api/voice/status')).body.fallback, undefined);
  assert.equal((await api('/api/one/voice/warn')).body.warn.text, 'Speech recognition down');
  assert.match((await kriya(['voice'])).out, /use this browser’s voice: off/);
  // On again from the command line.
  const on = await kriya(['voice', '--fallback', 'on']);
  assert.equal(on.code, 0, on.out);
  assert.match(on.out, /this browser’s voice is used: on/);
  assert.equal((await api('/api/one/state')).body.voice.fallback, true);
  assert.equal((await api('/api/one/voice/fallback', { on: 'yes' })).status, 400);

  // Back up on the same port: the status and the chip go back (the chip re-checks a down default at once).
  await fake('asr', asrPort);
  await until('ASR back in the status', async () => (await api('/api/voice/status')).body.fallback?.down.asr === false);
  await until('the chip clears', async () => (await api('/api/one/voice/warn')).body.warn === null);
  assert.doesNotMatch(out, /services: .*(notif|inbox)/i);
  const f = path.join(HOME, 'state', 'state.json');
  const inbox = fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')).inbox ?? []) : [];
  assert.deepEqual(inbox.filter((i: any) => /browser’s voice|fallback|down|speech/i.test(`${i.from} ${i.text}`)), [], 'nothing in the inbox (N4)');
  assert.match(out, /kriya-one: voice fallback to this browser's voice off \(the panel\)/);
});

test('the command’s words and exit codes (a stub server): restart needed → 3', async () => {
  const { run, statusText, RESTART, Usage } = await import('../server/onecli-run.ts');
  const st = { voice: { mode: 'servers', effective: 'servers', fallback: true, asr: { id: 'asr', url: 'localhost:8150' }, tts: null, warn: null }, firewall: { hostPorts: ['8150'], dests: [], boot: { hostPorts: 'none', dests: '', lan: '1' }, network: 'bridge' }, restart: true, canRestart: true };
  const svc = { id: 'asr', kind: 'asr', label: 'speech-to-text', url: 'http://host.docker.internal:8150', typed: 'http://localhost:8150', default: true, enabled: true, hasToken: false };
  const calls: unknown[] = [];
  const call = async (method: string, p: string, body?: unknown) => (calls.push([method, p, body]), { status: 200, body: { ...st, ok: true, service: svc, services: [svc], probe: { ok: false, ms: 3, error: 'Kriya One’s firewall closes http://localhost:8150 until it restarts', notes: [] } } });
  const r = await run(['services', 'add', 'localhost:8150', '--kind=asr', '--no-test'], call);
  assert.equal(r.code, RESTART);
  assert.match(r.text, /Test failed: Kriya One’s firewall closes/);
  assert.match(r.text, /Firewall: the services in use need this machine's port 8150\.\nKriya One must restart to let them through\./);
  assert.deepEqual(calls[1], ['POST', '/api/one/services', { url: 'localhost:8150', kind: 'asr', probe: false }]);
  assert.equal((await run(['voice', '--mode', 'servers'], call)).code, RESTART);
  assert.equal((await run(['voice'], call)).code, RESTART);
  assert.equal((await run(['services', 'list', '--json'], call)).code, 0, 'a list is a list');
  await assert.rejects(run(['services', 'add'], call), Usage);
  assert.equal(statusText({ ...svc, enabled: false }), 'off');
  assert.equal(statusText({ ...svc, unused: 'voice is off' }), 'not used');
  assert.equal(statusText(svc), 'not checked yet');
  assert.equal(statusText({ ...svc, lastCheck: { ok: true, ms: 12, at: '' } }), 'up · 12 ms');
  assert.equal(statusText({ ...svc, lastCheck: { ok: false, ms: 1, at: '' } }), 'down');
  const host = await run(['voice'], async () => ({ status: 200, body: { ...st, restart: false, firewall: { ...st.firewall, network: 'host' } } }));
  assert.equal(host.code, 0);
  assert.match(host.text, /Firewall: none \(host network\)/);
});

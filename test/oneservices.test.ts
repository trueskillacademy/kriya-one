import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { freePort, tmpDir } from './harness.ts';

// Kriya One's service registry (server/oneservices.ts), in process on a temp home, against fake servers on 127.0.0.1:
// an Ollama-like llm (/v1/models, /v1/messages, /api/show), an OpenAI-only llm (/v1/chat/completions only), a TTS with
// /v1/voices, an ASR, an embedding server (768 dimensions), and a port where nothing listens. The probe and its kind
// guessing, one default per kind, the services file it gives services.ts, the migration of one.json's voice servers,
// tokens kept out of every view, a health change kept for Settings only (never an inbox line), and the speech
// services left unchecked while voice runs in the browser.

const HOME = tmpDir('kriya-oneservices-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
const svc = await import('../server/oneservices.ts');
const { readOwn, writeOwn } = await import('../server/one.ts');
const { oneSettings, oneSetting } = await import('../server/onesettingsreg.ts');
const { store } = await import('../server/store.ts');
store.load();

type Handler = (req: http.IncomingMessage, body: string) => { status?: number; json?: unknown; raw?: Buffer; type?: string } | null;
const hits: Record<string, string[]> = {};
async function fake(name: string, h: Handler) {
  hits[name] = [];
  const s = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    hits[name]!.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`);
    const r = h(req, body);
    if (!r) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{"detail":"Not Found"}');
    if (r.raw) return void res.writeHead(r.status ?? 200, { 'content-type': r.type ?? 'audio/wav' }).end(r.raw);
    res.writeHead(r.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(r.json));
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  return { server: s, url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, port: (s.address() as { port: number }).port };
}
const wav = () => {
  const pcm = Buffer.alloc(3200);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
};
const anthropic = (model: string) => ({ id: 'msg_1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'p' }], stop_reason: 'max_tokens', usage: { input_tokens: 1, output_tokens: 1 } });

let ollama: Awaited<ReturnType<typeof fake>>;
let openai: Awaited<ReturnType<typeof fake>>;
let tts: Awaited<ReturnType<typeof fake>>;
let asr: Awaited<ReturnType<typeof fake>>;
let emb: Awaited<ReturnType<typeof fake>>;
let locked: Awaited<ReturnType<typeof fake>>;
let dead = '';
let applied = 0;

before(async () => {
  // Ollama ≥ 0.14: no /health, /v1/models, Anthropic's /v1/messages, the context in /api/show.
  ollama = await fake('ollama', (req, body) => {
    if (req.url === '/v1/models') return { json: { object: 'list', data: [{ id: 'qwen3:1.7b', object: 'model' }, { id: 'gpt-oss:20b', object: 'model' }] } };
    if (req.url === '/v1/messages' && req.method === 'POST') return { json: anthropic(JSON.parse(body).model) };
    if (req.url === '/api/show' && req.method === 'POST') return { json: { model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 40960 }, capabilities: ['completion', 'tools', 'vision'] } };
    return null;
  });
  openai = await fake('openai', (req) => {
    if (req.url === '/health') return { json: { ok: true } };
    if (req.url === '/v1/models') return { json: { data: [{ id: 'Qwen/Qwen3-8B', max_model_len: 16384, architecture: { input_modalities: ['text'] } }] } };
    if (req.url === '/v1/chat/completions' && req.method === 'POST') return { json: { choices: [{ message: { content: 'p' } }] } };
    return null;
  });
  tts = await fake('tts', (req) => {
    if (req.url === '/health') return { json: { status: 'ok' } };
    if (req.url === '/v1/voices') return { json: { voices: [{ id: 'Aria', gender: 'female' }, { id: 'Leo', gender: 'male' }, 'plain'], default: 'Aria' } };
    if (req.url === '/v1/tts' && req.method === 'POST') return { raw: wav() };
    return null;
  });
  asr = await fake('asr', (req) => {
    if (req.url === '/health') return { json: { status: 'ok' } };
    if (req.url === '/v1/transcribe' && req.method === 'POST') return { json: { text: '' } };
    if (req.url === '/v1/models') return { json: { data: [{ id: 'granite-speech' }, { id: 'whisper-large' }] } };
    return null;
  });
  emb = await fake('emb', (req, body) => {
    if (req.url === '/health') return { json: { status: 'ok' } };
    if (req.url === '/v1/models') return { json: { data: [{ id: 'embeddinggemma-300m' }] } };
    if (req.url === '/v1/embeddings' && req.method === 'POST') return { json: { data: [{ embedding: Array(768).fill(0.1) }], model: JSON.parse(body).model } };
    return null;
  });
  locked = await fake('locked', (req) => (req.headers.authorization === 'Bearer right-token' ? (req.url === '/v1/voices' ? { json: { voices: [{ id: 'x' }] } } : req.url === '/v1/tts' ? { raw: wav() } : { json: {} }) : { status: 401, json: { error: 'unauthorized' } }));
  dead = `http://127.0.0.1:${await freePort()}`;
});
after(() => {
  svc.stop();
  for (const f of [ollama, openai, tts, asr, emb, locked]) f.server.close();
});
beforeEach(() => {
  svc._reset();
  fs.rmSync(path.join(HOME, '.one'), { recursive: true, force: true });
  fs.mkdirSync(path.join(HOME, '.one'), { recursive: true, mode: 0o700 });
  applied = 0;
});
const boot = (extra: Partial<Parameters<typeof svc.init>[0]> = {}) => svc.init({ read: readOwn, write: writeOwn, apply: () => void applied++, healthMs: 0, ...extra });

test('the probe: an Ollama-like llm speaks Anthropic (it can run Claude Code), its models and context', async () => {
  boot();
  const p = await svc.probe(ollama.url, 'llm');
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.equal(p.api, 'anthropic');
  assert.equal(p.engineReady, true);
  assert.deepEqual(p.models, ['qwen3:1.7b', 'gpt-oss:20b']);
  assert.equal(p.model, 'qwen3:1.7b');
  assert.equal(p.context, 40960, 'Ollama says the context in /api/show');
  assert.equal(p.vision, true, 'NAT-SHELL1: and whether it sees images (capabilities: vision)');
  assert.equal(svc.upsert({ url: ollama.url, kind: 'llm' }, 'user', svc.foundOf(p)).vision, true, 'kept on the entry');
  assert.ok(hits.ollama!.some((h) => h.startsWith('POST /v1/messages Bearer local-no-key')), 'a dummy token when it has none');
});

test('the probe: an OpenAI-only llm is recorded as openai, refused for the engine, with a short context warned', async () => {
  boot();
  const p = await svc.probe(openai.url, 'llm');
  assert.equal(p.api, 'openai');
  assert.equal(p.engineReady, false);
  assert.equal(p.context, 16384);
  assert.equal(p.vision, false, 'NAT-SHELL1: input_modalities without image: a text-only model');
  assert.ok(p.notes.some((n) => /Anthropic-compatible endpoint/.test(n) && /LiteLLM/.test(n)), p.notes.join(' | '));
  assert.ok(p.notes.some((n) => /16384 tokens/.test(n)));
  const e = svc.upsert({ url: openai.url, kind: 'llm' }, 'user', svc.foundOf(p));
  assert.equal(e.api, 'openai');
  assert.deepEqual(svc.anthropicLlms(), [], 'only an Anthropic endpoint can run the local harness');
  assert.match(String((svc.view()[0] as any).warning), /16384 tokens/);
});

test('the probe guesses the kind from what answers: tts, asr (even with /v1/models), embedding, llm; dead port; host:port', async () => {
  boot();
  const t = await svc.probe(tts.url.replace('http://', ''));
  assert.equal(t.url, tts.url, 'host:port means http://');
  assert.equal(t.kind, 'tts');
  assert.equal(t.guessed, true);
  assert.deepEqual(t.voices, ['Aria', 'Leo', 'plain']);
  assert.equal(t.voice, 'Aria');
  assert.equal(t.ok, true, JSON.stringify(t));
  const a = await svc.probe(asr.url);
  assert.equal(a.kind, 'asr');
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.deepEqual(a.models, ['granite-speech', 'whisper-large']);
  const e = await svc.probe(emb.url);
  assert.equal(e.kind, 'embedding');
  assert.equal(e.dims, 768);
  assert.equal(e.model, 'embeddinggemma-300m');
  const l = await svc.probe(ollama.url);
  assert.equal(l.kind, 'llm');
  assert.equal(l.api, 'anthropic');
  const x = await svc.probe(dead);
  assert.equal(x.reachable, false);
  assert.equal(x.ok, false);
  assert.match(x.error!, /nothing listens|not reachable/);
  // A port the container's firewall closes (this machine, before a restart): the probe says so, not "nothing listens".
  boot({ closed: (u) => u === dead });
  const fw = await svc.probe(dead);
  assert.equal(fw.firewalled, true);
  assert.match(fw.error!, /firewall closes .* add it with its kind .* then Restart/);
  boot();
  const k = await svc.probe(locked.url, 'tts');
  assert.equal(k.needsToken, true);
  assert.match(k.error!, /add its token in Settings → Models & services/);
  assert.throws(() => svc.normalizeUrl('ftp://x'), /not an http/);
  assert.throws(() => svc.normalizeUrl('http://user:pw@x:1'), /not an http/);
});

test('one default per kind; the services file services.ts reads; speech only while voice is on servers; tokens never in a view', async () => {
  boot();
  const a = svc.upsert({ url: tts.url, kind: 'tts', label: 'Magpie', voice: 'Aria', token: 'tts-secret' }, 'user');
  const b = svc.upsert({ url: tts.url.replace('127.0.0.1', 'localhost'), kind: 'tts', label: 'Qwen TTS' }, 'agent');
  assert.equal(a.default, true, 'the first of a kind is its default');
  assert.equal(b.default, false);
  assert.equal(b.id, 'tts-2');
  assert.equal(b.addedBy, 'agent');
  svc.setDefault('tts-2');
  assert.deepEqual(svc.list().filter((s) => s.kind === 'tts').map((s) => s.default), [false, true]);
  const l = svc.upsert({ url: ollama.url, kind: 'llm', model: 'qwen3:1.7b', models: ['qwen3:1.7b', 'gpt-oss:20b'] }, 'user', { api: 'anthropic' });
  const m = svc.upsert({ url: emb.url, kind: 'embedding', model: 'embeddinggemma-300m' }, 'user', { dims: 768 });
  assert.equal(l.default && m.default, true);
  // The same address and kind again: the same entry (no duplicate), its token kept when none is given.
  assert.equal(svc.upsert({ url: tts.url + '/', kind: 'tts' }, 'user').id, 'tts');
  assert.equal(svc.get('tts')!.token, 'tts-secret');
  assert.throws(() => svc.upsert({ id: 'tts', kind: 'asr' }, 'user'), /is a text-to-speech service, not speech-to-text/, 'a service keeps its kind');
  assert.ok(applied >= 5, 'every change writes the files again (one.ts applyVoice)');

  let f = svc.servicesJson(false);
  assert.deepEqual(Object.keys(f.services).sort(), ['embedding', 'llm'], 'no speech services unless voice is on servers');
  assert.deepEqual(f.services.embedding, { kind: 'embedding', label: 'embeddings', url: emb.url, health_path: '/health', default: true, model: 'embeddinggemma-300m' });
  f = svc.servicesJson(true);
  assert.deepEqual(f.services.tts, { kind: 'tts', label: 'Magpie', url: tts.url, health_path: '/health', token: 'tts-secret', voice: 'Aria' });
  assert.equal((f.services['tts-2'] as any).default, true);
  assert.deepEqual((f.services.llm as any).models, ['qwen3:1.7b', 'gpt-oss:20b']);

  // services.ts on that file: service('embedding') gives {url, model, token} (workstream D relies on it).
  const file = path.join(HOME, 'svc.json');
  fs.writeFileSync(file, JSON.stringify(f));
  process.env.UPA_SERVICES_FILE = file;
  const services = await import('../server/services.ts');
  services.resetServices();
  assert.equal(services.service('embedding')?.url, emb.url);
  assert.equal(services.service('embedding')?.model, 'embeddinggemma-300m');
  assert.equal(services.service('tts')?.id, 'tts-2');
  assert.equal(services.byId('tts')?.token, 'tts-secret');
  assert.equal(services.byId('tts')?.voice, 'Aria');
  delete process.env.UPA_SERVICES_FILE;

  svc.setEnabled('embedding', false);
  assert.equal(svc.servicesJson(false).services.embedding, undefined, 'a service turned off is not in the file');
  assert.deepEqual(svc.urls(false), [ollama.url]);
  svc.remove('tts-2');
  assert.equal(svc.get('tts')!.default, true, 'the next of its kind becomes the default');

  const v = JSON.stringify(svc.view());
  assert.ok(!v.includes('tts-secret'), 'no token in a view');
  assert.equal((svc.view().find((s) => s.id === 'tts') as any).hasToken, true);
  assert.equal(fs.statSync(path.join(HOME, '.one', 'registry.json')).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(path.join(HOME, '.one', 'registry.json'), 'utf8').includes('tts-secret'), 'the token stays in the server’s own file');
});

test('migration: one.json’s voice servers become the default asr and tts entries, once', async () => {
  const old = { asr: { url: asr.url, typed: asr.url, token: 'a-tok' }, tts: { url: tts.url, typed: tts.url.replace('127.0.0.1', 'localhost'), voice: 'Leo' } };
  boot({ oldVoice: () => old });
  assert.deepEqual(svc.list().map((s) => [s.id, s.kind, s.default, s.enabled, s.voice ?? null]), [['asr', 'asr', true, true, null], ['tts', 'tts', true, true, 'Leo']]);
  assert.equal(svc.get('asr')!.token, 'a-tok');
  assert.equal(svc.get('tts')!.typed, old.tts.typed);
  svc.remove('asr');
  svc._reset();
  boot({ oldVoice: () => old });
  assert.deepEqual(svc.list().map((s) => s.id), ['tts'], 'migrated once: a removed one stays removed');
});

test('settings: each service registers its own (voice, model, default, enabled); a removed one reads undefined', async () => {
  boot();
  svc.upsert({ url: tts.url, kind: 'tts' }, 'user');
  svc.upsert({ url: ollama.url, kind: 'llm', model: 'qwen3:1.7b' }, 'user', { api: 'anthropic' });
  const keys = oneSettings().map((s) => s.key).filter((k) => k.startsWith('services.'));
  for (const k of ['services.tts.voice', 'services.tts.default', 'services.tts.enabled', 'services.llm.model', 'services.llm.default', 'services.llm.enabled']) assert.ok(keys.includes(k), k);
  assert.equal(oneSetting('services.tts.voice')!.approval, 'none');
  assert.equal(oneSetting('services.tts.enabled')!.approval, 'ask', 'turning a service on sends data there: ask');
  await oneSetting('services.tts.voice')!.set!('Leo');
  assert.equal(svc.get('tts')!.voice, 'Leo');
  await assert.rejects(async () => oneSetting('services.tts.voice')!.set!('bad<voice>'), /not a voice name/);
  svc.remove('tts');
  assert.equal(await oneSetting('services.tts.voice')!.get(), undefined);
});

test('voices and models for the pickers; Test keeps what it found', async () => {
  boot();
  svc.upsert({ url: tts.url, kind: 'tts' }, 'user');
  svc.upsert({ url: asr.url, kind: 'asr' }, 'user');
  svc.upsert({ url: ollama.url, kind: 'llm' }, 'user');
  const v = await svc.voices('tts');
  assert.equal(v.ok, true);
  assert.deepEqual(v.voices.map((x) => x.id), ['Aria', 'Leo', 'plain']);
  assert.equal(v.voices[0]!.label, 'Aria · female');
  assert.equal(v.default, 'Aria');
  const m = await svc.models('asr');
  assert.deepEqual(m.models, ['granite-speech', 'whisper-large']);
  await assert.rejects(async () => svc.voices('asr'), /not a text-to-speech/);
  const t = await svc.test('llm');
  assert.equal(t.api, 'anthropic');
  const e = svc.get('llm')!;
  assert.equal(e.api, 'anthropic');
  assert.equal(e.model, 'qwen3:1.7b');
  assert.equal(e.context, 40960);
  assert.equal(e.lastCheck?.ok, true);
  assert.deepEqual(svc.anthropicLlms().map((x) => x.id), ['llm']);
});

test('health (N4): a service that goes down shows in the view within a cycle, and the assistant hears nothing of it', async () => {
  const flaky = await fake('flaky', (req) => (req.url === '/health' ? { json: { ok: true } } : null));
  boot();
  svc.upsert({ url: flaky.url, kind: 'other', label: 'Flaky' }, 'user');
  svc.upsert({ url: ollama.url, kind: 'llm' }, 'user');
  await svc.checkAll();
  assert.equal(svc.get('other')!.lastCheck?.ok, true);
  assert.equal(svc.get('llm')!.lastCheck?.ok, true, 'an llm without /health: /v1/models answers');
  const before = store.state.inbox.length;
  await new Promise<void>((r) => flaky.server.close(() => r()));
  flaky.server.closeAllConnections?.();
  svc.startHealth(150);
  const end = Date.now() + 5000;
  while (svc.get('other')!.lastCheck?.ok !== false && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  assert.equal(svc.get('other')!.lastCheck?.ok, false, 'down within a cycle');
  assert.match((svc.view().find((s) => s.id === 'other') as any).lastCheck.error, /nothing listens|not reachable/);
  // Back up: the view says so.
  const back = await fake('back', (req) => (req.url === '/health' ? { json: { ok: true } } : null));
  svc.upsert({ id: 'other', url: back.url }, 'user');
  while (svc.get('other')!.lastCheck?.ok !== true && Date.now() < end + 5000) await new Promise((r) => setTimeout(r, 50));
  assert.equal(svc.get('other')!.lastCheck?.ok, true, 'up again');
  svc.stop();
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(store.state.inbox.slice(before).filter((i: any) => i.from === 'services'), [], 'no inbox line, down or up');
  assert.ok(!('notified' in JSON.parse(fs.readFileSync(path.join(HOME, '.one', 'registry.json'), 'utf8'))), 'no notification bookkeeping');
  back.server.close();
});

test('N5: voice "In this browser": the speech services are not checked, say why, and a probe of one doesn’t say "add it"', async () => {
  let why: string | null = 'voice is set to “In this browser”';
  const closedUrls = new Set<string>();
  boot({ speechUnused: () => why, closed: (u) => closedUrls.has(u) });
  svc.upsert({ url: tts.url, kind: 'tts', label: 'Magpie' }, 'user');
  svc.upsert({ url: dead, kind: 'asr', label: 'Granite Speech' }, 'user');
  svc.upsert({ url: ollama.url, kind: 'llm' }, 'user');
  svc.get('asr')!.lastCheck = { ok: false, ms: 1, at: new Date().toISOString(), error: 'nothing listens' }; // from before
  hits.tts!.length = 0;
  const r = await svc.checkAll();
  assert.deepEqual(r.map((x) => x.id), ['llm'], 'only the llm is checked');
  assert.equal(hits.tts!.length, 0, 'the TTS got no request');
  const v = (id: string) => svc.view().find((s) => s.id === id) as any;
  assert.equal(v('tts').unused, 'voice is set to “In this browser”');
  assert.equal(v('asr').unused, 'voice is set to “In this browser”');
  assert.equal(v('asr').lastCheck, undefined, 'the old "down" is gone');
  assert.equal(v('llm').unused, undefined);
  // Test (a probe) of the added ASR the firewall closes: it is added, voice doesn't use it; no "add it with its kind".
  closedUrls.add(dead);
  const t = await svc.test('asr');
  assert.equal(t.firewalled, true);
  assert.match(t.error!, /^Granite Speech is added, but not used now: voice is set to “In this browser”\. Kriya One's firewall closes/);
  assert.doesNotMatch(t.error!, /add it with its kind/);
  // Voice back on servers: they are checked again; a port the boot firewall still closes says so, not "nothing listens".
  why = null;
  await svc.checkAll();
  assert.equal(v('tts').unused, undefined);
  assert.equal(v('tts').lastCheck.ok, true);
  assert.equal(v('asr').lastCheck.ok, false);
  assert.match(v('asr').lastCheck.error, /^Kriya One's firewall closes .* until Kriya One restarts$/);
  const t2 = await svc.test('asr');
  assert.match(t2.error!, /^Granite Speech is added: Kriya One's firewall lets .* through after a restart\. Restart Kriya One$/);
});

// R7: a service that answers its own health path (a video server: 200 on /ready, 404 on /health) is up when it has one.
const routeCall = async (p: string, method: string, body: unknown) => {
  let out: { status: number; body: any } | null = null;
  const ctx = { json: (_res: unknown, status: number, b: unknown) => void (out = { status, body: b }), readJson: async () => body };
  assert.equal(await svc.route({} as http.IncomingMessage, {} as http.ServerResponse, p, method, ctx as any), true);
  return out!;
};
const readyServer = (name: string) => fake(name, (req) => (req.url === '/ready' ? { json: { ok: true } } : null));

test('R7 (d): no health path: the probe asks /health as before (404 there: reachable, not up); a bad path falls back to it', async () => {
  const ready = await readyServer('ready-d');
  try {
    boot();
    const p = await svc.probe(ready.url, 'other');
    assert.equal(p.reachable, true);
    assert.equal(p.ok, false);
    assert.match(p.error!, /GET \/health/);
    assert.ok(hits['ready-d']!.some((h) => h.startsWith('GET /health ')));
    assert.ok(!hits['ready-d']!.some((h) => h.startsWith('GET /ready ')), 'no other path without one');
    const bad = await svc.probe(ready.url, 'other', undefined, undefined, undefined, undefined, 'ready');
    assert.equal(bad.ok, false, 'a path without a leading / is ignored: /health');
    // An llm on an OpenAI-style base still falls back to /v1/models.
    const o = await svc.probe(ollama.url + '/v1', 'llm');
    assert.equal(o.reachable, true);
  } finally {
    ready.server.close();
  }
});

test('R7 (c): probing and adding with health_path /ready: reachable and up, the path stored', async () => {
  const ready = await readyServer('ready-c');
  try {
    boot();
    const p = await svc.probe(ready.url, 'other', undefined, undefined, undefined, undefined, '/ready');
    assert.equal(p.reachable, true);
    assert.equal(p.ok, true, JSON.stringify(p));
    const pr = await routeCall('/api/one/services/probe', 'POST', { url: ready.url, kind: 'other', health_path: '/ready' });
    assert.equal(pr.body.ok, true, JSON.stringify(pr.body));
    // No kind given: it answers /ready but no API Kriya knows → "other", up.
    const g = await routeCall('/api/one/services/probe', 'POST', { url: ready.url, health_path: '/ready' });
    assert.equal(g.body.kind, 'other');
    assert.equal(g.body.ok, true, JSON.stringify(g.body));
    // The panel's add (what `kriya services add --health-path /ready` sends).
    const add = await routeCall('/api/one/services', 'POST', { url: ready.url, kind: 'other', label: 'Video', health_path: '/ready' });
    assert.equal(add.body.probe.ok, true, JSON.stringify(add.body.probe));
    assert.equal(svc.get('other')!.health_path, '/ready');
    assert.equal(svc.get('other')!.lastCheck?.ok, true);
  } finally {
    ready.server.close();
  }
});

test('R7 (a): Test of a saved entry with health_path /ready: up', async () => {
  const ready = await readyServer('ready-a');
  try {
    boot();
    svc.upsert({ url: ready.url, kind: 'other', label: 'Video', health_path: '/ready' }, 'user', { lastCheck: { ok: false, ms: 1, at: new Date().toISOString(), error: 'HTTP 404' } });
    const t = await svc.test('other');
    assert.equal(t.ok, true, JSON.stringify(t));
    assert.equal(svc.get('other')!.lastCheck?.ok, true);
    const tr = await routeCall('/api/one/services/other/test', 'POST', {});
    assert.equal(tr.body.probe.ok, true);
    // The health check agrees (it already used the path).
    await svc.checkAll();
    assert.equal(svc.get('other')!.lastCheck?.ok, true);
  } finally {
    ready.server.close();
  }
});

test('R7 (b): an edit of a saved entry probes with its health path, or the one the edit gives', async () => {
  const ready = await readyServer('ready-b');
  const ready2 = await readyServer('ready-b2');
  try {
    boot();
    svc.upsert({ url: ready.url, kind: 'other', label: 'Video', health_path: '/ready' }, 'user');
    const ed = await routeCall('/api/one/services', 'POST', { id: 'other', url: ready2.url });
    assert.equal(ed.body.probe.ok, true, JSON.stringify(ed.body.probe));
    assert.equal(svc.get('other')!.health_path, '/ready');
    assert.ok(hits['ready-b2']!.some((h) => h.startsWith('GET /ready ')));
    const ed2 = await routeCall('/api/one/services', 'POST', { id: 'other', url: ready.url, health_path: '/health' });
    assert.equal(ed2.body.probe.ok, false, 'the edit’s own path: /health answers 404');
    assert.equal(svc.get('other')!.health_path, '/health');
  } finally {
    ready.server.close();
    ready2.server.close();
  }
});

test('NAT-SHELL1: visionIn reads the vision a /v1/models answer gives (OpenRouter, LiteLLM, capabilities), else unknown', () => {
  assert.equal(svc.visionIn({ data: [{ id: 'm', architecture: { input_modalities: ['text', 'image'] } }] }, 'm'), true);
  assert.equal(svc.visionIn({ data: [{ id: 'm', input_modalities: ['text'] }] }, 'm'), false);
  assert.equal(svc.visionIn({ data: [{ id: 'm', supports_vision: true }] }, 'm'), true);
  assert.equal(svc.visionIn({ data: [{ id: 'm', model_info: { supports_vision: false } }] }, 'm'), false);
  assert.equal(svc.visionIn({ data: [{ id: 'm', capabilities: ['completion', 'vision'] }] }, 'm'), true);
  assert.equal(svc.visionIn({ data: [{ id: 'other', supports_vision: true }, { id: 'm' }] }, 'm'), undefined, 'the model asked for, not another');
  assert.equal(svc.visionIn({ data: [{ id: 'm', max_model_len: 4096 }] }, 'm'), undefined, 'nothing said: unknown (no image tool)');
  // The user (or the assistant) may say it: kept until a probe learns otherwise.
  boot();
  const e = svc.upsert({ url: 'http://192.0.2.9:8000/v1', kind: 'llm', model: 'm', vision: true }, 'user');
  assert.equal(e.vision, true);
  assert.equal(svc.upsert({ id: e.id, label: 'renamed' }, 'user').vision, true, 'a later edit keeps it');
  assert.equal(svc.upsert({ id: e.id, vision: false }, 'user').vision, false);
});

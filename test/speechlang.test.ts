import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// NAT-LANG1: language picker & language propagation for speech services (ASR + TTS).
// Tests use fake local HTTP servers and temp dirs only.

const HOME = tmpDir('t2-lang1-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
const ONE = path.join(HOME, '.one');
fs.mkdirSync(ONE, { recursive: true, mode: 0o700 });

const { store } = await import('../server/store.ts');
const { config } = await import('../server/config.ts');
const { callVerb } = await import('../server/verbs.ts');
const canvas = await import('../server/canvas.ts');
const svc = await import('../server/oneservices.ts');
const settingsVerbs = await import('../server/onesettingsverbs.ts');
const { oneSetting, oneSettings } = await import('../server/onesettingsreg.ts');
const { resetServices } = await import('../server/services.ts');
const voice = await import('../server/voice.ts');
const audiorender = await import('../server/audiorender.ts');

store.load();

const readOwn = <T>(n: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ONE, n), 'utf8')) as T;
  } catch {
    return null;
  }
};
const writeOwn = (n: string, d: unknown) => fs.writeFileSync(path.join(ONE, n), JSON.stringify(d, null, 2));

const wav = () => svc.silence();

type Hit = { method: string; url: string; body: string };
const ttsHits: Hit[] = [];
const asrHits: Hit[] = [];

let ttsServer: http.Server;
let asrServer: http.Server;
let ttsUrl = '';
let asrUrl = '';

const readBody = (req: http.IncomingMessage) =>
  new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });

const master = { session: 'master', role: 'master', workerId: null } as const;
const verb = (name: string, args: Record<string, unknown> = {}) => callVerb(name, args, master as any, 'mcp') as Promise<any>;

before(async () => {
  config.nativeVoice = null;
  config.browserVoice = null;

  // Fake Maya-2-like TTS server: advertises voices with language/languages + top-level languages
  ttsServer = http.createServer(async (req, res) => {
    const body = await readBody(req);
    ttsHits.push({ method: req.method ?? '', url: req.url ?? '', body });
    if (req.url === '/health') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    if (req.url === '/v1/voices') {
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          default: 'Ananya',
          languages: ['en', 'en-IN', 'hi', 'kn', 'ta'],
          voices: [
            { id: 'Ananya', gender: 'female', language: 'hi' },
            { id: 'Rohan', gender: 'male', languages: ['en-IN', 'te'] },
          ],
        }),
      );
    }
    if (req.url === '/v1/tts') {
      const b = wav();
      return void res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': String(b.length) }).end(b);
    }
    res.writeHead(404).end('{}');
  });

  // Fake Kriya ASR server: /v1/models lists language codes + model with languages
  asrServer = http.createServer(async (req, res) => {
    const body = await readBody(req);
    asrHits.push({ method: req.method ?? '', url: req.url ?? '', body });
    if (req.url === '/health') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    if (req.url === '/v1/models') {
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          data: [
            { id: 'granite-speech', languages: ['en', 'en-IN', 'hi', 'mr'] },
            { id: 'kn' },
          ],
        }),
      );
    }
    if (req.url === '/v1/transcribe') {
      return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"namaste"}');
    }
    res.writeHead(404).end('{}');
  });

  await new Promise<void>((r) => ttsServer.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>((r) => asrServer.listen(0, '127.0.0.1', () => r()));
  ttsUrl = `http://127.0.0.1:${(ttsServer.address() as { port: number }).port}`;
  asrUrl = `http://127.0.0.1:${(asrServer.address() as { port: number }).port}`;

  settingsVerbs.init({ read: readOwn, write: writeOwn });
});

after(() => {
  svc._reset();
  delete process.env.UPA_SERVICES_FILE;
  resetServices();
  ttsServer.close();
  asrServer.close();
});

function boot() {
  svc._reset();
  for (const f of ['registry.json', 'services.json', 'pending-changes.json']) {
    try {
      fs.unlinkSync(path.join(ONE, f));
    } catch {}
  }
  svc.init({
    read: readOwn,
    write: writeOwn,
    healthMs: 0,
    apply: () => {
      writeOwn('services.json', svc.servicesJson(true));
      process.env.UPA_SERVICES_FILE = path.join(ONE, 'services.json');
      resetServices();
    },
  });
}

test('NAT-LANG1: probe extracts supported languages from TTS /v1/voices and ASR /v1/models', async () => {
  boot();
  const pt = await svc.probe(ttsUrl, 'tts', undefined, undefined, undefined, 'hi');
  assert.equal(pt.ok, true, JSON.stringify(pt));
  assert.deepEqual((pt as any).languages, ['en', 'en-IN', 'hi', 'kn', 'ta', 'te']);
  // Probe sent the requested language to /v1/tts
  const lastTts = JSON.parse(ttsHits.filter((h) => h.url === '/v1/tts').at(-1)!.body);
  assert.equal(lastTts.language, 'hi');

  const pa = await svc.probe(asrUrl, 'asr', undefined, undefined, undefined, 'kn');
  assert.equal(pa.ok, true, JSON.stringify(pa));
  assert.deepEqual((pa as any).languages, ['en', 'en-IN', 'hi', 'mr', 'kn']);
  // Probe sent the requested language to /v1/transcribe
  const lastAsr = asrHits.filter((h) => h.url === '/v1/transcribe').at(-1)!.body;
  assert.match(lastAsr, /name="language"\r?\n\r?\nkn/);
});

test('NAT-LANG1: TTS and ASR store language, expose it in services.json and settings, and support clearing to Auto', async () => {
  boot();
  const t = svc.upsert({ url: ttsUrl, kind: 'tts', voice: 'Ananya', language: 'hi' }, 'user', { languages: ['en', 'hi'] } as any);
  const a = svc.upsert({ url: asrUrl, kind: 'asr', language: 'en-IN' }, 'user', { languages: ['en', 'en-IN', 'hi'] } as any);
  assert.equal(t.language, 'hi');
  assert.deepEqual((t as any).languages, ['en', 'hi']);
  assert.equal(a.language, 'en-IN');

  const sj = svc.servicesJson(true).services as Record<string, any>;
  assert.equal(sj[t.id].language, 'hi', 'TTS language written to services.json');
  assert.equal(sj[a.id].language, 'en-IN', 'ASR language written to services.json');

  // Registered settings include services.<id>.language for both tts and asr
  const keys = oneSettings().map((s) => s.key);
  assert.ok(keys.includes(`services.${t.id}.language`));
  assert.ok(keys.includes(`services.${a.id}.language`));
  assert.equal(await oneSetting(`services.${t.id}.language`)!.get(), 'hi');

  // Clearing language resets to auto-detect (undefined on entry, omitted in services.json)
  await oneSetting(`services.${t.id}.language`)!.set!('');
  assert.equal(svc.get(t.id)!.language, undefined);
  assert.equal((svc.servicesJson(true).services as Record<string, any>)[t.id].language, undefined);
});

test('NAT-LANG1: service_add, service_set, and service_list accept and show language for TTS and ASR', async () => {
  boot();
  // service_add with language on TTS (requires approval)
  const add = await verb('service_add', { url: ttsUrl, kind: 'tts', voice: 'Ananya', language: 'ta' });
  assert.equal(add.status, 'pending', JSON.stringify(add));
  canvas.decide(add.approval_id, 'approve', null);
  await new Promise((r) => setTimeout(r, 30));
  const done = await verb('service_add', { url: ttsUrl, approval_id: add.approval_id });
  assert.equal(done.added, true, JSON.stringify(done));
  assert.equal(done.service.language, 'ta');
  assert.deepEqual(done.service.languages, ['en', 'en-IN', 'hi', 'kn', 'ta', 'te']);

  // service_list shows language
  const list = await verb('service_list');
  assert.equal(list.services[0].language, 'ta');

  // service_set changes language on TTS immediately (no approval)
  const setRes = await verb('service_set', { id: done.service.id, language: 'en-IN' });
  assert.equal(setRes.ok, true);
  assert.equal(setRes.service.language, 'en-IN');

  // service_set clears language with ""
  const clr = await verb('service_set', { id: done.service.id, language: '' });
  assert.equal(clr.ok, true);
  assert.equal(clr.service.language, undefined);

  // service_set rejects language on non-speech service
  const other = svc.upsert({ url: 'http://127.0.0.1:9999', kind: 'other' }, 'user');
  await assert.rejects(verb('service_set', { id: other.id, language: 'hi' }), /not a speech service/);
});

test('NAT-LANG1: voice.tts(), voice.speakWav(), voice.transcribe(), and audiorender use configured service language (and fall back to en/auto)', async () => {
  boot();
  voice.ttsCache.clear();
  ttsHits.length = 0;
  asrHits.length = 0;

  // 1. Back-compat: no language set → TTS sends 'en', ASR sends no language
  svc.upsert({ url: ttsUrl, kind: 'tts', voice: 'Ananya' }, 'user');
  svc.upsert({ url: asrUrl, kind: 'asr' }, 'user');
  writeOwn('services.json', svc.servicesJson(true));
  process.env.UPA_SERVICES_FILE = path.join(ONE, 'services.json');
  resetServices();

  await voice.tts('Hello world');
  assert.equal(JSON.parse(ttsHits.filter((h) => h.url === '/v1/tts').at(-1)!.body).language, 'en');

  await voice.transcribe(wav(), 'audio/wav');
  assert.doesNotMatch(asrHits.filter((h) => h.url === '/v1/transcribe').at(-1)!.body, /name="language"/);

  // 2. Set TTS language to 'hi' and ASR language to 'kn' (even when ASR model is 'en')
  svc.upsert({ id: 'tts', language: 'hi' }, 'user');
  svc.upsert({ id: 'asr', model: 'en', language: 'kn' }, 'user');

  // Same text 'Hello world' must NOT hit stale 'en' cache entry; must request 'hi'
  await voice.tts('Hello world');
  assert.equal(JSON.parse(ttsHits.filter((h) => h.url === '/v1/tts').at(-1)!.body).language, 'hi');

  // speakWav without explicit language uses TTS service's language
  await voice.speakWav('Namaste', undefined);
  assert.equal(JSON.parse(ttsHits.filter((h) => h.url === '/v1/tts').at(-1)!.body).language, 'hi');

  // audiorender.start on server engine defaults to TTS service's language when caller omits language
  const job = audiorender.start({ text: 'Hello narration', engine: 'server' }, 'user');
  assert.equal(job.language, 'hi');
  audiorender.cancel(job.id);

  // ASR transcribe sends configured language 'kn' (winning over model='en')
  await voice.transcribe(wav(), 'audio/wav');
  assert.match(asrHits.filter((h) => h.url === '/v1/transcribe').at(-1)!.body, /name="language"\r?\n\r?\nkn/);
});

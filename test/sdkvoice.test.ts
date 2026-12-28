import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

// The speech half of the Kriya SDK (server/sdkspeech.ts over server/voice.ts): the language of each request, the
// owner first, one app never in the way of another, nothing of the owner's told to an app.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-sdkvoice-'));
Object.assign(process.env, { UPA_HOME: HOME, KRIYA_MODE: 'one', KRIYA_RUNTIME: 'native' });
const { config } = await import('../server/config.ts');
const { voiceHost } = await import('../server/voicehost.ts');
const voice = await import('../server/voice.ts');
const speech = await import('../server/sdkspeech.ts');
const { encodeWav } = await import('../server/voicedaemon/wav.ts');
after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const native = (o: object = {}) => ({ backend: 'onnx', asr: 'whisper-base', tts: 'supertonic-3', ttsVoice: '', language: 'en', device: 'auto', ...o }) as any;
const wav = (s = 1) => encodeWav(new Float32Array(16000 * s), 16000);
const calls: { kind: string; req: any; end: () => void }[] = [];
let hold = false;
const fake = (kind: string) => (req: any) => new Promise<any>((ok, no) => {
  const end = () => ok(kind === 'tts' ? { audio: wav(), type: 'audio/wav', ms: 1 } : { text: 'hello', ms: 1 });
  req.signal?.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  calls.push({ kind, req, end });
  if (!hold) end();
});
(voiceHost as any).tts = fake('tts');
(voiceHost as any).transcribe = fake('asr');
(voiceHost as any).nativeBlock = () => null;
let installed = true; // the engine, on whatever computer this runs
(voiceHost as any).getBackend('onnx').isInstalled = () => installed;
beforeEach(() => {
  calls.length = 0;
  hold = false;
  config.nativeVoice = native();
  config.browserVoice = null;
  speech._test.reset();
});
const app = (id: string) => ({ id, name: id }) as any;
const never = new AbortController().signal;
const say = (id: string, o: object = {}, signal = never) => speech.speak(app(id), { text: 'Hi there.', ...o }, signal);
const hear = (id: string, o: { lang?: string; body?: Buffer; type?: string } = {}, signal = never) => speech.listen(app(id), { body: o.body ?? wav(), type: o.type ?? 'audio/wav', lang: o.lang }, signal);
const code = (c: string, text?: RegExp) => (e: any) => (assert.equal(e.code, c, `${e.code}: ${e.message}`), text && assert.match(e.message, text), true);
const tick = () => new Promise((r) => setTimeout(r, 15));

test('voice.ts: the built-in engine speaks the language that was asked for; without one, the owner’s own', async () => {
  await voice.tts('Namaste', undefined, { language: 'hi' });
  assert.equal(calls.at(-1)!.req.language, 'hi');
  await voice.tts('Hello');
  assert.equal(calls.at(-1)!.req.language, 'en');
  config.nativeVoice = native({ language: 'hi' });
  await voice.tts('Namaste');
  assert.equal(calls.at(-1)!.req.language, 'hi', 'the owner’s own voice: as before');
});

test('Kriya’s own pages ask for no language, so their voice is as it was', () => {
  for (const f of ['web/voice.js', 'web/coach/coach.js']) {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8');
    for (const m of src.matchAll(/'\/api\/voice\/tts'.{0,300}/g)) assert.doesNotMatch(m[0], /language/);
  }
});

test('listen and speak use the language of the request, else Kriya’s', async () => {
  assert.deepEqual({ ...(await hear('a', { lang: 'hi' })), ms: 0 }, { text: 'hello', lang: 'hi', ms: 0 });
  assert.equal(calls.at(-1)!.req.language, 'hi');
  assert.equal((await hear('a')).lang, 'en');
  assert.equal((await hear('a', { lang: 'en-IN' })).lang, 'en');
  await say('a', { lang: 'hi' });
  assert.equal(calls.at(-1)!.req.language, 'hi');
});

test('a model that does not know the language says so, and nothing is spoken wrongly', async () => {
  config.nativeVoice = native({ asr: 'moonshine-base', tts: 'kitten-nano' });
  await assert.rejects(say('a', { lang: 'hi' }), code('not_ready', /Hindi/));
  await assert.rejects(hear('a', { lang: 'hi' }), code('not_ready', /Hindi/));
  assert.equal(calls.length, 0);
  await say('a', { lang: 'en' });
  await assert.rejects(say('a', { lang: 'x'.repeat(40) }), code('bad_request'));
});

test('the languages Supertonic speaks are the engine’s own list', async () => {
  const { SUPERTONIC_LANGS } = await import('../server/voicedaemon/drivers.ts');
  assert.deepEqual([...speech.SPEAKS_MANY].sort(), [...SUPERTONIC_LANGS].filter((l) => l !== 'na').sort());
});

test('voice that runs only in Kriya’s own window is not there for apps', async () => {
  config.nativeVoice = null;
  config.browserVoice = {} as any;
  await assert.rejects(hear('a'), code('not_ready'));
  assert.deepEqual(await speech.available(), { listen: false, speak: false });
});

test('what is sent is checked: size, length, kind, text', async () => {
  await assert.rejects(hear('a', { body: Buffer.alloc(0) }), code('bad_request'));
  await assert.rejects(hear('a', { body: Buffer.from('not a recording') }), code('bad_request'));
  await assert.rejects(hear('a', { type: 'text/plain' }), code('bad_request'));
  await assert.rejects(hear('a', { body: wav(61) }), code('too_large', /60 seconds/));
  await assert.rejects(say('a', { text: '  ' }), code('bad_request'));
  await assert.rejects(say('a', { text: 'x'.repeat(1201) }), code('too_large'));
  assert.equal(calls.length, 0);
});

test('any plain WAV works without ffmpeg: it goes on as 16 kHz mono', async () => {
  await hear('a', { body: encodeWav(new Float32Array(48000), 48000) });
  const w = voice.wavPcm(calls.at(-1)!.req.audio)!;
  assert.equal(w.rate, 16000);
  assert.equal(w.pcm.length / 2, 16000);
});

test('the owner’s words, workers and pages are not given to the engine for an app', async () => {
  await hear('a');
  assert.deepEqual(calls.at(-1)!.req.keywords ?? [], []);
});

test('apps take turns, one request at a time, and one app cannot fill the line', async () => {
  hold = true;
  const all = [say('a', { text: 'a1' }), say('a', { text: 'a2' }), say('a', { text: 'a3' }), say('b', { text: 'b1' })];
  await tick();
  assert.deepEqual(calls.map((c) => c.req.text), ['a1'], 'one at a time');
  for (let i = 0; i < 4; i++) (calls[i]!.end(), await tick());
  await Promise.all(all);
  assert.deepEqual(calls.map((c) => c.req.text), ['a1', 'b1', 'a2', 'a3'], 'b did not wait for all of a');
  const five = Array.from({ length: 5 }, () => say('a').catch((e) => e.code));
  await tick();
  assert.equal(await Promise.race([five[4], tick().then(() => 'waits')]), 'busy');
  hold = false;
  calls.at(-1)!.end();
  await Promise.all(five.slice(0, 4));
});

test('the owner goes first: while Kriya listens or speaks for them, apps wait', async () => {
  hold = true;
  const own = voice.tts('The owner’s reply.');
  await tick();
  const a = say('a', { text: 'the app' });
  await tick();
  assert.equal(calls.length, 1, 'the app waits');
  const own2 = voice.transcribe(wav(), 'audio/wav');
  await tick();
  assert.equal(calls.length, 2, 'the owner does not');
  calls[0]!.end();
  await tick();
  assert.equal(calls.length, 2);
  calls[1]!.end();
  await Promise.all([own, own2]);
  await tick();
  assert.equal(calls.length, 3);
  calls[2]!.end();
  await a;
});

test('an app that went away, or whose key was removed, leaves the line', async () => {
  hold = true;
  const gone = new AbortController();
  const first = say('a', { text: 'one' }, gone.signal);
  const second = say('a', { text: 'two' }, gone.signal);
  const b = say('b', { text: 'b' });
  await tick();
  gone.abort();
  await assert.rejects(first);
  await assert.rejects(second);
  await tick();
  assert.deepEqual(calls.map((c) => c.req.text), ['one', 'b']);
  calls[1]!.end();
  await b;
});

test('an engine’s own error is not told in full: no addresses, no paths', async () => {
  const was = (voiceHost as any).transcribe;
  (voiceHost as any).transcribe = async () => { throw new Error('failed at /home/someone/secret http://10.0.0.7:9'); };
  await assert.rejects(hear('a'), (e: any) => (assert.equal(e.code, 'not_ready'), assert.doesNotMatch(e.message, /someone|10\.0/), true));
  (voiceHost as any).transcribe = was;
});

test('a speech server gets the language of the request', async () => {
  let form = '';
  const srv = http.createServer(async (q, r) => {
    form = '';
    for await (const d of q) form += d.toString('latin1');
    r.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"ok"}');
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  config.nativeVoice = null;
  const was = config.asrUrl;
  (config as any).asrUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    await voice.transcribe(wav(), 'audio/wav', { language: 'hi' });
    assert.match(form, /name="language"\r\n\r\nhi\r\n/);
  } finally {
    (config as any).asrUrl = was;
    srv.close();
  }
});

// ---------------------------------------------------------------- ready for the first phrase

test('an app that may listen connects: the speech model is loaded for it, once, and never in the way', async () => {
  hold = true;
  speech.warm();
  speech.warm();
  await tick();
  assert.deepEqual(calls.map((c) => c.kind), ['asr'], 'one, however many apps connect');
  const first = hear('a', { lang: 'en' }); // said while it loads: waits for it, and is answered
  await tick();
  assert.equal(calls.length, 1);
  calls[0]!.end();
  await tick();
  assert.equal(calls.length, 2);
  calls[1]!.end();
  assert.equal((await first).text, 'hello');
  hold = false;
  speech.warm();
  await tick();
  assert.equal(calls.length, 2, 'just used: it is loaded');
});

test('nothing to load, or it fails: nobody notices', async () => {
  config.nativeVoice = null;
  speech.warm();
  await tick();
  assert.equal(calls.length, 0, 'only Kriya’s own engine: a speech server is not sent anything');
  config.nativeVoice = native();
  installed = false;
  speech.warm();
  await tick();
  assert.equal(calls.length, 0, 'the engine is not installed yet: connecting does not get it');
  installed = true;
  const was = (voiceHost as any).transcribe;
  (voiceHost as any).transcribe = async () => (calls.push({} as any), Promise.reject(new Error('no model')));
  speech.warm();
  await tick();
  assert.equal(calls.length, 1);
  speech.warm();
  await tick();
  assert.equal(calls.length, 2, 'the next app tries again');
  (voiceHost as any).transcribe = was;
  assert.equal((await hear('a')).text, 'hello');
});

test('the connection does it: with “listen”, and only then', async () => {
  const sdk = await import('../server/sdk.ts');
  const keys = await import('../server/sdkkeys.ts');
  const mem: Record<string, unknown> = {};
  sdk.init({ read: (n: string) => (mem[n] ?? null) as any, write: (n: string, d: unknown) => void (mem[n] = d) }, { engines: async () => [] });
  const srv = http.createServer().on('upgrade', (q, s, h) => void sdk.upgrade(q, s as any, h, '127.0.0.1'));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const connect = async (permissions: string[]) => {
    const { key } = keys.create({ name: permissions.join(), permissions });
    const w = new WebSocket(`ws://127.0.0.1:${(srv.address() as AddressInfo).port}/api/sdk/v1/connect`);
    await new Promise((r) => (w.onopen = r));
    const heard = new Promise((r) => (w.onmessage = r));
    w.send(JSON.stringify({ type: 'hello', key, version: 1 }));
    await heard;
    await tick();
    w.close();
  };
  await connect(['worker', 'speak']);
  assert.equal(calls.length, 0);
  await connect(['listen']);
  assert.deepEqual(calls.map((c) => c.kind), ['asr']);
  srv.closeAllConnections();
  srv.close();
});

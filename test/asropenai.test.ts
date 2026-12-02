import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { tmpDir } from './harness.ts';

// 0.4.8: OpenAI-compatible speech-to-text servers (POST /v1/audio/transcriptions: faster-whisper-server, speaches,
// vLLM audio models, Groq, self-hosted servers). server/asrclient.ts maps Kriya's form (file, keywords, model,
// language) to OpenAI's (file, model, language, prompt, response_format=json) and the answer back to {text}; the
// registry (oneservices.ts) keeps a service's protocol, finds it when it isn't given (Kriya's first, then OpenAI's),
// and checks the health of one without /health on its /v1/models; voice.ts sends takes through it. Against fake
// servers on 127.0.0.1: an OpenAI one (needs a model, like OpenAI), one without /health that answers text/plain, one
// that answers verbose_json, and a Kriya one (Granite-like).

const HOME = tmpDir('kriya-asropenai-');
process.env.UPA_HOME = HOME;
process.env.KRIYA_MODE = 'one';
const ac = await import('../server/asrclient.ts');
const svc = await import('../server/oneservices.ts');
const { readOwn, writeOwn } = await import('../server/one.ts');
const { pcmToWav, resetAsrInfo, transcribe } = await import('../server/voice.ts');
const { resetServices } = await import('../server/services.ts');
const { run, Usage } = await import('../server/onecli-run.ts');

type Got = { method: string; url: string; fields: Record<string, string>; file?: string; auth?: string };
const seen: Record<string, Got[]> = {};
/** The text fields and the file's name of a multipart body. */
function fieldsOf(req: http.IncomingMessage, body: Buffer): { fields: Record<string, string>; file?: string } {
  const b = (req.headers['content-type'] ?? '').match(/boundary=(.+)$/)?.[1];
  const fields: Record<string, string> = {};
  let file: string | undefined;
  if (!b) return { fields };
  for (const part of body.toString('latin1').split(`--${b}`)) {
    const name = part.match(/name="([^"]+)"/)?.[1];
    if (!name) continue;
    const fn = part.match(/filename="([^"]*)"/)?.[1];
    if (fn !== undefined) file = fn;
    else fields[name] = part.slice(part.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, '');
  }
  return { fields, file };
}
type Reply = { status?: number; json?: unknown; text?: string } | null;
async function fake(name: string, h: (g: Got) => Reply) {
  seen[name] = [];
  const s = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const g: Got = { method: req.method!, url: req.url!, ...fieldsOf(req, Buffer.concat(chunks)), ...(req.headers.authorization ? { auth: req.headers.authorization } : {}) };
    seen[name]!.push(g);
    const r = h(g);
    if (!r) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{"detail":"Not Found"}');
    if (r.text !== undefined) return void res.writeHead(r.status ?? 200, { 'content-type': 'text/plain; charset=utf-8' }).end(r.text);
    res.writeHead(r.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(r.json));
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  return { server: s, url: `http://127.0.0.1:${(s.address() as { port: number }).port}` };
}

let openai: Awaited<ReturnType<typeof fake>>;
let plain: Awaited<ReturnType<typeof fake>>;
let verbose: Awaited<ReturnType<typeof fake>>;
let kriya: Awaited<ReturnType<typeof fake>>;
let llm: Awaited<ReturnType<typeof fake>>;
const SAID = 'the quick brown fox';

before(async () => {
  // faster-whisper-server / OpenAI: /health, /v1/models, a model is required, {text}.
  openai = await fake('openai', (g) => {
    if (g.url === '/health') return { json: { status: 'ok' } };
    if (g.url === '/v1/models') return { json: { object: 'list', data: [{ id: 'tts-1' }, { id: 'whisper-large-v3' }] } };
    if (g.url === '/v1/audio/transcriptions' && g.method === 'POST') {
      if (!g.fields.model) return { status: 400, json: { error: { message: 'you must provide a model parameter' } } };
      return { json: { text: g.file ? SAID : '' } };
    }
    return null;
  });
  // Groq-like: no /health, its paths under /v1 (typed as http://host/v1), the bare text.
  plain = await fake('plain', (g) => {
    if (g.url === '/v1/models') return { json: { data: [{ id: 'distil-whisper' }] } };
    if (g.url === '/v1/audio/transcriptions' && g.method === 'POST') return { text: `${SAID}\n` };
    return null;
  });
  // A server that always answers verbose_json (segments, and the text).
  verbose = await fake('verbose', (g) => {
    if (g.url === '/health') return { json: { ok: true } };
    if (g.url === '/v1/models') return { json: { data: [{ id: 'fluid-speech-pro' }] } };
    if (g.url === '/v1/audio/transcriptions' && g.method === 'POST') return { json: { task: 'transcribe', language: 'en', duration: 1, text: ` ${SAID}`, segments: [{ text: SAID }] } };
    return null;
  });
  kriya = await fake('kriya', (g) => {
    if (g.url === '/health') return { json: { status: 'ok' } };
    if (g.url === '/v1/transcribe' && g.method === 'POST') return { json: { text: 'granite heard it' } };
    return null;
  });
  // An LLM server: its /v1/audio/transcriptions is an error (no audio model), never taken for a speech server.
  llm = await fake('llm', (g) => {
    if (g.url === '/health') return { json: { status: 'ok' } };
    if (g.url === '/v1/models') return { json: { data: [{ id: 'Qwen/Qwen3-8B' }] } };
    if (g.url === '/v1/audio/transcriptions') return { status: 400, json: { error: { message: 'The model does not support Transcriptions API' } } };
    if (g.url === '/v1/messages') return { json: { id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'p' }] } };
    return null;
  });
});
after(() => {
  svc.stop();
  for (const f of [openai, plain, verbose, kriya, llm]) f.server.close();
});
beforeEach(() => {
  svc._reset();
  fs.rmSync(path.join(HOME, '.one'), { recursive: true, force: true });
  fs.mkdirSync(path.join(HOME, '.one'), { recursive: true, mode: 0o700 });
  for (const k of Object.keys(seen)) seen[k] = [];
});
const boot = () => svc.init({ read: readOwn, write: writeOwn, healthMs: 0 });

test('the mapping: Kriya’s form → OpenAI’s (model, language, prompt, response_format) and the answer → text', () => {
  const form = new FormData();
  form.set('punctuation', 'true');
  form.set('keywords', JSON.stringify(['Kriya', 'Granite', 'x'.repeat(700)]));
  form.set('file', new Blob([new Uint8Array(4)], { type: 'audio/webm' }), 'speech.webm');
  form.set('model', 'ignored-the-service-decides');
  let o = ac.openaiForm(form, { url: 'http://x', model: 'whisper-1', language: 'en-IN', protocol: 'openai' });
  assert.equal(o.get('model'), 'whisper-1');
  assert.equal(o.get('language'), 'en', 'ISO-639-1');
  assert.equal(o.get('prompt'), 'Kriya, Granite', 'the vocabulary, cut at a whole term');
  assert.equal(o.get('response_format'), 'json');
  assert.equal((o.get('file') as File).name, 'speech.webm');
  assert.equal(o.get('punctuation'), null);
  assert.equal(o.get('keywords'), null);
  // A language code in `model` (Kriya's servers take it there) is the language, and no model is sent.
  o = ac.openaiForm(new FormData(), { url: 'http://x', model: 'hi', protocol: 'openai' });
  assert.equal(o.get('model'), null);
  assert.equal(o.get('language'), 'hi');
  assert.deepEqual(ac.modelAndLanguage({ url: 'x', model: 'm', language: 'ta' }, 'en'), { model: 'm', language: 'en' }, 'the form’s language wins');
  assert.equal(ac.keywordsPrompt('not json'), '');
  // The answer: json, verbose_json (text, else the segments), text, nothing.
  assert.equal(ac.answerText('{"text":"hi"}', 'application/json'), 'hi');
  assert.equal(ac.answerText('{"segments":[{"text":" a "},{"text":"b"}]}', 'application/json'), 'a b');
  assert.equal(ac.answerText('hello\n', 'text/plain'), 'hello');
  assert.equal(ac.answerText('{"error":"x"}', 'application/json'), null);
  assert.equal(ac.answerText('<html>', 'text/html'), null);
  // URLs: a base typed with /v1 keeps one /v1.
  assert.equal(ac.asrUrl({ url: 'https://api.groq.com/openai/v1', protocol: 'openai' }), 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(ac.asrUrl({ url: 'http://h:8196', protocol: 'openai' }), 'http://h:8196/v1/audio/transcriptions');
  assert.equal(ac.asrUrl({ url: 'http://h:8150' }), 'http://h:8150/v1/transcribe');
  assert.equal(ac.pickAsrModel(['gpt-4o', 'whisper-large-v3']), 'whisper-large-v3');
  assert.equal(ac.pickAsrModel(['rumble-2-flash']), 'rumble-2-flash');
  assert.equal(ac.pickAsrModel(null), '');
});

test('postTranscribe: OpenAI answers come back as Kriya’s {text}; errors as the server sent them; Kriya’s as is', async () => {
  const form = () => {
    const f = new FormData();
    f.set('file', new Blob([new Uint8Array(44)], { type: 'audio/wav' }), 'speech.wav');
    return f;
  };
  let r = await ac.postTranscribe({ url: openai.url, protocol: 'openai', model: 'whisper-large-v3', token: 'sk-test' }, form());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { text: SAID });
  assert.equal(seen.openai!.at(-1)!.auth, 'Bearer sk-test');
  r = await ac.postTranscribe({ url: openai.url, protocol: 'openai' }, form());
  assert.equal(r.status, 400, 'no model: the server’s own error');
  assert.match(await r.text(), /provide a model/);
  r = await ac.postTranscribe({ url: `${plain.url}/v1`, protocol: 'openai' }, form());
  assert.deepEqual(await r.json(), { text: SAID }, 'text/plain');
  r = await ac.postTranscribe({ url: verbose.url, protocol: 'openai' }, form());
  assert.deepEqual(await r.json(), { text: SAID }, 'verbose_json');
  r = await ac.postTranscribe({ url: kriya.url, language: 'en' }, form());
  assert.deepEqual(await r.json(), { text: 'granite heard it' });
  assert.equal(seen.kriya!.at(-1)!.url, '/v1/transcribe');
  assert.equal(seen.kriya!.at(-1)!.fields.language, 'en', 'the service’s language hint');
});

test('the probe finds the protocol: Kriya’s first, then OpenAI’s with a model from /v1/models; or as given', async () => {
  boot();
  // No kind, no protocol: /v1/transcribe is 404, /v1/audio/transcriptions answers with the speech-looking model.
  let p = await svc.probe(openai.url);
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.equal(p.kind, 'asr');
  assert.equal(p.protocol, 'openai');
  assert.equal(p.model, 'whisper-large-v3');
  assert.deepEqual(p.models, ['tts-1', 'whisper-large-v3']);
  assert.match(p.notes.join('\n'), /transcribed a second of silence .*OpenAI-compatible \(POST \/v1\/audio\/transcriptions\), model whisper-large-v3/);
  const sent = seen.openai!.find((g) => g.url === '/v1/audio/transcriptions')!;
  assert.equal(sent.fields.response_format, 'json');
  assert.equal(sent.file, 'silence.wav');
  // Kind asr, no protocol: the same.
  p = await svc.probe(verbose.url, 'asr');
  assert.equal(p.ok, true);
  assert.equal(p.protocol, 'openai');
  assert.equal(p.model, 'fluid-speech-pro');
  // A Kriya server stays Kriya, and its /v1/audio/transcriptions isn't tried.
  seen.kriya = [];
  p = await svc.probe(kriya.url, 'asr');
  assert.equal(p.ok, true);
  assert.equal(p.protocol, 'kriya');
  assert.ok(!seen.kriya.some((g) => g.url === '/v1/audio/transcriptions'));
  p = await svc.probe(kriya.url);
  assert.equal(p.kind, 'asr');
  assert.equal(p.protocol, 'kriya');
  // Given: openai skips /v1/transcribe; kriya on an OpenAI server fails with what /v1/transcribe said.
  seen.openai = [];
  p = await svc.probe(openai.url, 'asr', undefined, 'whisper-large-v3', 'openai', 'en-IN');
  assert.equal(p.ok, true);
  assert.equal(p.model, undefined, 'the model given is not "found"');
  assert.ok(!seen.openai.some((g) => g.url === '/v1/transcribe'));
  assert.equal(seen.openai.find((g) => g.url === '/v1/audio/transcriptions')!.fields.language, 'en');
  p = await svc.probe(openai.url, 'asr', undefined, '', 'kriya');
  assert.equal(p.ok, false);
  assert.equal(p.protocol, 'kriya');
  assert.match(p.error!, /POST \/v1\/transcribe: HTTP 404/);
  // An LLM server isn't a speech server because its transcription path answers an error.
  p = await svc.probe(llm.url);
  assert.equal(p.kind, 'llm');
  // Groq-like, typed with /v1 and no /health: reachable, OpenAI's, the bare text is a transcript.
  p = await svc.probe(`${plain.url}/v1`, 'asr');
  assert.equal(p.reachable, true);
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.equal(p.protocol, 'openai');
  assert.throws(() => svc.checkProtocol('grpc'), /kriya .* or openai/);
});

test('the registry keeps the protocol and language; the services file carries them; Test and health work', async () => {
  boot();
  const pr = await svc.probe(openai.url, 'asr');
  const e = svc.upsert({ url: openai.url, kind: 'asr', language: 'en' }, 'user', svc.foundOf(pr));
  assert.equal(e.protocol, 'openai');
  assert.equal(e.model, 'whisper-large-v3');
  assert.equal(e.language, 'en');
  assert.throws(() => svc.upsert({ id: e.id, language: 'English please' }, 'user'), /not a language code/);
  assert.throws(() => svc.upsert({ id: e.id, protocol: 'soap' }, 'user'), /the protocol is kriya/);
  const k = svc.upsert({ url: kriya.url, kind: 'asr' }, 'user');
  assert.equal(k.protocol, undefined, 'none said: Kriya’s');
  const file = svc.servicesJson(true).services as Record<string, any>;
  assert.equal(file[e.id].protocol, 'openai');
  assert.equal(file[e.id].language, 'en');
  assert.equal(file[k.id].protocol, undefined);
  // A tts never keeps a protocol.
  const t = svc.upsert({ url: verbose.url, kind: 'tts', protocol: 'openai' }, 'user');
  assert.equal(t.protocol, undefined);
  // Test: the saved protocol and model.
  seen.openai = [];
  const tp = await svc.test(e.id);
  assert.equal(tp.ok, true);
  assert.equal(seen.openai.find((g) => g.url === '/v1/audio/transcriptions')!.fields.model, 'whisper-large-v3');
  // Test on an entry with none: what it finds is kept.
  const v = svc.upsert({ url: verbose.url, kind: 'asr', probe: false } as never, 'user');
  assert.equal(v.protocol, undefined);
  await svc.test(v.id);
  assert.equal(svc.get(v.id)!.protocol, 'openai');
  // Switched back by hand: kept as said.
  assert.equal(svc.upsert({ id: v.id, protocol: 'kriya' }, 'user').protocol, 'kriya');
  // Health: one without /health answers on /v1/models.
  const g = svc.upsert({ url: `${plain.url}/v1`, kind: 'asr', protocol: 'openai' }, 'user');
  const checks = await svc.checkAll();
  assert.equal(checks.find((c) => c.id === g.id)!.ok, true, JSON.stringify(checks));
  assert.equal(checks.find((c) => c.id === e.id)!.ok, true);
});

test('voice takes go to an OpenAI-compatible server (services.json protocol), long ones in pieces without /v1/info', async () => {
  const dir = tmpDir('kriya-asropenai-svc-');
  const file = path.join(dir, 'services.json');
  const saved = process.env.UPA_SERVICES_FILE;
  process.env.UPA_SERVICES_FILE = file;
  try {
    fs.writeFileSync(file, JSON.stringify({ services: { asr: { kind: 'asr', label: 'Whisper', url: openai.url, default: true, protocol: 'openai', model: 'whisper-large-v3', language: 'en' } } }));
    resetServices();
    resetAsrInfo();
    seen.openai = [];
    const r = await transcribe(pcmToWav(Buffer.alloc(16000 * 2 * 2), 16000), 'audio/wav');
    assert.equal(r.text, SAID);
    const got = seen.openai.filter((g) => g.url === '/v1/audio/transcriptions');
    assert.equal(got.length, 1);
    assert.equal(got[0]!.fields.model, 'whisper-large-v3');
    assert.equal(got[0]!.fields.language, 'en');
    assert.equal(got[0]!.fields.response_format, 'json');
    assert.equal(got[0]!.file, 'speech.wav');
    // 70 s: over a minute, no /v1/info asked, in pieces (each its own request).
    seen.openai = [];
    const long = await transcribe(pcmToWav(Buffer.alloc(16000 * 2 * 70), 16000), 'audio/wav');
    assert.ok((long.pieces ?? 0) >= 2, JSON.stringify(long));
    assert.ok(!seen.openai.some((g) => g.url === '/v1/info'));
    assert.equal(seen.openai.filter((g) => g.url === '/v1/audio/transcriptions').length, long.pieces);
    // The server's error is the take's error.
    fs.writeFileSync(file, JSON.stringify({ services: { asr: { kind: 'asr', label: 'Whisper', url: openai.url, default: true, protocol: 'openai' } } }));
    resetServices();
    await assert.rejects(transcribe(pcmToWav(Buffer.alloc(3200), 16000), 'audio/wav'), /Speech recognition failed \(400\).*provide a model/);
  } finally {
    if (saved === undefined) delete process.env.UPA_SERVICES_FILE;
    else process.env.UPA_SERVICES_FILE = saved;
    resetServices();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('kriya-one services add --protocol openai --model M --language L (the command’s request)', async () => {
  const calls: { method: string; p: string; body?: any }[] = [];
  const call = async (method: string, p: string, body?: unknown) => {
    calls.push({ method, p, body });
    if (p === '/cli/state') return { status: 200, body: { services: [] } };
    return { status: 200, body: { service: { id: 'asr', kind: 'asr', label: 'speech-to-text', typed: 'http://10.0.0.2:8196', default: true }, probe: { ok: true, ms: 9, notes: ['it transcribed a second of silence in 9 ms (OpenAI-compatible (POST /v1/audio/transcriptions), model fluid-speech-pro)'] }, services: [], restart: false, firewall: { hostPorts: [], dests: [], boot: { hostPorts: 'none', dests: '', lan: '1' }, network: 'host' } } };
  };
  const out = await run(['services', 'add', '10.0.0.2:8196', '--kind', 'asr', '--protocol', 'openai', '--model', 'fluid-speech-pro', '--language', 'en'], call);
  assert.equal(out.code, 0, out.text);
  assert.deepEqual(calls.find((c) => c.method === 'POST')!.body, { url: '10.0.0.2:8196', kind: 'asr', model: 'fluid-speech-pro', protocol: 'openai', language: 'en' });
  assert.match(out.text, /OpenAI-compatible/);
  await assert.rejects(run(['services', 'add', 'h:1', '--protocol', 'grpc'], call), (e: Error) => e instanceof Usage && /--protocol: kriya/.test(e.message));
  await assert.rejects(run(['services', 'add', 'h:1', '--kind', 'tts', '--protocol', 'openai'], call), (e: Error) => e instanceof Usage && /go with --kind asr/.test(e.message));
});

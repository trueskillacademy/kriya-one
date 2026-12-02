import assert from 'node:assert/strict';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { tmpDir } from './harness.ts';

// The TTS limit in voice.ts against a fake Magpie in this process: every tts() call shares one FIFO of 2 slots,
// a cancelled call leaves the queue and drops its request to Magpie, a broken pool (422) isn't asked twice, and
// errors are short. The cross-path case (voice session + /api/voice/tts on a real server) is in voicesession.test.ts.

const magpie = { inflight: 0, max: 0, calls: [] as string[], aborted: [] as string[], failed: new Set<string>() };
const fake = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const { text } = JSON.parse(Buffer.concat(chunks).toString()) as { text: string };
  magpie.calls.push(text);
  magpie.inflight++;
  magpie.max = Math.max(magpie.max, magpie.inflight);
  res.on('close', () => {
    magpie.inflight--;
    if (!res.writableFinished) magpie.aborted.push(text);
  });
  if (text.startsWith('Pool')) return void res.writeHead(422, { 'content-type': 'application/json' }).end('{"detail":"process pool is not usable anymore: a child process terminated abruptly"}');
  if (text.startsWith('Flaky') && !magpie.failed.has(text)) return (magpie.failed.add(text), void res.writeHead(500).end('Internal Server Error: Traceback (most recent call last) …'));
  if (text.startsWith('Hang')) return; // until the caller gives up
  await new Promise((r) => setTimeout(r, 150));
  res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(`MP3:${text}`);
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const HOME = tmpDir('upa-ttslimit-');
process.env.UPA_HOME = HOME;
process.env.UPA_TTS_URL = `http://127.0.0.1:${(fake.address() as net.AddressInfo).port}`;
delete process.env.UPA_VOICE_TTS_CONCURRENCY;
delete process.env.UPA_TTS_VOICE;
const { config } = await import('../server/config.ts');
const { tts, ttsCache, ttsLoad, TTS_CONCURRENCY, TtsCancelled, VoiceError } = await import('../server/voice.ts');

const errors: string[] = [];
const consoleError = console.error;
console.error = (...a: unknown[]) => void errors.push(a.join(' '));

beforeEach(() => {
  magpie.max = 0;
  magpie.calls = [];
  magpie.aborted = [];
  errors.length = 0;
});

after(() => {
  console.error = consoleError;
  fake.closeAllConnections();
  fake.close();
});

const until = async (f: () => boolean, ms = 3000) => {
  for (const t0 = Date.now(); !f(); ) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('six TTS calls at once: at most 2 at Magpie, each answered', async () => {
  assert.equal(TTS_CONCURRENCY, 2);
  const texts = ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.'];
  const got = await Promise.all(texts.map((t) => tts(t, undefined, { format: 'mp3' })));
  assert.deepEqual(got.map((g) => g.audio.toString()), texts.map((t) => `MP3:${t}`));
  assert.equal(magpie.max, 2);
  assert.deepEqual([...magpie.calls].sort(), [...texts].sort());
  assert.deepEqual(ttsLoad(), { active: 0, waiting: 0 });
});

test('a cancelled call frees its slot and its request to Magpie is aborted; a cancelled waiter never reaches Magpie', async () => {
  const atMagpie = new AbortController();
  const waiting = new AbortController();
  const a = tts('Hang on.', undefined, { signal: atMagpie.signal });
  const b = tts('Second.', undefined, { format: 'mp3' });
  const c = tts('Never sent.', undefined, { signal: waiting.signal });
  const d = tts('Third.', undefined, { format: 'mp3' });
  await until(() => magpie.calls.length === 2);
  assert.deepEqual(ttsLoad(), { active: 2, waiting: 2 });
  waiting.abort();
  await assert.rejects(c, TtsCancelled);
  assert.deepEqual(ttsLoad(), { active: 2, waiting: 1 });
  atMagpie.abort();
  await assert.rejects(a, TtsCancelled);
  await until(() => magpie.aborted.includes('Hang on.'));
  assert.equal((await b).audio.toString(), 'MP3:Second.');
  assert.equal((await d).audio.toString(), 'MP3:Third.');
  assert.deepEqual(magpie.calls, ['Hang on.', 'Second.', 'Third.']);
  assert.deepEqual(ttsLoad(), { active: 0, waiting: 0 });
  assert.deepEqual(errors, [], 'a cancel is not an error');
});

test('a broken pool (422): one request, a short message, the details in the log', async () => {
  const e = await tts('Pool is broken.').then(() => null, (x: Error) => x);
  assert.ok(e instanceof VoiceError);
  assert.equal(e.message, 'Speech server is busy');
  assert.equal(e.status, 503);
  assert.deepEqual(magpie.calls, ['Pool is broken.'], 'no retry');
  assert.match(errors.join('\n'), /422.*process pool/);
  assert.deepEqual(ttsLoad(), { active: 0, waiting: 0 });
});

test('a 500 is retried once; Magpie off gives "Speech server is off"', async () => {
  const r = await tts('Flaky but fine.', undefined, { format: 'mp3' });
  assert.equal(r.audio.toString(), 'MP3:Flaky but fine.');
  assert.deepEqual(magpie.calls, ['Flaky but fine.', 'Flaky but fine.']);

  const url = config.ttsUrl;
  const closed = http.createServer();
  await new Promise<void>((ok) => closed.listen(0, '127.0.0.1', ok));
  config.ttsUrl = `http://127.0.0.1:${(closed.address() as net.AddressInfo).port}`;
  await new Promise<void>((ok) => closed.close(() => ok()));
  try {
    await assert.rejects(tts('Anyone there?'), (e: Error) => e instanceof VoiceError && e.message === 'Speech server is off' && e.status === 503);
  } finally {
    config.ttsUrl = url;
  }
  assert.equal(errors.filter((x) => /unreachable/.test(x)).length, 2, 'tried twice, logged both');
  assert.deepEqual(ttsLoad(), { active: 0, waiting: 0 });
});

test('the same text is made once: a second request waits for the first, then it comes from the cache', async () => {
  const [a, b] = await Promise.all([tts('Same words.', undefined, { format: 'mp3' }), tts('Same words.', undefined, { format: 'mp3' })]);
  assert.equal(a.audio.toString(), 'MP3:Same words.');
  assert.equal(b.audio.toString(), 'MP3:Same words.');
  assert.equal((await tts('Same words.', undefined, { format: 'mp3' })).audio.toString(), 'MP3:Same words.');
  assert.deepEqual(magpie.calls, ['Same words.']);
  // Another voice or format is another request.
  await tts('Same words.', 'other-voice', { format: 'mp3' });
  assert.deepEqual(magpie.calls, ['Same words.', 'Same words.']);
  assert.ok(ttsCache.size() >= 2 && ttsCache.bytes() > 0);
});

test('a shared request stays at Magpie while anyone still wants it, and is dropped when everyone has gone', async () => {
  const one = new AbortController();
  const a = tts('Shared slow one.', undefined, { format: 'mp3', signal: one.signal });
  const b = tts('Shared slow one.', undefined, { format: 'mp3' });
  await until(() => magpie.calls.length === 1);
  one.abort();
  await assert.rejects(a, TtsCancelled);
  assert.equal((await b).audio.toString(), 'MP3:Shared slow one.');
  assert.deepEqual(magpie.aborted, []);

  const x = new AbortController();
  const y = new AbortController();
  const c = tts('Hang shared.', undefined, { signal: x.signal });
  const d = tts('Hang shared.', undefined, { signal: y.signal });
  await until(() => magpie.calls.includes('Hang shared.'));
  x.abort();
  await assert.rejects(c, TtsCancelled);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(magpie.aborted, [], 'one still waiting');
  y.abort();
  await assert.rejects(d, TtsCancelled);
  await until(() => magpie.aborted.includes('Hang shared.'));
  assert.deepEqual(ttsLoad(), { active: 0, waiting: 0 });
  // Not cached: the next request asks Magpie again.
  const again = new AbortController();
  const e = tts('Hang shared.', undefined, { signal: again.signal });
  await until(() => magpie.calls.filter((t) => t === 'Hang shared.').length === 2);
  again.abort();
  await assert.rejects(e, TtsCancelled);
});

test('failures are not cached', async () => {
  await assert.rejects(tts('Pool again.'));
  await assert.rejects(tts('Pool again.'));
  assert.deepEqual(magpie.calls, ['Pool again.', 'Pool again.']);
});

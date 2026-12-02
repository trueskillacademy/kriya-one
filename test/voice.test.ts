import assert from 'node:assert/strict';
import http from 'node:http';
import type net from 'node:net';
import { after, before, test } from 'node:test';
import { config } from '../server/config.ts';
import { audioExt, cutPoints, opusCheck, opusPayback, pcmToWav, resetAsrInfo, speakable, splitSay, transcribe, ttsParts, uploadLimit, wavPcm, wavSeconds } from '../server/voice.ts';
// @ts-ignore plain JS module shared with the browser
import { parseDecision } from '../web/voice.js';

test('a SAY line is split from the reply', () => {
  assert.deepEqual(splitSay('SAY: The post is ready for review.\n\n## Post v2\n- slide 1'), { say: 'The post is ready for review.', body: '## Post v2\n- slide 1' });
  assert.deepEqual(splitSay('SAY: Done.'), { say: 'Done.', body: 'Done.' });
  assert.deepEqual(splitSay('No spoken line here.\nSAY: not at the start'), { say: null, body: 'No spoken line here.\nSAY: not at the start' });
});

test('markdown is cleaned up before it is spoken', () => {
  const s = speakable('## Done\n- Wrote `primes.py` to /home/me/work/primes.py\n- See [the docs](https://x.y/z)\n```js\ncode()\n```');
  assert.equal(s, 'Done Wrote primes.py to See the docs');
});

test('spoken approval decisions', () => {
  assert.deepEqual(parseDecision('Approve.'), { decision: 'approve', comment: null });
  assert.deepEqual(parseDecision('yes, approve it'), { decision: 'approve', comment: null });
  assert.deepEqual(parseDecision('Looks good, but post it tomorrow morning'), { decision: 'approve', comment: 'post it tomorrow morning' });
  assert.deepEqual(parseDecision('Make the logo bigger and use the amber tag on slide two.'), { decision: 'changes', comment: 'Make the logo bigger and use the amber tag on slide two.' });
  assert.deepEqual(parseDecision('Approval is not what I want yet'), { decision: 'changes', comment: 'Approval is not what I want yet' });
});

test('voice uploads: accepted audio types and their size limits', () => {
  assert.equal(audioExt('audio/wav'), 'wav');
  assert.equal(audioExt('audio/webm;codecs=opus'), 'webm');
  assert.equal(audioExt('audio/ogg; codecs=opus'), 'ogg');
  assert.equal(audioExt('audio/mp4'), 'mp4');
  assert.equal(audioExt(''), 'wav');
  assert.equal(audioExt('audio/flac'), null);
  // A 20 minute take (UPA_VOICE_MAX_TAKE_S, 1200 by default): 16 kHz WAV is ~38 MB, Opus at 24 kbps ~3.6 MB.
  assert.equal(config.voiceMaxTakeS, 1200);
  assert.equal(uploadLimit('audio/wav'), 48_000_000);
  assert.ok(uploadLimit('audio/wav') > 1200 * 32_000 + 44);
  assert.equal(uploadLimit('audio/webm;codecs=opus'), 24_000_000);
  assert.ok(uploadLimit('audio/mp4') > (1200 * 128_000) / 8, "Safari's AAC at 128 kbps fits too");
});

// ---- long takes, against a fake recogniser ----

// Synthetic speech: "word" i is 0.4 s of samples of ±(1000 + i), the words 0.5 s apart (silence). The fake ASR reads
// the words back out of each WAV it gets, so the joined text shows anything lost, doubled or out of order.
const RATE = 16000;
function words(n: number, gapS = 0.5): Buffer {
  const word = 0.4 * RATE;
  const gap = gapS * RATE;
  const pcm = Buffer.alloc((word + gap) * n * 2);
  for (let i = 0; i < n; i++) for (let k = 0; k < word; k++) pcm.writeInt16LE((k % 2 ? -1 : 1) * (1000 + i), ((word + gap) * i + gap / 2 + k) * 2);
  return pcm;
}
function heard(pcm: Buffer): string[] {
  const out: string[] = [];
  let last = -1;
  for (let at = 0; at + 1 < pcm.length; at += 2) {
    const v = Math.abs(pcm.readInt16LE(at));
    if (v === 0) last = -1;
    else if (v !== last) out.push(`w${(last = v) - 1000}`);
  }
  return out;
}
const asr = { calls: 0, inflight: 0, max: 0, maxAudioS: 14_400 as number | null, fail: false };
let fake: http.Server;
let savedUrl = '';
before(async () => {
  fake = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.url === '/v1/info') {
      if (asr.maxAudioS === null) return void res.writeHead(404).end('not found');
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ limits: { max_audio_s: asr.maxAudioS } }));
    }
    asr.calls++;
    asr.max = Math.max(asr.max, ++asr.inflight);
    // The multipart body: the WAV is the part that starts with RIFF.
    const body = Buffer.concat(chunks);
    const wav = body.subarray(body.indexOf('RIFF'));
    await new Promise((r) => setTimeout(r, 5 + Math.random() * 30)); // pieces finish out of order
    asr.inflight--;
    if (asr.fail && (wavSeconds(wav) ?? 0) > 60) return void res.writeHead(500).end('CUDA out of memory');
    const w = body.includes('RIFF') ? wavPcm(wav) : null;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: w ? heard(w.pcm).join(' ') : 'compressed' }));
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  savedUrl = config.asrUrl;
  config.asrUrl = `http://127.0.0.1:${(fake.address() as net.AddressInfo).port}`;
});
after(() => {
  config.asrUrl = savedUrl;
  fake.close();
});
const reset = (o: Partial<typeof asr>) => (Object.assign(asr, { calls: 0, max: 0, fail: false, ...o }), resetAsrInfo());

test('WAV parsing: 16-bit mono PCM, its length in seconds; other WAVs are not read', () => {
  const wav = pcmToWav(Buffer.alloc(RATE * 2 * 3), RATE);
  assert.equal(wavSeconds(wav), 3);
  assert.equal(wavPcm(wav)!.rate, RATE);
  const stereo = Buffer.from(wav);
  stereo.writeUInt16LE(2, 22);
  assert.equal(wavPcm(stereo), null);
  assert.equal(wavSeconds(Buffer.from('not a wav')), null);
});

test('a long take is cut at pauses into pieces of 20 to 60 seconds', () => {
  const pcm = words(1000); // 15 minutes
  const cuts = cutPoints(pcm, RATE);
  assert.equal(cuts[0], 0);
  assert.equal(cuts.at(-1), pcm.length);
  for (let i = 1; i < cuts.length; i++) {
    const s = (cuts[i]! - cuts[i - 1]!) / 2 / RATE;
    assert.ok(s <= 60 && (s >= 20 || i === cuts.length - 1), `piece ${i}: ${s} s`);
    if (i < cuts.length - 1) assert.equal(pcm.readInt16LE(cuts[i]!), 0, 'cut in a pause');
  }
  assert.ok(cuts.length - 1 >= 15 && cuts.length - 1 <= 45);
  assert.deepEqual(cutPoints(words(10), RATE), [0, words(10).length], 'a short take is one piece');
});

test('a 20 minute take: one request when the recogniser takes that much (Granite: 4 hours)', async () => {
  reset({ maxAudioS: 14_400 });
  const pcm = words(1333); // 1200 s
  const r = await transcribe(pcmToWav(pcm, RATE), 'audio/wav');
  assert.equal(asr.calls, 1);
  assert.equal(r.pieces, undefined);
  assert.equal(r.text, heard(pcm).join(' '));
  assert.equal(r.text.split(' ').length, 1333);
});

test('a 20 minute take in pieces when the recogniser takes less: 3 at a time, joined in order, nothing lost or doubled', async () => {
  reset({ maxAudioS: 30 });
  const pcm = words(1333);
  const progress: [number, number][] = [];
  const r = await transcribe(pcmToWav(pcm, RATE), 'audio/wav', { onProgress: (d, t) => progress.push([d, t]) });
  assert.ok(r.pieces! >= 20, `${r.pieces} pieces`);
  assert.equal(asr.calls, r.pieces);
  assert.ok(asr.max >= 2 && asr.max <= 3, `at most 3 at once (${asr.max})`);
  const want = Array.from({ length: 1333 }, (_, i) => `w${i}`).join(' ');
  assert.equal(r.text, want);
  assert.deepEqual(progress.map((p) => p[0]), Array.from({ length: r.pieces! }, (_, i) => i + 1));
  assert.ok(progress.every((p) => p[1] === r.pieces));
});

test('long takes go in pieces when the recogniser has no /v1/info, or the one request fails', async () => {
  reset({ maxAudioS: null });
  const pcm = words(300); // 4.5 minutes
  const want = heard(pcm).join(' ');
  let r = await transcribe(pcmToWav(pcm, RATE), 'audio/wav');
  assert.ok(r.pieces! > 1);
  assert.equal(r.text, want);
  reset({ maxAudioS: 14_400, fail: true });
  r = await transcribe(pcmToWav(pcm, RATE), 'audio/wav');
  assert.ok(r.pieces! > 1);
  assert.equal(asr.calls, 1 + r.pieces!);
  assert.equal(r.text, want);
  // A short take is one request whatever the recogniser says.
  reset({ maxAudioS: null });
  r = await transcribe(pcmToWav(words(20), RATE), 'audio/wav');
  assert.equal(asr.calls, 1);
  assert.equal(r.text, heard(words(20)).join(' '));
  // Any length works (a fraction of a second too), WAV or compressed.
  reset({});
  r = await transcribe(pcmToWav(words(7, 0.33), RATE), 'audio/wav');
  assert.equal(r.text, heard(words(7, 0.33)).join(' '));
  r = await transcribe(Buffer.alloc(4321, 1), 'audio/webm');
  assert.equal(asr.calls, 2);
});

test('spoken replies are split into parts: the first sentence alone, then whole sentences up to ~220 characters', () => {
  assert.deepEqual(ttsParts('Done.'), ['Done.']);
  assert.deepEqual(ttsParts('**Done.** I saved it.'), ['Done. I saved it.']);
  const parts = ttsParts(
    'The carousel is ready for your review on the canvas. I fixed the date on slide 2 to 21.11. and shortened the caption. The renderer made three versions with the warm autumn preset. The booking link is at the end of each caption. Double-press the clicker to approve one, or tell me what to change.',
  );
  assert.equal(parts[0], 'The carousel is ready for your review on the canvas.');
  assert.ok(parts.length >= 3 && parts.slice(1).every((p) => p.length <= 220));
  assert.match(parts[1], /^I fixed the date on slide 2 to 21\.11\. and shortened/);
  assert.deepEqual(ttsParts('```\ncode\n```'), []);
});

test('spoken replies: Opus is only worth ffmpeg time it pays back on a 20 KB/s link', () => {
  // Measured: a 3 s sentence, 10 KB of Opus vs ~22 KB of MP3, 58 ms of ffmpeg: ~10× payback.
  assert.ok(opusPayback(3, 10_000, 58) > 5);
  // A very slow ffmpeg (or a tiny clip) costs more than it saves: MP3.
  assert.ok(opusPayback(3, 10_000, 2000) < 1);
  assert.equal(opusPayback(0.2, 5000, 50), 0);
});

test('spoken replies: one slow encode, or short clips, never tip replies to MP3; a steadily slow ffmpeg does', () => {
  const c = opusCheck();
  // Short clips (the CI runner's 0.3 s fakes, a lone "OK.") aren't judged, however slow ffmpeg was.
  for (let i = 0; i < 50; i++) c.note(0.3, 1300, 400);
  assert.equal(c.use(), true);
  // One cold, slow ffmpeg on a real sentence: still Opus.
  c.note(2, 7000, 900);
  assert.equal(c.use(), true);
  // Steadily slower than it pays back: MP3, with a fresh Opus try every 20 replies.
  c.note(2, 7000, 900);
  c.note(2, 7000, 900);
  const tries = Array.from({ length: 40 }, () => c.use()).filter(Boolean).length;
  assert.equal(tries, 2);
  // ffmpeg is fast again: back to Opus.
  for (let i = 0; i < 5; i++) c.note(3, 10_000, 58);
  assert.equal(c.use(), true);
});

test("the ASR model/language chosen in Settings goes with the take (services.json `model`)", async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const got: string[] = [];
  const srv = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.url === '/v1/info') return void res.writeHead(404).end();
    got.push(Buffer.concat(chunks).toString('latin1'));
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"text":"ok"}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asrmodel-'));
  const file = path.join(dir, 'services.json');
  const saved = process.env.UPA_SERVICES_FILE;
  const url = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  try {
    process.env.UPA_SERVICES_FILE = file;
    const field = (body: string, name: string) => body.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`))?.[1];
    fs.writeFileSync(file, JSON.stringify({ services: { asr: { kind: 'asr', label: 'asr', url, default: true, model: 'hi' } } }));
    resetAsrInfo();
    assert.equal((await transcribe(pcmToWav(words(2), RATE), 'audio/wav')).text, 'ok');
    assert.equal(field(got[0]!, 'model'), 'hi');
    assert.equal(field(got[0]!, 'language'), 'hi', 'a language code goes as the language too');
    fs.rmSync(file);
    fs.writeFileSync(file, JSON.stringify({ services: { asr: { kind: 'asr', label: 'asr', url, default: true, model: 'ibm-granite/granite-speech-4.1-2b' } } }));
    resetAsrInfo();
    await transcribe(pcmToWav(words(2), RATE), 'audio/wav');
    assert.equal(field(got[1]!, 'model'), 'ibm-granite/granite-speech-4.1-2b');
    assert.equal(field(got[1]!, 'language'), undefined, 'a model name is not a language');
  } finally {
    if (saved === undefined) delete process.env.UPA_SERVICES_FILE;
    else process.env.UPA_SERVICES_FILE = saved;
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

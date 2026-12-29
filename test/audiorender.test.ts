import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { tmpDir } from './harness.ts';

// "Make this an audio file" (server/audiorender.ts): the text in parts, the engine checks (English only in the
// browser, a server voice suggested), a tab's claim, its parts, a tab that goes away (another one goes on from the
// first missing part), a job nobody renders (it fails, Retry goes on), the stitching and encoding (ffprobe checks the
// MP3, M4A, Ogg; WAV without ffmpeg), the server engine against a fake speech server, the chat card and the inbox.
// The bundled audio-summary skill is checked here too.

const HOME = tmpDir('upa-audiorender-');
const SHARED = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-audiorender-shared-'));
process.env.UPA_HOME = HOME;
process.env.UPA_SHARED_DIR = SHARED;
process.env.UPA_FILE_ROOTS = SHARED;
const { config } = await import('../server/config.ts');
const ar = await import('../server/audiorender.ts');
const { pcmToWav } = await import('../server/voice.ts');
const { store } = await import('../server/store.ts');
const { callVerb, VERBS } = await import('../server/verbs.ts');
const skills = await import('../server/skills.ts');
store.load();

const FFPROBE = spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
const BROWSER = { asr: 'moonshine-base', tts: 'supertonic-3', ttsVoice: 'F1', device: 'auto', language: 'en', autoStop: true, handsFree: false };
const tone = (s: number, rate = 24000, f = 220) => {
  const pcm = Buffer.alloc(Math.round(s * rate) * 2);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * f * i) / rate)), i * 2);
  return pcmToWav(pcm, rate);
};
const probe = (f: string) => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=format_name,duration:stream=codec_name,sample_rate', '-of', 'json', f], { encoding: 'utf8' });
  return JSON.parse(r.stdout);
};
const words = (n: number) => Array.from({ length: n }, (_, i) => (i % 12 === 11 ? 'end.' : 'word')).join(' ');

// A fake speech server (the Kriya speech protocol's POST /v1/tts): 0.5 s of tone per request, and what it was asked.
const asked: any[] = [];
const tts = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    if (req.url === '/health') return res.end('ok');
    asked.push(JSON.parse(b));
    res.writeHead(200, { 'content-type': 'audio/wav' });
    res.end(tone(0.5, 22050));
  });
});
await new Promise<void>((r) => tts.listen(0, '127.0.0.1', () => r()));
const TTS_URL = `http://127.0.0.1:${(tts.address() as { port: number }).port}`;
after(() => {
  tts.close();
  fs.rmSync(SHARED, { recursive: true, force: true });
});
const until = async (what: string, f: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('the text in parts: markdown, code and links out; at most 400 characters, at sentence ends', () => {
  const parts = ar.renderParts(`# Title\n\nSee [the doc](https://x.y/z). \`\`\`js\ncode()\n\`\`\`\n${words(300)}`);
  assert.ok(parts.length > 3);
  for (const p of parts) assert.ok(p.length <= ar.PART_CHARS, `${p.length}`);
  assert.match(parts[0], /^Title See the doc\. /);
  assert.ok(!parts.join(' ').includes('code()') && !parts.join(' ').includes('https'));
  assert.equal(parts.join(' ').split(' ').filter((w) => /^word|^end/.test(w)).length, 300, 'no word lost');
  // One sentence longer than a part: cut at a comma or a space.
  const long = ar.renderParts(`${'a, '.repeat(300)}end.`);
  assert.ok(long.every((p) => p.length <= ar.PART_CHARS));
});

test('the script: Latin is English (null); Devanagari, Kannada, Tamil… are not', () => {
  assert.equal(ar.foreignScript('Hello there, this is fine.'), null);
  assert.deepEqual(ar.foreignScript('नमस्ते, आप कैसे हैं? This is mixed.'), { code: 'hi', name: 'Hindi (Devanagari)' });
  assert.deepEqual(ar.foreignScript('ನಮಸ್ಕಾರ ಹೇಗಿದ್ದೀರಿ'), { code: 'kn', name: 'Kannada' });
  assert.equal(ar.foreignScript('A long English text with one word: नमस्ते.'), null);
});

test('engines: browser when voice is in the browser; English only there (a server voice is suggested); clear errors', () => {
  config.browserVoice = null;
  config.ttsUrl = '';
  assert.throws(() => ar.start({ text: 'Hello.' }), /no voice to render it with/);
  config.browserVoice = BROWSER;
  assert.throws(() => ar.start({ text: 'नमस्ते, आप कैसे हैं?' }), /speak English only.*Hindi.*Add a text-to-speech server/s);
  assert.throws(() => ar.start({ text: 'Hello.', engine: 'server' }), /no text-to-speech server is set up: use engine "browser"/);
  config.ttsUrl = TTS_URL;
  assert.throws(() => ar.start({ text: 'नमस्ते, आप कैसे हैं?' }), /speak English only.*Use engine "server".*"hi"/s);
  assert.throws(() => ar.start({ text: 'Hello.', format: 'flac' }), /one of mp3, m4a, wav, ogg/);
  assert.throws(() => ar.start({ text: 'Hello.', speed: 3 }), /speed/);
  assert.throws(() => ar.start({ text: '```\nonly code\n```' }), /nothing to say/);
  assert.throws(() => ar.start({ file: '/etc/passwd' }), /outside the folders/);
  fs.writeFileSync(path.join(SHARED, 'a.pdf'), '%PDF');
  assert.throws(() => ar.start({ file: path.join(SHARED, 'a.pdf') }), /not a text file: extract its text first/);
  config.ttsUrl = '';
});

test('a tab renders it: claim, parts, the file in Outputs (MP3) with a player card; the agent hears it is ready', { skip: !FFPROBE && 'needs ffmpeg' }, async () => {
  config.browserVoice = BROWSER;
  const before = store.state.inbox.length;
  const r = (await callVerb('render_audio', { text: words(150), format: 'mp3', title: 'Weekly notes', voice: 'M1', speed: 1.1 }, { session: 'master', role: 'master', workerId: null }, 'mcp')) as any;
  assert.equal(r.engine, 'browser');
  assert.equal(r.status, 'waiting');
  const j = ar.get(r.job_id);
  const card = () => store.chatMessages(100000).find((m) => m.id === j.chatId)!;
  assert.equal(card().meta!.kind, 'audio');
  assert.match(card().text, /Weekly notes.*0 of \d+ parts/);
  assert.deepEqual(ar.open().map((x) => x.id), [j.id], 'open for a tab');
  const c = ar.claim(j.id, 'tab-a');
  assert.equal(c.texts.length, j.parts.length);
  assert.equal(c.voice, 'M1');
  assert.equal(c.speed, 1.1);
  assert.throws(() => ar.claim(j.id, 'tab-b'), /another tab is rendering it/);
  await assert.rejects(ar.putPart(j.id, 0, tone(1), 'tab-b'), /not rendering the job/);
  await assert.rejects(ar.putPart(j.id, 0, Buffer.from('not a wav'), 'tab-a'), /16-bit mono PCM WAV/);
  for (let i = 0; i < c.texts.length; i++) await ar.putPart(j.id, i, tone(1), 'tab-a');
  await until('done', () => j.status === 'done');
  assert.equal(path.dirname(j.file!), path.join(SHARED, 'Outputs'));
  assert.equal(path.basename(j.file!), 'Weekly-notes.mp3');
  const p = probe(j.file!);
  assert.equal(p.streams[0].codec_name, 'mp3');
  const want = c.texts.length + 0.12 * (c.texts.length - 1);
  assert.ok(Math.abs(Number(p.format.duration) - want) < 0.2, `${p.format.duration} vs ${want}`);
  assert.equal(j.seconds, Math.round(want * 10) / 10);
  assert.equal(card().meta!.audio && (card().meta!.audio as any).status, 'done');
  assert.match(card().text, /ready, \d+ s/);
  assert.ok(!fs.readdirSync(path.join(HOME, 'state', 'audio-jobs', j.id)).some((f) => f.endsWith('.pcm')), 'the parts are removed');
  const said = store.state.inbox.slice(before).map((i) => i.text).join('\n');
  assert.match(said, /The audio file "Weekly notes" is ready: .*Weekly-notes\.mp3/);
  // The same title again: a new name, never over the first file.
  const j2 = ar.start({ text: 'Again.', title: 'Weekly notes', format: 'mp3' }, 'user');
  ar.claim(j2.id, 'tab-a');
  await ar.putPart(j2.id, 0, tone(0.5), 'tab-a');
  await until('done', () => j2.status === 'done');
  assert.equal(path.basename(j2.file!), 'Weekly-notes-2.mp3');
});

test('the tab goes away mid-render: the claim lapses, another tab goes on from the first missing part', async () => {
  config.browserVoice = BROWSER;
  const j = ar.start({ text: words(200), format: 'm4a', title: 'Resume me' }, 'user');
  const n = j.parts.length;
  assert.ok(n >= 3);
  const t0 = Date.now();
  ar.claim(j.id, 'tab-a', t0);
  await ar.putPart(j.id, 0, tone(0.6), 'tab-a', t0);
  await ar.putPart(j.id, 1, tone(0.6), 'tab-a', t0);
  // Closed: no more parts, no heartbeat. Before the claim lapses another tab may not take it…
  assert.throws(() => ar.claim(j.id, 'tab-b', t0 + 1000), /another tab/);
  // …after, the sweep gives it back and tab b gets what is missing.
  ar.sweep(t0 + ar.CLAIM_MS + 1);
  assert.equal(j.status, 'waiting');
  const c = ar.claim(j.id, 'tab-b', t0 + ar.CLAIM_MS + 2);
  assert.deepEqual(c.have.sort(), [0, 1]);
  await assert.rejects(ar.putPart(j.id, 2, tone(0.6), 'tab-a', t0 + ar.CLAIM_MS + 3), /not rendering/, 'the old tab, back from the dead, is refused');
  for (let i = 2; i < n; i++) await ar.putPart(j.id, i, tone(0.6), 'tab-b', Date.now());
  await until('done', () => j.status === 'done');
  if (FFPROBE) {
    const p = probe(j.file!);
    assert.match(p.format.format_name, /mp4|m4a/);
    assert.equal(p.streams[0].codec_name, 'aac');
  }
});

test('nobody renders it: it fails cleanly after the wait (a line in the chat); Retry goes on from what it has', async () => {
  config.browserVoice = BROWSER;
  const j = ar.start({ text: words(150), format: 'ogg', title: 'No tab' }, 'agent');
  const t0 = Date.now();
  ar.claim(j.id, 'tab-a', t0);
  await ar.putPart(j.id, 0, tone(0.4), 'tab-a', t0);
  ar.sweep(t0 + ar.CLAIM_MS + 1);
  ar.sweep(t0 + ar.CLAIM_MS + ar.WAIT_MS + 2);
  assert.equal(j.status, 'failed');
  assert.match(j.error!, /No browser tab was open to render it \(\d+ of \d+ parts left\).*Retry/);
  assert.match(store.chatMessages(100000).find((m) => m.id === j.chatId)!.text, /failed\. No browser tab/);
  assert.match(store.state.inbox.at(-1)!.text, /"No tab" \(job .*\) failed: No browser tab/);
  ar.retry(j.id);
  assert.equal(j.status, 'waiting');
  const c = ar.claim(j.id, 'tab-c');
  assert.deepEqual(c.have, [0]);
  for (let i = 1; i < c.texts.length; i++) await ar.putPart(j.id, i, tone(0.4), 'tab-c');
  await until('done', () => j.status === 'done');
  if (FFPROBE) assert.equal(probe(j.file!).streams[0].codec_name, 'opus');
  // Cancel: the tab's next part is refused.
  const k = ar.start({ text: words(60), title: 'Cancel me' }, 'user');
  ar.claim(k.id, 'tab-a');
  ar.cancel(k.id);
  await assert.rejects(ar.putPart(k.id, 0, tone(0.4), 'tab-a'), /not rendering/);
});

test('no ffmpeg: WAV, and the card says why', async () => {
  config.browserVoice = BROWSER;
  ar._setFfmpeg(false);
  try {
    const j = ar.start({ text: 'Just one line.', format: 'mp3', title: 'No ffmpeg' }, 'user');
    ar.claim(j.id, 'tab-a');
    await ar.putPart(j.id, 0, tone(0.5), 'tab-a');
    await until('done', () => j.status === 'done');
    assert.ok(j.file!.endsWith('.wav'));
    assert.match(j.note!, /ffmpeg isn't installed here, so it was saved as WAV instead of MP3/);
    assert.equal(fs.readFileSync(j.file!).toString('ascii', 0, 4), 'RIFF');
  } finally {
    ar._setFfmpeg(null);
  }
});

test('the server engine: the speech server makes each part (in the language of the text), then the file', { skip: !FFPROBE && 'needs ffmpeg' }, async () => {
  config.browserVoice = null;
  config.ttsUrl = TTS_URL;
  try {
    asked.length = 0;
    const j = ar.start({ text: `नमस्ते। ${'यह एक परीक्षण है। '.repeat(40)}`, format: 'mp3', title: 'Hindi', voice: 'hi-voice' }, 'user');
    assert.equal(j.engine, 'server');
    await until('done', () => j.status === 'done' || j.status === 'failed');
    assert.equal(j.status, 'done', j.error ?? '');
    assert.equal(asked.length, j.parts.length);
    assert.deepEqual([...new Set(asked.map((a) => `${a.language}/${a.voice}/${a.format}`))], ['hi/hi-voice/wav']);
    assert.ok(Math.abs(Number(probe(j.file!).format.duration) - (0.5 * j.parts.length + 0.12 * (j.parts.length - 1))) < 0.2);
    assert.throws(() => ar.claim(j.id, 'tab-a'), /the speech server renders this one|the job is done/);
  } finally {
    config.ttsUrl = '';
  }
});

test('render_audio is a master verb with a status verb', async () => {
  assert.deepEqual(VERBS.render_audio!.roles, ['master']);
  assert.deepEqual(VERBS.render_audio_status!.roles, ['master']);
  config.browserVoice = BROWSER;
  const r = (await callVerb('render_audio', { text: 'Status check.' }, { session: 'master', role: 'master', workerId: null }, 'mcp')) as any;
  const s = (await callVerb('render_audio_status', { job_id: r.job_id }, { session: 'master', role: 'master', workerId: null }, 'mcp')) as any;
  assert.equal(s.status, 'waiting');
  assert.equal(s.format, 'mp3');
  await assert.rejects(callVerb('render_audio_status', { job_id: 'au_nope' }, { session: 'master', role: 'master', workerId: null }, 'mcp'), /no audio job/);
  ar.cancel(r.job_id);
});

test('the bundled audio-summary skill: valid, says when to use it and what to do, nothing of anyone\'s business in it', () => {
  skills.installBundled(() => {});
  const c = skills.checkSkill('audio-summary');
  assert.ok(c.ok, c.errors.join('; '));
  const s = skills.readSkill('audio-summary')!;
  assert.equal(s.source, 'bundled');
  assert.match(s.description, /spoken summary.*audio version.*podcast.*mp3.*listen to later.*read this to me as a file/s);
  const md = fs.readFileSync(path.join(HOME, 'skills', 'audio-summary', 'SKILL.md'), 'utf8');
  for (const step of [/## 1\. Gather the content/, /## 2\. Summary or full text/, /## 3\. Render it/, /## 4\. Hand it back/, /`render_audio`/, /`mp3` unless/, /no markdown/, /spelled out/, /player and the download link/]) assert.match(md, step);
  assert.doesNotMatch(md, /Academy/i);
});

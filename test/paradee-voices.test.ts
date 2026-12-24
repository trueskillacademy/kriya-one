import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';
import { DEFAULT_TTS, modelFiles, PARADEE_VOICES, speakable, TTS_MODELS, ttsFor } from '../web/browservoicelib.js';
import {
  downloadParadeeVoice,
  getRoot,
  isParadeeVoiceReady,
  MirrorError,
  PARADEE_VOICE_FILES,
  paradeeVoicePath,
  paradeeVoicesView,
  RELEASE_ASSETS_BASE_URL,
  route,
  setRoot,
} from '../server/voicemodels.ts';

import { downloads } from '../server/downloads.ts';
import * as modelSwap from '../server/modelswap.ts';
import * as voiceSwap from '../server/voiceswap.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const PARADEE_DIR = path.join(REPO, 'web', 'vendor', 'paradee');

test('Paradee catalogue: default stays Supertonic 3, English-only fallback, no external author URL in release constant', () => {
  assert.equal(DEFAULT_TTS, 'supertonic-3');
  assert.ok(TTS_MODELS.paradee, 'paradee TTS model is registered');
  assert.equal(TTS_MODELS.paradee.bundled, true);
  assert.deepEqual(modelFiles(TTS_MODELS.paradee, 'wasm'), []);
  assert.deepEqual(modelFiles(TTS_MODELS.paradee, 'webgpu'), []);
  assert.equal(ttsFor('paradee', 'wasm', 'en'), 'paradee');
  assert.equal(ttsFor('paradee', 'webgpu', 'en'), 'paradee');
  assert.notEqual(ttsFor('paradee', 'wasm', 'hi'), 'paradee', 'non-English keeps its current voice');
  assert.notEqual(ttsFor('paradee', 'webgpu', 'kn'), 'paradee', 'non-English keeps its current voice');

  // Release base address is ONE constant pointing to our own GitHub release, never the author's site.
  assert.match(RELEASE_ASSETS_BASE_URL, /^https:\/\/github\.com\/[^/]+\/kriya-one\/releases\/download\//);
  assert.ok(!RELEASE_ASSETS_BASE_URL.includes('mesmer.tools'));

  // Heart is bundled; the other 9 are optional downloads with pinned SHA-256 and exact byte sizes.
  assert.equal(PARADEE_VOICES.heart.bundled, true);
  const optionalIds = Object.keys(PARADEE_VOICES).filter((id) => id !== 'heart');
  assert.equal(optionalIds.length, 9);
  for (const id of optionalIds) {
    assert.equal(PARADEE_VOICES[id].bundled, false);
    assert.ok(PARADEE_VOICES[id].downloadBytes > 4_000_000, `${id} shows download size`);
    const spec = PARADEE_VOICE_FILES[id];
    assert.ok(spec, `${id} pinned in PARADEE_VOICE_FILES`);
    assert.equal(spec.gzBytes, PARADEE_VOICES[id].downloadBytes);
    assert.match(spec.gzSha256, /^[0-9a-f]{64}$/);
    assert.match(spec.rawSha256, /^[0-9a-f]{64}$/);
  }
});

test('bundled Paradee Heart v3: all files match VERSIONS.json SHA-256, no eSpeak NG, runs offline in Node', async () => {
  const versions = JSON.parse(fs.readFileSync(path.join(PARADEE_DIR, 'VERSIONS.json'), 'utf8'));
  assert.equal(versions.espeakIncluded, false);
  for (const [rel, meta] of Object.entries(versions.files as Record<string, { bytes: number; sha256: string }>)) {
    const full = path.join(PARADEE_DIR, rel);
    assert.ok(fs.existsSync(full), `missing bundled file ${rel}`);
    const buf = fs.readFileSync(full);
    assert.equal(buf.length, meta.bytes, `size mismatch for ${rel}`);
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), meta.sha256, `sha256 mismatch for ${rel}`);
  }
  assert.ok(!fs.existsSync(path.join(PARADEE_DIR, 'v3', 'frontend', 'kokoro-phonemize.mjs')));

  const { loadParadee } = await import(path.join(PARADEE_DIR, 'v3', 'paradee.mjs'));
  const tts = await loadParadee({ model: 'v3' });
  const text = speakable('Hello from Kriya One. Your meeting is at 10:30 AM and costs ₹2,500.');
  const ps = await tts.phonemize(text);
  const tok = JSON.parse(fs.readFileSync(path.join(PARADEE_DIR, 'v3', 'frontend', 'tokenizer.json'), 'utf8'));
  const dropped = [...ps].filter((c) => tok.model.vocab[c] === undefined);
  assert.deepEqual(dropped, [], `dropped phoneme chars: ${dropped.join('')}`);
  const audio = await tts.synth(text);
  assert.ok(audio instanceof Float32Array && audio.length > 24000, 'synthesized >1s of 24 kHz audio');
  for (let i = 0; i < audio.length; i++) assert.ok(Number.isFinite(audio[i]), `non-finite sample at ${i}`);
});

// ---- Local test server tests: download, wrong hash, 404, cut-off, and serving ----

let server: http.Server;
let baseUrl = '';
let mode: 'ok' | '404' | 'wrong-hash' | 'cutoff' | 'slow' = 'ok';
let tmpRoot = '';
let prevRoot = '';
let prevBase: string | undefined;

const TEST_VOICE_ID = 'testvoice';
const TEST_FILE = 'testvoice-deadbeef.pdn.gz';
const TEST_RAW = Buffer.from('PDN1-synthetic-voice-payload-'.repeat(2048));
const TEST_GZ = zlib.gzipSync(TEST_RAW);
const TEST_GZ_SHA = crypto.createHash('sha256').update(TEST_GZ).digest('hex');
const TEST_RAW_SHA = crypto.createHash('sha256').update(TEST_RAW).digest('hex');

before(async () => {
  prevRoot = getRoot();
  prevBase = process.env.KRIYA_RELEASE_ASSETS_BASE;
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kriya-paradee-test-'));
  setRoot(tmpRoot);

  PARADEE_VOICE_FILES[TEST_VOICE_ID] = {
    file: TEST_FILE,
    gzBytes: TEST_GZ.length,
    gzSha256: TEST_GZ_SHA,
    rawBytes: TEST_RAW.length,
    rawSha256: TEST_RAW_SHA,
  };

  server = http.createServer((req, res) => {
    if (mode === '404') {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not Found');
      return;
    }
    if (mode === 'wrong-hash') {
      const bad = Buffer.from(TEST_GZ);
      bad[bad.length - 1] ^= 0xff;
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(bad.length) }).end(bad);
      return;
    }
    if (mode === 'cutoff') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(TEST_GZ.length) });
      res.write(TEST_GZ.subarray(0, Math.floor(TEST_GZ.length / 2)));
      setTimeout(() => req.socket.destroy(), 15);
      return;
    }
    if (mode === 'slow') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(TEST_GZ.length) });
      let at = 0;
      const t = setInterval(() => (at < TEST_GZ.length - 1 && !res.destroyed ? res.write(TEST_GZ.subarray(at, ++at)) : clearInterval(t)), 20);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(TEST_GZ.length) }).end(TEST_GZ);
  });

  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  process.env.KRIYA_RELEASE_ASSETS_BASE = baseUrl;
});

after(async () => {
  delete PARADEE_VOICE_FILES[TEST_VOICE_ID];
  if (prevBase === undefined) delete process.env.KRIYA_RELEASE_ASSETS_BASE;
  else process.env.KRIYA_RELEASE_ASSETS_BASE = prevBase;
  setRoot(prevRoot);
  await new Promise<void>((ok) => server.close(() => ok()));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function mockRoute(method: string, urlPath: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let status = 200;
    let sent: Record<string, string> = {};
    const req = { method, headers } as unknown as http.IncomingMessage;
    const res = new (class extends Writable {
      headersSent = false;
      writeHead(s: number, h: Record<string, string> = {}) {
        status = s;
        sent = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v)]));
        this.headersSent = true;
        return this;
      }
      _write(chunk: Buffer, _enc: string, cb: () => void) {
        chunks.push(Buffer.from(chunk));
        cb();
      }
    })();
    res.on('finish', () => resolve({ status, headers: sent, body: Buffer.concat(chunks) }));
    res.on('error', reject);
    void route(req, res as unknown as http.ServerResponse, urlPath).catch(reject);
  });
}

test('undownloaded voice is not ready and GET /voice-models/paradee/<voice> returns 404', async () => {
  assert.equal(isParadeeVoiceReady('heart'), true);
  assert.equal(isParadeeVoiceReady(TEST_VOICE_ID), false);
  assert.equal(paradeeVoicesView()[TEST_VOICE_ID].ready, false);
  const r = await mockRoute('GET', `/voice-models/paradee/${TEST_VOICE_ID}`);
  assert.equal(r.status, 404);
});

test('download against local test server: 404 reports unavailable cleanly and leaves voice not ready', async () => {
  mode = '404';
  await assert.rejects(
    () => downloadParadeeVoice(TEST_VOICE_ID),
    (e: unknown) => e instanceof MirrorError && e.status === 404 && e.code === 'NOT_AVAILABLE' && /not available/i.test(e.message),
  );
  assert.equal(isParadeeVoiceReady(TEST_VOICE_ID), false);
  const dir = path.join(tmpRoot, 'paradee');
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], [], 'no leftover .part files');
});

test('download against local test server: wrong hash is rejected and removed', async () => {
  mode = 'wrong-hash';
  await assert.rejects(
    () => downloadParadeeVoice(TEST_VOICE_ID),
    (e: unknown) => e instanceof MirrorError && e.code === 'SHA256' && /checksum/i.test(e.message),
  );
  assert.equal(isParadeeVoiceReady(TEST_VOICE_ID), false);
  const dir = path.join(tmpRoot, 'paradee');
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], [], 'bad file removed');
});

test('download against local test server: cut-off stream is rejected and removed', async () => {
  mode = 'cutoff';
  await assert.rejects(
    () => downloadParadeeVoice(TEST_VOICE_ID),
    (e: unknown) => e instanceof MirrorError && e.code === 'TRUNCATED' && /cut off/i.test(e.message),
  );
  assert.equal(isParadeeVoiceReady(TEST_VOICE_ID), false);
  const dir = path.join(tmpRoot, 'paradee');
  assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], [], 'partial file removed');
});

test('download against local test server: valid file verifies both SHA-256 hashes, saves in data folder, and serves decompressed bytes', async () => {
  mode = 'ok';
  const seen: number[] = [];
  await downloadParadeeVoice(TEST_VOICE_ID, (done, total) => (assert.equal(total, TEST_GZ.length), seen.push(done)));
  assert.equal(seen.at(-1), TEST_GZ.length, 'the bytes are told as they come');
  assert.equal(isParadeeVoiceReady(TEST_VOICE_ID), true);
  assert.equal(paradeeVoicesView()[TEST_VOICE_ID].ready, true);
  assert.ok(paradeeVoicePath(TEST_VOICE_ID)?.startsWith(tmpRoot));

  const head = await mockRoute('HEAD', `/voice-models/paradee/${TEST_VOICE_ID}`);
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-length'], String(TEST_RAW.length));
  assert.equal(head.body.length, 0);

  const get = await mockRoute('GET', `/voice-models/paradee/${TEST_VOICE_ID}`);
  assert.equal(get.status, 200);
  assert.equal(get.headers['content-length'], String(TEST_RAW.length));
  assert.deepEqual(get.body, TEST_RAW);

  // The address carries no version: asked about each time, sent again only when the file is another one.
  assert.equal(get.headers['cache-control'], 'no-cache');
  const same = await mockRoute('GET', `/voice-models/paradee/${TEST_VOICE_ID}`, { 'if-none-match': get.headers.etag! });
  assert.equal(same.status, 304);
});

const chosen = (ttsVoice: string, tts = 'paradee') => ({ asr: 'auto', tts, ttsVoice, device: 'wasm', language: 'en' });
const state = (key = 'browser.tts') => downloads.get(`model:${key}`);
async function until(what: string, ok: () => unknown) {
  for (let i = 0; i < 200; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

test('a chosen voice comes like any other model: Heart speaks meanwhile, a failure keeps it, Try again, then in use', async () => {
  modelSwap._reset();
  fs.rmSync(path.join(tmpRoot, 'paradee'), { recursive: true, force: true });
  let applied = 0;
  const heart = chosen('heart');
  const mine = chosen(TEST_VOICE_ID);
  mode = '404';
  voiceSwap.browserSaved(mine, heart, () => applied++);
  assert.equal(voiceSwap.browserUse(mine).ttsVoice, 'heart', 'the voice before speaks while the new one is on its way');
  await until('the failure', () => state()?.state === 'failed');
  assert.match(state()!.error!.title, /not available to download yet/);
  assert.match(state()!.change!.using!, /Heart/);
  assert.equal(voiceSwap.browserUse(mine).ttsVoice, 'heart');
  mode = 'ok';
  assert.equal(modelSwap.retry('browser.tts'), true);
  await until('ready', () => state()?.state === 'done');
  assert.equal(voiceSwap.browserUse(mine).ttsVoice, TEST_VOICE_ID);
  assert.equal(applied, 1);
  // Back to Heart: built in, nothing to wait for.
  voiceSwap.browserSaved(heart, mine, () => {});
  assert.equal(modelSwap.pending('browser.tts'), null);
});

test('from a model no browser can get here, and after a restore without the file: Heart speaks until the voice is there', async () => {
  modelSwap._reset();
  fs.rmSync(path.join(tmpRoot, 'paradee'), { recursive: true, force: true });
  mode = '404';
  const mine = chosen(TEST_VOICE_ID);
  voiceSwap.browserSaved(mine, chosen('', 'kitten-nano'), () => {});
  assert.deepEqual([voiceSwap.browserUse(mine).tts, voiceSwap.browserUse(mine).ttsVoice], ['paradee', 'heart']);
  modelSwap._reset(); // a new computer: the settings came back from a backup, the voice's file did not
  voiceSwap.resume(null, mine, () => {});
  assert.equal(voiceSwap.browserUse(mine).ttsVoice, 'heart');
  await until('the failure', () => state()?.state === 'failed');
});

test('another voice chosen during a download: the first one stops, nothing of it is left', async () => {
  modelSwap._reset();
  mode = 'slow';
  const mine = chosen(TEST_VOICE_ID);
  voiceSwap.browserSaved(mine, chosen('heart'), () => {});
  await until('some bytes', () => (state()?.bytesDone ?? 0) > 0);
  voiceSwap.browserSaved(chosen('heart'), mine, () => {});
  assert.equal(modelSwap.pending('browser.tts'), null);
  await until('the part file to go', () => fs.readdirSync(path.join(tmpRoot, 'paradee')).length === 0);
  assert.equal(isParadeeVoiceReady(TEST_VOICE_ID), false);
  modelSwap._reset();
});

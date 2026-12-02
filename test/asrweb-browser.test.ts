import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { REVISIONS, route, setRoot } from '../server/voicemodels.ts';
import { tmpDir } from './harness.ts';

// Better speech-to-text in the browser (Kriya One 0.4.8, docs/kriya-one/browser-voice.md):
// - Fluid Speech Mini (a Parakeet TDT model on ONNX Runtime Web directly: web/asrnets.js + web/voiceworker.js makeTdt)
//   loads through Kriya One's mirror (server/voicemodels.ts, its pinned revision, size and SHA-256 checked) and hears
//   a line Kitten TTS speaks in the same worker;
// - "auto" resolves in the page: without WebGPU (headless Chromium here) to Moonshine base, and a WebGPU-only choice
//   gives way to it; the WebGPU self-test says null without a GPU;
// - the speed of a real take is remembered for the recommendation.
// Headless Chromium has no WebGPU: the models run on WASM (slower, the same code). The real weights (~330 MB) come
// from Hugging Face through the mirror. Skips without Chromium or Hugging Face.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const REPO = path.resolve(import.meta.dirname, '..');
const hf = await fetch('https://huggingface.co/api/models/mosiah/fluid-speech-mini-onnx-webgpu', { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false);
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : !hf ? 'needs Hugging Face for the weights' : false;
const MIRROR = tmpDir('kriya-asrweb-');
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.tsv': 'text/plain', '.html': 'text/html' };

let server: http.Server;
let base = '';
let browser: Browser;
let page: Page;
const errors: string[] = [];

before(async () => {
  if (skip) return;
  setRoot(MIRROR);
  server = http.createServer(async (req, res) => {
    const u = decodeURIComponent((req.url ?? '/').split('?')[0]!);
    if (await route(req, res, u)) return;
    if (u === '/') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta charset="utf-8"><title>asr</title>');
    const f = u.startsWith('/ui/') ? path.join(REPO, 'web', u.slice(4)) : '';
    if (!f || !f.startsWith(path.join(REPO, 'web')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/`);
});
after(async () => {
  await browser?.close();
  server?.close();
});

const configure = (p: Page, browserCfg: Record<string, unknown>) =>
  p.evaluate(async ({ b, revisions }) => (await import('/ui/browservoice.js' as any)).configure({ engine: 'browser', browser: b, revisions, keywords: [], mirror: true }), { b: browserCfg, revisions: REVISIONS });

test('"auto" without WebGPU is Moonshine base; a WebGPU-only model gives way to it; the self-test is null', { skip, timeout: 60_000 }, async () => {
  await configure(page, { asr: 'auto', tts: 'kitten-nano', device: 'auto', language: 'en' });
  const r = await page.evaluate(async () => {
    const bv = await import('/ui/browservoice.js' as any);
    return { auto: await bv.asrModel('auto'), parakeet: await bv.asrModel('parakeet-ultra'), rec: await bv.recommendHere(), bench: await bv.gpuBench(), hindi: (await bv.recommendHere({ language: 'hi' })).id };
  });
  assert.equal(r.auto, 'moonshine-base');
  assert.equal(r.parakeet, 'moonshine-base');
  assert.equal(r.rec.id, 'moonshine-base');
  assert.match(r.rec.why, /no WebGPU/);
  assert.equal(r.bench, null);
  assert.equal(r.hindi, 'whisper-base');
});

test('Fluid Speech Mini through the mirror, on WASM: hears what Kitten says; its speed is remembered', { skip, timeout: 540_000 }, async () => {
  // A WebGPU model without WebGPU falls back (the test above), unless WASM is chosen in Settings: then it runs there.
  await configure(page, { asr: 'fluid-speech-mini', tts: 'kitten-nano', device: 'wasm', language: 'en' });
  const r = await page.evaluate(async () => {
    const bv = await import('/ui/browservoice.js' as any);
    await bv.engine({ device: 'wasm' });
    localStorage.removeItem('kriya-one.asr-speed');
    const said = await bv.synth('Please schedule a meeting with the design team on Monday morning.');
    const { resample } = await import('/ui/browservoicelib.js' as any);
    const audio = resample(said.audio, said.rate, 16000);
    const load = await bv.load('asr', 'fluid-speech-mini');
    const heard = await bv.hear(audio, { model: 'fluid-speech-mini' });
    return { load, heard, secs: audio.length / 16000, speeds: bv.measuredSpeeds() };
  }).catch((e) => ({ error: String(e) }) as any);
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.load.model, 'fluid-speech-mini');
  assert.equal(r.heard.model, 'fluid-speech-mini');
  assert.equal(r.heard.device, 'wasm');
  const words = String(r.heard.text).toLowerCase().replace(/[^a-z ]/g, '');
  for (const w of ['schedule', 'meeting', 'design', 'team', 'monday', 'morning']) assert.ok(words.includes(w), `"${w}" in "${r.heard.text}"`);
  assert.ok(r.speeds['fluid-speech-mini'] > 0, 'the take’s speed is kept for the recommendation');
  // The mirror has the files now, at the pinned revision (checked against the repo's listing as they came).
  const rev = REVISIONS['mosiah/fluid-speech-mini-onnx-webgpu']!;
  const stat = fs.statSync(path.join(MIRROR, 'mosiah', 'fluid-speech-mini-onnx-webgpu', rev, 'encoder.onnx.data'), { throwIfNoEntry: false }) ?? findFile(MIRROR, 'encoder.onnx.data');
  assert.ok(stat && stat.size > 250e6, 'encoder weights mirrored');
  assert.deepEqual(errors, []);
});

test('Parakeet 110M (0.4.9 V5) through the mirror, on WASM: hears what Kitten says, numbers as digits', { skip, timeout: 540_000 }, async () => {
  // Not a GPU-only model: chosen with no WebGPU here, it runs on WASM itself (no fallback).
  await configure(page, { asr: 'parakeet-110m', tts: 'kitten-nano', device: 'auto', language: 'en' });
  const r = await page.evaluate(async () => {
    const bv = await import('/ui/browservoice.js' as any);
    const said = await bv.synth('Please print twenty five copies of the report for the design team on Monday morning.');
    const { resample } = await import('/ui/browservoicelib.js' as any);
    const audio = resample(said.audio, said.rate, 16000);
    const t0 = performance.now();
    const load = await bv.load('asr', 'parakeet-110m');
    const loadMs = Math.round(performance.now() - t0);
    const heard = await bv.hear(audio, { model: 'parakeet-110m' });
    return { load, loadMs, heard, secs: audio.length / 16000, runs: await bv.asrModel('parakeet-110m') };
  }).catch((e) => ({ error: String(e) }) as any);
  assert.equal(r.error, undefined, r.error);
  console.log(`parakeet-110m: loaded in ${r.loadMs} ms; heard ${r.secs.toFixed(1)} s in ${r.heard.ms} ms on ${r.heard.device}: "${r.heard.text}"`);
  assert.equal(r.runs, 'parakeet-110m');
  assert.equal(r.heard.model, 'parakeet-110m');
  assert.equal(r.heard.device, 'wasm');
  const words = String(r.heard.text).toLowerCase().replace(/[^a-z0-9 ]/g, '');
  for (const w of ['print', 'copies', 'report', 'design', 'team', 'monday', 'morning']) assert.ok(words.includes(w), `"${w}" in "${r.heard.text}"`);
  assert.match(r.heard.text, /\b25\b/, 'twenty five → 25');
  // Mirrored at the pinned revision, from the public repo (nothing hosted by Kriya).
  const rev = REVISIONS['mewse/parakeet-tdt_ctc-110m-onnx-int4']!;
  const enc = fs.statSync(path.join(MIRROR, 'mewse', 'parakeet-tdt_ctc-110m-onnx-int4', rev, 'encoder-model.onnx'), { throwIfNoEntry: false }) ?? findFile(MIRROR, 'encoder-model.onnx');
  assert.ok(enc && enc.size > 90e6, 'encoder mirrored');
  assert.deepEqual(errors, []);
});

function findFile(dir: string, name: string): fs.Stats | undefined {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const s = findFile(p, name);
      if (s) return s;
    } else if (e.name === name) return fs.statSync(p);
  }
  return undefined;
}

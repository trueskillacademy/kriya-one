import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';

// 0.4.9: when the in-browser speech-to-text breaks (Kriya One 0.4.8 on a Mac, Chrome, Fluid Speech Mini: "Not sent:
// memory access out of bounds", an ONNX Runtime WebAssembly trap after two runs overlapped in the worker), the take is
// still heard (web/browservoice.js):
//   - a trap once: the worker starts again and the take runs again there, with the same model;
//   - a trap every time: the model's fallback (Moonshine base) hears it, the take says so, this page uses the fallback
//     from then on, and 'auto' won't recommend the model in this browser again (localStorage kriya-one.asr-failed);
//   - an ordinary error (not a trap) is reported as before, with no restart.
// The models are a stand-in worker (/ui/voiceworker.js, its behaviour set per scenario): the recovery is under test,
// not the models (bench in the job's REPORT.md for the real ones; test/browservoice.test.ts for the worker's queue).

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const WEB = path.resolve(import.meta.dirname, '..', 'web');

let mode = 'ok';
let starts = 0;
const worker = () => `
const MODE = ${JSON.stringify(mode)};
const START = ${starts};
self.onmessage = (ev) => {
  const { id, op, model, audio } = ev.data ?? {};
  const reply = (r) => self.postMessage({ id, ok: true, ...r });
  const fail = (m) => self.postMessage({ id, error: m });
  if (op === 'init') return reply({ device: 'webgpu', gpu: { vendor: 'apple', architecture: 'metal-3', f16: true, maxBufferSize: 2 ** 32 } });
  if (op === 'load' || op === 'unload') return reply({ device: 'webgpu', ms: 1 });
  if (op === 'asr') {
    const heavy = model === 'fluid-speech-mini';
    if (heavy && MODE === 'trap-once' && START === 1) return fail('memory access out of bounds');
    if (heavy && MODE === 'trap-always') return fail('memory access out of bounds');
    if (heavy && MODE === 'plain-error') return fail('unknown speech-to-text model nope');
    return reply({ text: model + ' heard ' + (audio.length / 16000) + ' s in worker ' + START, ms: 5, audioS: audio.length / 16000, device: 'webgpu' });
  }
  fail('no ' + op);
};`;

let server: http.Server;
let base = '';
let browser: Browser;
let page: Page;
const errors: string[] = [];

before(async () => {
  if (skip) return;
  server = http.createServer((req, res) => {
    const u = (req.url ?? '/').split('?')[0]!;
    if (u === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta charset="utf-8"><title>voicetrap</title>');
    if (u === '/ui/voiceworker.js') {
      starts++;
      return res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(worker());
    }
    const f = path.join(WEB, u.replace(/^\/ui\//, ''));
    if (u.startsWith('/ui/') && f.startsWith(WEB) && fs.existsSync(f)) return res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(f));
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** A fresh page with browservoice.js on "In this browser" with Fluid Speech Mini, the worker in `m` mode. */
async function fresh(m: string) {
  await page?.close();
  mode = m;
  starts = 0;
  page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/');
  await page.evaluate(async () => {
    localStorage.clear();
    const bv = await import('/ui/browservoice.js' as any);
    (window as any).bv = bv;
    (window as any).asrEvents = [];
    bv.onAsr((e: unknown) => (window as any).asrEvents.push(e));
    bv.configure({ engine: 'browser', browser: { asr: 'fluid-speech-mini', tts: 'kitten-nano', device: 'auto', language: 'en' } });
  });
}
const hear = () =>
  page.evaluate(async () => {
    const bv = (window as any).bv;
    try {
      const r = await bv.hear(new Float32Array(32000), { vocabulary: false });
      return { ok: true, text: r.text, model: r.model, fellBack: r.fellBack ?? null, starts: bv.engineStarts() };
    } catch (e) {
      return { ok: false, error: String((e as Error).message), starts: bv.engineStarts() };
    }
  });

test('a trap once: the worker starts again and the same model hears the take', { skip }, async () => {
  await fresh('trap-once');
  const r = await hear();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.model, 'fluid-speech-mini');
  assert.match(r.text!, /^fluid-speech-mini heard 2 s in worker 2$/);
  assert.equal(r.fellBack, null);
  assert.equal(r.starts, 2, 'one restart');
  assert.deepEqual(await page.evaluate(() => localStorage.getItem('kriya-one.asr-failed')), null, 'not marked failed');
  assert.equal(await page.evaluate(() => (window as any).bv.asrModel('fluid-speech-mini')), 'fluid-speech-mini');
});

test('a trap every time: Moonshine base hears it, says so, and stands in from then on', { skip }, async () => {
  await fresh('trap-always');
  const r = await hear();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.model, 'moonshine-base');
  assert.match(r.text!, /^moonshine-base heard 2 s/);
  assert.equal(r.fellBack?.from, 'fluid-speech-mini');
  assert.equal(r.fellBack?.to, 'moonshine-base');
  // In plain words (0.4.9 R10b): the trap's own words only as detail.
  assert.equal(r.fellBack?.text, 'Fluid Speech Mini stopped working in this browser: Moonshine base hears your speech instead');
  assert.doesNotMatch(r.fellBack?.text, /out of bounds/);
  const events = await page.evaluate(() => (window as any).asrEvents);
  assert.ok(events.some((e: any) => e.failed?.id === 'fluid-speech-mini' && e.failed?.to === 'moonshine-base' && e.failed?.detail === 'memory access out of bounds'), JSON.stringify(events));
  const failed = JSON.parse((await page.evaluate(() => localStorage.getItem('kriya-one.asr-failed'))) ?? '{}');
  assert.match(failed['fluid-speech-mini']?.error ?? '', /memory access out of bounds/);
  // The next take goes straight to Moonshine base (no trap, no restart).
  const before = r.starts;
  const again = await hear();
  assert.equal(again.ok, true);
  assert.equal(again.model, 'moonshine-base');
  assert.equal(again.fellBack, null);
  assert.equal(again.starts, before);
});

test('an ordinary error is reported as before (no restart, nothing marked)', { skip }, async () => {
  await fresh('plain-error');
  const r = await hear();
  assert.equal(r.ok, false);
  assert.match(r.error!, /unknown speech-to-text model/);
  assert.equal(r.starts, 1);
  assert.equal(await page.evaluate(() => localStorage.getItem('kriya-one.asr-failed')), null);
});

test('no page errors', { skip }, () => assert.deepEqual(errors, []));

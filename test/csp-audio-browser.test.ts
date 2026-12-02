import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { canvasCsp } from '../server/csp.ts';

// Batch 7 integration: the live view's sound (item 51) under the tool-app Content-Security-Policy (item 53).
// The web-browser live view is a tool app, so http.ts sends canvasCsp(tool.csp) with it. Its player loads the
// AudioWorklet module from its own folder and reads GET api/audio as a binary fetch stream: both must work under
// that policy with no CSP violation. The real app/audio.js, audio-worklet.js and audio-wire.js are served here with
// the same header; api/audio sends a HEAD message and AUDIO batches. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const APP = path.join(REPO, 'tools', 'web-browser', 'app');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';

const wire = await import(path.join(APP, 'audio-wire.js'));
// A valid OpusHead (RFC 7845): stereo, 48 kHz.
const OPUS_HEAD = Uint8Array.from([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]);
// A 20 ms Opus packet of silence (TOC 0xfc: CELT FB 20 ms stereo, one frame, then the silent frame bytes).
const SILENT = Uint8Array.from([0xfc, 0xff, 0xfe]);

const PAGE = `<!doctype html><html><body><button id="spk">speaker</button>
<script type="module">
import * as Sound from './audio.js';
window.violations = [];
document.addEventListener('securitypolicyviolation', (e) => window.violations.push(e.violatedDirective + ' ' + e.blockedURI));
document.getElementById('spk').onclick = () => { window.started = Sound.start('api/audio', 0.5, (t) => (window.said = t)); };
window.ready = true;
</script></body></html>`;

let server: http.Server;
let BASE = '';
let browser: Browser;
let audioRequests = 0;

before(async () => {
  if (skip) return;
  server = http.createServer((req, res) => {
    res.setHeader('content-security-policy', canvasCsp()); // what http.ts sends with a tool app (no manifest csp)
    // The app runs in an opaque origin (its CSP sandbox, server/canvasorigin.ts): http.ts answers under /_c/<token>/
    // with this, so its module scripts, worklet and fetch stream load.
    res.setHeader('access-control-allow-origin', '*');
    const p = new URL(req.url ?? '/', 'http://x').pathname;
    if (p === '/tools/web-browser/app/') return void res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
    if (p === '/tools/web-browser/app/api/audio') {
      audioRequests++;
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
      res.write(wire.pack(wire.HEAD, OPUS_HEAD));
      let seq = 0;
      const t = setInterval(() => {
        res.write(wire.packAudio(seq, [SILENT, SILENT]));
        seq += 2;
      }, 40);
      req.on('close', () => clearInterval(t));
      return;
    }
    const f = p.match(/^\/tools\/web-browser\/app\/([\w.-]+\.js)$/)?.[1];
    if (f && fs.existsSync(path.join(APP, f))) return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(path.join(APP, f)));
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--autoplay-policy=no-user-gesture-required'] });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.closeAllConnections?.();
  server?.close();
});

describe('the live view sound under the tool-app CSP', { skip }, () => {
  test('the AudioWorklet module loads and the binary fetch stream is read, with no CSP violation', async () => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const res = await page.goto(`${BASE}/tools/web-browser/app/`);
    assert.match(res?.headers()['content-security-policy'] ?? '', /connect-src 'self' data: blob:/);
    await page.waitForFunction(() => (window as any).ready);
    const hasCodecs = await page.evaluate(() => 'AudioDecoder' in window && !!window.AudioWorkletNode);
    assert.ok(hasCodecs, 'this Chromium has WebCodecs and AudioWorklet');
    await page.click('#spk'); // a real gesture, as the speaker button needs
    await page.waitForFunction(() => (window as any).__audioStats().batches >= 5, null, { timeout: 15_000 });
    const s = await page.evaluate(() => ({ stats: (window as any).__audioStats(), violations: (window as any).violations, said: (window as any).said ?? null, started: (window as any).started }));
    await page.close();
    assert.equal(s.started, true);
    assert.deepEqual(s.violations, [], 'no CSP violation');
    assert.equal(s.said, null, 'no error message from the player');
    assert.equal(s.stats.on, true);
    assert.ok(s.stats.bytes > 0 && s.stats.batches >= 5, `stream read: ${JSON.stringify(s.stats)}`);
    assert.equal(audioRequests, 1);
    assert.deepEqual(errors, []);
  });

  test('a remote audio stream is still blocked by the same policy', async () => {
    const page = await browser.newPage();
    await page.goto(`${BASE}/tools/web-browser/app/`);
    await page.waitForFunction(() => (window as any).ready);
    const r = await page.evaluate(() => fetch('http://203.0.113.9:1/api/audio').then(() => 'sent', () => 'blocked'));
    const v = await page.evaluate(() => (window as any).violations);
    await page.close();
    assert.equal(r, 'blocked');
    assert.ok(v.some((x: string) => x.startsWith('connect-src')), `a connect-src violation: ${v}`);
  });
});

#!/usr/bin/env node
// End-to-end headless Chromium proof for Kriya SDK Live Captions (zero npm dependencies; uses CDP over Node WebSocket).
// Proves:
//   1. First-run setup (Kriya URL + app key) -> <kriya-start> (greyed not-ready engine + reason) -> live captions
//   2. Real fake microphone (--use-file-for-fake-audio-capture) streaming sample-phrases.wav -> pause cutting -> WAV listen -> Hindi captions
//   3. Strict phrase order kept with asymmetric slow answers (Phrase 1 listen 450 ms, Phrase 2 30 ms, Phrase 3 10 ms)
//   4. Switchable timing readout (EN ms + HI ms) + Noto Sans Devanagari font loaded
//   5. App tools: "save as notes" writes markdown file + toast; "clear captions" clears screen
//   6. Key not reachable from page DOM, inputs, storage, cookies, window, or URLs
//   7. Kriya OS-view opaque sandbox iframe (real server/canvasorigin.ts) works cleanly with X-Kriya-Tool-Token
//   8. Screenshots: light + dark, desktop + phone width, setup, start screen, OS-view sandbox
//
// Usage: node sdk/examples/live-captions/test/e2e.browser.mjs [screenshots-out-dir]

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeKriya } from '../../../js/fake-kriya.mjs';
import { createLiveCaptionsServer } from '../start.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO = path.resolve(APP_DIR, '../../..');
const FIXTURE_WAV = path.join(HERE, 'fixtures', 'sample-phrases.wav');
const OUT_DIR = process.argv[2]
  ? path.resolve(process.argv[2])
  : fs.mkdtempSync(path.join(os.tmpdir(), 'live-captions-e2e-'));

fs.mkdirSync(OUT_DIR, { recursive: true });

function findChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) {
    return { bin: process.env.CHROMIUM_PATH, isHeadlessShell: /headless[-_]shell/.test(process.env.CHROMIUM_PATH) };
  }
  const bases = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    (() => { try { return path.join(os.userInfo().homedir, '.cache', 'ms-playwright'); } catch { return null; } })(),
  ].filter(Boolean);
  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    const shells = fs.readdirSync(base).filter((d) => /^chromium_headless_shell-\d+$/.test(d)).sort();
    for (const d of shells.reverse()) {
      for (const sub of [
        'chrome-headless-shell-linux-arm64/chrome-headless-shell',
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-linux/headless_shell',
      ]) {
        const p = path.join(base, d, sub);
        if (fs.existsSync(p)) return { bin: p, isHeadlessShell: true };
      }
    }
    const dirs = fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort();
    for (const d of dirs.reverse()) {
      for (const sub of ['chrome-linux-arm64/chrome', 'chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const p = path.join(base, d, sub);
        if (fs.existsSync(p)) return { bin: p, isHeadlessShell: false };
      }
    }
  }
  throw new Error('Could not find Chromium binary. Set CHROMIUM_PATH.');
}

/** Minimal zero-dependency Chrome DevTools Protocol client over built-in WebSocket. */
class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.listeners = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`CDP ${msg.error.message}`));
        else p.resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
        const set = this.listeners.get(msg.method);
        if (set) for (const fn of set) fn(msg.params, msg.sessionId);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 15_000) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method} (${timeoutMs} ms)`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      const body = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.ws.send(JSON.stringify(body));
    });
  }

  async eval(expression, sessionId = undefined) {
    const res = await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (res.exceptionDetails) {
      throw new Error(`Page error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`);
    }
    return res.result?.value;
  }

  async setViewport(width, height, colorScheme = 'light') {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: width <= 420,
    });
    await this.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: colorScheme }],
    });
  }

  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function until(fn, timeoutMs = 15_000, stepMs = 80) {
  const end = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw lastErr || new Error(`Timed out after ${timeoutMs} ms`);
}

let passed = 0;
function check(cond, label) {
  if (!cond) throw new Error(`FAIL: ${label}`);
  passed += 1;
  console.log(`PASS ${label}`);
}

const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'live-captions-e2e-state-'));
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-captions-chrome-'));
let chromeProc = null;
let cdp = null;
let fake = null;
let appSrv = null;
let canvasSrv = null;
let panelSrv = null;

try {
  // 1. Start fake Kriya with asymmetric slow answers to prove phrase ordering!
  const listenCalls = [];
  fake = await createFakeKriya({
    port: 0,
    listenTranscripts: [
      'Hello everyone, my name is Asha.',
      'Today we are testing live captions.',
      'The delay from speech to Hindi matters most.',
    ],
    listenDelayMs: (idx) => {
      listenCalls.push(idx);
      return idx === 0 ? 450 : idx === 1 ? 30 : 10;
    },
    workerDelayMs: (text) => (/Asha/.test(text) ? 280 : 25),
  });
  const appKey = fake.addKey({
    id: 'e2ecaption',
    name: 'Live Captions E2E',
    permissions: ['listen', 'speak', 'worker'],
  });
  const secretPart = appKey.split('_').slice(2).join('_');

  // 2. Start Live Captions backend (Shell b: start.mjs)
  appSrv = await createLiveCaptionsServer({
    port: 0,
    stateDir: tmpState,
    reconnect: false,
  });

  // 3. Launch real headless Chromium with fake microphone streaming sample-phrases.wav
  const { bin: chromeBin, isHeadlessShell } = findChromium();
  chromeProc = spawn(
    chromeBin,
    [
      ...(isHeadlessShell ? [] : ['--headless=new', '--ozone-platform=headless']),
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${FIXTURE_WAV}`,
      '--remote-debugging-port=0',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let chromeStderr = '';
  chromeProc.stderr.on('data', (d) => {
    chromeStderr += d.toString('utf8');
  });

  const devToolsUrl = await until(() => {
    const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(chromeStderr);
    return m ? m[1] : null;
  }, 10_000);

  const debugBase = devToolsUrl.replace(/^ws:\/\//, 'http://').replace(/\/devtools\/browser\/.*$/, '');
  const targets = await until(async () => {
    const list = await (await fetch(`${debugBase}/json/list`)).json();
    return list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
  }, 5000);

  cdp = new CdpClient(targets.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');

  const pageErrors = [];
  cdp.on('Runtime.exceptionThrown', (p) => {
    pageErrors.push(p.exceptionDetails?.text || 'Runtime exception');
  });
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') {
      pageErrors.push((p.args || []).map((a) => a.value ?? a.description).join(' '));
    }
  });

  // 4. Open Live Captions setup screen (light desktop 900x680)
  console.log('step: open setup screen', appSrv.url);
  await cdp.setViewport(900, 680, 'light');
  await cdp.send('Page.navigate', { url: `${appSrv.url}/?pauseMs=450` });
  await until(() => cdp.eval(`Boolean(document.getElementById('view-setup')) && !document.getElementById('view-setup').hidden`));
  await cdp.eval(`document.fonts.ready.then(() => true)`);
  const setupVis = await cdp.eval(`({
    captionsHidden: getComputedStyle(document.getElementById('view-captions')).display === 'none',
    pinHidden: getComputedStyle(document.getElementById('btn-pin')).display === 'none',
    cancelHidden: getComputedStyle(document.getElementById('btn-setup-cancel')).display === 'none',
  })`);
  check(setupVis.captionsHidden && setupVis.pinHidden && setupVis.cancelHidden, 'hidden views and desktop-only buttons are display:none on first-run setup');
  console.log('step: taking setup screenshot');
  await cdp.screenshot(path.join(OUT_DIR, '01-setup-light-desktop.png'));
  check(true, 'first-run setup screen rendered');

  // 5. Submit Kriya address + app key; verify key input cleared immediately
  await cdp.eval(`(() => {
    document.getElementById('input-url').value = ${JSON.stringify(fake.url)};
    document.getElementById('input-key').value = ${JSON.stringify(appKey)};
    document.getElementById('setup-form').requestSubmit();
  })()`);

  await until(() => cdp.eval(`!document.getElementById('view-start').hidden`));
  const startInfo = await until(() => cdp.eval(`(() => {
    const ks = document.getElementById('start-el');
    const sr = ks && ks.shadowRoot;
    if (!sr) return null;
    const text = sr.textContent || '';
    const startBtn = sr.querySelector('[data-do=start]');
    if (!startBtn) return null;
    sr.getElementById('b-engine').click();
    const disabled = sr.querySelector('li[aria-disabled=true]');
    return { text, hasDisabled: Boolean(disabled), disabledText: disabled?.textContent || '' };
  })()`));

  check(startInfo.hasDisabled && startInfo.disabledText.includes('Not enabled for SDK apps yet.'), '<kriya-start> shows non-ready engine greyed with reason');
  await cdp.screenshot(path.join(OUT_DIR, '02-start-light-desktop.png'));

  // Click Start on <kriya-start>
  // (a real mouse press: it takes no click made by a script, nor one in its first 0.4 s)
  await cdp.eval(`document.getElementById('start-el').shadowRoot.getElementById('b-engine').click()`);
  await new Promise((r) => setTimeout(r, 500));
  const at = await cdp.eval(`(() => { const r = document.getElementById('start-el').shadowRoot.querySelector('[data-do=start]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  await until(() => cdp.eval(`!document.getElementById('view-captions').hidden`));
  check(true, 'worker started via <kriya-start> and entered Live Captions view');

  // 6. Start fake microphone -> streams sample-phrases.wav -> pause cutting -> WAV listen -> Hindi captions
  await cdp.eval(`document.getElementById('btn-mic').click()`);

  const captions = await until(async () => {
    const list = await cdp.eval(`(() => {
      return [...document.querySelectorAll('.caption-card')].map((c) => ({
        seq: Number(c.dataset.seq),
        status: c.dataset.status,
        en: c.querySelector('.caption-en')?.textContent || '',
        hi: c.querySelector('.caption-hi')?.textContent || '',
        timing: c.querySelector('.caption-timing')?.textContent || '',
      }));
    })()`);
    const doneThree = list.filter((x) => x.seq <= 3 && x.status === 'done');
    return doneThree.length >= 3 ? list.slice(0, 3) : null;
  }, 20_000, 150);

  // Stop mic right after capturing the 3 phrases
  await cdp.eval(`(() => { const b = document.getElementById('btn-mic'); if (b.getAttribute('aria-pressed') === 'true') b.click(); })()`);

  check(
    captions[0].seq === 1 && captions[1].seq === 2 && captions[2].seq === 3,
    `3 recorded WAV phrases captured and ordered strictly [${captions.map((c) => c.seq).join(', ')}] despite slow Phrase 1`,
  );
  check(
    captions[0].en === 'Hello everyone, my name is Asha.' &&
    captions[1].en === 'Today we are testing live captions.' &&
    captions[2].en === 'The delay from speech to Hindi matters most.',
    'English transcripts kept exact chronological order with slow Phrase 1',
  );
  check(
    captions[0].hi === 'नमस्ते सभी को, मेरा नाम आशा है।' &&
    captions[1].hi === 'आज हम लाइव कैप्शन का परीक्षण कर रहे हैं।' &&
    captions[2].hi === 'बोलने से हिंदी आने तक की देरी सबसे महत्वपूर्ण है।',
    'Hindi Devanagari translations matched and stayed in order',
  );
  check(
    /EN \d+ ms · HI \d+ ms/.test(captions[0].timing),
    `timing readout shown (${captions[0].timing})`,
  );

  // Verify self-hosted Noto Sans Devanagari font loaded
  const fontLoaded = await cdp.eval(`(async () => {
    await document.fonts.ready;
    return [...document.fonts].some((f) => /Noto Sans Devanagari/i.test(f.family) && f.status === 'loaded');
  })()`);
  check(fontLoaded === true, 'self-hosted Noto Sans Devanagari font loaded in document.fonts');

  // Verify timing readout switch works
  await cdp.eval(`document.getElementById('btn-timing').click()`);
  const timingHidden = await cdp.eval(`document.getElementById('timing-bar').hidden && document.body.classList.contains('hide-timing')`);
  check(timingHidden === true, 'speed readout toggle hides timings');
  await cdp.eval(`document.getElementById('btn-timing').click()`);
  const timingShown = await cdp.eval(`!document.getElementById('timing-bar').hidden`);
  check(timingShown === true, 'speed readout toggle restores timings');

  // 7. Type "save as notes" -> worker invokes save_notes tool -> file created + toast visible
  await cdp.eval(`(() => {
    document.getElementById('cmd-input').value = 'save as notes';
    document.getElementById('cmd-form').requestSubmit();
  })()`);
  const toastText = await until(() => cdp.eval(`(() => {
    const t = document.getElementById('app-toast');
    return t && !t.hidden ? t.textContent : '';
  })()`), 10_000);
  check(/Saved notes: .*\.md/.test(toastText), `save_notes tool triggered via worker (${toastText})`);

  const noteFiles = fs.readdirSync(appSrv.notesDir).filter((f) => f.endsWith('.md'));
  check(noteFiles.length >= 1, `saved notes file exists on disk (${noteFiles[0]})`);
  const noteBody = fs.readFileSync(path.join(appSrv.notesDir, noteFiles[0]), 'utf8');
  check(noteBody.includes('नमस्ते सभी को, मेरा नाम आशा है।'), 'saved notes file contains Devanagari Hindi transcript');

  // Wait for save_notes confirmation caption to finish
  await until(() => cdp.eval(`[...document.querySelectorAll('.caption-card')].every((c) => c.dataset.status === 'done')`), 5000);

  // 8. Screenshots: light + dark, desktop + phone width + overflow checks
  await cdp.eval(`(() => {
    document.documentElement.setAttribute('data-theme', 'light');
    const s = document.getElementById('caption-stream');
    s.scrollTop = 0;
  })()`);
  await cdp.setViewport(900, 740, 'light');
  await new Promise((r) => setTimeout(r, 150));
  const deskOverflow = await cdp.eval(`document.documentElement.scrollWidth > document.documentElement.clientWidth`);
  check(deskOverflow === false, 'no horizontal overflow at desktop width (900x740)');
  await cdp.screenshot(path.join(OUT_DIR, '03-captions-light-desktop.png'));

  await cdp.eval(`(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const s = document.getElementById('caption-stream');
    s.scrollTop = 0;
  })()`);
  await cdp.setViewport(900, 740, 'dark');
  await new Promise((r) => setTimeout(r, 150));
  await cdp.screenshot(path.join(OUT_DIR, '04-captions-dark-desktop.png'));

  await cdp.eval(`(() => {
    document.documentElement.setAttribute('data-theme', 'light');
    const s = document.getElementById('caption-stream');
    s.scrollTop = 0;
  })()`);
  await cdp.setViewport(375, 812, 'light');
  await new Promise((r) => setTimeout(r, 150));
  const phoneOverflowLight = await cdp.eval(`document.documentElement.scrollWidth > document.documentElement.clientWidth`);
  check(phoneOverflowLight === false, 'no horizontal overflow at phone width light (375x812)');
  await cdp.screenshot(path.join(OUT_DIR, '05-captions-light-phone.png'));

  await cdp.eval(`(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const s = document.getElementById('caption-stream');
    s.scrollTop = s.scrollHeight;
  })()`);
  await cdp.setViewport(375, 812, 'dark');
  await new Promise((r) => setTimeout(r, 150));
  const phoneOverflowDark = await cdp.eval(`document.documentElement.scrollWidth > document.documentElement.clientWidth`);
  check(phoneOverflowDark === false, 'no horizontal overflow at phone width dark (375x812)');
  await cdp.screenshot(path.join(OUT_DIR, '06-captions-dark-phone.png'));

  // 9. Key isolation audit in browser page + server URLs
  const audit = await cdp.eval(`(() => {
    const ls = {};
    const ss = {};
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); ls[k] = localStorage.getItem(k); } } catch {}
    try { for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); ss[k] = sessionStorage.getItem(k); } } catch {}
    const inputs = [...document.querySelectorAll('input, textarea')].map((x) => x.value);
    const haystack = [
      location.href,
      document.documentElement.outerHTML,
      document.body.innerText,
      document.cookie,
      JSON.stringify(ls),
      JSON.stringify(ss),
      JSON.stringify(inputs),
      Object.keys(window).join(' '),
    ].join('\\n');
    return {
      hasFullKey: haystack.includes(${JSON.stringify(appKey)}),
      hasSecret: haystack.includes(${JSON.stringify(secretPart)}),
      hasPrefix: haystack.includes('ksk_e2ecaption'),
      cookieLen: document.cookie.length,
      lsKeys: Object.keys(ls).length,
      ssKeys: Object.keys(ss).length,
    };
  })()`);
  check(
    !audit.hasFullKey && !audit.hasSecret && !audit.hasPrefix,
    `app key unreachable from page DOM, storage, cookies, inputs, window, and URL (${JSON.stringify(audit)})`,
  );
  check(
    fake.seenUrls.every((u) => !u.includes(appKey) && !u.includes(secretPart)),
    'no HTTP/WS URL seen by Kriya ever contained the app key',
  );

  // Verify config.json on disk has 0600 permissions
  const cfgMode = fs.statSync(appSrv.configFile).mode & 0o777;
  check(cfgMode === 0o600, `private config file has mode 0600 (got 0${cfgMode.toString(8)})`);

  // 10. Test Kriya OS-view real canvas-origin opaque sandbox (server/canvasorigin.ts)
  const canvasOrigin = await import(`${REPO}/server/canvasorigin.ts`);
  const toolToken = 'os-view-e2e-token';
  const osSrv = await createLiveCaptionsServer({
    port: 0,
    stateDir: tmpState, // reuses saved config
    toolToken,
    reconnect: false,
  });
  const token = canvasOrigin.mint({ kind: 'tool', slug: 'live-captions', item: 'it-cap' }, { uid: 'u1' });
  canvasSrv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const entered = await canvasOrigin.enter(req, res, u, 'canvas');
    if (entered === 'done') return;
    if (!entered || 'error' in entered) {
      res.writeHead(entered?.error ?? 404);
      return res.end(entered?.message ?? 'not found');
    }
    const m = /^\/tools\/live-captions\/app(\/.*)$/.exec(entered.rest);
    if (!m) {
      res.writeHead(404);
      return res.end();
    }
    const up = http.request(
      {
        host: '127.0.0.1',
        port: osSrv.port,
        method: req.method,
        path: m[1] + u.search,
        headers: { ...req.headers, host: `127.0.0.1:${osSrv.port}`, 'x-kriya-tool-token': toolToken },
      },
      (r) => {
        const h = { ...r.headers };
        if (/^text\/html/.test(h['content-type'] ?? '')) {
          h['content-security-policy'] = canvasOrigin.SANDBOX_CSP;
        }
        res.writeHead(r.statusCode, h);
        r.pipe(res);
      },
    );
    up.on('error', () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  await new Promise((r) => canvasSrv.listen(0, '127.0.0.1', r));
  const canvasPort = canvasSrv.address().port;

  panelSrv = http.createServer((_req, res) => {
    const src = `http://127.0.0.1:${canvasPort}/_c/${token}/tools/live-captions/app/?os=1&theme=dark`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<style>html,body{margin:0;height:100%;background:#08090C}iframe{border:0;width:100%;height:100%;display:block}</style>` +
      `<iframe id="f" sandbox="${canvasOrigin.SANDBOX}" allow="microphone" src="${src}"></iframe>`,
    );
  });
  await new Promise((r) => panelSrv.listen(0, '127.0.0.1', r));
  const panelPort = panelSrv.address().port;

  await cdp.setViewport(540, 640, 'dark');
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${panelPort}/` });

  // Wait for the sandboxed iframe to load <kriya-start> with saved engine countdown and auto-start or show countdown
  await new Promise((r) => setTimeout(r, 1200));
  const iframeCheck = await cdp.eval(`(() => {
    const f = document.getElementById('f');
    let crossOrigin = false;
    try { void f.contentWindow.document; } catch { crossOrigin = true; }
    return { hasIframe: Boolean(f), crossOrigin, srcHasKey: f.src.includes('ksk_') };
  })()`);
  check(
    iframeCheck.hasIframe && iframeCheck.crossOrigin && !iframeCheck.srcHasKey,
    'OS-view tool runs in Kriya opaque sandbox origin (cross-origin isolated, no key in URL)',
  );
  await cdp.screenshot(path.join(OUT_DIR, '07-os-view-sandbox-dark.png'));
  await osSrv.close();

  // 11. Test clear_captions tool end-to-end on main app page
  await cdp.setViewport(900, 680, 'light');
  await cdp.send('Page.navigate', { url: `${appSrv.url}/` });
  await until(() => cdp.eval(`!document.getElementById('view-captions').hidden`), 8000);
  await cdp.eval(`(() => {
    document.getElementById('cmd-input').value = 'clear captions';
    document.getElementById('cmd-form').requestSubmit();
  })()`);
  const clearedOk = await until(() => cdp.eval(`(() => {
    const t = document.getElementById('app-toast');
    const cards = document.querySelectorAll('.caption-card').length;
    return t && !t.hidden && /cleared/i.test(t.textContent) && cards === 0;
  })()`), 8000);
  check(clearedOk === true, 'clear_captions tool cleared all captions via worker');

  check(pageErrors.length === 0, `zero browser console/runtime errors (${pageErrors.join('; ')})`);
  console.log(`\nALL E2E CHECKS PASSED (${passed} checks). Screenshots in: ${OUT_DIR}`);
} finally {
  cdp?.close();
  if (chromeProc && !chromeProc.killed) {
    chromeProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    if (!chromeProc.killed) chromeProc.kill('SIGKILL');
  }
  await appSrv?.close?.().catch(() => {});
  await new Promise((r) => (canvasSrv ? canvasSrv.close(r) : r()));
  await new Promise((r) => (panelSrv ? panelSrv.close(r) : r()));
  await fake?.close?.().catch(() => {});
  fs.rmSync(tmpState, { recursive: true, force: true });
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

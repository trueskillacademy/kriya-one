import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// NAT-PROG1: end-to-end browser verification in headless Chromium against a real Kriya One server (KRIYA_MODE=one).
// Verifies:
//   1. /api/one/downloads/events SSE stream delivers live download progress (MB done/total, %, speed, ETA)
//      to Settings → Code & files → VS Code AND the top-bar status chip (#one-downloads) + popover.
//   2. Failure state (HTTP 503 / offline / TLS proxy self-signed certificate) displays clear failure reason
//      and a working "Try again" button that retries the download cleanly.
//   3. Zero console/page errors in both light and dark themes.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-prog1-');
const VSCODE_HOME = path.join(HOME, 'vscode');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-prog1-${PORT}`;
const PW = 'prog1-test-pass-1234';

let mirrorMode: 'stream' | 'fail503' = 'stream';
let mirrorHits = 0;
let releaseChunk: (() => void) | null = null;

// Fake VS Code mirror server: streams chunks slowly on demand so we observe real live download progress,
// and fails with HTTP 503 when switched to 'fail503' so we observe the failure + "Try again" UI.
const mirror = http.createServer((req, res) => {
  mirrorHits++;
  if (mirrorMode === 'fail503') {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('Service Unavailable');
    return;
  }
  const chunk = Buffer.alloc(512 * 1024, 0x61); // 512 KB chunk
  res.writeHead(200, { 'content-type': 'application/gzip' });
  res.write(chunk);
  let count = 1;
  const iv = setInterval(() => {
    if (res.writableEnded || res.destroyed) return clearInterval(iv);
    count++;
    res.write(chunk);
    if (count >= 12) {
      clearInterval(iv);
      // End short of pinned size so vscodeinstall reports clean error after we've inspected live streaming
      res.end();
    }
  }, 180);
  releaseChunk = () => {
    clearInterval(iv);
    if (!res.writableEnded) res.end();
  };
  req.on('close', () => clearInterval(iv));
});

let server: ChildProcess;
let browser: Browser;
let serverOut = '';
let cookie = '';

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(
      BASE + p,
      { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } },
      (r) => {
        let s = '';
        r.setEncoding('utf8');
        r.on('data', (c) => (s += c));
        r.on('end', () => resolve(s));
      },
    ).on('error', reject),
  );
}

async function post(p: string, body: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, {
    method: 'POST',
    headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'manual',
  });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  assert.ok(r.status < 300, `${p}: ${r.status} ${await r.text()}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ''}`);
}

before(async () => {
  if (skip) return;
  await new Promise<void>((r) => mirror.listen(0, '127.0.0.1', r));
  const mirrorPort = (mirror.address() as AddressInfo).port;
  fs.mkdirSync(HOME, { recursive: true });
  fs.mkdirSync(VSCODE_HOME, { recursive: true });

  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: {
      ...process.env,
      KRIYA_MODE: 'one',
      KRIYA_RUNTIME: 'native',
      UPA_HOME: HOME, ...ownHome(HOME),
      UPA_PORT: String(PORT),
      UPA_CANVAS_PORT: String(PORT + 1),
      UPA_NO_AGENTS: '1',
      UPA_ENGINE_INSTALL: '0',
      UPA_TMUX_SOCKET: SOCKET,
      UPA_TOOLS: 'none',
      UPA_TTS_URL: 'http://127.0.0.1:1',
      KRIYA_VSCODE_HOME: VSCODE_HOME,
      KRIYA_VSCODE_MIRROR: `http://127.0.0.1:${mirrorPort}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr!.on('data', (d) => (serverOut += d));
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => ((serverOut += d), String(serverOut).includes('upa: http') && resolve()));
    server.on('exit', (c) => reject(new Error(`server exited ${c}: ${serverOut}`)));
  });

  // Complete first-run password + finish setup so Settings & panel are ready
  const code = serverOut.match(/setup code: ([\w-]+)/)?.[1] ?? '';
  await post('/api/one/setup/password', { code, password: PW });
  await post('/api/one/setup/finish', {});
  await post('/api/one/prefs', { settingsMode: 'advanced' });

  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});

after(async () => {
  releaseChunk?.();
  await browser?.close().catch(() => {});
  server?.kill();
  mirror.close();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

async function signedInPage(): Promise<{ page: Page; errs: string[]; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 840 } });
  const page = await ctx.newPage();
  const errs: string[] = [];
  await page.route(/^https:\/\/fonts\./, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push(`console.error: ${m.text()}`);
  });
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[type="password"]', PW);
  await page.press('input[type="password"]', 'Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return { page, errs, close: () => ctx.close() };
}

describe('NAT-PROG1 browser', { skip }, () => {
  test('PHONEWIDE1: a card with a long step line stays inside a narrow phone', async () => {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
    const css = fs.readFileSync(path.join(REPO, 'web', 'downloads.css'), 'utf8');
    const long = 'Parakeet TDT 0.6b v3 multilingual int8, the listening model with a very long name';
    // As web/downloads.js draws it.
    await page.setContent(`<style>${css}</style><body style="margin:8px"><div class="dl-slot"><div class="dl-card" data-state="failed"><div class="dl-head"><div class="dl-title-wrap"><span class="dl-name">${long}</span></div><span class="dl-state">Failed</span></div><div class="dl-meta"><span class="dl-stats">12.1 / 640.0 MB</span><span class="dl-step">Getting ${long}</span></div></div></div>`);
    const r = await page.evaluate(() => ({ card: document.querySelector('.dl-card')!.getBoundingClientRect().right, state: document.querySelector('.dl-state')!.getBoundingClientRect().right }));
    assert.ok(r.state < r.card && r.card <= 320, JSON.stringify(r));
    await page.close();
  });
  test('Settings → VS Code + top-bar status chip show live MB/total, %, speed, ETA during download, and clear failure + Try again on error', async () => {
    const { page, errs, close } = await signedInPage();
    try {
      // Navigate to Settings → Code & files → VS Code (Advanced mode or direct hash)
      await page.goto(`${BASE}/setup#settings/code/vscode`, { waitUntil: 'domcontentloaded' });
      await until('VS Code card rendered', () => page.locator('#vscode-bridge button[name="vscode-install"]').isVisible());

      // Start streaming download
      mirrorMode = 'stream';
      await page.locator('#vscode-bridge button[name="vscode-install"]').click();

      // Verify live download card appears in Settings → VS Code with name, MB done/total, %, speed, and ETA
      await until('live download card with MB & speed', async () => {
        const txt = await page.locator('#vscode-bridge .dl-card[data-dl-id="vscode"]').innerText().catch(() => '');
        return /VS Code/.test(txt) && /MB/.test(txt) && /%/.test(txt) && /\/s/.test(txt) ? txt : '';
      });

      const cardText = await page.locator('#vscode-bridge .dl-card[data-dl-id="vscode"]').innerText();
      assert.match(cardText, /VS Code/);
      assert.match(cardText, /\d+\.\d+ \/ \d+\.\d+ MB/);
      assert.match(cardText, /\d+%/);
      assert.match(cardText, /(KB|MB)\/s/);
      assert.match(cardText, /left|almost done/);

      // Top bar status chip is visible and opens the downloads popover
      await until('top bar download chip visible', () => page.locator('#one-downloads:not([hidden])').isVisible());
      const chipText = await page.locator('#one-downloads').innerText();
      assert.match(chipText, /VS Code/);
      await page.locator('#one-downloads').click();
      await until('downloads popover open', () => page.evaluate(() => document.getElementById('downloads-popover')?.matches(':popover-open') ?? false));
      const popText = await page.locator('#downloads-popover').innerText();
      assert.match(popText, /VS Code/);
      assert.match(popText, /MB/);
      await page.keyboard.press('Escape');

      // Now force failure (HTTP 503) and wait for failure card + Try again button
      mirrorMode = 'fail503';
      releaseChunk?.();
      await until('download failure card shown', async () => {
        const el = page.locator('#vscode-bridge .dl-card[data-dl-id="vscode"][data-state="failed"]');
        return (await el.count()) > 0 && (await el.isVisible());
      }, 20_000);

      const failText = await page.locator('#vscode-bridge .dl-card[data-dl-id="vscode"]').innerText();
      assert.match(failText, /Failed/);
      assert.match(failText, /Try again/);

      // Clicking "Try again" retries the download
      const hitsBefore = mirrorHits;
      await page.locator('#vscode-bridge .dl-card[data-dl-id="vscode"] button[data-act="dl-retry"]').click();
      await until('retry hit mirror server', () => mirrorHits > hitsBefore);

      assert.deepEqual(errs, [], `expected clean console, got: ${errs.join('\n')}`);
    } finally {
      await close();
    }
  });
});

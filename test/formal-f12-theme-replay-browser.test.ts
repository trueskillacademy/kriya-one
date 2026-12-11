// NAT-FV1 F12 in a real Chromium against a fresh Kriya Native (no password yet): a theme picked on /setup before the
// password is set is saved for the user once the password is set and the page is signed in (web/themeprefs.js
// replayTheme, called by web/one/state.js load()). While pending: no /api/one/appearance call, no 401, and
// <meta ts-theme-saved> stays as the server has it (SavedMirrorTruthful). After: exactly one save, a 2xx, the meta
// mirrors it, and a reload paints the pick from the server's copy (a fresh browser profile too).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { startNative, until, type NativeServer } from './formal-helpers.ts';

function resolveChromium(): string {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const cacheDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const d of fs.readdirSync(cacheDir).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      for (const rel of ['chrome-linux64/chrome', 'chrome-linux-arm64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-win/chrome.exe']) {
        const p = path.join(cacheDir, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  } catch {}
  return '';
}
const CHROME = resolveChromium();
const ALLOWED_4XX = new Set([400, 403, 409]);

describe('NAT-FV1 F12: a theme picked on /setup before the password is kept once signed in', { skip: !CHROME ? 'no Chromium found' : false }, () => {
  let browser: Browser | null = null;
  let srv: NativeServer | null = null;
  after(async () => {
    await browser?.close().catch(() => {});
    await srv?.stop();
  });

  test('pick Dark while pending → no save, mirror unchanged; set the password → one 2xx save, mirror = dark, kept on reload', { timeout: 180_000 }, async () => {
    srv = await startNative();
    const base = srv.base;
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ executablePath: CHROME });
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 860 }, colorScheme: 'light' });
    const page = await ctx.newPage();
    const errors: string[] = [];
    const net: { method: string; path: string; status: number; pending: boolean }[] = [];
    let pendingNow = true;
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const st = m.text().match(/status of (\d{3})/);
      if (st && ALLOWED_4XX.has(Number(st[1]))) return;
      errors.push(`console: ${m.text()}`);
    });
    page.on('response', (r) => {
      const u = new URL(r.url());
      if (u.href.startsWith(base)) net.push({ method: r.request().method(), path: u.pathname, status: r.status(), pending: pendingNow });
    });
    const meta = () => page.evaluate(() => document.querySelector('meta[name="ts-theme-saved"]')?.getAttribute('content') ?? null);
    const theme = () => page.evaluate(() => (window as any).TSKit?.mode());

    await page.goto(`${base}/setup`, { waitUntil: 'networkidle' });
    await page.waitForSelector('input[name="password"]');
    assert.equal(await meta(), '', 'a fresh install has no saved theme');
    // The user picks Dark on the password screen (the page's own theme switch, a user pick).
    await page.evaluate(() => (window as any).TSKit.setMode('dark'));
    await page.waitForTimeout(600);
    assert.equal(await theme(), 'dark');
    assert.equal(await meta(), '', 'SavedMirrorTruthful: the mirror does not change while the save is skipped');
    assert.equal(net.filter((n) => n.path === '/api/one/appearance').length, 0, 'no appearance save while pending');

    // Set the password: the page signs in and replays the pick.
    await page.fill('input[name="password"]', 'f12-theme-replay-42');
    await page.fill('input[name="password2"]', 'f12-theme-replay-42');
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/one/setup/password') && r.status() === 200), page.click('button[type="submit"]')]);
    pendingNow = false;
    await until(async () => (await meta()) === 'dark', 'the mirror follows the replayed save', 20_000, 100);
    const saves = net.filter((n) => n.path === '/api/one/appearance' && n.method === 'POST');
    assert.equal(saves.length, 1, `exactly one replayed save (got ${JSON.stringify(saves)})`);
    assert.ok(saves[0].status >= 200 && saves[0].status < 300, `the replayed save answered 2xx (${saves[0].status})`);
    assert.equal(net.filter((n) => n.status === 401 && n.pending).length, 0, 'no 401 while pending');

    // The server kept it: a fresh browser profile signed in with the same cookie paints Dark from the server's copy.
    const cookies = await ctx.cookies();
    const ctx2 = await browser.newContext({ colorScheme: 'light' });
    await ctx2.addCookies(cookies);
    const p2 = await ctx2.newPage();
    await p2.goto(`${base}/setup`, { waitUntil: 'networkidle' });
    assert.equal(await p2.evaluate(() => document.querySelector('meta[name="ts-theme-saved"]')?.getAttribute('content')), 'dark');
    assert.equal(await p2.evaluate(() => (window as any).TSKit?.mode()), 'dark');
    await ctx2.close();
    assert.deepEqual(errors, [], 'no page or console errors');
  });
});

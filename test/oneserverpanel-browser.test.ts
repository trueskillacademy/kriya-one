import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser } from 'playwright-core';
import { freePort } from './harness.ts';

// 0.4.9 R6: the "Kriya One Server" control app's page (deploy/one/panel/page.html) shows the setup code while setup
// isn't finished, with a Copy button and "only needed from another device", and hides it once setup is done. The
// page is served here as the Go program serves it (under its token), with its api/status answered by the test.
// KRIYA_SHOTS=<dir>: light and dark screenshots of the page with the code.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const PAGE = fs.readFileSync(path.join(REPO, 'deploy/one/panel/page.html'));
const BASE = { name: 'therapist', display: 'Therapist', docker: true, installed: true, saved: true, state: 'running', health: 'healthy', version: '0.4.9', image: 'ghcr.io/trueskillacademy/kriya-one:latest', port: 8810, url: 'http://localhost:8810/', engine: 'claude', data: '/home/me/Kriya/therapist', cli: '/home/me/.local/bin/kriya-one', panel: '0.4.9' };
let status: Record<string, unknown> = {};
let server: http.Server;
let port = 0;
let browser: Browser;

before(async () => {
  if (skip) return;
  port = await freePort();
  server = http.createServer((q, r) => {
    if (q.url === '/tok/') return r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }), r.end(PAGE);
    if (q.url === '/tok/api/status') return r.writeHead(200, { 'content-type': 'application/json' }), r.end(JSON.stringify(status));
    r.writeHead(404).end();
  });
  await new Promise<void>((res) => server.listen(port, '127.0.0.1', res));
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
});
after(async () => {
  await browser?.close();
  server?.close();
});

test('the setup code: shown with Copy while setup is pending, copied, hidden once setup is done', { skip }, async () => {
  for (const scheme of ['light', 'dark'] as const) {
    status = { ...BASE, pending: true, setupDone: false, setupCode: 'ABCD-EF23' };
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 }, colorScheme: scheme });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://127.0.0.1:${port}` });
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/tok/`);
    const card = page.locator('#setupcard');
    await card.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#setupcode').textContent(), 'ABCD-EF23');
    assert.match((await card.textContent())!, /only needed from another device/);
    const copy = page.getByRole('button', { name: 'Copy' });
    assert.equal(await copy.count(), 1);
    if (process.env.KRIYA_SHOTS) await page.screenshot({ path: path.join(process.env.KRIYA_SHOTS, `r6-setup-code-${scheme}.png`), fullPage: true });
    await copy.click();
    await page.getByRole('status').filter({ hasText: 'Copied' }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'ABCD-EF23');
    if (process.env.KRIYA_SHOTS) await page.screenshot({ path: path.join(process.env.KRIYA_SHOTS, `r6-setup-code-copied-${scheme}.png`), clip: { x: 0, y: 0, width: 1100, height: 520 } });
    // Setup done: the next poll (every 3 s) hides it.
    status = { ...BASE, pending: false, setupDone: true };
    await card.waitFor({ state: 'hidden', timeout: 8000 });
    assert.equal(await page.locator('#setupcode').textContent(), '');
    if (process.env.KRIYA_SHOTS) await page.screenshot({ path: path.join(process.env.KRIYA_SHOTS, `r6-setup-done-${scheme}.png`), fullPage: true });
    await ctx.close();
  }
});

test('no code without pending, or a code that is not one, is never shown', { skip }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  for (const s of [{ ...BASE, pending: false, setupDone: true, setupCode: 'ABCD-EF23' }, { ...BASE, pending: true, setupCode: '<img src=x onerror=alert(1)>' }, { ...BASE, state: 'exited', health: 'stopped', pending: true, setupCode: 'ABCD-EF23' }]) {
    status = s;
    await page.goto(`http://127.0.0.1:${port}/tok/`);
    await page.locator('#state').filter({ hasNotText: 'Checking…' }).waitFor();
    assert.equal(await page.locator('#setupcard').isHidden(), true, JSON.stringify(s));
  }
  await ctx.close();
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { SECRET_VALUE, startServer, type Server } from './fixtures/host-timeline-server.ts';
import { wt3Box, wt3Extra } from './fixtures/wt3-engines.ts';

// WT3 in a real Chromium: ⋯ → Workers → an Antigravity worker and a Codex worker → "How it was done" and the
// Transcript show their steps (real sessions: test/fixtures/engines), in light and dark; a host worker on Antigravity
// too; a worker with nothing to read shows the plain line in both views, never an empty page.
// KRIYA_WT3_SHOTS=<folder>: the screenshots.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const SHOTS = process.env.KRIYA_WT3_SHOTS;
let s: Server;
let browser: Browser;
const errors: string[] = [];

before(async () => {
  if (skip) return;
  s = await startServer({ extra: wt3Extra() });
  wt3Box(s);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await browser?.close().catch(() => {});
  await s?.stop();
});

async function page(dark = false): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: dark ? 'dark' : 'light' });
  const [k, v] = [s.cookie.slice(0, s.cookie.indexOf('=')), s.cookie.slice(s.cookie.indexOf('=') + 1)];
  await ctx.addCookies([{ name: k, value: v, url: s.base }]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${s.base}/`);
  await p.waitForSelector('#messages', { state: 'attached' });
  await p.evaluate((t) => (window as any).TSKit?.setMode?.(t), dark ? 'dark' : 'light');
  return p;
}

async function openWorker(p: Page, id: string) {
  await p.evaluate(([wid, mod]) => import(mod).then((m) => m.openWorker(wid)), [id, '/ui/app/workers.js']);
  await p.waitForSelector(`.wk-detail[data-id="${id}"] .wk-how-btn`);
}

async function how(p: Page, id: string) {
  await openWorker(p, id);
  await p.locator(`.wk-detail[data-id="${id}"] .wk-how-btn`).click();
  await p.waitForSelector(`.tl-view[data-worker="${id}"]`);
  await p.waitForFunction(() => document.querySelector('.tl-end')?.textContent?.length);
  return p.locator('.tl-view');
}

async function transcript(p: Page, id: string) {
  await openWorker(p, id);
  await p.locator(`.wk-detail[data-id="${id}"] .wk-view-switch [data-value="transcript"]`).click();
  await p.waitForSelector(`.wk-tx-pane[data-worker="${id}"] .wk-tx-step, .wk-tx-pane[data-worker="${id}"] .wk-tx-note:not([hidden])`);
  return p.locator(`.wk-tx-pane[data-worker="${id}"]`);
}

const shot = async (p: Page, name: string) => {
  if (!SHOTS) return;
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

for (const dark of [false, true]) {
  const look = dark ? 'dark' : 'light';
  test(`Antigravity and Codex workers: How it was done (${look})`, { skip, timeout: 120_000 }, async () => {
    const p = await page(dark);
    const agy = await how(p, 'wagy0001');
    await p.waitForSelector('.tl-view .tl-row');
    assert.ok((await p.locator('.tl-view .tl-row').count()) >= 6);
    const a = await agy.innerText();
    assert.match(a, /Antigravity/);
    assert.match(a, /2 files read/);
    assert.match(a, /2 written/);
    assert.match(a, /1 command/);
    assert.match(a, /Wrote 2 files: numbers\.txt, stats\.py/);
    assert.match(a, /took 31 s/);
    assert.doesNotMatch(a, /21 min/);
    assert.doesNotMatch(a, /keeps its own session log|not yet/);
    await shot(p, `agy-how-it-was-done-${look}`);
    await p.locator('.tl-back').click();
    const cdx = await how(p, 'wcdx0001');
    await p.waitForSelector('.tl-view .tl-row[data-status="denied"]');
    const c = await cdx.innerText();
    assert.match(c, /Codex/);
    assert.match(c, /5 commands/);
    assert.match(c, /took 10 min 8 s/);
    assert.match(c, /1 denied/);
    assert.match(c, /Permission denied/);
    assert.match(c, /Message from the master: Again, in the sandbox\./);
    assert.ok(!c.includes(SECRET_VALUE));
    await shot(p, `codex-how-it-was-done-${look}`);
    await p.context().close();
  });

  test(`Antigravity and Codex workers: the Transcript (${look})`, { skip, timeout: 120_000 }, async () => {
    const p = await page(dark);
    const agy = await transcript(p, 'wagy0001');
    assert.ok((await agy.locator('.wk-tx-step').count()) >= 10);
    assert.match(await agy.innerText(), /python3 stats\.py/);
    if (SHOTS) await p.locator('.wk-detail[data-id="wagy0001"] .wk-screen').screenshot({ path: path.join(SHOTS, `agy-transcript-${look}.png`) });
    const cdx = await transcript(p, 'wcdx0001');
    assert.ok((await cdx.locator('.wk-tx-step').count()) >= 10);
    const t = await cdx.innerText();
    assert.match(t, /1 denied/);
    assert.ok(!t.includes(SECRET_VALUE));
    if (SHOTS) await p.locator('.wk-detail[data-id="wcdx0001"] .wk-screen').screenshot({ path: path.join(SHOTS, `codex-transcript-${look}.png`) });
    // Denied & failed: the denial and the failures, with their reasons.
    await cdx.locator('[data-value="problems"]').click();
    await p.waitForFunction(() => document.querySelectorAll('.wk-tx-pane[data-worker="wcdx0001"] .wk-tx-step').length === 5);
    assert.match(await cdx.innerText(), /DENIED[\s\S]*Permission denied/);
    if (SHOTS) await p.locator('.wk-detail[data-id="wcdx0001"] .wk-screen').screenshot({ path: path.join(SHOTS, `codex-transcript-problems-${look}.png`) });
    await p.context().close();
  });
}

test('a host worker on Antigravity, and a worker with nothing to read (both views)', { skip, timeout: 120_000 }, async () => {
  const p = await page();
  const h = await how(p, 'hwagy001');
  await p.waitForSelector('.tl-view .tl-row');
  assert.match(await h.innerText(), /on box[\s\S]*2 files read/);
  await shot(p, 'host-agy-how-it-was-done-light');
  await p.locator('.tl-back').click();
  const none = await how(p, 'wpi00001');
  await p.waitForFunction(() => /The step list isn't available for Pi workers yet; the Screen tab shows what it did\./.test(document.querySelector('.tl-view')?.textContent ?? ''));
  assert.equal(await none.locator('.tl-row').count(), 0);
  await shot(p, 'pi-not-available-how');
  await p.locator('.tl-back').click();
  const tx = await transcript(p, 'wpi00001');
  assert.match(await tx.locator('.wk-tx-note').innerText(), /The step list isn't available for Pi workers yet/);
  if (SHOTS) await p.locator('.wk-detail[data-id="wpi00001"] .wk-screen').screenshot({ path: path.join(SHOTS, 'pi-not-available-transcript.png') });
  await p.context().close();
  assert.deepEqual(errors, []);
});

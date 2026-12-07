import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { SECRET_VALUE, startServer, type Server } from './fixtures/host-timeline-server.ts';

// 0.4.15 (JAIL3e): ⋯ → Workers → a host worker: "How it was done" and the Transcript, read from its machine through
// Kriya Host (a fake over the real /host/connect: test/fixtures/host-timeline-server.ts); a task job's short timeline;
// a machine with an older Kriya Host says "Update Kriya Host on oldbox to see this".
// KRIYA_HOST_TIMELINE_SHOTS=<folder>: the screenshots.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const SHOTS = process.env.KRIYA_HOST_TIMELINE_SHOTS;
let s: Server;
let browser: Browser;
const errors: string[] = [];

before(async () => {
  if (skip) return;
  s = await startServer();
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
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
  return p;
}

async function openWorker(p: Page, id: string) {
  await p.evaluate(([wid, mod]) => import(mod).then((m) => m.openWorker(wid)), [id, '/ui/app/workers.js']);
  await p.waitForSelector(`.wk-detail[data-id="${id}"] .wk-how-btn`);
}

async function openHow(p: Page, id: string) {
  await openWorker(p, id);
  await p.locator(`.wk-detail[data-id="${id}"] .wk-how-btn`).click();
  await p.waitForSelector(`.tl-view[data-worker="${id}"]`);
  await p.waitForFunction(() => document.querySelector('.tl-end')?.textContent?.length);
}

const shot = async (p: Page, name: string) => SHOTS && (await p.waitForTimeout(300), await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }));

test('a host worker: "How it was done" from its machine', { skip }, async () => {
  for (const dark of [false, true]) {
    const p = await page(dark);
    await openHow(p, 'hwdone01');
    await p.waitForSelector('.tl-view .tl-row');
    const text = await p.locator('.tl-view').innerText();
    assert.match(text, /vllm-setup/);
    assert.match(text, /on box/);
    assert.match(text, /1 denied/);
    assert.match(text, /Finished: done/);
    assert.ok(!text.includes(SECRET_VALUE));
    await shot(p, `host-how-it-was-done-${dark ? 'dark' : 'light'}`);
    await p.context().close();
  }
});

test('a host worker: its Transcript beside the Screen', { skip }, async () => {
  const p = await page();
  await openWorker(p, 'hwdone01');
  await p.locator('.wk-detail[data-id="hwdone01"] .wk-view-switch [data-value="transcript"]').click();
  await p.waitForSelector('.wk-tx-pane[data-worker="hwdone01"] .wk-tx-step');
  const text = await p.locator('.wk-tx-pane[data-worker="hwdone01"]').innerText();
  assert.match(text, /15 steps · 7 tool calls · 1 denied/);
  assert.ok(!text.includes(SECRET_VALUE));
  if (SHOTS) await p.locator('.wk-detail[data-id="hwdone01"] .wk-screen').screenshot({ path: path.join(SHOTS, 'host-transcript.png') });
  await p.context().close();
});

test('a task job, and an older Kriya Host', { skip }, async () => {
  const p = await page();
  await openHow(p, 'hwtask01');
  await p.waitForSelector('.tl-view .tl-row');
  const text = await p.locator('.tl-view').innerText();
  assert.match(text, /Ran its script on box/);
  assert.match(text, /Ended: exit code 3/);
  await p.locator('.tl-view .tl-row[data-kind="run"] summary').click().catch(() => {});
  await shot(p, 'host-task-job');
  await p.locator('.tl-back').click();
  await openHow(p, 'hwold001');
  await p.waitForFunction(() => /Update Kriya Host on oldbox to see this/.test(document.querySelector('.tl-view')?.textContent ?? ''));
  await shot(p, 'host-old-kriya-host');
  await p.context().close();
  assert.deepEqual(errors, []);
});

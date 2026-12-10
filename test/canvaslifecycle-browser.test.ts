import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentServer, launchChromium, needsChromium, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, panelLive, tmpDir } from './harness.ts';

// CV2 in the real panel (headless Chromium): auto-tagged temporary / permanent / undecided pills render on .item-bar
// and tabs, clicking opens the 3-option segmented popover, user choice persists across reload and stays sticky over
// future canvas_show v2 updates, the canvas switcher drawer filters by lifecycle with live counts, and "Close all
// temporary" closes only temporary tabs without deleting files. Captures light & dark desktop + mobile shots when
// $SCREENSHOT_DIR is set. Zero console/page errors.

const skip = needsChromium;
const HOME = tmpDir('upa-canvaslifecycle-browser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'cv2-browser-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: AgentServer;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const consoleErrors: string[] = [];
const pageErrors: string[] = [];
const badResponses: string[] = [];

function watchErrors(p: Page, tag = '') {
  const pre = tag ? `${tag}: ` : '';
  p.on('pageerror', (e) => pageErrors.push(`${pre}${e.message}`));
  p.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // /api/one/clicker returns 404 in multi-agent test fixture mode (non-One); real HTTP errors are checked via badResponses.
    if (/Failed to load resource: the server responded with a status of 404/.test(text)) return;
    consoleErrors.push(`${pre}${text}`);
  });
  p.on('response', (r) => {
    if (r.status() < 400) return;
    if (new URL(r.url()).pathname === '/api/one/clicker') return;
    badResponses.push(`${pre}${r.status()} ${r.url()}`);
  });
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

const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  return (await r.json()) as any;
};
const state = async () => (await (await fetch(`${BASE}/api/state`)).json()) as any;

async function settled(p: Page) {
  await p.evaluate(async () => {
    await Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  await sleep(200);
}

async function inScheme(p: Page, scheme: 'light' | 'dark') {
  await p.emulateMedia({ colorScheme: scheme });
  await settled(p);
}

async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await settled(p);
  await p.screenshot({ path: path.join(SHOTS, name) });
}

function sampleHtml(title: string, subtitle: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  :root{color-scheme:light dark;--fg:#151822;--bg:#f8f9fc;--card:#fff;--line:#dfe3ee;--mute:#5b6478}
  @media (prefers-color-scheme:dark){:root{--fg:#edf0f7;--bg:#12151e;--card:#1a1e2b;--line:#2b3144;--mute:#9aa3b8}}
  body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,sans-serif;padding:36px}
  .card{max-width:640px;margin:0 auto;padding:28px;border-radius:12px;background:var(--card);border:1px solid var(--line)}
  h1{margin:0 0 8px;font-size:24px}p{margin:0;color:var(--mute)}
  </style></head><body><div class="card"><h1>${title}</h1><p>${subtitle}</p></div></body></html>`;
}

before(async () => {
  if (skip) return;
  server = await agentServer({ home: HOME, port: PORT, token: TOKEN });
  browser = await launchChromium();
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  page = await openPanel(ctx, BASE);
  watchErrors(page);
});

after(async () => {
  await browser?.close().catch(() => {});
  await server?.stop();
});

describe('CV2: canvas lifecycle pill, popover, persistence, filter drawer & close-all-temporary', { skip }, () => {
  test('renders auto-tagged pills, switches lifecycle with sticky persistence, filters in drawer, and safely closes temporary tabs', { timeout: 90_000 }, async () => {
    const draftDir = path.join(HOME, 'master', 'drafts', 'release-review');
    fs.mkdirSync(draftDir, { recursive: true });
    fs.writeFileSync(path.join(draftDir, 'index.html'), sampleHtml('0.4.18 Release Review', 'One-off release verification deck for Kriya One 0.4.18.'));

    // Create 4 items covering auto-temporary, explicit temporary, auto-permanent, and auto-undecided.
    const review = await agent('canvas_show', { title: '0.4.18 Release Review', folder: draftDir });
    const compare = await agent('canvas_show', { title: 'Model Comparison', html: sampleHtml('Model Comparison', 'Side-by-side latency & quality comparison.'), lifecycle: 'temporary' });
    const backlog = await agent('canvas_show', { title: 'Product Backlog', html: sampleHtml('Product Backlog', 'Living roadmap & prioritized engineering backlog.') });
    const notes = await agent('canvas_show', { title: 'Architecture Notes', html: sampleHtml('Architecture Notes', 'Working notes on canvas lifecycle architecture.') });

    assert.equal(review.lifecycle, 'temporary');
    assert.equal(compare.lifecycle, 'temporary');
    assert.equal(backlog.lifecycle, 'permanent');
    assert.equal(notes.lifecycle, 'undecided');

    // Active canvas is "Architecture Notes" (undecided, auto).
    const pill = page.locator('.item-bar .lc-pill');
    await pill.waitFor();
    assert.equal(await pill.getAttribute('data-lifecycle'), 'undecided');
    assert.equal(await pill.getAttribute('data-source'), 'auto');
    assert.match((await pill.getAttribute('title')) ?? '', /Auto-marked Undecided by Kriya/);
    assert.equal(await pill.locator('.lc-auto').count(), 1, 'auto cue shown before user choice');

    // Switch to "0.4.18 Release Review" and verify auto-temporary pill & popover screenshots (light + dark).
    await page.locator('#item-tabs button', { hasText: '0.4.18 Release Review' }).click();
    await until('temporary pill', async () => (await pill.getAttribute('data-lifecycle')) === 'temporary');
    assert.match((await pill.getAttribute('title')) ?? '', /Auto-marked Temporary by Kriya/);
    await pill.click();
    const pop = page.locator('.lc-pop');
    await pop.waitFor();
    assert.equal(await pop.locator('[role="radio"]').count(), 3);
    await shot(page, 'cv2-popover-light.png');
    await inScheme(page, 'dark');
    await shot(page, 'cv2-popover-dark.png');
    await inScheme(page, 'light');
    await page.keyboard.press('Escape');
    await until('popover closed', async () => (await pop.count()) === 0);

    // Switch back to "Architecture Notes" and change from Undecided -> Permanent in one click.
    await page.locator('#item-tabs button', { hasText: 'Architecture Notes' }).click();
    await until('undecided pill', async () => (await pill.getAttribute('data-lifecycle')) === 'undecided');
    await pill.click();
    await pop.waitFor();
    await pop.locator('[role="radio"][data-value="permanent"]').click();
    await until('pill updated to permanent (user)', async () => (await pill.getAttribute('data-lifecycle')) === 'permanent' && (await pill.getAttribute('data-source')) === 'user');
    assert.equal(await pill.locator('.lc-auto').count(), 0, 'auto cue cleared once user selects');
    assert.match((await pill.getAttribute('title')) ?? '', /Set to Permanent by you/);

    // Reload the page and verify user choice persisted.
    await page.reload();
    await page.waitForSelector('#messages .msg', { state: 'attached' });
    await panelLive(page);
    await pill.waitFor();
    assert.equal(await pill.getAttribute('data-lifecycle'), 'permanent');
    assert.equal(await pill.getAttribute('data-source'), 'user');

    // Sticky across v2 update even if assistant tries to pass lifecycle='temporary'.
    const v2 = await agent('canvas_show', {
      item_id: notes.item_id,
      title: 'Architecture Notes Draft',
      html: sampleHtml('Architecture Notes v2', 'Updated notes after review.'),
      lifecycle: 'temporary',
    });
    assert.equal(v2.version, 2);
    assert.equal(v2.lifecycle, 'permanent');
    assert.equal(v2.lifecycle_source, 'user');
    await until('v2 title rendered', async () => (await page.locator('.item-bar .t').innerText()).includes('Architecture Notes Draft'));
    assert.equal(await pill.getAttribute('data-lifecycle'), 'permanent');
    assert.equal(await pill.getAttribute('data-source'), 'user');

    // Open canvas switcher drawer, check filter chips & counts, capture light & dark screenshots.
    await page.locator('#btn-canvases').click();
    const drawer = page.locator('#canvas-drawer');
    await drawer.waitFor();
    assert.equal(await drawer.locator('.cd-chip[data-filter="all"] .cd-n').innerText(), '4');
    assert.equal(await drawer.locator('.cd-chip[data-filter="temporary"] .cd-n').innerText(), '2');
    assert.equal(await drawer.locator('.cd-chip[data-filter="permanent"] .cd-n').innerText(), '2');
    assert.equal(await drawer.locator('.cd-chip[data-filter="undecided"] .cd-n').innerText(), '0');
    await shot(page, 'cv2-drawer-light.png');
    await inScheme(page, 'dark');
    await shot(page, 'cv2-drawer-dark.png');
    await inScheme(page, 'light');

    // Test filter chips.
    await drawer.locator('.cd-chip[data-filter="temporary"]').click();
    assert.equal(await drawer.locator('.cd-row').count(), 2);
    await drawer.locator('.cd-chip[data-filter="permanent"]').click();
    assert.equal(await drawer.locator('.cd-row').count(), 2);
    await drawer.locator('.cd-chip[data-filter="undecided"]').click();
    assert.equal(await drawer.locator('.cd-row').count(), 0);
    assert.match(await drawer.locator('.cd-empty').innerText(), /No undecided canvases open/);
    await drawer.locator('.cd-chip[data-filter="all"]').click();
    assert.equal(await drawer.locator('.cd-row').count(), 4);

    // Narrow / mobile viewport screenshot (drawer + item-bar, zero horizontal overflow).
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', isMobile: true, hasTouch: true });
    const mPage = await openPanel(mobileCtx, BASE);
    watchErrors(mPage, 'mobile');
    await mPage.click('#mtab-canvas');
    await mPage.locator('.item-bar .lc-pill').waitFor();
    const barOverflow = await mPage.locator('.item-bar').evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    assert.equal(barOverflow, false, 'item-bar should not horizontally overflow on mobile 390px');
    await mPage.locator('#btn-canvases').click();
    await mPage.locator('#canvas-drawer').waitFor();
    const drawerOverflow = await mPage.locator('#canvas-drawer').evaluate((el) => el.getBoundingClientRect().right > window.innerWidth + 1 || el.getBoundingClientRect().left < -1);
    assert.equal(drawerOverflow, false, 'canvas drawer fits inside mobile viewport');
    await shot(mPage, 'cv2-mobile-drawer-light.png');
    await inScheme(mPage, 'dark');
    await shot(mPage, 'cv2-mobile-drawer-dark.png');
    await mobileCtx.close();

    // Non-destructive "Close all temporary": closes only the 2 temporary tabs, keeps permanent tabs & all files intact.
    await drawer.locator('.cd-close-temp').click();
    await until('only 2 permanent items remain open', async () => (await state()).canvas.items.length === 2);
    const remainingIds = (await state()).canvas.items.map((i: any) => i.id);
    assert.ok(remainingIds.includes(backlog.item_id), 'Product Backlog stays open');
    assert.ok(remainingIds.includes(notes.item_id), 'Architecture Notes stays open');
    assert.ok(!remainingIds.includes(review.item_id), 'Release Review tab closed');
    assert.ok(!remainingIds.includes(compare.item_id), 'Model Comparison tab closed');
    assert.equal(await drawer.locator('.cd-close-temp').count(), 0, 'Close all temporary button hides when 0 temporary items');

    // Files & stored canvas versions were NEVER deleted.
    assert.ok(fs.existsSync(path.join(draftDir, 'index.html')), 'draft source file kept on disk');
    assert.ok(fs.existsSync(path.join(HOME, 'canvas', review.item_id, 'v1', 'index.html')), 'stored version kept on disk');

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(badResponses, [], `unexpected HTTP errors: ${badResponses.join('; ')}`);
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Frame, Page } from 'playwright-core';
import { agentServer, launchChromium, needsChromium, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, inFrame, tmpDir } from './harness.ts';

// R22 (0.4.11): the clicker's scroll in review mode (web/app/review-mode.js reviewScroll: a page for a single ▲ ▼, half
// a page for twice quickly or held) moves image and PDF items too, not only HTML pages; and a URL item on this panel's
// own origin (D18). The image and the PDF are made here by Chromium (a screenshot and page.pdf of a tall page).
// Screenshots to $SCREENSHOT_DIR when set.

const skip = needsChromium;
const HOME = tmpDir('kriya-r22-');
const FILES = path.join(HOME, 'made');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'r22-browser-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';

let server: AgentServer;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;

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
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`${verb}: ${j.error ?? r.status}`);
  return j;
};
const shot = async (p: Page, name: string) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name) }));

const TALL = `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:28px system-ui}section{height:700px;padding:40px;box-sizing:border-box;border-bottom:4px solid #1f2a5c}
section:nth-child(odd){background:#eef1f8}</style>${Array.from({ length: 8 }, (_, i) => `<section><h1>Part ${i + 1}</h1><p>Line after line of a long report, part ${i + 1}.</p></section>`).join('')}`;

/** How far the item's page has scrolled, measured inside the frame (any origin): its scrolling element or largest scroller. */
const scrolled = (f: Frame) =>
  f.evaluate(() => {
    const se = document.scrollingElement ?? document.documentElement;
    if (se.scrollHeight - se.clientHeight > 2) return se.scrollTop;
    let best = 0;
    for (const el of document.querySelectorAll('*')) if (el.scrollHeight - el.clientHeight > 2 && el.scrollTop > best) best = el.scrollTop;
    return best;
  });
const scroll = (d: number, frac?: number) => page.evaluate(async ([d, frac]) => (await import('/ui/app/review-mode.js' as any)).reviewScroll(d, frac), [d, frac] as const);

/** Show `args` on the canvas in review mode; resolves with its frame (its src has `inSrc`, by default the item's id) once `ready` (in the frame) is there. */
async function reviewed(args: Record<string, unknown>, ready: string, inSrc = '') {
  const { item_id } = await agent('canvas_show', args);
  const marker = inSrc || item_id;
  await agent('review_mode', { on: true, item_id });
  await until('review mode with the item', async () => (await page.evaluate(() => document.body.classList.contains('review'))) && (await page.evaluate(async () => (await import('/ui/app/state.js' as any)).S.canvas.focus)) === item_id && (await page.locator('iframe.frame').count()) === 1 && !!(await page.locator('iframe.frame').getAttribute('src'))?.includes(marker));
  const f = await until('the frame', () => inFrame(page));
  await until(`${ready} in the item`, async () => (await f.locator(ready).count()) > 0, 30_000);
  await sleep(500);
  return f;
}

/** A page (single ▼), then half a page (double ▼), then back up: each one moves the item. */
async function scrollsLikeAPage(f: Frame, name: string) {
  assert.equal(await scrolled(f), 0, 'starts at the top');
  await scroll(1);
  const one = await until('a page down', async () => ((await scrolled(f)) > 200 ? await scrolled(f) : 0));
  await sleep(700);
  const page1 = await scrolled(f);
  await scroll(1, 0.5);
  await until('half a page more', async () => (await scrolled(f)) > page1 + 100);
  await sleep(700);
  await shot(page, `r22-${name}.png`);
  const down = await scrolled(f);
  await scroll(-1);
  await until('a page up', async () => (await scrolled(f)) < down - 200);
  assert.ok(one > 0);
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(FILES, { recursive: true });
  server = await agentServer({ home: HOME, port: PORT, token: TOKEN, chat: [{ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Ready.' }] });
  browser = await launchChromium();
  // The tall image and the PDF, drawn by this Chromium.
  const maker = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await maker.setContent(TALL);
  await maker.screenshot({ path: path.join(FILES, 'long-report.png'), fullPage: true });
  await maker.pdf({ path: path.join(FILES, 'long-report.pdf'), format: 'A4' });
  await maker.close();
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  page = await openPanel(ctx, BASE);
});

after(async () => {
  await browser?.close().catch(() => {});
  await server?.stop();
});

describe('R22: the clicker\'s scroll moves image and PDF items', { skip }, () => {
  test('an image taller than the screen: shown at the frame\'s width, a page and half a page down, a page up', { timeout: 90_000 }, async () => {
    const f = await reviewed({ title: 'Long report (image)', file: path.join(FILES, 'long-report.png') }, 'img');
    await scrollsLikeAPage(f, 'image');
  });

  test('a PDF: a page and half a page down, a page up', { timeout: 90_000 }, async () => {
    const f = await reviewed({ title: 'Long report (PDF)', file: path.join(FILES, 'long-report.pdf') }, '.page canvas');
    await scrollsLikeAPage(f, 'pdf');
  });

  test('D18: a URL item on this panel\'s own origin (an image of this panel named in full): the viewer, and it scrolls', { timeout: 90_000 }, async () => {
    const img = (await agent('canvas_show', { title: 'Source image', file: path.join(FILES, 'long-report.png'), focus: false })).item_id;
    const f = await reviewed({ title: 'Long report (URL)', url: `${BASE}/canvas/${img}/v1/long-report.png` }, 'img', img);
    assert.match((await page.locator('iframe.frame').getAttribute('src')) ?? '', /^\/ui\/imageview\.html\?src=/);
    await scrollsLikeAPage(f, 'url-same-origin');
  });

  test('the image viewer in dark and on a phone', { timeout: 90_000 }, async () => {
    for (const [scheme, w, h] of [['dark', 1280, 800], ['light', 390, 844]] as const) {
      const c = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme });
      const p = await openPanel(c, BASE);
      await p.waitForSelector('iframe.frame[src^="/ui/imageview.html"]');
      const f = await inFrame(p);
      await until('the image', async () => (await f.evaluate(() => document.body.dataset.ready)) === 'true');
      assert.equal(await f.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
      await sleep(300);
      await shot(p, `r22-image-${scheme}-${w}.png`);
      await c.close();
    }
  });
});

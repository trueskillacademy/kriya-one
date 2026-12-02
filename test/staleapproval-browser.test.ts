import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentServer, launchChromium, needsChromium, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, panelLive, tmpDir, watchPanel } from './harness.ts';

// Item 96 in the real panel (headless Chromium): review mode's approval bar offers only approvals still pending.
//   - the 15 Nov case: "Reply to Krishanth" (pending, item-less) superseded by an approved repeat → cancelled at boot
//   - a chat card that still says pending for an approval the server has decided → not offered
//   - decided on another device → the bar clears at once (the approval event)
//   - back in view → the pending list is fetched again (even on a live stream)
// Screenshots (desktop 1280×800 + phone 390×844, light + dark) to $SCREENSHOT_DIR when set. Skips without Chromium.

const skip = needsChromium;
const HOME = tmpDir('upa-staleapproval-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'stale-approval-token';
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
  return (await r.json()) as any;
};
const state = async () => (await (await fetch(`${BASE}/api/state`)).json()) as any;
const shot = async (p: Page, name: string) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name) }));
const reviewing = (p: Page) => p.evaluate(() => document.body.classList.contains('review'));
const blob = (p: Page) => p.locator('#status-blob').getAttribute('data-s');
const barCount = (p: Page) => p.locator('.review-approval').count();
const barTitle = (p: Page) => p.evaluate(() => document.querySelector('.review-approval .q')?.textContent ?? null);
/** The page drawn in `scheme` (for a screenshot): the media query has switched and a frame has been painted since. */
async function inScheme(p: Page, scheme: 'light' | 'dark') {
  await p.emulateMedia({ colorScheme: scheme });
  await p.evaluate((dark) => new Promise<void>((done) => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const painted = () => requestAnimationFrame(() => requestAnimationFrame(() => done()));
    if (mq.matches === dark) painted();
    else mq.addEventListener('change', painted, { once: true });
  }), scheme === 'dark');
}
/**
 * Review mode on the desktop page, with the item and its review controls drawn (they and the approval bar come from
 * the same render, web/app.js renderCanvas): what a test needs, whatever the test before it left.
 */
async function inReview() {
  if (!(await page.locator('iframe.frame').count())) await agent('canvas_show', { title: 'Reply draft', html });
  await page.waitForSelector('iframe.frame');
  if (!(await reviewing(page))) await page.click('#btn-review');
  await until('review mode', () => reviewing(page));
  await page.locator('.review-ctl').waitFor();
}

const html = `<!doctype html><html><head><meta charset="utf-8"><style>:root{color-scheme:light dark}body{margin:0;font:18px/1.5 system-ui;background:#f6f7fb;color:#14182b}
@media (prefers-color-scheme:dark){body{background:#14161f;color:#e8eaf3}}header{padding:40px;background:#1f2a5c;color:#fff}h1{margin:0}</style></head>
<body><header><h1 id="title">WhatsApp reply draft</h1></header><p style="padding:0 40px">Hi Krishanth, yes, Thursday works. See you at 6.</p></body></html>`;

const send = { action: 'android-device.send', target: 'com.whatsapp', recipients: ['krishanth r bibdu'] };
const ap = (id: string, title: string, status: string, createdAt: string, extra: object = {}) => ({ id, title, details: '', itemId: null, version: null, status, comment: null, createdAt, decidedAt: status === 'pending' ? null : createdAt, chatId: `m-${id}`, ...extra });
const seeded = [
  ap('a8f4ftf', 'Reply to Krishanth', 'pending', '2026-11-15T11:19:04.426Z', { outward: send }),
  ap('agl7h21', 'Reply to Krishanth as Krishi', 'approved', '2026-11-15T11:19:33.495Z', { outward: send, via: 'voice' }),
  ap('astale1', 'Old card still saying pending', 'approved', '2026-11-15T10:00:00.000Z'),
];

before(async () => {
  if (skip) return;
  // The chat as it was: the cards of the first and the third still say pending (the third an out-of-date copy).
  const cards = seeded.map((a) => ({ id: a.chatId, ts: a.createdAt, role: 'event', text: a.title, meta: { kind: 'approval', approval: { ...a, status: a.id === 'agl7h21' ? 'approved' : 'pending' } } }));
  server = await agentServer({ home: HOME, port: PORT, token: TOKEN, state: { approvals: seeded }, chat: [{ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'The reply draft is on your canvas.' }, ...cards] });
  browser = await launchChromium();
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  page = await openPanel(ctx, BASE); // what the agent shows and asks from here on reaches the page
});

after(async () => {
  await browser?.close().catch(() => {});
  await server?.stop();
});

async function phone(scheme: 'light' | 'dark') {
  const pc = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme });
  await watchPanel(pc);
  const ph = await pc.newPage();
  ph.on('pageerror', (e) => console.error('phone page error:', e.message));
  await ph.goto(BASE);
  await ph.waitForSelector('iframe.frame', { state: 'attached' });
  await until('review mode on the phone', () => reviewing(ph));
  await ph.locator('.review-ctl').waitFor(); // drawn: an approval bar would be there with it
  await panelLive(ph);
  return { pc, ph };
}

describe('item 96: review mode offers only pending approvals', { skip }, () => {
  test('the stranded 15 Nov request is cancelled at boot, and a stale pending card is not offered', { timeout: 60_000 }, async () => {
    const s = await state();
    assert.deepEqual(s.approvals.map((a: any) => a.id), [], 'nothing pending on the server');
    assert.equal(s.chat.find((m: any) => m.id === 'm-a8f4ftf').meta.approval.status, 'cancelled', 'its chat card says so');
    await inReview();
    // Review mode is drawn (inReview): a bar for a stale card would have come with it.
    assert.equal(await barCount(page), 0, 'no approval bar');
    assert.notEqual(await blob(page), 'approval');
    await shot(page, 'desktop-light-review-no-approval.png');
    await inScheme(page, 'dark');
    await shot(page, 'desktop-dark-review-no-approval.png');
    await inScheme(page, 'light');
    for (const scheme of ['light', 'dark'] as const) {
      const { pc, ph } = await phone(scheme);
      assert.equal(await barCount(ph), 0, `no bar on the phone (${scheme})`);
      await shot(ph, `phone-${scheme}-review-no-approval.png`);
      await pc.close();
    }
    // And none came later: two more panels have loaded and drawn since.
    assert.equal(await barCount(page), 0, 'still no approval bar');
    assert.notEqual(await blob(page), 'approval');
  });

  test('a new request shows; decided on another device, the bar clears at once', { timeout: 60_000 }, async () => {
    await inReview();
    const id = (await agent('request_approval', { title: 'Reply to Krishanth', outward: send })).approval_id;
    const bar = page.locator('.review-approval');
    await until('the bar', async () => (await barTitle(page)) === 'Reply to Krishanth');
    assert.equal(await bar.getAttribute('data-approval'), id);
    await shot(page, 'desktop-light-review-approval.png');
    await inScheme(page, 'dark');
    await shot(page, 'desktop-dark-review-approval.png');
    await inScheme(page, 'light');
    for (const scheme of ['light', 'dark'] as const) {
      const { pc, ph } = await phone(scheme);
      await until('the bar on the phone', () => ph.locator('.review-approval').count());
      const b = (await ph.locator('.review-approval').boundingBox())!;
      assert.ok(b.x >= 0 && b.x + b.width <= 390, 'the bar fits');
      await shot(ph, `phone-${scheme}-review-approval.png`);
      if (scheme === 'dark') {
        // The phone decides it (as the user's voice did on 15 Nov): the desktop's bar goes without a reload.
        const r = await ph.evaluate(async (aid) => (await (await import('/ui/panelauth.js' as any)).panelFetch(`/api/approvals/${aid}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve', voice: true }) })).status, id);
        assert.equal(r, 200);
        await until('the phone bar clears', async () => (await barCount(ph)) === 0);
      }
      await pc.close();
    }
    // No reload, no refetch: the approval event on the desktop's open stream clears it.
    await until('the desktop bar clears', async () => (await barCount(page)) === 0);
    assert.notEqual(await blob(page), 'approval');
  });

  test('back in view, the pending list is fetched again (a decision missed on a live stream)', { timeout: 60_000 }, async () => {
    await inReview();
    await agent('request_approval', { title: 'Install the desktop app' });
    await until('the bar', () => barCount(page));
    // As if it was decided while this tab was away and the event never came: the server's list is now empty.
    await page.route('**/api/approvals', (r) => r.fulfill({ json: { approvals: [] } }));
    const asked = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/approvals' && r.method() === 'GET');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await asked;
    await until('the bar clears', async () => (await barCount(page)) === 0);
    await page.unroute('**/api/approvals');
  });
});

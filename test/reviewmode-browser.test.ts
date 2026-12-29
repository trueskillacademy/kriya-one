import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentServer, launchChromium, needsChromium, openPanel, type AgentServer } from './fixtures.ts';
import { freePort, panelLive, panelToken, tmpDir, toasts } from './harness.ts';

// Review mode in the real panel (headless Chromium): the focused canvas item fills the screen.
//   - on and off by the tab-row button, R, Esc, the ⋯ menu and the agent's review_mode verb (every open panel follows)
//   - kept across a reload; follows a new version of the item and a focus change to another item
//   - the status dot's states, the approval bar, the voice overlay with its live transcript, Point & say
//   - desktop and phone, light and dark (screenshots to $SCREENSHOT_DIR when set)
// Skips when there is no Chromium.

const skip = needsChromium;
const HOME = tmpDir('upa-review-browser-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'review-browser-token';
const SHOTS = process.env.SCREENSHOT_DIR ?? '';
const HEARD = 'make the headline shorter and the button green';

let server: AgentServer;
let asr: http.Server;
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
// The master's inbox, from the state file (no API lists it). The server writes that file whole and renames it into
// place (server/store.ts), so a read sees the last save or the one before, never half of one; `until` polls for the
// save that has what it waits for.
const inbox = (): any[] => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME, 'state', 'state.json'), 'utf8')).inbox ?? [];
  } catch {
    return [];
  }
};
const shot = async (p: Page, name: string, clip?: { x: number; y: number; width: number; height: number }) => SHOTS && (await p.screenshot({ path: path.join(SHOTS, name), clip }));
const reviewing = (p: Page) => p.evaluate(() => document.body.classList.contains('review'));
const blob = (p: Page) => p.locator('#status-blob').getAttribute('data-s');
const frameSrc = (p: Page) => p.locator('iframe.frame').getAttribute('src');
const voiceState = (p: Page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state);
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
/** The status dot's label, shown and done fading in (for a screenshot). */
async function labelShown(p: Page) {
  const label = p.locator('#blob-label');
  await label.waitFor();
  await label.evaluate((el) => Promise.allSettled(el.getAnimations().filter((x) => x instanceof CSSTransition).map((x) => x.finished)).then(() => {}));
}

const page1 = (n: number) => `<!doctype html><html><head><meta charset="utf-8"><title>Spring offers</title>
<style>
:root{color-scheme:light dark}
body{margin:0;font:18px/1.5 system-ui,sans-serif;background:#f6f7fb;color:#14182b}
@media (prefers-color-scheme:dark){body{background:#14161f;color:#e8eaf3}.card{background:#1e2130!important}}
header{padding:40px 48px;background:#1f2a5c;color:#fff}h1{margin:0;font-size:40px;line-height:1.15}
.sub{opacity:.8;margin-top:8px}
.actions{padding:24px 48px;display:flex;gap:12px}
button{font:inherit;padding:10px 22px;border-radius:8px;border:1px solid #1f2a5c;background:#fff}
#approve{background:${n === 1 ? '#2c3e91' : '#1d8a4e'};color:#fff}
.cards{display:flex;flex-wrap:wrap;gap:20px;padding:12px 48px}
.card{flex:1 1 240px;background:#fff;border-radius:12px;padding:20px;box-shadow:0 2px 8px rgba(0,0,0,.08);min-height:140px}
</style></head><body>
<header><h1 id="title">${n === 1 ? 'Spring offers for the whole family, every weekend in April' : 'Spring weekends'}</h1><div class="sub">Version ${n}</div></header>
<section class="actions"><button id="approve">Book now</button><button>Later</button></section>
<section class="cards"><div class="card">Card A · Kids swim free</div><div class="card">Card B · Brunch for two</div><div class="card">Card C · Late checkout</div></section>
</body></html>`;

/** Silence for a spoken reply: long enough that the test, not the clip's end, stops it (stopSpeaking). */
function silentWav(secs = 20, rate = 16000) {
  const n = secs * rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}

/** Make /api/state report the master in another state (the server runs without agents), then reload. */
async function masterAs(p: Page, patch: Record<string, unknown> | null) {
  await p.unroute('**/api/state').catch(() => {});
  const route: string[] = [];
  // The live stream starts with what the real master is doing (UI5): not in a page that is shown another state.
  await p.addInitScript((on) => {
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      constructor(u: string | URL, o?: EventSourceInit) {
        super(u, o);
        this.addEventListener('message', (ev) => on && JSON.parse(ev.data).first && ev.stopImmediatePropagation());
      }
    } as typeof EventSource;
  }, !!patch);
  if (patch)
    await p.route('**/api/state', async (r) => {
      route.push('asked');
      const res = await r.fetch();
      route.push(`fetched (${res.status()})`);
      const j = await res.json();
      j.master = { ...j.master, ...patch };
      await r.fulfill({ response: res, json: j });
      route.push('answered');
    });
  await p.reload();
  await p.waitForSelector('#messages .msg', { state: 'attached' }).catch(async (e) => {
    const shows = await p.evaluate(() => `body.${document.body.className}: ${document.getElementById('messages')?.textContent?.slice(0, 200)}`).catch(String);
    throw new Error(`${e.message}\n/api/state: ${route.join(', ') || 'not asked'}; the page: ${shows}`);
  });
  await panelLive(p); // what the server sends from here on reaches this page
}

let a = ''; // "Spring offers" (v2 from the second test on)
let b = ''; // "Launch checklist"
const CHECKLIST = '# Launch checklist\n\n- [x] Copy\n- [ ] Images\n- [ ] Approval';
const NOTE2 = 'shorter headline, green button';

/**
 * Where the later tests start, whatever the tests before them did (also when one failed half way): "Spring offers"
 * at v2 and the checklist on the canvas, "Spring offers" in focus, review mode on or off in the panel, no take
 * running and nothing being said.
 */
async function ready(review: boolean) {
  await page.evaluate(async () => {
    const v = await import('/ui/voice.js' as any);
    await v.stopListening(false);
    v.stopSpeaking();
  });
  if (!a) a = (await agent('canvas_show', { title: 'Spring offers', html: page1(1) })).item_id;
  if ((await state()).canvas.items.find((i: any) => i.id === a).versions.length < 2) await agent('canvas_show', { title: 'Spring offers', item_id: a, html: page1(2), note: NOTE2 });
  if (!b) b = (await agent('canvas_show', { title: 'Launch checklist', markdown: CHECKLIST })).item_id;
  const c = (await state()).canvas;
  if (c.focus !== a || (review && !c.review.on)) await agent('review_mode', { on: true, item_id: a });
  if (!review && (await state()).canvas.review.on) await agent('review_mode', { on: false });
  await until(`review mode ${review ? 'on' : 'off'} with "Spring offers" v2 in the panel`, async () => (await reviewing(page)) === review && (await frameSrc(page))?.includes(`/canvas/${a}/v2/`));
}

/** Decide every approval still pending (a test's leftovers), as the panel would. */
async function noApprovals() {
  const pending: any[] = (await state()).approvals;
  if (pending.length) {
    const token = await panelToken(BASE);
    for (const p of pending) {
      const r = await fetch(`${BASE}/api/approvals/${p.id}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': token }, body: JSON.stringify({ decision: 'approve' }) });
      assert.equal(r.status, 200, `the leftover approval "${p.title}" decided`);
    }
  }
  await until('no approval bar', async () => !(await page.locator('.review-approval').count()));
}

before(async () => {
  if (skip) return;
  // Speech recognition stand-in: always hears the same words.
  asr = http.createServer((req, res) => {
    if (req.url === '/health') return void res.end('ok');
    if (req.url?.startsWith('/v1/transcribe')) {
      req.resume();
      req.on('end', () => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify({ text: HEARD }))));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => asr.listen(0, '127.0.0.1', r));
  server = await agentServer({
    home: HOME,
    port: PORT,
    token: TOKEN,
    chat: [{ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'The spring offers page is on your canvas.' }],
    env: { UPA_ASR_URL: `http://127.0.0.1:${(asr.address() as any).port}` },
  });
  browser = await launchChromium({ mic: true });
  ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  page = await openPanel(ctx, BASE); // what the agent shows from here on reaches the page
});

after(async () => {
  await browser?.close().catch(() => {});
  await server?.stop();
  asr?.close();
});

describe('review mode in Chromium', { skip }, () => {
  test('on and off: the tab-row button, Esc, R, the ⋯ menu; the item fills the screen', { timeout: 60_000 }, async () => {
    a = (await agent('canvas_show', { title: 'Spring offers', html: page1(1) })).item_id;
    await page.waitForSelector('iframe.frame');
    await page.click('#btn-review');
    await until('review mode', () => reviewing(page));
    const box = (await page.locator('iframe.frame').boundingBox())!;
    assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 1440, 900], 'the item fills the viewport');
    for (const sel of ['header.top', '#chat-pane', '.canvas > .tabs', '.item-bar']) assert.equal(await page.locator(sel).isVisible(), false, `${sel} hidden`);
    assert.ok(await page.locator('#status-blob').isVisible(), 'the status dot');
    assert.ok(await page.locator('.review-ctl').isVisible(), 'the review controls');
    assert.equal(await page.locator('.review-ctl .rc-title').textContent(), 'Spring offers');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('upa.review')!).on), true, 'this browser has it');
    await until('the server has it', async () => (await state()).canvas.review.on === true); // (the panel posts it after it shows it)
    await until('the page', () => page.frameLocator('iframe.frame').locator('#title').count());
    await shot(page, 'desktop-light-review.png');

    await page.keyboard.press('Escape');
    await until('Esc leaves', async () => !(await reviewing(page)));
    assert.ok(await page.locator('#chat-pane').isVisible());
    await until('the server has it off', async () => (await state()).canvas.review.on === false);

    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.keyboard.press('r');
    await until('R turns it on', () => reviewing(page));
    await page.keyboard.press('r');
    await until('R turns it off', async () => !(await reviewing(page)));
    // R types in a text box.
    await page.click('#input');
    await page.keyboard.press('r');
    assert.equal(await page.inputValue('#input'), 'r');
    assert.equal(await reviewing(page), false);
    await page.fill('#input', '');

    await page.click('#btn-more');
    const item = page.locator('.lp-menu [data-toggle="review"]');
    assert.equal(await item.getAttribute('aria-checked'), 'false');
    assert.match((await item.textContent()) ?? '', /Review mode/);
    assert.equal((await item.locator('kbd').textContent())?.trim(), 'R', '⋯ menu labels the review shortcut as plain R');
    await item.click();
    await until('the menu turns it on', () => reviewing(page));
    await page.click('.review-ctl .rc-exit');
    await until('the leave button turns it off', async () => !(await reviewing(page)));

    // A clicker button learned for "Review mode on/off" (no default: the USB clicker's buttons are all taken).
    await page.evaluate(async () => {
      const m = await import('/ui/clicker-map.js' as any);
      localStorage.setItem(m.MAP_KEY, JSON.stringify({ v: 1, bindings: [...m.DEFAULT_BINDINGS, { input: { type: 'key', key: 'F10' }, gesture: 'press', action: 'reviewmode' }] }));
    });
    await until('the server has it off', async () => (await state()).canvas.review.on === false);
    await page.reload();
    await page.waitForSelector('iframe.frame');
    await page.keyboard.press('F10');
    await until('the clicker turns it on', () => reviewing(page));
    await page.keyboard.press('F10');
    await until('the clicker turns it off', async () => !(await reviewing(page)));
    // The panel shows the change, then posts it: a reload now could drop that post, and the server (and the next
    // test) would still have review mode on.
    await until('the server has it off', async () => (await state()).canvas.review.on === false);
    // (Once a clicker has been seen, Esc is its "hold ▲" key; forget it, so Esc is the keyboard's again.)
    await page.evaluate(() => (localStorage.removeItem('upa.clicker.map'), localStorage.removeItem('upa.clicker.seen')));
    await page.reload();
    await page.waitForSelector('iframe.frame');
    await panelLive(page);
  });

  test('the agent turns it on in every panel; kept across a reload; follows a new version and the focus', { timeout: 60_000 }, async () => {
    assert.ok(a, 'the first test put "Spring offers" on the canvas');
    assert.equal((await state()).canvas.review.on, false, 'review mode is off to start with');
    await until('panel 1 out of review mode', async () => !(await reviewing(page)));
    const p2 = await ctx.newPage();
    await p2.goto(BASE);
    await p2.waitForSelector('#messages .msg', { state: 'attached' });
    await panelLive(p2); // a panel hears only what is sent once its stream is open
    const r = await agent('review_mode', { on: true });
    assert.equal(r.item_id, a);
    await until('panel 1 in review mode', () => reviewing(page));
    await until('panel 2 in review mode', () => reviewing(p2));
    await until('the toast says so', async () => (await toasts(page)).some((t) => t.startsWith('Review mode on')));

    // A reload starts in review mode before the state is back from the server: the state is held back until the
    // page, which has asked for it, has been looked at.
    let asked!: () => void;
    let answer!: () => void;
    const stateAsked = new Promise<void>((r) => (asked = r));
    const looked = new Promise<void>((r) => (answer = r));
    await p2.route('**/api/state', async (r) => (asked(), await looked, r.continue()));
    try {
      await p2.reload({ waitUntil: 'domcontentloaded' });
      await stateAsked;
      assert.equal(await reviewing(p2), true, 'in review mode straight away');
    } finally {
      answer();
    }
    await p2.waitForSelector('iframe.frame');
    await p2.unroute('**/api/state');
    await panelLive(p2);

    // v2 of the item under review swaps in by itself.
    await agent('canvas_show', { title: 'Spring offers', item_id: a, html: page1(2), note: NOTE2 });
    await until('v2 in panel 1', async () => (await frameSrc(page))?.includes(`/canvas/${a}/v2/`));
    await until('v2 in panel 2', async () => (await frameSrc(p2))?.includes(`/canvas/${a}/v2/`));
    await until('the title says v2', async () => (await page.locator('.review-ctl .rc-title .v').textContent()) === 'v2');
    await until('the toast names the version', async () => (await toasts(page)).includes(`Spring offers · v2 · ${NOTE2}`));

    // Another item in focus: review mode shows that one; review_mode with item_id goes back.
    b = (await agent('canvas_show', { title: 'Launch checklist', markdown: CHECKLIST })).item_id;
    await until('panel 1 reviews B', async () => (await frameSrc(page))?.includes(`/canvas/${b}/`));
    assert.equal(await page.locator('iframe.frame').count(), 1, 'one item at a time');
    await agent('review_mode', { on: true, item_id: a });
    await until('back on A', async () => (await frameSrc(page))?.includes(`/canvas/${a}/v2/`));
    await agent('review_mode', { on: false });
    await until('panel 2 out of review mode', async () => !(await reviewing(p2)));
    await until('panel 1 out of review mode', async () => !(await reviewing(page)));
    await p2.close();
  });

  test('approvals in review mode: the reviewed item\'s, another item\'s, one without an item', { timeout: 60_000 }, async () => {
    await ready(false);
    await noApprovals();
    await page.click('#btn-review');
    await until('review mode', () => reviewing(page));
    await agent('request_approval', { title: 'Publish the spring offers page', details: 'v2 with the shorter headline', item_id: a });
    const bar = page.locator('.review-approval');
    await bar.waitFor();
    assert.equal(await bar.locator('.q').textContent(), 'Publish the spring offers page');
    await until('the dot says an approval waits', async () => (await blob(page)) === 'approval');
    await shot(page, 'desktop-light-approval.png');

    // Another item's approval: the server focuses that item, so review mode moves to it; the other one waits (+1).
    await agent('request_approval', { title: 'Tick off the checklist', item_id: b });
    await until('B under review', async () => (await frameSrc(page))?.includes(`/canvas/${b}/`));
    await until('B\'s approval in the bar', () => bar.locator('.q').textContent().then((t) => t === 'Tick off the checklist'));
    await until('the other one counted', async () => (await bar.locator('.more').textContent()) === '+1 more');
    await bar.locator('button.primary').click();
    await until('A\'s approval, with a way to open A', () => bar.locator('.rc-open').textContent().then((t) => t === 'on “Spring offers” ›'));
    await bar.locator('.rc-open').click();
    await until('A under review', async () => (await frameSrc(page))?.includes(`/canvas/${a}/`));
    await bar.locator('input').fill('make the cards bigger');
    await bar.locator('button', { hasText: 'Request changes' }).click();
    await until('the decision in the inbox', () => inbox().find((i) => i.text.includes('Publish the spring offers page') && i.text.includes('CHANGES REQUESTED') && i.text.includes('make the cards bigger')));
    await until('no bar', async () => !(await bar.count()));

    // An approval with no item shows too.
    await agent('request_approval', { title: 'Send the newsletter' });
    await until('the loose approval', () => bar.locator('.q').textContent().then((t) => t === 'Send the newsletter'));
    await bar.locator('button.primary').click();
    await until('approved', () => inbox().find((i) => i.text.includes('Send the newsletter') && i.text.includes('APPROVED')));
    await until('no bar', async () => !(await bar.count()));
    await until('the checklist\'s approval in the inbox', () => inbox().find((i) => i.text.includes('Tick off the checklist') && i.text.includes('APPROVED')));
  });

  // The canvas chrome is redrawn on every canvas event (web/app/canvas.js renderItem). Chromium sends no click when the
  // node the mouse went down on has left the document by the time it comes up, so the approval bar must survive a
  // redraw that changes nothing in it (it used not to: under load the echo of a focus change landed inside a click
  // on "Request changes", and the decision never went out).
  test('a canvas event while the mouse is down on Approve: the click still decides', { timeout: 60_000 }, async () => {
    await ready(true);
    await noApprovals();
    await agent('request_approval', { title: 'Mid-click', item_id: a });
    const bar = page.locator('.review-approval');
    await until('the bar', () => bar.locator('.q').textContent().then((t) => t === 'Mid-click'));
    const box = (await bar.locator('button.primary').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    try {
      // A canvas event that leaves the bar as it is; the review controls are drawn anew, which shows it was handled.
      await page.evaluate(() => (document.querySelector<HTMLElement>('.review-ctl')!.dataset.before = '1'));
      await agent('review_mode', { on: true, item_id: a });
      await until('the canvas drawn again', () => page.evaluate(() => !document.querySelector<HTMLElement>('.review-ctl')?.dataset.before));
    } finally {
      await page.mouse.up();
    }
    await until('approved', () => inbox().find((i) => i.text.includes('Mid-click') && i.text.includes('APPROVED')));
    await until('no bar', async () => !(await bar.count()));
  });

  test('the status dot: off, listening (with the voice overlay and its transcript on top), transcribing, speaking, thinking, error, ready', { timeout: 90_000 }, async () => {
    const dot = { x: 0, y: 900 - 80, width: 380, height: 80 };
    const showLabel = async (name: string) => {
      await page.locator('#status-blob').click();
      await labelShown(page);
      await shot(page, name, dot);
    };
    await ready(true);
    await noApprovals();
    await until('no agents: not running', async () => (await blob(page)) === 'off');
    await page.locator('#status-blob').hover();
    await labelShown(page);
    assert.match((await page.locator('#blob-label').textContent()) ?? '', /^Not running0 workers · inbox empty$/);
    await shot(page, 'blob-off.png', dot);

    // Talk about the item: listening, with the overlay and its live transcript over the full-screen item.
    await page.click('.review-ctl .rc-talk');
    await until('listening', async () => (await voiceState(page)) === 'rec');
    assert.equal(await blob(page), 'listening');
    const vo = page.locator('#voice-overlay');
    assert.ok(await vo.isVisible(), 'the voice overlay');
    assert.match((await vo.textContent()) ?? '', /Spring offers/, 'talking to the item under review');
    // (The panel sends what it has recorded for a preview every 1.2 s, once the take has 0.8 s of sound.)
    await until('the live transcript', () => page.evaluate(() => document.querySelector('#voice-overlay .vo-live')?.textContent).then((t) => t === HEARD), 30_000);
    assert.ok(await page.locator('.review-ctl .rc-talk.rec').count());
    await shot(page, 'desktop-light-voice.png');
    await inScheme(page, 'dark');
    await shot(page, 'desktop-dark-voice.png');
    await inScheme(page, 'light');
    await showLabel('blob-listening.png');
    await page.click('.review-ctl .rc-talk');
    await until('transcribing', async () => (await blob(page)) === 'thinking' || (await voiceState(page)) === 'idle');
    await until('the note in the inbox', () => inbox().find((i) => i.from.startsWith(`canvas ${a} "Spring offers" v2 (spoken)`) && i.text.startsWith(HEARD)));
    await until('idle again', async () => (await voiceState(page)) === 'idle');

    // Speaking: a reply read aloud.
    await page.route('**/api/voice/tts', (r) => r.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav() }));
    await page.evaluate(async () => void (await import('/ui/voice.js' as any)).speak('The cards are bigger now.'));
    await until('speaking', async () => (await blob(page)) === 'speaking');
    await showLabel('blob-speaking.png');
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopSpeaking());
    await page.unroute('**/api/voice/tts');

    // The master's own states.
    await masterAs(page, { status: 'working', activity: 'Editing index.html', inbox: 2 });
    await until('still in review mode after the reload', () => reviewing(page));
    await until('thinking', async () => (await blob(page)) === 'thinking');
    await page.locator('#status-blob').click();
    await labelShown(page);
    const label = (await page.locator('#blob-label').textContent()) ?? '';
    assert.match(label, /Thinking/);
    assert.match(label, /Editing index\.html/);
    assert.match(label, /0 workers · 2 waiting in the inbox/);
    await shot(page, 'blob-thinking.png', dot);
    await masterAs(page, { status: 'attention' });
    await until('error', async () => (await blob(page)) === 'error');
    await showLabel('blob-error.png');
    await masterAs(page, { status: 'idle' });
    await until('ready', async () => (await blob(page)) === 'idle');
    await showLabel('blob-idle.png');
    await agent('request_approval', { title: 'Publish v2', item_id: a });
    await until('waiting for approval', async () => (await blob(page)) === 'approval');
    await showLabel('blob-approval.png');
  });

  test('Point & say in review mode: a pin with a note, one review', { timeout: 60_000 }, async () => {
    await ready(true);
    await page.click('.review-ctl .ps-toggle');
    await page.locator('.ps-layer.on').waitFor();
    await page.locator('.ps-bar').waitFor();
    const t = (await page.frameLocator('iframe.frame').locator('#title').boundingBox())!;
    await page.mouse.click(t.x + 60, t.y + t.height / 2);
    await page.locator('.ps-pin[data-n="1"]').waitFor();
    // Typed while the bar is drawn again (the page's answer about the pin does that): nothing of it is lost.
    await page.locator('.ps-input').focus();
    await page.keyboard.type('one line');
    await page.evaluate(async () => (await import('/ui/review.js' as any)).pointApi.set(true));
    await page.keyboard.type(', please');
    await page.keyboard.press('Enter');
    // Esc leaves point mode first, review mode stays.
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await shot(page, 'desktop-light-point.png');
    await page.keyboard.press('Escape');
    await until('point mode off', async () => !(await page.locator('.ps-layer.on').count()));
    assert.equal(await reviewing(page), true);
    await page.click('.review-ctl .ps-toggle');
    await page.locator('.ps-bar button.primary').click();
    await until('the review in the inbox', () => inbox().find((i) => i.from.startsWith(`canvas ${a} "Spring offers" v2 review`) && i.text.includes('one line, please')));
    assert.equal(await reviewing(page), true);
  });

  test('dark, and a phone (light and dark): the item full screen, the dot, the voice overlay, the approval bar', { timeout: 90_000 }, async () => {
    await ready(true);
    // An approval waits (the status dot's test leaves "Publish v2"; alone, this test asks for it).
    if (!(await state()).approvals.length) await agent('request_approval', { title: 'Publish v2', item_id: a });
    await page.locator('.review-approval').waitFor();
    await inScheme(page, 'dark');
    await shot(page, 'desktop-dark-approval.png');
    await inScheme(page, 'light');

    for (const scheme of ['light', 'dark'] as const) {
      const pc = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme });
      await pc.grantPermissions(['microphone'], { origin: BASE });
      const ph = await pc.newPage();
      ph.on('pageerror', (e) => console.error('phone page error:', e.message));
      await ph.goto(BASE);
      await ph.waitForSelector('iframe.frame', { state: 'attached' });
      await until('review mode on the phone', () => reviewing(ph));
      await ph.locator('.review-approval').waitFor(); // the item is laid out above it
      const box = (await ph.locator('iframe.frame').boundingBox())!;
      assert.equal(box.x, 0);
      assert.equal(box.y, 0);
      assert.equal(box.width, 390);
      assert.ok(box.height > 600, 'the item takes the screen above the approval bar');
      assert.equal(await ph.locator('header.top').isVisible(), false);
      assert.equal(await ph.locator('#chat-pane').isVisible(), false);
      assert.ok(await ph.locator('#status-blob').isVisible());
      assert.ok(await ph.locator('.review-approval').isVisible(), 'the approval bar');
      const bar = (await ph.locator('.review-approval').boundingBox())!;
      assert.ok(bar.x >= 0 && bar.x + bar.width <= 390, 'the bar fits');
      assert.equal(await ph.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no sideways scroll');
      await until('the page', () => ph.frameLocator('iframe.frame').locator('#title').count());
      await shot(ph, `phone-${scheme}-approval.png`);
      await ph.locator('.review-ctl .rc-talk').tap();
      await until('the live transcript', () => ph.evaluate(() => document.querySelector('#voice-overlay .vo-live')?.textContent).then((t) => t === HEARD), 30_000);
      assert.equal(await blob(ph), 'listening');
      const vo = (await ph.locator('#voice-overlay').boundingBox())!;
      assert.ok(vo.y + vo.height <= (await ph.locator('.review-approval').boundingBox())!.y, 'the overlay sits above the approval bar');
      await shot(ph, `phone-${scheme}-voice.png`);
      await ph.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
      await pc.close();
    }
    await page.click('.review-ctl .rc-exit');
    await until('off', async () => !(await reviewing(page)));
  });
});

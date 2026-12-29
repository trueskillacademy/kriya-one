import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { pointKriya } from './pointnotes-one.ts';

// Point and comment (web/universe/pointnotes.js) on a phone: the button in the app's bar, a finger that taps and one that
// scrolls, light and dark; and a small window on the desktop.

let k: Awaited<ReturnType<typeof pointKriya>>;
const skip = needsChromium;
before(async () => { if (!skip) k = await pointKriya(); });
after(() => k?.close());

async function phone(dark: boolean): Promise<Page> {
  const state = await k.ctx.storageState();
  const ctx = await k.ctx.browser()!.newContext({ viewport: { width: 375, height: 720 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, storageState: state, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce' });
  ctx.setDefaultTimeout(8000);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => k.errors.push(e.message));
  await p.goto(`${k.base}/universe`);
  return p;
}

for (const dark of [false, true]) test(`tap, scroll with a finger, send (${dark ? 'dark' : 'light'})`, { skip, timeout: 60_000 }, async () => {
  const p = await phone(dark);
  const tone = dark ? 'dark' : 'light';
  const icon = p.locator('.d-ico[data-id="tool:calendar"]');
  await icon.waitFor();
  const take = p.getByRole('button', { name: /use it here/i });
  if (await take.isVisible().catch(() => false)) await take.tap();
  await icon.tap();
  const w = p.locator('#win-tool-calendar');
  const f = w.locator('iframe').contentFrame();
  await f.locator('#d31').waitFor();
  const btn = w.locator('[data-win="point"]');
  const b = (await btn.boundingBox())!;
  assert.ok(b.width >= 44 && b.height >= 44 && b.x >= 0 && b.x + b.width <= 375, `the button can be hit: ${JSON.stringify(b)}`);
  for (const x of await w.locator('.win-top button:visible').all()) {
    const o = (await x.boundingBox())!;
    assert.ok(o.x >= 0 && o.x + o.width <= 376, 'the bar holds all its buttons');
  }
  await k.shot(p, `phone-${tone}-button`);
  await btn.tap();
  await p.getByRole('menuitem', { name: /^Send notes/ }).tap();
  await w.locator('.pn-bar').waitFor();
  await p.waitForTimeout(300);
  const day = (await f.locator('#d12').boundingBox())!;
  await p.touchscreen.tap(day.x + 20, day.y + 20);
  await p.locator('.pn-text').waitFor();
  await p.keyboard.type('Mark this day');
  const box = (await p.locator('.pn-note').boundingBox())!;
  assert.ok(box.x >= 0 && box.x + box.width <= 375 && box.y >= 0 && box.y + box.height <= 720, 'the comment box is on the screen');
  await k.shot(p, `phone-${tone}-comment-open`);
  await p.locator('.pn-done').tap();
  // A finger that moves scrolls the page, and the pin goes along.
  const at = async () => (await w.locator('.pn-pin').boundingBox())!.y;
  const before = await at();
  const cdp = await p.context().newCDPSession(p);
  const touch = (type: string, y?: number) => cdp.send('Input.dispatchTouchEvent', { type: type as any, touchPoints: y === undefined ? [] : [{ x: 200, y }] });
  await touch('touchStart', 420);
  for (let y = 400; y >= 300; y -= 20) await touch('touchMove', y), await p.waitForTimeout(30);
  await touch('touchEnd');
  await k.until(async () => (await f.locator('html').evaluate((e) => e.scrollTop)) > 60, 'the page scrolled');
  await k.until(async () => Math.abs(before - (await at()) - (await f.locator('html').evaluate((e) => e.scrollTop))) < 3, 'the pin went along');
  assert.equal(await w.locator('.pn-pin').count(), 1, 'scrolling leaves no pin');
  await k.shot(p, `phone-${tone}-scrolled`);
  const text = await k.send(w);
  assert.match(text, /1\. Mark this day/);
  assert.match(text, /#d12/);
  assert.equal(k.pictures(text).length, 1);
  assert.equal(await f.locator('#n').innerText(), '0 clicks');
  k.keepPicture(k.pictures(text)[0]!, `sent-phone-${tone}`);
  await p.context().close();
});

test('a small window: the bar and the comment box fit; a comment said aloud', { skip, timeout: 60_000 }, async () => {
  const p = await k.desk();
  await p.route('**/api/voice/transcribe', (r) => r.fulfill({ json: { text: 'Bigger buttons please.' } }));
  const take = p.getByRole('button', { name: /use it here/i });
  if (await take.isVisible().catch(() => false)) await take.click();
  for (const x of await p.locator('.win:not(.off) [aria-label^="Close"]').all()) await x.click().catch(() => {});
  const { w, f } = await k.tool(p, 'calculator', 'button');
  const o = (await w.boundingBox())!;
  assert.ok(o.width <= 380, `it is small: ${o.width}`);
  for (const x of await w.locator('.win-top button:visible').all()) {
    const b = (await x.boundingBox())!;
    assert.ok(b.x >= o.x && b.x + b.width <= o.x + o.width, 'the title bar holds its buttons');
  }
  await k.start(w);
  const b = (await f.locator('button').first().boundingBox())!;
  await p.mouse.click(b.x + 8, b.y + 8);
  const box = w.locator('.pn-note');
  await box.waitFor();
  const inside = async (l: typeof box) => { const r = (await l.boundingBox())!; return r.x >= o.x && r.x + r.width <= o.x + o.width; };
  assert.ok(await inside(box));
  for (const s of ['.pn-cancel', '.pn-send']) assert.ok(await inside(w.locator(s)), s);
  await box.locator('.pn-mic').click();
  await k.until(async () => (await box.locator('.pn-mic').getAttribute('aria-pressed')) === 'true', 'it records');
  await k.shot(p, 'desk-small-recording');
  await p.waitForTimeout(1500);
  await box.locator('.pn-mic').click();
  await k.until(async () => (await box.locator('.pn-text').inputValue()) === 'Bigger buttons please.', 'the words are in the comment');
  const text = await k.send(w);
  assert.match(text, /1\. Bigger buttons please\. \(spoken\)/);
  await p.close();
});

test('no page error', { skip }, () => assert.deepEqual(k.errors, []));

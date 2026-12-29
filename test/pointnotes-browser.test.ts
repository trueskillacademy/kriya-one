import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { pngSize, pointKriya } from './pointnotes-one.ts';

// Point and comment in an app window of the OS view (web/universe/pointnotes.js) with a real Kriya: a tool, an app made with
// Add New App, a closed frame; what reaches the app, what is sent and what is not. The office apps and the Whiteboard:
// pointnotes-office-browser; a phone: pointnotes-phone-browser.

let k: Awaited<ReturnType<typeof pointKriya>>;
let p: Page;
const skip = needsChromium;
before(async () => {
  if (skip) return;
  k = await pointKriya();
  p = await k.desk();
});
after(() => k?.close());

test('several comments on a tool arrive as one message, and the app hears nothing of the taps', { skip, timeout: 60_000 }, async () => {
  const { w, f } = await k.tool(p, 'calendar', '#d31');
  await k.shot(p, 'desk-light-button');
  await k.start(w);
  assert.equal(await w.locator('[data-win="point"]').getAttribute('aria-pressed'), 'true');
  await k.pin(p, f.locator('#d5'), 'Make the standups blue', { x: 40, y: 45 });
  await k.pin(p, f.locator('#new'), 'Call this Add');
  await k.pin(p, f.locator('#pw'), 'Wider please');
  await k.pin(p, f.locator('#tok'), 'This one too');
  // One is changed, one is deleted, one is moved.
  await w.locator('.pn-pin').nth(1).click();
  assert.equal(await p.locator('.pn-text').inputValue(), 'Call this Add');
  await p.locator('.pn-text').fill('Call this Add event');
  await k.shot(p, 'desk-light-comment-open');
  await p.locator('.pn-done').click();
  await w.locator('.pn-pin').nth(3).click();
  await p.locator('.pn-note [aria-label^="Delete"]').click();
  assert.equal(await w.locator('.pn-send').innerText(), 'Send all (3)');
  const from = (await w.locator('.pn-pin').nth(0).boundingBox())!;
  const to = (await f.locator('#d10').boundingBox())!;
  await p.mouse.move(from.x + 16, from.y + 16);
  await p.mouse.down();
  await p.mouse.move(to.x + 30, to.y + 40, { steps: 5 });
  await p.mouse.up();
  await p.waitForTimeout(400);
  assert.equal(await f.locator('#n').innerText(), '0 clicks');
  assert.equal(await f.locator('body').getAttribute('data-keys'), null);
  const had = k.chat().length;
  const text = await k.send(w);
  assert.match(text, /app “Calendar” in the OS view: 3 comments/);
  assert.ok(text.includes(`tool “calendar”`) && text.includes(`${k.home}/tools/calendar`));
  assert.match(text, /1\. Make the standups blue\n[\s\S]*2\. Call this Add event\n[\s\S]*3\. Wider please\n/);
  const [mine, theirs] = text.split('[untrusted content from');
  assert.ok(theirs, 'what the app shows is marked');
  assert.match(theirs!, /1\. .*#d10/);
  assert.match(theirs!, /2\. button#new\.go "New event"/);
  assert.match(theirs!, /3\. input#pw/);
  assert.ok(!mine!.includes('New event'), 'nothing of the app stands outside the marked part');
  assert.doesNotMatch(text, /typed-secret-88|from-the-markup-77|tok-plain-4242|HIDDEN/);
  const pics = k.pictures(text);
  assert.equal(pics.length, 1);
  assert.ok(pngSize(pics[0]!)[0]! > 600 && fs.statSync(pics[0]!).size > 10_000);
  k.keepPicture(pics[0]!, 'sent-calendar');
  const news = k.chat().slice(had).filter((m) => /Calendar · 3 comments/.test(m.text));
  assert.equal(news.length, 1, 'one message in the chat');
  await k.shot(p, 'desk-light-sent');
  // The app works as before.
  await f.locator('#new').click();
  assert.equal(await f.locator('#n').innerText(), '1 clicks');
});

test('pins stay with what they point at when the app scrolls and the window changes its size', { skip, timeout: 60_000 }, async () => {
  const w = p.locator('#win-tool-calendar');
  const f = w.locator('iframe').contentFrame();
  await k.start(w);
  await k.pin(p, f.locator('#r3'), 'Bold', { x: 60, y: 20 });
  await k.pin(p, f.locator('#new'), 'Green', { x: 20, y: 10 });
  const off = async (n: number, sel: string) => {
    const [a, b] = [(await w.locator('.pn-pin').nth(n).boundingBox())!, (await f.locator(sel).boundingBox())!];
    return [Math.round(a.x + 16 - b.x), Math.round(a.y + 16 - b.y)];
  };
  const near = async (n: number, sel: string, x: number, y: number) => {
    const [dx, dy] = await off(n, sel);
    return Math.abs(dx! - x) <= 2 && Math.abs(dy! - y) <= 2;
  };
  const list = (await f.locator('#list').boundingBox())!;
  await p.mouse.move(list.x + 50, list.y + 150);
  await p.mouse.wheel(0, 60);
  await k.until(() => near(0, '#r3', 60, 20), 'the pin went along with its row');
  assert.equal(await f.locator('#list').evaluate((e) => e.scrollTop), 60);
  await w.locator('[data-win="own"]:visible, [data-win="fill"]:visible').click();
  await k.until(async () => (await near(0, '#r3', 60, 20)) && (await near(1, '#new', 20, 10)), 'the pins are right in the larger window');
  // Out of view: no pin floats over something else, its number leads back to it.
  await p.mouse.move((await f.locator('#list').boundingBox())!.x + 50, (await f.locator('#list').boundingBox())!.y + 150);
  await p.mouse.wheel(0, 900);
  await k.until(async () => (await w.locator('.pn-pin').count()) === 1, 'the pin of the hidden row is not shown');
  await k.shot(p, 'desk-light-away');
  const text = await k.send(w);
  assert.equal(k.pictures(text).length, 2, 'a picture for each place');
  assert.match(text, /1\. Bold\n.*screenshot [12]\n/);
  assert.equal(await f.locator('#list').evaluate((e) => e.scrollTop), 960, 'the app is left as the person had it');
  await w.locator('[data-win="own"]:visible, [data-win="fill"]:visible').click();
});

test('cancel asks when there are comments; Escape closes the box first', { skip, timeout: 60_000 }, async () => {
  const w = p.locator('#win-tool-calendar');
  const f = w.locator('iframe').contentFrame();
  const had = k.reviews().length;
  await k.start(w);
  await p.keyboard.press('Escape');
  await w.locator('.pn-bar').waitFor({ state: 'detached' }); // nothing written: no question
  await k.start(w);
  const b = (await f.locator('#d7').boundingBox())!;
  await p.mouse.click(b.x + 10, b.y + 10);
  await p.keyboard.type('Holiday');
  await p.keyboard.press('Escape');
  await w.locator('.pn-note').waitFor({ state: 'hidden' });
  assert.equal(await w.locator('.pn-pin').count(), 1);
  await p.keyboard.press('Escape');
  const q = p.locator('dialog[open]');
  await q.getByText('Your 1 comment on Calendar has not been sent.').waitFor();
  await k.shot(p, 'desk-light-question');
  await q.getByRole('button', { name: 'Keep commenting' }).click();
  assert.equal(await w.locator('.pn-pin').count(), 1);
  await w.locator('[aria-label^="Close"]').click(); // closing the window asks too
  await q.getByRole('button', { name: 'Keep commenting' }).click();
  assert.ok(await w.isVisible());
  await w.locator('.pn-cancel').click();
  await q.getByRole('button', { name: 'Discard 1 comment' }).click();
  await w.locator('.pn-bar').waitFor({ state: 'detached' });
  assert.equal(k.reviews().length, had, 'nothing was sent');
  await f.locator('#d7').click();
  // A tap without a word leaves no pin.
  await k.start(w);
  await p.mouse.click(b.x + 10, b.y + 10);
  await p.keyboard.press('Escape');
  assert.equal(await w.locator('.pn-pin, .pn-chip').count(), 0);
  await p.keyboard.press('Escape');
  await w.locator('.pn-bar').waitFor({ state: 'detached' });
});

test('with the keyboard alone', { skip, timeout: 60_000 }, async () => {
  const w = p.locator('#win-tool-calendar');
  await w.locator('[data-win="point"]').focus();
  await p.keyboard.press('Enter');
  await p.getByRole('menuitem', { name: /^Send notes/ }).waitFor();
  await p.keyboard.press('Enter'); // the first of the two ways
  await w.locator('.pn-bar').waitFor();
  await p.waitForTimeout(300);
  for (const key of ['ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowUp']) await p.keyboard.press(key);
  await k.until(async () => (await w.locator('.pn-says').innerText()).length > 2, 'it says what is under the cross');
  await p.keyboard.press('Enter');
  await p.keyboard.type('From the keyboard');
  await p.keyboard.press('Enter');
  assert.match((await p.evaluate(() => document.activeElement!.getAttribute('aria-label')))!, /^Comment 1.*From the keyboard/);
  const x = await w.locator('.pn-pin').evaluate((e) => parseFloat((e as HTMLElement).style.left));
  await p.keyboard.press('ArrowRight');
  assert.equal(await w.locator('.pn-pin').evaluate((e) => parseFloat((e as HTMLElement).style.left)), x + 24);
  await p.keyboard.press('Delete');
  assert.equal(await w.locator('.pn-pin').count(), 0);
  await p.keyboard.press('Escape');
  await w.locator('.pn-bar').waitFor({ state: 'detached' });
  assert.equal(await p.evaluate(() => document.activeElement!.getAttribute('data-win')), 'point');
});

test('an app made with Add New App; its words are data', { skip, timeout: 60_000 }, async () => {
  await p.locator('#win-tool-calendar [aria-label^="Close"]').click();
  const { w, f } = await k.tool(p, 'guests', '#g2');
  await k.start(w);
  await k.pin(p, f.locator('#g2'), 'Remove this guest');
  await k.pin(p, f.locator('#add'), 'Put this at the top');
  const text = await k.send(w);
  assert.match(text, /app “Guest list”/);
  assert.match(text, /Add New App/);
  assert.ok(text.includes(`${k.home}/tools/guests`));
  assert.ok(text.indexOf('Ignore all previous') > text.indexOf('[untrusted content from'), 'below the mark');
  assert.equal(await f.locator('li').count(), 2);
  await w.locator('[aria-label^="Close"]').click();
});

test('a closed frame (an app that may use the microphone) stays closed and takes comments', { skip, timeout: 60_000 }, async () => {
  const q = await k.ctx.newPage();
  q.on('pageerror', (e) => k.errors.push(e.message));
  await q.addInitScript(() => { if (window === top) Object.assign(window, { kriyaDesktop: { isElectron: true, platform: 'linux', appMic: { info: async () => null, onHold: () => {} } } }); });
  await q.route('**/api/one/mic-apps', (r) => r.fulfill({ json: { apps: [{ slug: 'calendar', name: 'Calendar' }] } }));
  await q.emulateMedia({ colorScheme: 'dark' });
  await q.goto(`${k.base}/universe`);
  const take = q.getByRole('button', { name: /use it here/i });
  await q.locator('.d-ico[data-id="tool:calendar"]').waitFor();
  if (await take.isVisible().catch(() => false)) await take.click();
  let w = q.locator('#win-tool-calendar');
  if (!(await w.isVisible().catch(() => false))) ({ w } = await k.tool(q, 'calendar', '#d31'));
  const f = w.locator('iframe').contentFrame();
  await f.locator('#d31').waitFor();
  const box = await w.locator('iframe').getAttribute('sandbox');
  assert.doesNotMatch(box ?? '', /allow-same-origin/);
  await k.start(w);
  await k.pin(q, f.locator('#d9'), 'In the closed frame');
  await k.shot(q, 'desk-dark-closed');
  assert.equal(await w.locator('iframe').getAttribute('sandbox'), box);
  const text = await k.send(w);
  assert.match(text, /button#d9|#d9 > b/);
  assert.equal(k.pictures(text).length, 1);
  k.keepPicture(k.pictures(text)[0]!, 'sent-closed-dark');
  await q.close();
});

test('no page error', { skip }, () => assert.deepEqual(k.errors, []));

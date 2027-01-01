import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { kriyaOne } from './universe-one.ts';

// The size of an app's window in the OS view, in a whole throwaway Kriya One: a small calculator (fixtures/calculator) stands at
// its own size with the desktop around it, Sheets fills the area, one button changes between the two and is remembered.

const FIX = path.join(import.meta.dirname, 'fixtures', 'calculator');
const CALC = '#win-tool-calculator';
const TITLE = 44;

describe('The size of an app’s window', { skip: needsChromium }, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => {
    k = await kriyaOne({ prepare: (home) => {
      const add = (slug: string, window: unknown) => {
        const dir = path.join(home, 'tools', slug);
        fs.cpSync(FIX, dir, { recursive: true });
        const m = JSON.parse(fs.readFileSync(path.join(FIX, 'manifest.json'), 'utf8'));
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...m, slug, name: slug === 'calculator' ? 'Calculator' : slug, window }));
      };
      add('calculator', { width: 360, height: 560 });
      add('no-size', undefined);
      add('bad-size', { width: 99999, height: 'tall' });
    } });
  });
  after(async () => void (await k?.close()));
  // A page left open by a test that failed keeps its connections, and the next one waits for them.
  afterEach(async () => void (await Promise.all(k.ctx.pages().map((p) => p.close()))));
  const open = async (size = { width: 1440, height: 900 }) => {
    const p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(String(e)));
    await p.setViewportSize(size);
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('.d-ico[data-id="tool:calculator"]');
    await p.waitForSelector('.wg');
    return p;
  };
  const start = async (p: Page, id: string) => {
    await p.locator(`.d-ico[data-id="${id}"]`).click();
    await p.waitForSelector(`#win-${id.replace(':', '-')}:not(.off)`);
    if (id === 'tool:calculator') await p.frameLocator(`${CALC} iframe`).locator('#out').waitFor();
  };
  const box = async (p: Page, sel: string) => (await p.locator(sel).boundingBox())!;
  const area = (p: Page) => box(p, '#wins');
  const seen = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.win')].filter((w) => getComputedStyle(w).visibility === 'visible').map((w) => w.id));
  const middle = (w: any, a: any) => Math.abs(w.x + w.width / 2 - a.x - a.width / 2) <= 1;
  const form = async (p: Page, f: string) => {
    await p.locator(`#kriya [data-form="${f}"]`).click();
    await p.waitForFunction((side) => (document.querySelector('#area')!.clientWidth < innerWidth) === side, f !== 'float');
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // the windows follow with the next picture
  };

  test('a calculator stands at its own size in the middle, the desktop around it is seen and can be used', async () => {
    const p = await open();
    await start(p, 'tool:calculator');
    const [w, a] = [await box(p, CALC), await area(p)];
    assert.deepEqual([w.width, w.height], [360, 560 + TITLE]);
    assert.ok(middle(w, a), JSON.stringify([w, a]));
    const page = await p.locator(`${CALC} iframe`).boundingBox();
    assert.deepEqual([page!.width, page!.height], [360, 560], 'the page has exactly what the manifest says');
    const f = p.frameLocator(`${CALC} iframe`);
    for (const b of ['7', 'Multiply', '6', 'Equals']) await f.getByRole('button', { name: b, exact: true }).click();
    assert.equal(await f.locator('#out').textContent(), '42');
    assert.equal(await p.locator('#home').evaluate((h: any) => !h.inert && getComputedStyle(h).visibility), 'visible');
    await start(p, 'files'); // an icon beside the window
    assert.deepEqual((await seen(p)).sort(), ['win-files', 'win-tool-calculator']);
  });

  test('one gap beside Kriya’s small window: the page leaves it where the window fills, the window itself where it has its size', async () => {
    const p = await open();
    await start(p, 'tool:calculator');
    for (const id of ['tool:calculator', 'settings']) {
      const w = `#win-${id.replace(':', '-')}`;
      if (id === 'settings') await p.click('#set'), await p.waitForSelector(`${w} #app[data-page]`, { timeout: 20_000 }); // the server’s first answer looks at every engine
      const page = id === 'settings' ? `${w} .set-page` : `${w} iframe`;
      const room = () => p.locator(`${w} .win-body`).evaluate((b: any) => parseFloat(b.style.getPropertyValue('--room')));
      const her = await box(p, '#kriya');
      const own = await box(p, w);
      assert.ok(own.x + own.width <= her.x, `${id}: beside her`);
      assert.equal(await room(), 0);
      assert.equal((await box(p, page)).width, own.width, `${id}: the page has the whole window`);
      const kept = () => p.waitForResponse((r) => r.url().endsWith('/api/os/desk/layout'));
      const full = kept();
      await p.click(`${w} [data-win="fill"]`);
      assert.ok((await room()) > 0);
      await full;
      await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // the page follows with the next picture
      const at = await box(p, page);
      assert.ok(at.x + at.width <= her.x && at.x + at.width > her.x - 20, `${id}: the page ends at her, once: ${JSON.stringify([at, her])}`);
      for (const b of ['min', 'fill', 'close']) await p.locator(`${w} [data-win="${b}"]`).click({ trial: true });
      const back = kept();
      await p.click(`${w} [data-win="fill"]`);
      await back;
    }
    assert.deepEqual(k.errors, []);
  });

  test('no size, or one that can’t be: a medium window, not the whole screen', async () => {
    const p = await open();
    for (const id of ['tool:no-size', 'tool:bad-size']) {
      await start(p, id);
      const w = await box(p, `#win-${id.replace(':', '-')}`);
      assert.deepEqual([w.width, w.height], [900, 620 + TITLE], id);
      await p.click(`#win-${id.replace(':', '-')} [data-win="close"]`);
    }
  });

  test('the button fills the area and goes back; the server remembers it over a reload and a restart', async () => {
    let p = await open();
    await start(p, 'tool:calculator');
    await p.getByRole('button', { name: 'Calculator: fill the desktop' }).focus();
    await p.keyboard.press('Enter');
    let [w, a] = [await box(p, CALC), await area(p)];
    assert.deepEqual([w.width, w.height], [a.width - 20, a.height - 8]);
    assert.equal(await p.locator('#home').evaluate((h: any) => h.inert), true, 'nothing of the desktop is left');
    const back = p.getByRole('button', { name: 'Calculator: back to its own size' });
    assert.equal(await back.evaluate((b) => b === document.activeElement), true, 'the keyboard stays on the button');
    const kept = () => JSON.parse(fs.readFileSync(path.join(k.home, '.one', 'osdesk.json'), 'utf8')).layout.fill;
    for (let i = 0; i < 40 && !kept()?.['tool:calculator']; i++) await p.waitForTimeout(50);
    assert.deepEqual(kept(), { 'tool:calculator': true });
    await p.close();
    await k.restart();
    p = await open();
    await start(p, 'tool:calculator');
    [w, a] = [await box(p, CALC), await area(p)];
    assert.equal(w.width, a.width - 20, 'still filling');
    await p.getByRole('button', { name: 'Calculator: back to its own size' }).click();
    assert.equal((await box(p, CALC)).width, 360);
    for (let i = 0; i < 40 && Object.keys(kept()).length; i++) await p.waitForTimeout(50);
    assert.deepEqual(kept(), {}, 'as the app wants it: nothing to keep');
  });

  test('from a small app to one that fills and back; Show desktop leaves nothing of it; closing', async () => {
    const p = await open();
    await start(p, 'tool:calculator');
    await p.click('.dock [data-id="sheet"]');
    const a = await area(p);
    assert.equal((await box(p, '#win-sheet')).width, a.width - 20);
    assert.deepEqual((await seen(p)).sort(), ['win-sheet', 'win-tool-calculator']);
    assert.equal(await p.locator('#home').evaluate((h: any) => h.inert), true);
    await p.click('.dock [data-id="tool:calculator"]');
    assert.equal(await p.locator('.win.front').getAttribute('id'), 'win-tool-calculator');
    await p.waitForFunction(() => document.activeElement?.tagName === 'IFRAME');
    await p.locator('.dock [data-id="desk"]').focus(); // the keyboard is in the app's own page, which knows no shortcut of the desktop
    await p.keyboard.press('Control+Alt+KeyH');
    assert.deepEqual(await seen(p), [], 'Show desktop');
    await p.click('.dock [data-id="desk"]');
    assert.deepEqual((await seen(p)).sort(), ['win-sheet', 'win-tool-calculator'], 'and back');
    assert.equal((await box(p, CALC)).width, 360);
    await p.click(`${CALC} [data-win="close"]`);
    assert.deepEqual(await seen(p), ['win-sheet'], 'the one before it');
    await p.click('#win-sheet [data-win="fill"]');
    const [w, m] = [await box(p, '#win-sheet'), await box(p, '#kriya')];
    assert.ok(w.width < 1161 && w.width >= 1160 * 0.8 && w.x + w.width < m.x, 'a work app has a size of its own too, and stands beside Kriya’s window');
    await p.click('#win-sheet [data-win="fill"]');
    await p.click('#win-sheet [data-win="close"]');
  });

  test('with motion: a window grows out of its icon; minimised it is gone at once, the one beside it stays', async () => {
    const p = await open();
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    await start(p, 'files');
    await p.waitForFunction(() => !document.querySelector('#win-files')!.getAnimations().length);
    await p.locator('.d-ico[data-id="tool:calculator"]').evaluate((b: any) => b.click());
    assert.equal(await p.evaluate((s) => document.querySelector(s)!.getAnimations().length, CALC), 1);
    await p.waitForFunction((s) => !document.querySelector(s)!.getAnimations().length, CALC);
    await p.click(`${CALC} [data-win="min"]`);
    assert.deepEqual(await seen(p), ['win-files']);
  });

  test('a smaller page, and Kriya’s window at a side: the window stays inside and in the middle of what is free', async () => {
    const p = await open();
    await start(p, 'tool:calculator');
    for (const side of ['left', 'right']) {
      await form(p, side);
      const [w, a, m] = [await box(p, CALC), await area(p), await box(p, '#kriya')];
      assert.ok(a.width < 1200, 'Kriya’s window takes a part');
      assert.ok(middle(w, a), side);
      assert.ok(w.x >= m.x + m.width || w.x + w.width <= m.x, `not under Kriya’s window: ${side}`);
    }
    await form(p, 'float');
    for (const size of [{ width: 1000, height: 560 }, { width: 800, height: 500 }, { width: 1920, height: 1080 }]) {
      await p.setViewportSize(size);
      await p.waitForFunction(([s, h]) => Math.abs(document.querySelector(s as string)!.getBoundingClientRect().height - Math.min(604, (h as number) - 34 - 88 - 8)) < 1, [CALC, size.height]);
      const [w, a] = [await box(p, CALC), await area(p)];
      assert.ok(w.x >= a.x && w.y >= a.y && w.x + w.width <= a.x + a.width && w.y + w.height <= a.y + a.height, JSON.stringify([size, w, a]));
    }
  });

  test('Kriya’s small window never lies on the buttons of a sized window, also when it is dragged there', async () => {
    const p = await open();
    const free = () => p.evaluate(() => [...document.querySelectorAll('.win:not(.off) .win-top .icon-btn:not(.ph-only)')].filter((b) => b.getClientRects().length).every((b) => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }));
    for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
      await p.setViewportSize(size);
      for (const id of ['files', 'workforce', 'settings']) {
        await p.click(`.dock [data-id="${id}"]`);
        await p.waitForTimeout(150);
        for (const o of await seen(p)) if (o !== `win-${id}`) await p.evaluate((x) => document.querySelector<HTMLElement>(`#${x} [data-win="min"]`)!.click(), o);
        let ok = false;
        for (const end = Date.now() + 3000; !ok && Date.now() < end; await p.waitForTimeout(50)) ok = await free(); // her window follows the page's size a moment later
        assert.ok(ok, `${id} at ${size.width}`);
      }
    }
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.click('.dock [data-id="settings"]');
    await p.waitForTimeout(150);
    const before = await box(p, '#win-settings');
    const m = await box(p, '#kriya');
    const grip = { x: m.x + 14, y: m.y + 10 };
    await p.mouse.move(grip.x, grip.y);
    await p.mouse.down();
    await p.mouse.move(grip.x - 100, grip.y - 20, { steps: 4 });
    await p.mouse.move(before.x + before.width - 200, before.y - 6, { steps: 6 });
    assert.equal((await box(p, '#win-settings')).x, before.x, 'nothing jumps while it is dragged');
    await p.mouse.up();
    await p.waitForTimeout(200);
    assert.ok(await free(), 'it stepped aside');
  });

  test('no room is kept for Kriya’s small window where it does not reach the app', async () => {
    const p = await open({ width: 1920, height: 1080 });
    await form(p, 'float');
    const room = (id: string) => p.locator(`#win-${id} .win-body`).evaluate((b: any) => parseFloat(b.style.getPropertyValue('--room')));
    await start(p, 'settings');
    assert.equal(await room('settings'), 0);
    await p.click('#win-settings [data-win="fill"]');
    assert.ok((await room('settings')) > 100, 'filling, it is under her window again');
    await p.click('#win-settings [data-win="fill"]');
  });

  test('a phone: the app is the whole screen as before, without the button', async () => {
    const p = await open({ width: 390, height: 844 });
    await p.click('[data-tab-to="desk"]');
    await start(p, 'tool:calculator');
    const [w, a] = [await box(p, CALC), await box(p, '#area')];
    assert.deepEqual([w.x, w.y, w.width, w.height], [a.x, a.y, 390, a.height]);
    assert.equal(await p.locator(`${CALC} [data-win="fill"]`).isVisible(), false);
    assert.equal(await p.locator('#home').evaluate((h: any) => h.inert), true);
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForFunction((s) => document.querySelector(s)!.getBoundingClientRect().width === 360, CALC);
    assert.deepEqual(k.errors, []);
  });

  // The last one: where it leaves the window is kept.
  test('the icon in the title bar: a mouse click opens the window’s menu, pulling it moves the window and opens nothing', async () => {
    const p = await open();
    await start(p, 'tool:calculator');
    const icon = await box(p, `${CALC} .win-menu`);
    const at = [icon.x + icon.width / 2, icon.y + icon.height / 2] as const;
    const menus = () => p.locator('[role="menu"]:visible').count();
    await p.mouse.move(...at);
    await p.mouse.down();
    await p.mouse.up();
    await p.locator('[role="menu"]').waitFor();
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('[role="menu"]'));
    const was = await box(p, CALC);
    await p.mouse.move(...at);
    await p.mouse.down();
    await p.mouse.move(at[0] + 60, at[1] + 30, { steps: 4 });
    await p.mouse.up();
    await p.waitForTimeout(150);
    const is = await box(p, CALC);
    assert.ok(Math.abs(is.x - was.x - 60) < 3 && Math.abs(is.y - was.y - 30) < 3, JSON.stringify([was, is]));
    assert.equal(await menus(), 0);
    // And the next click counts again.
    await p.mouse.click(at[0] + 60, at[1] + 30);
    await p.locator('[role="menu"]').waitFor();
  });
});

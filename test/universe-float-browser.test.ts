import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// Kriya's window on the desk of a whole Kriya One: a card that floats on top of an app that has the whole desk, small at one
// click or key, never in the way of the cell the person is in. And Canvas' three levels. The engine is a stand-in.

const CSV = 'Region,October,November,December\nNorth,412,455,498\nSouth,388,402,431\nEast,295,318,340\nWest,460,471,502\nExport,160,174,190\n';
const ASK = 'Open sales-q4.csv and add the quarter totals and a chart';

describe('Kriya Universe: Kriya’s window floats and gets out of the way', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  before(async () => {
    k = await kriyaOne({ on: true, engine: true, testApps: false, pace: 3 });
    fs.mkdirSync(path.join(k.home, 'universe', 'files'), { recursive: true });
    fs.writeFileSync(path.join(k.home, 'universe', 'files', 'sales-q4.csv'), CSV);
    p = await k.page('/universe');
    await p.setViewportSize({ width: 1280, height: 800 });
    await p.waitForSelector('[data-do="start"]', { timeout: 30_000 });
    await p.waitForTimeout(450);
    await p.click('[data-do="start"]');
    await p.waitForSelector('#ask:not([hidden])');
  });
  after(async () => void (await k?.close()));
  // Asked of the page itself: that is always the layout after the last change.
  const box = (sel: string) => p.locator(sel).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
  const until = async (f: () => Promise<boolean>, what: string) => {
    for (const end = Date.now() + 8000; Date.now() < end; await new Promise((r) => setTimeout(r, 60))) if (await f().catch(() => false)) return;
    assert.fail(`never: ${what}; Kriya's window: ${JSON.stringify([await box('#float'), await p.evaluate(() => localStorage.getItem('kriya-universe-window'))])}`);
  };
  const isSmall = () => p.locator('#mini').isVisible();
  const full = async (sel: string, what: string) => {
    const [a, v] = [await box(sel), p.viewportSize()!];
    assert.deepEqual([a.x, a.width, Math.round(a.y + a.height)], [10, v.width - 20, v.height - 88], what);
  };
  const shot = async (name: string) => {
    if (!process.env.UNIVERSE_SHOTS) return;
    for (const [width, height] of [[1280, 800], [1920, 1080]] as const) for (const colorScheme of ['light', 'dark'] as const) {
      await p.setViewportSize({ width, height });
      await p.emulateMedia({ colorScheme });
      await p.waitForTimeout(400);
      await p.screenshot({ path: `${process.env.UNIVERSE_SHOTS}/${name}-${width}x${height}-${colorScheme}.png` });
    }
    await p.setViewportSize({ width: 1280, height: 800 });
    await until(async () => (await box('#area')).width === 1280, 'the size before');
    await p.waitForTimeout(300);
  };

  test('small by the keyboard; work and Stop on the button; it does not open by itself; back with one click', async () => {
    await p.fill('#ask-in', ASK);
    await p.press('#ask-in', 'Enter');
    await p.keyboard.press('Control+Alt+k');
    await until(isSmall, 'small');
    assert.equal(await p.evaluate(() => document.activeElement!.id), 'b-open', 'the keyboard is on the button');
    await p.waitForSelector('.mini[data-look="busy"] #mini-stop:visible');
    assert.match((await p.getAttribute('#b-open', 'aria-label'))!, /^Kriya\. works.*Muted/);
    await p.click('#mini-stop'); // one step
    await until(async () => /stopped|nothing was/i.test((await p.textContent('#work'))!), 'stopped');
    assert.equal(await isSmall(), true, 'still small');
    assert.equal(await p.locator('#mini-stop').isVisible(), false);
    assert.equal(await p.getAttribute('#mini', 'data-look'), 'new', 'the result is marked');
    await p.click('#b-open');
    await until(async () => !(await isSmall()), 'open');
    // The whole request, small from the start: done is only marked.
    await p.fill('#ask-in', ASK);
    await p.press('#ask-in', 'Enter');
    await p.click('#b-small');
    await until(async () => /Every region/.test((await p.textContent('#work-title'))!), 'done');
    assert.equal(await isSmall(), true, 'a result does not open it');
    assert.equal(await p.getAttribute('#mini', 'data-look'), 'new');
    await full('#win-sheet iframe', 'the app has the whole desk, window small');
    await shot('sheet-small');
    await p.keyboard.press('Control+Alt+k');
    await until(async () => !(await isSmall()), 'open by the keyboard');
    await full('#win-sheet iframe', 'the app has the whole desk, window open');
    const w = await box('#float');
    const body = await p.locator('#cmp').evaluate((el) => el.scrollHeight);
    assert.ok(Math.abs(w.height - body) < 4 && w.x + w.width >= 1280 - 13, `as tall as what is in it, at the right: ${JSON.stringify([w, body])}`);
    await shot('sheet-open');
  });

  test('the cell the person is in is never behind the window, the button or the bar of apps', async () => {
    const f = p.frames().find((x) => /frame\.html/.test(x.url()))!;
    const cell = async () => {
      const at = (await p.locator('#win-sheet iframe').boundingBox())!; // the app's window stands inside the desk
      const c = await f.evaluate(() => { const r = [...document.querySelector('xlsx-editor')!.shadowRoot!.querySelectorAll('.xg-outline')].map((e) => e.getBoundingClientRect()).find((b) => b.width)!; return { x: r.x, y: r.y, width: r.width, height: r.height }; });
      return { ...c, x: c.x + at.x, y: c.y + at.y };
    };
    const clear = async (sel: string) => { const [a, b] = [await cell(), await box(sel)]; return a.x + a.width <= b.x || a.x >= b.x + b.width || a.y + a.height <= b.y || a.y >= b.y + b.height; };
    const home = await box('#float');
    // Right along row 5, under the window's place.
    await p.frameLocator('#win-sheet iframe').locator('.sheet-grid').click({ position: { x: 60, y: 110 } });
    for (let i = 0; i < 15; i++) await p.keyboard.press('ArrowRight');
    await until(async () => (await box('#float')).x < home.x - 100, 'the window stepped aside');
    await until(() => clear('#float'), 'beside the cell').catch(async (e) => assert.fail(`${e.message} ${JSON.stringify([await cell(), await box('#float'), await p.locator('#win-sheet iframe').boundingBox()])}`));
    for (let i = 0; i < 15; i++) await p.keyboard.press('ArrowLeft');
    await until(async () => Math.abs((await box('#float')).x - home.x) < 2, 'it is back');
    // Down in the middle, to the bar of apps.
    for (let i = 0; i < 8; i++) await p.keyboard.press('ArrowRight');
    for (let i = 0; i < 32; i++) await p.keyboard.press('ArrowDown');
    await until(() => clear('.dock'), 'the cell is above the bar');
    await until(() => clear('#float'), 'and beside the window');
  });

  test('dragged, window and button stay inside the desk; place and size are there again when the desk is opened again', async () => {
    const drag = async (sel: string, x: number, y: number) => {
      const b = await box(sel);
      await p.mouse.move(b.x + 20, b.y + 14);
      await p.mouse.down();
      await p.mouse.move(x, y, { steps: 5 });
      await p.mouse.up();
      await p.waitForTimeout(200);
    };
    await p.evaluate(() => { for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'blur']) addEventListener(t, (e: any) => ((window as any).ev ??= []).push([t, e.target?.id || e.target?.className || e.target?.tagName, e.button, Math.round(e.clientX), Math.round(e.clientY)]), true); });
    await drag('#drag', 3000, 3000);
    await until(async () => (await box('#float')).y > 300, 'dragged down');
    const w = await box('#float');
    assert.ok(w.x + w.width <= 1280 && w.y + w.height <= 800 - 88 + 1, JSON.stringify(w));
    await drag('#drag', 200, 300);
    await until(async () => Math.abs((await box('#float')).x - 180) < 4, 'dragged left').catch(async (e) => assert.fail(`${e.message} ${await p.evaluate(() => JSON.stringify([(window as any).ev, innerWidth]))}`));
    const open = await box('#float');
    await p.click('#b-small');
    await until(isSmall, 'small');
    await drag('#b-open', 700, 400);
    assert.equal(await isSmall(), true, 'dragging is not a click');
    await until(async () => Math.abs((await box('#float')).x - 680) < 4, 'the button moved');
    const button = await box('#float');
    await p.reload();
    await until(isSmall, 'small again');
    await until(async () => { const b = await box('#float'); return Math.abs(b.x - button.x) < 2 && Math.abs(b.y - button.y) < 2; }, 'the button’s place');
    await p.click('#b-open');
    await until(async () => { const b = await box('#float'); return Math.abs(b.x - open.x) < 2 && Math.abs(b.y - open.y) < 2; }, 'the window’s place');
    await p.evaluate(() => localStorage.removeItem('kriya-universe-window'));
    await p.reload();
    await p.waitForSelector('.dock [data-id="canvas"]');
  });

  test('Canvas: a tab for each page, under it that page’s versions; an older one changes nothing', async () => {
    const page = (t: string, n: number) => `<!doctype html><title>${t}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;margin:0;padding:28px 36px;background:light-dark(#fff,#14171F)}td,th{padding:6px 28px 6px 0;text-align:left}</style><h1>${t}</h1><p>Draft ${n}</p><table><tr><th>Item<th>Amount</tr>${['Rent', 'Travel', 'Software', 'Events'].map((x, i) => `<tr><td>${x}<td>${(i + 2) * 310 * n}</tr>`).join('')}</table>`;
    const ids: Record<string, string> = {};
    for (const t of ['Budget 2027', 'Trip to Pune', 'Offer for Meera', 'Team plan', 'Reading list']) ids[t] = (await k.agent('canvas_show', { title: t, html: page(t, 1) })).item_id;
    for (let n = 2; n <= 5; n++) await k.agent('canvas_show', { item_id: ids['Budget 2027'], title: 'Budget 2027', html: page('Budget 2027', n), note: n === 5 ? 'With events' : '' });
    await p.click('.dock [data-id="canvas"]');
    const inside = p.locator('#win-canvas .tab-body > iframe:not([hidden])').last().contentFrame(); // the one before stays until the new one is there
    await p.locator('.tab', { hasText: 'Team plan' }).click();
    await inside.locator('h1', { hasText: 'Team plan' }).waitFor();
    assert.equal(await p.locator('.versions').isVisible(), false, 'one version: no row');
    await p.locator('.tab', { hasText: 'Budget 2027' }).click();
    await inside.locator('p', { hasText: 'Draft 5' }).waitFor();
    const on = () => p.locator('.ver[aria-selected="true"]').textContent();
    assert.equal(await p.locator('.ver').first().textContent(), 'Version 5, newest');
    assert.equal(await on(), 'Version 5, newest');
    const [t, v] = [await box('#win-canvas .tabbar'), await box('.versions')];
    assert.ok(v.y >= t.y + t.height - 1, 'under the tabs');
    const kept = () => k.ctx.request.get(`${k.base}/api/state`).then((r: any) => r.json()).then((s: any) => JSON.stringify(s.canvas.items.map((i: any) => [i.id, i.current, i.versions.length])));
    const was = await kept();
    await p.locator('.ver', { hasText: 'Version 3' }).click();
    await inside.locator('p', { hasText: 'Draft 3' }).waitFor();
    assert.equal(await on(), 'Version 3');
    await p.locator('.ver[aria-selected="true"]').focus();
    await p.keyboard.press('ArrowRight');
    await inside.locator('p', { hasText: 'Draft 2' }).waitFor();
    assert.equal(await kept(), was, 'nothing changed in Kriya');
    // Another tab and back: the version looked at is still the one marked.
    await p.locator('.tab', { hasText: 'Trip' }).click();
    await inside.locator('h1', { hasText: 'Trip' }).waitFor();
    await p.locator('.tab', { hasText: 'Budget' }).click();
    assert.equal(await on(), 'Version 2');
    await p.locator('.ver', { hasText: 'newest' }).click();
    await inside.locator('p', { hasText: 'Draft 5' }).waitFor();
    await full('#win-canvas .tab-body', 'the page has the whole desk');
    await shot('canvas');
    // More versions than fit: they scroll in one line (Kriya keeps the last five).
    for (let n = 6; n <= 8; n++) await k.agent('canvas_show', { item_id: ids['Budget 2027'], title: 'Budget 2027', html: page('Budget 2027', n) });
    await p.setViewportSize({ width: 480, height: 700 });
    if (process.env.UNIVERSE_SHOTS) await p.waitForTimeout(600), await p.screenshot({ path: `${process.env.UNIVERSE_SHOTS}/many-versions.png` });
    await until(async () => (await p.locator('.versions .tabs.more-r').count()) === 1, 'a sign of more versions');
    assert.ok((await box('.versions')).height <= 42, 'one line');
    assert.deepEqual(k.errors, []);
  });
});

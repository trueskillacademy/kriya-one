import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { kriyaOne } from './universe-one.ts';

// An app's window pulled at its edges and corners, with a mouse, a finger and the keys, in a whole throwaway Kriya One; what
// Kriya sets with app_window is the same record.

const FIX = path.join(import.meta.dirname, 'fixtures', 'calculator');
const CALC = '#win-tool-calculator';
const TITLE = 44;

describe('Pulling an app’s window', { skip: needsChromium }, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => {
    k = await kriyaOne({ on: true, engine: true, prepare: (home) => fs.cpSync(FIX, path.join(home, 'tools', 'calculator'), { recursive: true }) });
  });
  after(async () => void (await k?.close()));
  afterEach(async () => {
    await Promise.all(k.ctx.pages().map((p) => p.close()));
    for (const app of ['calculator', 'sheet', 'files']) await k.master('app_window', { app, own: true });
  });
  const open = async (size = { width: 1440, height: 900 }, id = 'tool:calculator') => {
    const p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(String(e)));
    await p.setViewportSize(size);
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('.wg');
    await start(p, id);
    return p;
  };
  const start = async (p: Page, id: string) => {
    await p.locator(`.d-ico[data-id="${id}"], #dock [data-id="${id}"]`).first().click();
    await p.waitForSelector(`#win-${id.replace(':', '-')}:not(.off)`);
    if (id === 'tool:calculator') await p.frameLocator(`${CALC} iframe`).locator('#out').waitFor();
  };
  const box = async (p: Page, sel = CALC) => (await p.locator(sel).boundingBox())!;
  const sides = async (p: Page, sel = CALC) => {
    const b = await box(p, sel);
    return [b.x, b.y, b.x + b.width, b.y + b.height];
  };
  const kept = () => JSON.parse(fs.readFileSync(path.join(k.home, '.one', 'osdesk.json'), 'utf8')).layout;
  const until = async (f: () => unknown, what: string) => {
    for (const end = Date.now() + 8000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await f()) return;
    assert.fail(`never: ${what}`);
  };
  /** Where a grip is taken: the middle of an edge, 4 px outside it, or a corner. */
  const spot = async (p: Page, how: string, sel = CALC) => {
    const b = await box(p, sel);
    const x = how.includes('w') ? b.x - 4 : how.includes('e') ? b.x + b.width + 4 : b.x + b.width / 2;
    const y = how.includes('n') ? b.y - 4 : how.includes('s') ? b.y + b.height + 4 : b.y + b.height / 2;
    return [x, y] as const;
  };
  const drag = async (p: Page, how: string, dx: number, dy: number, sel = CALC, release = true) => {
    const [x, y] = await spot(p, how, sel);
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.waitForTimeout(30); // no hand is faster; the browser is told of the capture meanwhile
    await p.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
    await p.mouse.move(x + dx, y + dy, { steps: 4 });
    if (release) await p.mouse.up();
  };
  const own = async (p: Page, sel = CALC) => {
    if (await p.locator(`${sel} [data-win="own"]`).isVisible()) await p.click(`${sel} [data-win="own"]`);
  };
  const near = (a: number[], b: number[]) => assert.ok(a.every((v, i) => Math.abs(v - b[i]!) <= 1), JSON.stringify([a, b]));

  test('every edge and corner, over the app’s own page too; the opposite side stays, the page is not loaded again', async () => {
    const p = await open();
    await p.frameLocator(`${CALC} iframe`).locator('body').evaluate((b) => ((b.ownerDocument.defaultView as any).__same = true));
    const f = p.frameLocator(`${CALC} iframe`);
    await f.getByRole('button', { name: '7', exact: true }).click();
    for (const how of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) for (const by of [60, -70]) {
      await own(p);
      const [l, t, r, b] = await sides(p) as [number, number, number, number];
      const [dx, dy] = [how.includes('w') ? -by : by, how.includes('n') ? -Math.min(by, 60) : by];
      const at = await spot(p, how);
      assert.equal(await p.evaluate(([x, y]) => (document.elementFromPoint(x!, y!) as any)?.dataset.rs, at), how, `${how}: there is a grip`);
      await drag(p, how, dx, dy);
      near(await sides(p), [how.includes('w') ? l + dx : l, how.includes('n') ? t + dy : t, how.includes('e') ? r + dx : r, how.includes('s') ? b + dy : b]);
    }
    assert.equal(await f.locator('#out').textContent(), '7');
    assert.equal(await f.locator('body').evaluate((x) => (x.ownerDocument.defaultView as any).__same), true, 'the same page all along');
    assert.equal(await p.locator('.pull-shield').count(), 0);
    await own(p);
    assert.deepEqual([(await box(p)).width, (await box(p)).height], [360, 560 + TITLE]);
    assert.deepEqual(k.errors, []);
  });

  test('the grips lie on no button and no scroll bar, and a click on one changes nothing', async () => {
    const p = await open(undefined, 'files');
    const w = '#win-files';
    const b = await box(p, w);
    for (let x = b.x + 1; x < b.x + b.width - 1; x += 7) for (const y of [b.y + 8, b.y + 30, b.y + b.height - 8]) assert.equal(await p.evaluate(([u, v]) => !!document.elementFromPoint(u!, v!)?.closest('.rs'), [x, y]), false, `${x} ${y}`);
    for (let y = b.y + 16; y < b.y + b.height - 14; y += 11) for (const x of [b.x + 1, b.x + b.width - 1]) assert.equal(await p.evaluate(([u, v]) => !!document.elementFromPoint(u!, v!)?.closest('.rs'), [x, y]), false, `${x} ${y}`);
    await p.mouse.click(...(await spot(p, 'se', w)));
    assert.deepEqual(await box(p, w), b);
    assert.equal(await p.locator(`${w} [data-win="own"]`).isHidden(), true);
  });

  test('kept: closed and opened, after a reload and a restart; Kriya’s size afterwards is the newer one, and back', async () => {
    let p = await open();
    await drag(p, 'se', 120, 70);
    const was = await box(p);
    assert.deepEqual([was.width, was.height], [480, 630 + TITLE]);
    await until(() => kept().wins['tool:calculator']?.width === 480, 'kept');
    await p.click(`${CALC} [data-win="close"]`);
    await start(p, 'tool:calculator');
    assert.deepEqual(await box(p), was, 'closed and opened');
    await p.reload();
    await p.waitForSelector('.wg');
    if (!(await p.locator(CALC).isVisible().catch(() => false))) await start(p, 'tool:calculator');
    assert.deepEqual(await box(p), was, 'after a reload');
    await p.close();
    await k.restart();
    p = await open();
    assert.deepEqual(await box(p), was, 'after a restart');

    const set = (a: object) => k.master('app_window', { app: 'calculator', ...a });
    assert.deepEqual(await set({}), { app: 'Calculator', size: { width: 480, height: 630 }, own_size: { width: 360, height: 560 }, fills: false }, 'Kriya sees what the person did');
    await set({ width: 700, height: 500 });
    await until(async () => (await box(p)).width === 700, 'Kriya’s size, at once');
    assert.equal((await box(p)).height, 500 + TITLE);
    await drag(p, 'e', -100, 0);
    assert.equal((await box(p)).width, 600, 'and pulled again');
    await until(() => kept().wins['tool:calculator']?.width === 600, 'kept');
    assert.match(JSON.stringify(await set({ width: 5, height: 5 })), /Whole numbers/);
    // The other way Kriya has: the app itself says another size.
    const file = path.join(k.home, 'tools', 'calculator', 'manifest.json');
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...m, window: { width: 420, height: 520 } }));
    await k.master('reload_tools', {});
    await until(async () => (await box(p)).width === 420, 'the app’s new size is newer than the pulled one');
    assert.equal(await p.locator(`${CALC} [data-win="own"]`).isHidden(), true);
    fs.writeFileSync(file, JSON.stringify(m));
    await k.master('reload_tools', {});
    await until(async () => (await box(p)).width !== 420, 'and back');
    await set({ own: true });
    await until(async () => (await box(p)).width === 360, 'its own size');
    assert.deepEqual(k.errors, []);
  });

  test('the smallest, the screen, the bar of apps; a smaller screen makes it fit and a larger one gives it back', async () => {
    const p = await open();
    await drag(p, 'nw', 900, 900);
    assert.deepEqual([(await box(p)).width, (await box(p)).height], [280, 200 + TITLE]);
    await own(p);
    await p.locator('#kriya [data-form="left"]').click();
    await drag(p, 'se', 2000, 2000);
    await drag(p, 'nw', -2000, -2000);
    const [w, a, dock] = [await box(p), await box(p, '#wins'), await box(p, '.dock')];
    assert.ok(w.x >= a.x && w.x + w.width <= a.x + a.width && w.y + w.height <= dock.y, JSON.stringify([w, a, dock]));
    await p.locator('#kriya [data-form="float"]').click();
    await own(p);
    await drag(p, 'sw', -300, 60);
    const big = await box(p);
    await p.setViewportSize({ width: 800, height: 600 });
    await until(async () => (await box(p)).height < 560, 'smaller');
    const [s, sa] = [await box(p), await box(p, '#wins')];
    assert.ok(s.x >= sa.x && s.x + s.width <= sa.x + sa.width && s.y + s.height <= sa.y + sa.height + 1, JSON.stringify([s, sa]));
    await p.setViewportSize({ width: 1440, height: 900 });
    await until(async () => JSON.stringify(await box(p)) === JSON.stringify(big), 'as it was');
    await own(p);
  });

  test('Kriya’s window left, right and small: a pull ends at it, and nothing jumps when it is let go', async () => {
    const p = await open();
    for (const form of ['left', 'right', 'float']) {
      await p.locator(`#kriya [data-form="${form}"]`).click();
      await until(async () => (await p.evaluate(() => document.querySelector('#area')!.clientWidth < innerWidth)) === (form !== 'float'), form);
      await own(p);
      for (const how of ['e', 'w', 'se']) {
        await drag(p, how, how === 'w' ? -900 : 900, 0, CALC, false);
        await p.waitForTimeout(60);
        const held = await box(p);
        await p.mouse.up();
        assert.deepEqual(await box(p), held, `${form} ${how}: no jump`);
        const her = await box(p, '#kriya');
        assert.ok(held.x >= her.x + her.width || held.x + held.width <= her.x || held.y >= her.y + her.height, `${form} ${how}: ${JSON.stringify([held, her])}`);
        await own(p);
      }
    }
  });

  test('Escape and a lost pointer put it back; the keyboard returns to the app', async () => {
    const p = await open();
    await p.frameLocator(`${CALC} iframe`).getByRole('button', { name: '7', exact: true }).click();
    const was = await box(p);
    await drag(p, 'se', 100, 50, CALC, false);
    await until(async () => (await box(p)).width === was.width + 100, 'pulled');
    await p.keyboard.press('Escape');
    assert.deepEqual(await box(p), was);
    assert.equal(await p.evaluate(() => document.activeElement?.tagName), 'IFRAME');
    await p.mouse.move(700, 300);
    await p.mouse.up();
    assert.deepEqual(await box(p), was, 'the pointer means nothing any more');
    await drag(p, 'e', 100, 0, CALC, false);
    await p.evaluate(() => document.querySelector('#win-tool-calculator .rs-e')!.releasePointerCapture(1));
    await p.waitForTimeout(50);
    assert.deepEqual(await box(p), was);
    await p.mouse.up();
    assert.equal(await p.locator('.pull-shield').count(), 0);
    await drag(p, 'e', 50, 0);
    assert.equal((await box(p)).width, was.width + 50, 'and it can be pulled again');
    await own(p);
  });

  test('with a finger', async () => {
    const p = await open({ width: 1180, height: 820 });
    const c = await k.ctx.newCDPSession(p);
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    const was = await box(p);
    const [x, y] = await spot(p, 'sw');
    const touch = (type: string, at?: number[]) => c.send('Input.dispatchTouchEvent', { type: type as any, touchPoints: at ? [{ x: at[0]!, y: at[1]! }] : [] });
    await touch('touchStart', [x, y]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [x - i * 10, y + i * 5]);
    await touch('touchEnd');
    await until(async () => (await box(p)).width === was.width + 80, 'wider');
    assert.equal((await box(p)).height, was.height + 40);
    await touch('touchStart', [x - 80, y + 40]);
    await touch('touchMove', [x - 160, y + 40]);
    await touch('touchCancel');
    await until(async () => (await box(p)).width === was.width + 80, 'a touch that is taken away changes nothing');
    await own(p);
  });

  test('a window that fills: pulled, it stops filling and goes with the pointer; the button fills again; its own size is to fill', async () => {
    const p = await open(undefined, 'sheet');
    const w = '#win-sheet';
    const [l, t, r, b] = await sides(p, w) as [number, number, number, number];
    await p.frameLocator(`${w} iframe`).locator('canvas, table, [role="grid"]').first().waitFor();
    await drag(p, 'e', -500, 0, w);
    near(await sides(p, w), [l, t, r - 500, b]);
    await p.click(`${w} [data-win="fill"]`);
    near(await sides(p, w), [l, t, r, b]);
    await p.click(`${w} [data-win="fill"]`);
    near(await sides(p, w), [l, t, r - 500, b]);
    await own(p, w);
    near(await sides(p, w), [l, t, r, b]);
    assert.deepEqual([kept().fill.sheet, await p.locator(`${w} [data-win="own"]`).isHidden()], [undefined, true]);
  });

  test('by the keys on the corner, with a name and what it is now', async () => {
    const p = await open();
    const g = p.getByRole('button', { name: 'Size of Calculator' });
    await g.focus();
    const was = await box(p);
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'Shift+ArrowLeft']) await p.keyboard.press(key);
    let b = await box(p);
    assert.deepEqual([b.width, b.height], [was.width + 36, was.height + 20]);
    assert.equal(await p.locator('#win-says').textContent(), 'Calculator: 396 wide, 580 high');
    for (let i = 0; i < 12; i++) await p.keyboard.press('ArrowLeft');
    b = await box(p);
    assert.equal(b.width, 280);
    await p.keyboard.press('Home');
    assert.deepEqual(await box(p), was);
    assert.equal(await p.evaluate(() => document.activeElement?.className), 'rs rs-se');
  });

  test('a phone: no grips', async () => {
    const p = await k.ctx.newPage();
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(`${k.base}/universe`);
    if (await p.locator('#gone').isVisible()) await p.click('#gone-here');
    await p.locator('#tabs [data-tab-to="desk"]').click();
    await p.locator('.d-ico[data-id="files"]').click();
    await p.locator('#win-files .osp').waitFor();
    assert.equal(await p.locator('.rs:visible').count(), 0);
    assert.equal((await box(p, '#win-files')).width, 390);
    assert.deepEqual(k.errors, []);
  });
});

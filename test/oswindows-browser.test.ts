import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium } from './fixtures.ts';
import { kriyaOne } from './universe-one.ts';

// Several apps on the screen at once, in a whole throwaway Kriya One: moved by their title bars, one in front of the other,
// an app's own page too; put away and brought back; on a phone still one at a time.

const FIX = path.join(import.meta.dirname, 'fixtures', 'calculator');
const CALC = '#win-tool-calculator';

describe('Several windows in the OS view', { skip: needsChromium }, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => {
    k = await kriyaOne({ on: true, engine: true, prepare: (home) => fs.cpSync(FIX, path.join(home, 'tools', 'calculator'), { recursive: true }) });
  });
  after(async () => void (await k?.close()));
  afterEach(async () => {
    await Promise.all(k.ctx.pages().map((p) => p.close()));
    await new Promise((r) => setTimeout(r, 200)); // a page's last save goes out while it closes
    const f = path.join(k.home, '.one', 'osdesk.json');
    const l = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).layout : {};
    for (const id of Object.keys({ ...l.wins, ...l.fill })) await k.master('app_window', { app: id.replace('tool:', ''), own: true });
  });
  const sel = (id: string) => `#win-${id.replace(':', '-')}`;
  const start = async (p: Page, ...ids: string[]) => {
    for (const id of ids) {
      await p.locator(`#dock [data-id="${id}"]`).or(p.locator(`.d-ico[data-id="${id}"]`)).first().evaluate((b: any) => b.click());
      await p.waitForSelector(`${sel(id)}:not(.off)`);
      if (id === 'tool:calculator') await p.frameLocator(`${CALC} iframe`).locator('#out').waitFor();
    }
  };
  const open = async (ids: string[] = [], size = { width: 1920, height: 1080 }) => {
    const p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(String(e)));
    await p.setViewportSize(size);
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('.wg', { state: 'attached' });
    await start(p, ...ids);
    return p;
  };
  const box = async (p: Page, id: string) => (await p.locator(sel(id)).boundingBox())!;
  const seen = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('.win:not(.off)')].sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex)).map((w) => w.id.slice(4)));
  const front = (p: Page) => p.evaluate(() => document.querySelector('.win.front')?.id.slice(4) ?? null);
  const inFront = (p: Page, id: string) => p.waitForFunction((x) => document.querySelector('.win.front')?.id === x, sel(id).slice(1));
  /** Its title bar, right of the name: no button is there. */
  const bar = async (p: Page, id: string) => {
    const b = await box(p, id);
    return [b.x + b.width / 2 - 10, b.y + 22] as const;
  };
  const move = async (p: Page, id: string, dx: number, dy: number, release = true) => {
    const [x, y] = await bar(p, id);
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.waitForTimeout(30);
    await p.mouse.move(x + dx, y + dy, { steps: 8 });
    if (release) await p.mouse.up();
  };
  const area = (p: Page) => p.evaluate(() => { const r = document.querySelector('#wins')!.getBoundingClientRect(); return { x: r.x, y: r.y, r: r.right, b: r.bottom }; });
  const insideArea = async (p: Page, id: string) => {
    const [b, a] = [await box(p, id), await area(p)];
    assert.ok(b.x >= a.x && b.y >= a.y && b.x + b.width <= a.r + 1 && b.y + b.height <= a.b + 1, `${id} ${JSON.stringify([b, a])}`);
  };
  const until = async (f: () => unknown, what: string) => {
    for (const end = Date.now() + 8000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await f()) return;
    assert.fail(`never: ${what}`);
  };
  const kept = () => JSON.parse(fs.readFileSync(path.join(k.home, '.one', 'osdesk.json'), 'utf8')).layout;

  test('two to five stay on the screen, no two at the same place; a dock icon only brings one to the front', async () => {
    const p = await open();
    const ids = ['tool:calculator', 'files', 'settings', 'workforce', 'whiteboard'];
    for (const [i, id] of ids.entries()) {
      await start(p, id);
      assert.equal((await seen(p)).length, i + 1);
      assert.equal(await front(p), sel(id).slice(5));
      const all = await Promise.all(ids.slice(0, i + 1).map((x) => box(p, x)));
      for (const a of all) for (const b of all) if (a !== b) assert.ok(Math.abs(a.x - b.x) >= 20 || Math.abs(a.y - b.y) >= 20, JSON.stringify(all));
      for (const x of ids.slice(0, i + 1)) await insideArea(p, x);
    }
    const at = await box(p, 'files');
    await start(p, 'files');
    assert.deepEqual((await seen(p))[0], 'files');
    assert.equal((await seen(p)).length, 5);
    assert.deepEqual(await box(p, 'files'), at, 'it stays where it is');
    assert.match((await p.getAttribute('#dock [data-id="files"]', 'aria-label'))!, /in front/);
    assert.deepEqual(k.errors, []);
  });

  test('moved by its title bar, over other pages; its buttons still work; it never leaves the area', async () => {
    const p = await open(['files', 'tool:calculator']);
    await p.frameLocator(`${CALC} iframe`).locator('body').evaluate((b) => ((b.ownerDocument.defaultView as any).__same = true));
    const a = await box(p, 'tool:calculator');
    const f = await box(p, 'files');
    const [dx, dy] = [Math.round(f.x + 200 - a.x), 40];
    await move(p, 'tool:calculator', dx, dy);
    const b = await box(p, 'tool:calculator');
    assert.ok(Math.abs(b.x - a.x - dx) <= 1 && Math.abs(b.width - a.width) <= 1, JSON.stringify([a, b, dx]));
    for (const [x, y] of [[-3000, -3000], [3000, 3000], [-3000, 3000], [3000, -3000]] as const) {
      await move(p, 'tool:calculator', x, y);
      await insideArea(p, 'tool:calculator');
    }
    assert.equal(await p.frameLocator(`${CALC} iframe`).locator('body').evaluate((x) => (x.ownerDocument.defaultView as any).__same), true);
    // Escape: back to where it was.
    const c = await box(p, 'tool:calculator');
    await move(p, 'tool:calculator', -300, 100, false);
    await p.keyboard.press('Escape');
    await p.mouse.up();
    assert.deepEqual(await box(p, 'tool:calculator'), c);
    await p.click(`${CALC} [data-win="min"]`);
    assert.deepEqual(await seen(p), ['files']);
  });

  test('a press anywhere brings a window to the front, also inside an app’s own page and from one page to another', async () => {
    const p = await open(['tool:calculator']);
    for (const [id, dx] of [['sheet', -600], ['document', 700]] as const) {
      await start(p, id);
      await p.click(`${sel(id)} [data-win="fill"]`);
      await move(p, id, dx, 200);
    }
    await move(p, 'document', 300, 100);
    let pressed = 0;
    /** A point of its page that no other window covers. */
    const bare = (id: string) => p.evaluate((s) => {
      const f = document.querySelector(`${s} iframe`)!;
      const r = f.getBoundingClientRect();
      for (let y = r.bottom - 30; y > r.top; y -= 20) for (let x = r.left + 20; x < r.right; x += 20) if (document.elementFromPoint(x, y) === f) return [x, y] as const;
      return null;
    }, sel(id));
    for (const id of ['tool:calculator', 'document', 'sheet', 'document', 'tool:calculator', 'sheet']) {
      const at = await bare(id);
      if (!at) {
        await start(p, id);
        continue;
      }
      await p.mouse.click(...at);
      pressed++;
      await inFront(p, id);
    }
    assert.ok(pressed >= 4, `pressed inside ${pressed} pages`);
    // The keyboard too: a button in a window behind.
    await p.locator(`${CALC} [data-win="min"]`).focus();
    await inFront(p, 'tool:calculator');
    // Not by colour alone: a mark at its top, a bold name.
    const look = (id: string) => p.evaluate((s) => [getComputedStyle(document.querySelector(`${s} .win-name`)!).fontWeight, getComputedStyle(document.querySelector(`${s} .win-top`)!, '::before').content], sel(id));
    assert.notDeepEqual(await look('tool:calculator'), await look('sheet'));
    assert.deepEqual(k.errors, []);
  });

  test('a filled window taken at its title bar gets its own size under the pointer; twice pressed it fills and back', async () => {
    const p = await open(['sheet']);
    const full = await box(p, 'sheet');
    await move(p, 'sheet', 100, 60);
    const b = await box(p, 'sheet');
    assert.ok(b.width < full.width - 200, JSON.stringify([full, b]));
    await until(() => kept().fill.sheet === false, 'kept');
    const [x, y] = await bar(p, 'sheet');
    await p.mouse.dblclick(x, y);
    assert.deepEqual(await box(p, 'sheet'), full);
    await p.mouse.dblclick(...(await bar(p, 'sheet')));
    assert.deepEqual(await box(p, 'sheet'), b);
  });

  test('its place is kept: closed and opened, after a reload and a restart; a size from Kriya is the same record', async () => {
    let p = await open(['tool:calculator']);
    await move(p, 'tool:calculator', -420, 90);
    const was = await box(p, 'tool:calculator');
    await until(() => kept().wins?.['tool:calculator']?.cx !== undefined, 'kept');
    await p.click(`${CALC} [data-win="close"]`);
    await start(p, 'tool:calculator');
    assert.deepEqual(await box(p, 'tool:calculator'), was);
    await p.reload();
    await p.waitForSelector('.wg');
    await start(p, 'tool:calculator');
    assert.deepEqual(await box(p, 'tool:calculator'), was);
    await k.master('app_window', { app: 'calculator', width: 500, height: 500 });
    await p.waitForFunction((s) => document.querySelector(s)!.getBoundingClientRect().width === 500, CALC);
    const b = await box(p, 'tool:calculator');
    assert.ok(Math.abs(b.x + 250 - was.x - was.width / 2) <= 2, 'still around the same middle');
    await p.close();
    await k.restart();
    p = await open(['tool:calculator']);
    assert.deepEqual(await box(p, 'tool:calculator'), b);
  });

  test('a smaller screen: every title bar can still be reached, and back they are where they were', async () => {
    const p = await open(['files', 'tool:calculator', 'settings']);
    await move(p, 'tool:calculator', 2000, 900);
    await move(p, 'files', -2000, 900);
    const was = await Promise.all(['files', 'tool:calculator', 'settings'].map((x) => box(p, x)));
    for (const size of [{ width: 1100, height: 700 }, { width: 860, height: 560 }]) {
      await p.setViewportSize(size);
      await p.waitForTimeout(300);
      for (const id of ['files', 'tool:calculator', 'settings']) await insideArea(p, id);
    }
    await p.setViewportSize({ width: 1920, height: 1080 });
    await p.waitForTimeout(300);
    assert.deepEqual(await Promise.all(['files', 'tool:calculator', 'settings'].map((x) => box(p, x))), was);
  });

  test('Show desktop puts all of them away and brings all back in their order; minimise, close and the next in front', async () => {
    const p = await open(['files', 'settings', 'tool:calculator']);
    const [order, at] = [await seen(p), await box(p, 'files')];
    assert.deepEqual(order, ['tool-calculator', 'settings', 'files']);
    await p.locator('#dock [data-id="desk"]').click();
    assert.deepEqual(await seen(p), []);
    assert.equal(await p.getAttribute('#dock [data-id="desk"]', 'aria-label'), 'Back to 3 windows');
    await p.locator('#dock [data-id="desk"]').click();
    assert.deepEqual(await seen(p), order);
    assert.deepEqual(await box(p, 'files'), at);
    await p.click(`${CALC} [data-win="min"]`);
    assert.equal(await front(p), 'settings');
    assert.match((await p.getAttribute('#dock [data-id="tool:calculator"]', 'aria-label'))!, /minimised/);
    await start(p, 'tool:calculator');
    await p.click(`${CALC} [data-win="close"]`);
    assert.deepEqual(await seen(p), ['settings', 'files']);
  });

  test('the windows come back after a restart of Kriya: their order, their places, the minimised ones too', async () => {
    const p = await open(['files', 'settings', 'tool:calculator']);
    await p.click('#win-settings [data-win="min"]', { force: true }).catch(() => {});
    await p.evaluate(() => document.querySelector<HTMLElement>('#win-settings:not(.off) [data-win="min"]')?.click());
    const [order, at] = [await seen(p), await Promise.all(['files', 'tool:calculator'].map((x) => box(p, x)))];
    await p.evaluate(() => ((window as any).__old = true));
    await k.restart();
    await p.waitForFunction(() => !(window as any).__old && document.querySelectorAll('.win:not(.off)').length === 2, null, { timeout: 30_000 });
    assert.deepEqual(await seen(p), order);
    assert.deepEqual(await Promise.all(['files', 'tool:calculator'].map((x) => box(p, x))), at);
    assert.match((await p.getAttribute('#dock [data-id="settings"]', 'aria-label'))!, /minimised/);
  });

  test('by the keys: the window’s menu, moving with the arrows, Escape goes back; what happened is said', async () => {
    const p = await open(['files', 'tool:calculator']);
    const menu = p.locator(`${CALC} [data-win="menu"]`);
    assert.match((await menu.getAttribute('aria-label'))!, /window menu/);
    const a = await box(p, 'tool:calculator');
    const go = async () => {
      await menu.focus();
      await p.keyboard.press('Enter');
      await p.getByRole('menuitem', { name: 'Move with the arrow keys' }).press('Enter');
    };
    await go();
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowLeft', 'Shift+ArrowLeft']) await p.keyboard.press(key);
    await p.keyboard.press('Enter');
    const b = await box(p, 'tool:calculator');
    assert.ok(Math.abs(b.x - a.x + 24) <= 1 && Math.abs(b.y - a.y - 40) <= 1, JSON.stringify([a, b]));
    assert.match((await p.textContent('#win-says'))!, /from the left/);
    await go();
    await p.keyboard.press('ArrowLeft');
    await p.keyboard.press('Escape');
    assert.deepEqual(await box(p, 'tool:calculator'), b);
  });

  test('Kriya’s window at the left, the right and floating: the title bar buttons of every window are free', async () => {
    const p = await open(['files', 'settings', 'tool:calculator'], { width: 1440, height: 900 });
    for (const to of ['left', 'right', 'float']) {
      await p.evaluate((f) => document.querySelector<HTMLElement>(`#kriya [data-form="${f}"]`)!.click(), to);
      await p.waitForTimeout(300);
      const her = (await p.locator('#kriya').boundingBox())!;
      for (const id of ['files', 'settings', 'tool:calculator']) {
        const b = await p.locator(`${sel(id)} [data-win="close"]`).boundingBox();
        assert.ok(b!.x >= her.x + her.width || b!.x + b!.width <= her.x || b!.y >= her.y + her.height || b!.y + b!.height <= her.y, `${to} ${id} ${JSON.stringify([b, her])}`);
      }
    }
  });

  test('an app Kriya shows comes to the front, the others stay; the one behind keeps its page', async () => {
    const p = await open(['tool:calculator', 'files']);
    const f = p.frameLocator(`${CALC} iframe`);
    await f.locator('body').evaluate((b) => ((b.ownerDocument.defaultView as any).__same = true));
    await k.master('app_show', { app: 'settings' });
    await inFront(p, 'settings');
    assert.deepEqual((await seen(p)).sort(), ['files', 'settings', 'tool-calculator']);
    await k.master('app_show', { app: 'tool', tab: 'calculator' });
    await inFront(p, 'tool:calculator');
    assert.equal(await f.locator('body').evaluate((b) => (b.ownerDocument.defaultView as any).__same), true);
  });

  test('a narrow window: AI Workforce shows one column with a way back, as on a phone; wide again both', async () => {
    const p = await open(['workforce']);
    await p.locator('#win-workforce .w-row').first().waitFor();
    const both = () => p.evaluate(() => ['.osp-list', '.osp-main'].map((s) => !!document.querySelector<HTMLElement>(`#win-workforce ${s}`)!.offsetWidth));
    assert.deepEqual(await both(), [true, true]);
    await k.master('app_window', { app: 'workforce', width: 420, height: 560 });
    await p.locator('#win-workforce .osp.phone').waitFor();
    assert.equal((await both()).filter(Boolean).length, 1);
    if ((await both())[1]) await p.locator('#win-workforce .osp-back').click();
    assert.deepEqual(await both(), [true, false]);
    await k.master('app_window', { app: 'workforce', width: 900, height: 560 });
    await p.locator('#win-workforce .osp:not(.phone)').waitFor();
    assert.deepEqual(await both(), [true, true]);
  });

  test('with a finger: moved by the title bar', async () => {
    const p = await open(['tool:calculator']);
    const a = await box(p, 'tool:calculator');
    const [x, y] = await bar(p, 'tool:calculator');
    const c = await k.ctx.newCDPSession(p);
    const touch = (type: string, n: number) => c.send('Input.dispatchTouchEvent', { type: type as any, touchPoints: type === 'touchEnd' ? [] : [{ x: x - n * 30, y: y + n * 10 }] });
    await touch('touchStart', 0);
    for (let n = 1; n <= 10; n++) await touch('touchMove', n);
    await touch('touchEnd', 0);
    await until(async () => (await box(p, 'tool:calculator')).x < a.x - 200, 'moved');
    const b = await box(p, 'tool:calculator');
    assert.ok(Math.abs(b.x - a.x + 300) <= 1, JSON.stringify([a, b]));
  });

  test('a phone: one app at a time, over the whole screen, nothing to move; wide again they are all there', async () => {
    const p = await open(['files', 'tool:calculator']);
    const was = await seen(p);
    await p.setViewportSize({ width: 390, height: 844 });
    await p.waitForSelector(':root[data-phone]', { state: 'attached' });
    await p.waitForFunction(() => document.querySelectorAll('.win:not(.off)').length === 1);
    assert.equal((await box(p, 'tool:calculator')).width, 390);
    assert.equal(await p.locator(`${CALC} [data-win="min"]`).isVisible(), false);
    await p.setViewportSize({ width: 1920, height: 1080 });
    await p.waitForFunction(() => document.querySelectorAll('.win:not(.off)').length === 2);
    assert.deepEqual(await seen(p), was);
    assert.deepEqual(k.errors, []);
  });
});

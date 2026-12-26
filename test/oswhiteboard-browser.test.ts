import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// Whiteboard in the OS view is Classic's own canvas in a window (web/app/canvasplace.js): each action of its head next
// to Classic's, the computed styles, many tabs on a phone, review mode; and what has a window of its own stays out.
const root = path.resolve(import.meta.dirname, '..');
const html = (t: string) => `<!doctype html><title>${t}</title><h1>${t}</h1><input id="typed">`;

describe('Whiteboard is Classic’s canvas', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let c: Page;
  let p: Page;
  let lamp = '';
  const until = async (f: () => Promise<boolean>, what: string, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 60))) if (await f().catch(() => false)) return;
    assert.fail(`never: ${what}`);
  };
  const api = (at: string, body?: unknown): Promise<any> => c.evaluate(async ([u, b]) => (await (await import('/ui/panelauth.js' as any)).panelFetch(u, b === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json(), [at, body] as const);
  const show = async (title: string, more = {}) => {
    const r = await k.agent('canvas_show', { title, html: html(title), ...more });
    assert.ok(r.item_id, JSON.stringify(r));
    return r.item_id as string;
  };
  const items = async () => (await api('/api/state')).canvas as { items: any[]; focus: string | null; review: any };
  const tabs = (x: Page) => x.locator('#item-tabs > button .t').allTextContents();
  const active = (x: Page) => x.locator('#item-tabs > button.active .t').textContent();
  const tab = (x: Page, t: string) => x.locator('#item-tabs > button', { hasText: t });
  const both = [() => c, () => p] as const;
  const openBoard = async (x: Page) => {
    await x.evaluate(() => document.querySelector<HTMLElement>('[data-id="whiteboard"]')!.click());
    await x.waitForSelector('.wbx .tabs');
  };
  const shot = async (x: Page, name: string) => void (process.env.UNIVERSE_SHOTS && (await x.screenshot({ path: `${process.env.UNIVERSE_SHOTS}/${name}.png` })));

  before(async () => {
    k = await kriyaOne({ on: true, engine: true, testApps: false, prepare: (home: string) => fs.cpSync(path.join(root, 'test/fixtures/calculator'), path.join(home, 'tools', 'calculator'), { recursive: true }) });
    lamp = await show('Lamp plan', { lifecycle: 'permanent' });
    await show('Mood', { lifecycle: 'temporary' });
    await show('Budget');
    await show('Lamp plan', { item_id: lamp, html: html('Lamp two'), note: 'bigger' });
    [c, p] = [await k.ctx.newPage(), await k.ctx.newPage()];
    for (const x of [c, p]) {
      x.on('pageerror', (e) => k.errors.push(e.message));
      await x.emulateMedia({ reducedMotion: 'reduce' });
      await x.setViewportSize({ width: 1440, height: 900 });
    }
    await c.goto(`${k.base}/`);
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('#kriya textarea');
    await openBoard(p);
    for (const x of [c, p]) await x.waitForSelector('.item-bar');
  });
  after(async () => void (await k?.close()));

  test('the same markup and the same computed styles, light and dark', async () => {
    const LOOK = ['color', 'background-color', 'border-bottom-color', 'border-bottom-width', 'border-right-width', 'border-top-left-radius', 'font-size', 'font-weight', 'font-family', 'line-height', 'letter-spacing', 'padding', 'margin', 'gap', 'display', 'height', 'min-height', 'align-items', 'opacity', 'box-shadow', 'white-space', 'cursor'];
    const look = (x: Page, sel: string) => x.evaluate(([s, props]) => [...document.querySelectorAll(s as string)].flatMap((r) => [r, ...r.querySelectorAll('*')]).filter((e) => !e.closest('#btn-canvas-fs, #btn-more, svg')).map((e) => `${e.tagName}.${e.getAttribute('class') ?? ''} ${(props as string[]).map((q) => `${q}: ${getComputedStyle(e).getPropertyValue(q)}`).join('; ')}`), [sel, LOOK] as const);
    for (const colorScheme of ['light', 'dark'] as const) {
      for (const x of [c, p]) await x.emulateMedia({ colorScheme, reducedMotion: 'reduce' }), await x.mouse.move(700, 600);
      await p.waitForTimeout(300);
      for (const [name, sel, open] of [['tabs', 'nav.tabs', ''], ['bar', '.item-bar', ''], ['lifecycle', '.lc-pop', '.item-bar .lc-pill'], ['list', '#canvas-drawer', '#btn-canvases'], ['menu', '.lp-menu, .k-menu', '.item-more']] as const) {
        for (const x of [c, p]) if (open) await x.click(open), await x.locator(sel).first().waitFor(), await x.mouse.move(700, 600), await x.waitForTimeout(250);
        const [a, b] = [await look(c, sel), await look(p, sel)];
        assert.ok(a.length > 3, `${name}: ${a.length}`);
        assert.deepEqual(b, a, `${name}, ${colorScheme}`);
        for (const x of [c, p]) if (open) await x.keyboard.press('Escape');
      }
    }
    assert.equal(await p.locator('#btn-canvas-fs').count(), 0); // the window's own button fills the desktop
    assert.equal(await p.locator('#win-whiteboard .win-name').textContent(), 'Whiteboard');
  });

  test('tab, lifecycle, version, Reload, Open, Close, Delete and back: from either side, seen in both', async () => {
    for (const [i, of] of both.entries()) {
      const x = of();
      const other = both[1 - i]!();
      await tab(x, 'Lamp plan').click();
      await until(async () => (await active(other)) === 'Lamp plan', 'the other shows it too');
      await x.click('.item-bar .lc-pill');
      await x.locator('.lc-pop button', { hasText: i ? 'Undecided' : 'Temporary' }).click();
      await until(async () => (await other.locator('.item-bar .lc-pill').getAttribute('data-lifecycle')) === (i ? 'undecided' : 'temporary'), 'the lifecycle');
      await x.keyboard.press('Escape');
      await x.locator('.item-bar select').selectOption('1');
      for (const y of [x, other]) await y.locator('iframe.frame:not([hidden])').last().contentFrame().locator('h1', { hasText: 'Lamp plan' }).waitFor();
      await x.locator('.item-bar select').selectOption('2');
      const page = x.locator('iframe.frame:not([hidden])').last().contentFrame();
      await page.locator('h1', { hasText: 'Lamp two' }).waitFor();
      await page.locator('#typed').fill('gone with a reload');
      await x.click('.item-bar .icon-btn:not(.item-more)');
      await until(async () => (await page.locator('#typed').inputValue()) === '', 'loaded again');
      assert.match((await x.locator('.item-bar .open').getAttribute('href'))!, /canvas/);
      assert.equal(await x.locator('.item-bar .open').getAttribute('target'), '_blank');
      const name = `Short ${i}`;
      const id = await show(name);
      await tab(x, name).locator('.x').click();
      await until(async () => !(await tabs(other)).includes(name), 'closed in both');
      await show(name, { item_id: id });
      await tab(x, name).click();
      await x.locator('.item-more').dispatchEvent('click'); // a notice may lie over it for a moment
      await x.locator('[role^="menuitem"]', { hasText: /^Delete/ }).click();
      const dialog = x.locator('dialog[open], .k-dialog, [role="dialog"], [role="alertdialog"]').last();
      await dialog.locator('button', { hasText: /^Delete/ }).last().click();
      for (const y of [x, other]) await until(async () => !(await tabs(y)).includes(name), 'deleted in both');
      await x.locator('.item-more').dispatchEvent('click'); // a notice may lie over it for a moment
      await x.locator('[role^="menuitem"]', { hasText: 'Recently deleted' }).click();
      await x.locator('#canvas-body button', { hasText: 'Restore' }).first().click();
      await until(async () => (await tabs(other)).includes(name), 'back in both');
      await api(`/api/canvas/${id}/close`, {});
      await tab(x, 'Lamp plan').click();
    }
  });

  test('approvals: the bar on the item decides, as in Classic', async () => {
    for (const of of both) {
      const x = of();
      const asked = await k.master('request_approval', { title: 'Order the lamps?', item_id: lamp });
      assert.ok(!asked.error, JSON.stringify(asked));
      const bar = x.locator('.approval-bar');
      await bar.waitFor();
      await bar.locator('button.primary').click();
      const sure = x.locator('.decide-confirm button.primary');
      if (await sure.isVisible().catch(() => false)) await sure.click();
      await until(async () => !(await api('/api/state')).approvals.some((a: any) => a.status === 'pending'), 'decided');
    }
  });

  test('review mode is one for both; the page is over the desktop, Kriya’s window on it; Escape ends it', async () => {
    await tab(p, 'Lamp plan').click();
    await p.click('#btn-review');
    await c.waitForSelector('body.review');
    await until(async () => { const b = (await p.locator('.wbx iframe.frame:not([hidden])').boundingBox())!; return b.x === 0 && b.y === 0 && b.width === 1440 && b.height === 900; }, 'the whole screen');
    const free = await p.evaluate(() => { const r = document.querySelector('#kriya textarea')!.getBoundingClientRect(); return !!document.elementFromPoint(r.x + 5, r.y + 5)!.closest('#kriya'); });
    assert.ok(free, 'Kriya’s window is on the page');
    await shot(p, 'whiteboard-review');
    // An approval shows over the page and is decided there; what happens is said, as in Classic.
    await k.master('request_approval', { title: 'Paint it blue?', item_id: lamp });
    await p.locator('.wbx .review-approval').waitFor();
    await p.locator('.wbx .review-approval button.primary').click();
    await until(async () => !(await api('/api/state')).approvals.length, 'decided over the page');
    await p.keyboard.press('Alt+PageDown');
    await p.locator('.os-toast', { hasText: 'Mood' }).waitFor();
    await until(async () => (await active(c)) === (await active(p)) && (await active(p)) !== 'Lamp plan', 'the next item in both');
    await p.keyboard.press('Escape');
    await until(async () => !(await items()).review?.on, 'ended');
    await until(async () => (await p.evaluate(() => !document.documentElement.classList.contains('wb-review'))) && (await c.locator('body.review').count()) === 0, 'ended in both');
  });

  test('a page stays loaded behind the others; the keyboard goes through the tabs', async () => {
    await tab(p, 'Lamp plan').click();
    const typed = p.locator('.wbx iframe.frame:not([hidden])').last().contentFrame().locator('#typed');
    await typed.fill('half a sentence');
    await tab(p, 'Lamp plan').focus();
    await p.keyboard.press('ArrowRight');
    await until(async () => (await active(p)) === 'Mood', 'Mood');
    await p.keyboard.press('Home');
    await until(async () => (await active(p)) === 'Lamp plan', 'Lamp plan');
    assert.equal(await typed.inputValue(), 'half a sentence');
  });

  test('an app with a window of its own is not in it, and nothing here touches that app', async () => {
    const before = await tabs(p);
    await tab(p, 'Budget').click();
    // Kriya opens the calculator: its own window comes, the Whiteboard keeps its page, Classic shows it as ever.
    const calc = await k.agent('canvas_open_tool', { tool: 'calculator', lifecycle: 'temporary' });
    assert.ok(calc.item_id, JSON.stringify(calc));
    await p.locator('.win.front[id*="calculator"]').waitFor();
    await until(async () => (await active(c)) === 'Calculator', 'Classic shows it');
    assert.deepEqual(await tabs(p), before);
    assert.equal(await active(p), 'Budget');
    assert.equal((await items()).focus, calc.item_id, 'filtering changes nothing');
    assert.equal(await p.locator('#btn-canvases .cd-count').textContent(), String(before.length));
    assert.equal(await c.locator('#btn-canvases .cd-count').textContent(), String(before.length + 1));
    await openBoard(p);
    await p.click('#btn-canvases');
    assert.equal(await p.locator('.cd-row', { hasText: 'Calculator' }).count(), 0);
    // "Close all temporary" from here: only what is shown here.
    await p.locator('#canvas-drawer button', { hasText: 'Close all temporary' }).click();
    const yes = p.locator('dialog[open] button.primary, .k-dialog button.primary, #canvas-drawer button.danger');
    if (await yes.first().isVisible().catch(() => false)) await yes.first().click();
    await until(async () => !(await tabs(p)).includes('Mood'), 'Mood is closed');
    assert.ok((await items()).items.some((i) => i.id === calc.item_id), 'the calculator is still open');
    assert.ok((await tabs(c)).includes('Calculator'));
    // A click in Classic brings no window here.
    await p.keyboard.press('Escape');
    await tab(c, 'Budget').click();
    await openBoard(p);
    await tab(c, 'Calculator').click();
    await p.waitForTimeout(500);
    assert.equal(await p.locator('.win.front').getAttribute('id'), 'win-whiteboard');
  });

  test('many tabs: the row scrolls sideways on a phone, its buttons stay, a field finds one; narrow windows', async () => {
    for (let i = 1; i <= 12; i++) await show(`Page number ${i}`);
    const phone = await k.ctx.browser()!.newContext({ storageState: await k.ctx.storageState(), viewport: { width: 390, height: 844 }, hasTouch: true });
    const m = await phone.newPage();
    m.on('pageerror', (e) => k.errors.push(e.message));
    await m.goto(`${k.base}/universe`);
    await m.waitForSelector('[data-id="whiteboard"]', { state: 'attached' });
    await openBoard(m);
    await tab(m, 'Page number 12').waitFor();
    const row = await m.locator('#item-tabs').evaluate((e) => ({ over: e.scrollWidth > e.clientWidth * 2, left: e.scrollLeft, x: getComputedStyle(e).overflowX }));
    assert.deepEqual([row.over, row.x], [true, 'auto']);
    await until(async () => { const b = (await m.locator('#item-tabs .active').boundingBox())!; return b.x >= -1 && b.x + b.width <= 391; }, 'the active tab is in view');
    await m.locator('#item-tabs').evaluate((e) => (e.scrollLeft = 0));
    await tab(m, 'Lamp plan').click();
    for (const s of ['#btn-canvases', '#btn-review', '.item-bar .lc-pill', '.item-bar select', '.item-bar .ps-toggle', '.item-bar .open', '.item-more']) {
      const b = (await m.locator(`.wbx ${s}`).boundingBox())!;
      assert.ok(b.x >= 0 && b.x + b.width <= 390, `${s} ${JSON.stringify(b)}`);
    }
    await shot(m, 'whiteboard-phone-many');
    await m.click('#btn-canvases');
    await m.locator('.wb-find').fill('number 7');
    assert.deepEqual(await m.locator('.cd-row:visible .cd-title').allTextContents(), ['Page number 7']);
    await m.locator('.cd-row:visible .cd-title').click();
    await until(async () => (await active(m)) === 'Page number 7', 'found and opened');
    await phone.close();
    await p.click('#gone-here'); // the desk was on the phone: back to this window
    await p.waitForSelector('#kriya textarea');
    await openBoard(p);
    for (const width of [340, 560]) {
      await k.master('app_window', { app: 'whiteboard', width, height: 480 });
      await tab(p, 'Lamp plan').click();
      await until(async () => Math.abs((await p.locator('#win-whiteboard').boundingBox())!.width - width) < 3, `${width} wide`);
      const [w, more] = [(await p.locator('#win-whiteboard').boundingBox())!, (await p.locator('.wbx .item-more').boundingBox())!];
      assert.ok(more.x + more.width <= w.x + w.width, `${width}: ⋯ is on the bar`);
    }
  });

  test('closed and opened again it works as before; no error anywhere', async () => {
    await p.click('#win-whiteboard .win-top [aria-label^="Close"]');
    await until(async () => (await p.locator('.wbx iframe').count()) === 0, 'its pages are gone');
    await openBoard(p);
    await tab(p, 'Budget').click();
    await p.locator('.wbx iframe.frame:not([hidden])').last().contentFrame().locator('h1', { hasText: 'Budget' }).waitFor();
    assert.deepEqual(k.errors, []);
  });
});

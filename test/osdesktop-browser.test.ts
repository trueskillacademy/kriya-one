import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// The OS view's desktop on a whole throwaway Kriya: icons and widgets with its real data, dragging and places after a
// reload, the menu, several apps with Show desktop and back. SHOTS=<folder>: pictures at every desktop size.

describe('The OS view’s desktop', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  const bad: string[] = [];
  const open = async () => {
    const q = await k.page('/universe');
    q.on('console', (m) => m.type() === 'error' && bad.push(m.text()));
    await q.waitForSelector('#icons .d-ico');
    await q.waitForSelector('.wg');
    return q;
  };
  before(async () => {
    k = await kriyaOne({ testApps: false });
    p = await open();
  });
  after(async () => void (await k?.close()));
  const at = (sel: string, q = p) => q.locator(sel).evaluate((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y)]; });
  const drag = async (sel: string, x: number, y: number) => {
    const b = (await p.locator(sel).boundingBox())!;
    const saved = p.waitForResponse((r) => r.url().endsWith('/api/os/desk/layout'));
    await p.mouse.move(b.x + 20, b.y + 20);
    await p.mouse.down();
    await p.mouse.move(x + 20, y + 20, { steps: 6 });
    await p.mouse.up();
    await saved;
  };

  test('icons for the apps that are there; widgets with this Kriya’s own data, and none without a source', async () => {
    assert.deepEqual(await p.locator('.d-ico').evaluateAll((l) => l.map((x: any) => x.dataset.id)), ['files', 'presentation', 'sheet', 'document', 'whiteboard', 'workforce', 'settings']);
    const shown = await p.locator('.wg').evaluateAll((l) => l.map((x: any) => x.dataset.w));
    for (const id of ['clock', 'workers', 'approvals', 'autos']) assert.ok(shown.includes(id), id);
    assert.ok(!shown.includes('playing') && !shown.includes('usage'), String(shown));
    assert.match((await p.textContent('[data-w="workers"]'))!, /Tax research|Build the site/);
    assert.match((await p.textContent('[data-w="approvals"]'))!, /Nothing waits for you/);
  });

  test('dragged icons and widgets stay where they were put, after a reload too; a drag opens nothing; Clean up', async () => {
    const first = await at('[data-id="whiteboard"].d-ico');
    await drag('.d-ico[data-id="whiteboard"]', 500, 300);
    const moved = await at('.d-ico[data-id="whiteboard"]');
    assert.ok(Math.abs(moved[0]! - 500) < 3 && Math.abs(moved[1]! - 300) < 3, String(moved));
    assert.equal(await p.locator('.win').count(), 0, 'nothing opened');
    const wasAutos = await at('[data-w="autos"]');
    await drag('[data-w="autos"]', 720, 60);
    await p.waitForTimeout(100);
    const autos = await at('[data-w="autos"]');
    assert.notDeepEqual(autos, wasAutos);
    await p.close();
    p = await open();
    assert.deepEqual(await at('.d-ico[data-id="whiteboard"]'), moved);
    assert.deepEqual(await at('[data-w="autos"]'), autos);
    await p.mouse.click(620, 560, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Clean up' }).click();
    await p.waitForTimeout(100);
    assert.deepEqual(await at('.d-ico[data-id="whiteboard"]'), first);
    assert.deepEqual(await at('[data-w="autos"]'), wasAutos);
  });

  test('right-click: Add New App and the rest; a widget is made small, removed and added again; the night wallpaper', async () => {
    await p.mouse.click(620, 560, { button: 'right' });
    assert.deepEqual((await p.getByRole('menuitem').allTextContents()).map((t) => t.trim()), ['Add New App', 'Add widget', 'Change wallpaper', 'Clean up', 'Focus: hide the widgets', 'Install as app']);
    await p.keyboard.press('Escape');
    await p.locator('[data-w="workers"]').click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Make it small' }).click();
    await p.waitForSelector('[data-w="workers"].s');
    await p.locator('[data-w="workers"]').click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Remove' }).click();
    assert.equal(await p.locator('[data-w="workers"]').count(), 0);
    await p.mouse.click(620, 560, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Add widget' }).click();
    assert.equal(await p.getByRole('button', { name: /Now playing/ }).count(), 0, 'no source: not offered');
    await p.getByRole('button', { name: 'Workers now: Wide' }).click();
    await p.waitForSelector('[data-w="workers"].m');
    await p.mouse.click(620, 560, { button: 'right' });
    await p.getByRole('menuitem', { name: 'Change wallpaper' }).click();
    await p.locator('.wall-b').last().click();
    await p.waitForFunction(() => (window as any).TSKit.isDark());
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('#area').getAttribute('data-scene'), 'threads');
    await p.evaluate(() => (window as any).TSKit.setMode('light'));
  });

  test('several apps open; Show desktop and back to the same one; Close; Focus is kept', async () => {
    const front = () => p.evaluate(() => document.querySelector('.dock .front')?.getAttribute('data-id') ?? null);
    await p.click('.d-ico[data-id="whiteboard"]');
    await p.waitForSelector('#win-whiteboard:not(.off)');
    await p.click('.dock [data-id="workforce"]');
    await p.locator('#win-workforce .w-row', { hasText: 'Tax research' }).click();
    assert.equal(await front(), 'workforce');
    await p.click('.dock [data-id="desk"]');
    assert.equal(await front(), null);
    await p.waitForSelector('.d-ico[data-id="sheet"]', { state: 'visible' });
    assert.equal(await p.getAttribute('.dock [data-id="desk"]', 'aria-label'), 'Back to 2 windows');
    await p.keyboard.press('Control+Alt+KeyH');
    assert.equal(await front(), 'workforce');
    assert.equal(await p.locator('#win-workforce .w-main h2').first().textContent().then((t) => /Tax research/.test(t!)), true, 'the same place');
    await p.click('#win-workforce [data-win="close"]');
    await p.waitForFunction(() => document.querySelector('.dock .front')?.getAttribute('data-id') === 'whiteboard');
    await p.click('#win-whiteboard [data-win="close"]');
    await p.waitForFunction(() => !document.querySelector('.dock .front'));
    const saved = p.waitForResponse((r) => r.url().endsWith('/api/os/desk/layout'));
    await p.click('#focus');
    await saved;
    assert.ok(await p.locator('[data-w="clock"]').isHidden());
    await p.close();
    p = await k.page('/universe');
    await p.waitForSelector('.wg', { state: 'attached' });
    assert.equal(await p.getAttribute('#focus', 'aria-pressed'), 'true');
    await p.click('#focus');
    assert.deepEqual([k.errors, bad], [[], []]);
  });

  test('the picture at every size, light and dark: nothing wider than the screen', async () => {
    for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080]] as const) for (const mode of ['light', 'dark']) {
      await p.setViewportSize({ width, height });
      await p.evaluate((m) => (window as any).TSKit.setMode(m), mode);
      await p.waitForTimeout(350);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}`);
      if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `desktop-${width}x${height}-${mode}.png`) });
    }
    assert.ok(fs.existsSync(path.join(k.home, '.one', 'osdesk.json')));
  });

  // Last: another page on the same Kriya takes the OS view over from the one above.
  test('a native app on Linux or Windows can be removed from its icon’s menu, one on a Mac not', async () => {
    const app = (id: string, name: string, removable: boolean) => ({ id, kind: 'native', lang: 'web', name, ai: null, glyph: 'box', colour: 'sea', state: 'ready', why: null, step: null, fill: 1, workerId: null, more: null, icon: { made: null, waits: false, drawing: null, note: null }, tool: null, put: null, open: null, ...(removable ? { removable } : {}) });
    const q = await k.ctx.newPage();
    try {
      await q.route('**/api/os/newapp/list', async (r) => {
        const real = await r.fetch();
        await r.fulfill({ response: real, json: { ...(await real.json()), apps: [app('na1', 'Glue timer', true), app('na2', 'Mac timer', false)] } });
      });
      await q.goto(p.url());
      for (const [name, there] of [['Mac timer', 0], ['Glue timer', 1]] as const) {
        await q.locator(`.d-ico[title="${name}"]`).click({ button: 'right' });
        await q.getByRole('menuitem', { name: 'Change icon' }).waitFor();
        assert.equal(await q.getByRole('menuitem', { name: 'Remove app' }).count(), there, name);
        if (!there) await q.keyboard.press('Escape');
      }
      await q.getByRole('menuitem', { name: 'Remove app' }).click();
      await q.getByRole('heading', { name: 'Remove Glue timer?' }).waitFor();
    } finally {
      await q.close();
    }
  });
});

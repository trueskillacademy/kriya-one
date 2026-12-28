import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { BrowserContext, Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// The OS view on a phone, on a whole throwaway Kriya: tabs that keep their state, the home screen, an app over the whole
// tab, long press, the menu. SHOTS=<folder>: pictures at both phone sizes.

describe('The OS view on a phone', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let ctx: BrowserContext;
  let p: Page;
  const bad: string[] = [];
  before(async () => {
    k = await kriyaOne({ on: true, testApps: false });
    ctx = k.ctx;
    p = await ctx.newPage();
    p.on('pageerror', (e) => bad.push(String(e)));
    p.on('console', (m) => m.type() === 'error' && bad.push(m.text()));
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('.wg');
  });
  after(async () => void (await k?.close()));
  const hold = async (sel: string, dx = 0, dy = 0) => {
    await p.locator(sel).click({ trial: true }); // there, in its place, and on top
    const b = (await p.locator(sel).boundingBox())!;
    await p.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy);
    await p.mouse.down();
    await p.waitForSelector('.os-menu');
    await p.mouse.up();
  };

  test('the desktop is a home screen: small widgets, four icons a row, the bar of apps, the tabs', async () => {
    const box = (s: string) => p.locator(s).first().boundingBox();
    const [clock, icon, tabs, dock] = [await box('[data-w="clock"]'), await box('.d-ico'), await box('#tabs'), await box('.dock')];
    assert.ok(icon!.width > 80 && icon!.width < 98, `${icon!.width}`);
    assert.ok(clock!.y < icon!.y || !(await p.locator('.wg.up').count()));
    assert.equal(Math.round(tabs!.y + tabs!.height), 844);
    assert.ok(dock!.y + dock!.height < tabs!.y);
    assert.ok(await p.locator('#kriya .k-ask').first().isHidden(), 'no window of Kriya’s over it');
    assert.ok(await p.locator('#conv .k-ask').first().isHidden(), 'the conversation is the other tab');
    assert.equal(await p.locator('#home').evaluate((h: any) => h.inert), false);
  });

  test('an app fills the tab; both tabs keep their state; Home and the list of open apps', async () => {
    await p.click('.d-ico[data-id="workforce"]');
    await p.locator('#win-workforce .w-row', { hasText: 'Tax research' }).click();
    const w = (await p.locator('#win-workforce').boundingBox())!;
    assert.deepEqual([w.x, w.y, w.width], [0, 0, 390]);
    await p.click('[data-tab-to="kriya"]');
    assert.ok(await p.isVisible('#conv .k-ask textarea'));
    await p.locator('#win-workforce .w-main h2').first().waitFor({ state: 'hidden' });
    await p.fill('#conv .k-ask textarea', 'half a sentence');
    await p.click('[data-tab-to="desk"]');
    assert.match((await p.locator('#win-workforce .w-main h2').first().textContent())!, /Tax research/);
    assert.equal(await p.inputValue('#conv .k-ask textarea'), 'half a sentence');
    await p.click('#win-workforce [data-win="home"]');
    await p.click('.dock [data-id="whiteboard"]');
    await p.click('#win-whiteboard [data-apps]');
    assert.equal(await p.locator('.p-app').count(), 2);
    await p.locator('.p-app', { hasText: 'AI Workforce' }).click();
    assert.equal(await p.getAttribute('.dock .front', 'data-id'), 'workforce');
    await p.click('#win-workforce [data-win="close"]');
    await p.click('#win-whiteboard [data-win="close"]');
    await p.waitForFunction(() => !document.querySelector('.area.apps'));
  });

  test('a long press opens the menu and nothing else; widgets are made small and removed there', async () => {
    await hold('.d-ico[data-id="sheet"]');
    assert.deepEqual((await p.getByRole('menuitem').allTextContents()).map((t) => t.trim()), ['Open']);
    assert.equal(await p.locator('.win:not(.off)').count(), 0, 'lifting the finger is not a tap');
    await p.keyboard.press('Escape');
    await hold('[data-w="workers"]');
    const saved = p.waitForResponse((r) => r.url().endsWith('/api/os/desk/layout'));
    await p.getByRole('menuitem', { name: 'Make it small' }).click();
    await p.waitForSelector('[data-w="workers"].s');
    await saved;
  });

  test('the menu at the top has what the wide top line has; the tab is kept after a reload', async () => {
    await p.click('.strip [data-more]');
    const items = (await p.getByRole('menuitem').allTextContents()).map((t) => t.trim());
    assert.deepEqual(items, ['Add New App', 'Add widget', 'Change wallpaper', 'Focus: hide the widgets', 'Install as app', 'Dark look', 'Settings', 'Switch to Classic']);
    await p.keyboard.press('Escape');
    await p.click('[data-tab-to="kriya"]');
    await p.reload();
    await p.waitForSelector('#conv .k-ask', { state: 'visible' });
    assert.equal(await p.getAttribute('body', 'data-tab'), 'kriya');
    await p.click('[data-tab-to="desk"]');
    await p.setViewportSize({ width: 1280, height: 720 });
    await p.waitForSelector('#kriya > .k-ask', { state: 'visible' });
    assert.ok(await p.isHidden('#tabs'), 'turned wide: the desktop');
    assert.equal(await p.locator('.ph-only').evaluateAll((l) => l.filter((x) => x.getClientRects().length).length), 0, 'nothing of the phone in the wide view');
    assert.deepEqual([k.errors, bad], [[], []]);
  });

  test('both phone sizes, light and dark: nothing wider than the screen', async () => {
    for (const [width, height] of [[390, 844], [360, 740]] as const) for (const mode of ['light', 'dark']) {
      await p.setViewportSize({ width, height });
      await p.evaluate((m) => (window as any).TSKit.setMode(m), mode);
      for (const tab of ['desk', 'kriya']) {
        await p.click(`[data-tab-to="${tab}"]`);
        await p.waitForTimeout(300);
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} ${tab}`);
        if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `phone-${tab}-${width}x${height}-${mode}.png`) });
      }
    }
  });
});

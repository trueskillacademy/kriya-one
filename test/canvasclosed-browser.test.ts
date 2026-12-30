import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { needsChromium as skip } from './fixtures.ts';
import { shell } from './osshell-one.ts';

// CV3: "Recently closed" in the list of canvases, in Classic and in the OS view's Whiteboard (one list, web/app/lifecycle.js):
// one click opens an item again, at the version it had. CLOSED_SHOTS=<folder>: pictures.

describe('Recently closed', { skip }, () => {
  let x: Awaited<ReturnType<typeof shell>>;
  before(async () => void (x = await shell()));
  after(async () => void (await x?.close()));
  const shot = async (p: Page, name: string) => {
    if (!process.env.CLOSED_SHOTS) return;
    for (const mode of ['light', 'dark']) await p.evaluate((m) => (document.documentElement.dataset.theme = m), mode), await p.waitForTimeout(250), await p.screenshot({ path: path.join(process.env.CLOSED_SHOTS, `${name}-${mode}.png`) });
    await p.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  };
  const was = (p: Page) => p.locator('#canvas-drawer .cd-was');
  const active = (p: Page) => p.locator('#item-tabs > button.active');
  const closeTab = (p: Page, title: string) => p.locator('#item-tabs > button', { hasText: title }).locator('.x').click();
  const classic = async (phone = false) => {
    const p = phone ? await x.touch.newPage() : await x.k.page('/');
    if (phone) await p.goto(`${x.k.base}/`);
    else await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForSelector('body:not(.booting)');
    return p;
  };

  test('Classic: a closed tab is in the list at once; one click opens it at the version it had; the keyboard too', async () => {
    const plan = await x.show('Spring plan');
    await x.show('Spring plan', { item_id: plan });
    await x.show('Price list');
    const p = await classic();
    await p.locator('#item-tabs > button', { hasText: 'Spring plan' }).click();
    await p.locator('.item-bar select').selectOption('1');
    await x.until(async () => (await active(p).locator('.v').textContent()) === 'v1', 'version 1');
    await p.click('#btn-canvases');
    await p.locator('#canvas-drawer').waitFor();
    await p.waitForTimeout(300);
    assert.equal(await p.locator('.cd-closed').isVisible(), false, 'nothing closed: no heading');
    // Closed from the list itself: it moves down, the list stays.
    await p.locator('#canvas-drawer .cd-row', { hasText: 'Spring plan' }).locator('.cd-close').click();
    await was(p).filter({ hasText: 'Spring plan' }).waitFor();
    assert.match(await p.locator('.cd-closed').innerText(), /Recently closed/i);
    assert.match(await was(p).first().innerText(), /page · v1 · closed just now/);
    await p.keyboard.press('Escape');
    await closeTab(p, 'Price list');
    await x.until(async () => (await p.locator('#item-tabs > button').count()) === 0, 'both closed');
    await p.click('#btn-canvases');
    await x.until(async () => (await was(p).count()) === 2, 'both listed');
    assert.deepEqual(await was(p).locator('.cd-title').allTextContents(), ['Price list', 'Spring plan'], 'the latest first');
    assert.doesNotMatch(await p.locator('#canvas-drawer').innerText(), /null/);
    await shot(p, 'classic-desktop-closed');
    await was(p).filter({ hasText: 'Spring plan' }).click();
    await x.until(async () => /Spring plan/.test((await active(p).textContent())!), 'it is in front');
    assert.equal(await active(p).locator('.v').textContent(), 'v1');
    assert.equal(await p.locator('#canvas-drawer').count(), 0, 'the list closes');

    await p.click('#btn-canvases');
    await was(p).first().waitFor();
    await was(p).first().focus();
    // Something new on the canvas draws the list again: the focus stays on the row.
    await x.show('Another page', { focus: false });
    await p.locator('#canvas-drawer .cd-row', { hasText: 'Another page' }).waitFor();
    await p.waitForTimeout(300);
    assert.match(await p.evaluate(() => document.activeElement?.textContent ?? ''), /Price list/);
    await p.keyboard.press('Enter');
    await x.until(async () => /Price list/.test((await active(p).textContent())!), 'by keyboard');
    await p.close();
  });

  test('the Whiteboard: the same list, also on a phone, with targets for a finger; a deleted one is not there', async () => {
    const p = await x.desk();
    await p.evaluate(() => document.querySelector<HTMLElement>('[data-id="whiteboard"]')!.click());
    await p.locator('#item-tabs > button', { hasText: 'Price list' }).waitFor();
    await closeTab(p, 'Price list');
    const gone = await x.show('To be deleted');
    await p.locator('#item-tabs > button', { hasText: 'To be deleted' }).waitFor();
    await closeTab(p, 'To be deleted');
    await p.click('#btn-canvases');
    await x.until(async () => (await was(p).count()) === 2, 'both');
    await p.evaluate(async (id) => (await import('/ui/panelauth.js' as any)).panelFetch(`/api/canvas/${id}/delete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), gone);
    await p.keyboard.press('Escape');
    await p.click('#btn-canvases');
    await x.until(async () => (await was(p).count()) === 1, 'the deleted one is gone');
    await shot(p, 'os-desktop-closed');
    await was(p).click();
    await x.until(async () => /Price list/.test((await active(p).textContent())!), 'open again');
    await closeTab(p, 'Price list');
    await p.close();

    const c = await classic(true);
    await c.tap('#mtab-canvas');
    await c.tap('#btn-canvases');
    await was(c).first().waitFor();
    assert.ok((await was(c).first().boundingBox())!.height >= 44);
    await x.narrow(c);
    await shot(c, 'classic-phone-closed');
    await c.close();
    const m = await x.phone();
    await m.evaluate(() => document.querySelector<HTMLElement>('[data-id="whiteboard"]')!.click());
    await m.locator('#btn-canvases').tap();
    await was(m).first().waitFor();
    await x.narrow(m);
    await shot(m, 'os-phone-closed');
    await was(m).first().tap();
    await x.until(async () => /Price list/.test((await active(m).textContent())!), 'open on the phone');
    await m.close();
  });

  test('no errors in the page', () => assert.deepEqual([x.k.errors, x.bad], [[], []]));
});

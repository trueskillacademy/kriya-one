import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// What the OS view cut off at an edge: the letters at the corners of the user's words in Kriya's small window (KWINCLIP1),
// and the title row of an open app under a phone's status bar (PHONETOP1). SHOTS=<folder>: pictures, light and dark.

describe('The edges of the OS view', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => void (k = await kriyaOne({ testApps: false, engine: true })));
  after(async () => void (await k?.close()));
  const mode = (p: Page, m: string) => p.evaluate((x) => (window as any).TSKit.setMode(x), m);
  const shot = async (p: Page, name: string, clip?: { x: number; y: number; width: number; height: number }) => {
    if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), clip });
  };

  test('the small window shows the user’s two lines whole, to the corners', async () => {
    const p = await k.page('/universe');
    await p.click('#kriya [data-form="float"]');
    await p.fill('#kriya textarea', 'What is the weather like in Hyderabad this whole week, and should I carry an umbrella on Friday evening?');
    await p.keyboard.press('Enter');
    const you = p.locator('#kriya[data-form="float"] .k-you:not(.k-draft), #kriya [data-form="float"] .k-you:not(.k-draft)').last();
    await you.waitFor();
    await p.waitForTimeout(600);
    for (const m of ['light', 'dark']) {
      await mode(p, m);
      await p.waitForTimeout(200);
      const r = (await p.locator('#kriya').evaluate((e) => (e.matches('.kw') ? e : e.querySelector('.kw')!).getBoundingClientRect().toJSON()))!;
      await shot(p, `float-${m}`, { x: r.x - 8, y: r.y - 8, width: r.width + 16, height: r.height + 16 });
    }
    // A point that the rounded corner cuts away is not part of the element: neither drawn nor hit.
    const cut = await you.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const at: [string, number, number][] = [['top left', r.left + 1, r.top + 1], ['top right', r.right - 1, r.top + 1], ['bottom left', r.left + 1, r.bottom - 1], ['bottom right', r.right - 1, r.bottom - 1]];
      return { lines: Math.round(r.height / parseFloat(getComputedStyle(e).lineHeight)), cut: at.filter(([, x, y]) => document.elementFromPoint(x, y) !== e).map(([n]) => n) };
    });
    assert.deepEqual(cut, { lines: 2, cut: [] });
    await p.close();
  });

  test('on a phone the title row of an open app is clear of the status bar, and has no gap where there is none', async () => {
    const p = await k.page('/universe');
    await p.setViewportSize({ width: 390, height: 844 });
    const cdp = await k.ctx.newCDPSession(p);
    const insets = (o: object) => (cdp as any).send('Emulation.setSafeAreaInsetsOverride', { insets: o });
    await p.waitForSelector('.d-ico');
    for (const [name, top, bottom] of [['plain', 0, 0], ['inset', 47, 34]] as const) {
      await insets({ top, bottom, left: 0, right: 0 });
      for (const m of ['light', 'dark']) {
        await mode(p, m);
        await p.waitForTimeout(250);
        await shot(p, `phone-home-${name}-${m}`);
      }
      const strip = await p.locator('.strip').evaluate((e) => e.getBoundingClientRect().height);
      assert.equal(strip, 52 + top, 'the home screen’s own line');
      for (const id of ['workforce', 'settings', 'whiteboard']) {
        await p.locator(`.d-ico[data-id="${id}"], .dock [data-id="${id}"]`).first().click();
        await p.locator(`#win-${id} .win-top .p-home`).waitFor();
        for (const m of ['light', 'dark']) {
          await mode(p, m);
          await p.waitForTimeout(250);
          await shot(p, `phone-${id}-${name}-${m}`);
        }
        const at = await p.locator(`#win-${id}`).evaluate((w) => {
          const y = (s: string) => w.querySelector(s)!.getBoundingClientRect();
          return { win: w.getBoundingClientRect().top, bar: y('.win-top').top, home: y('.p-home').top, body: y('.win-body').top };
        });
        // The bar's own ground reaches up under the status bar; its buttons start below it, 5 px down as without one.
        assert.deepEqual(at, { win: 0, bar: 0, home: at.home, body: 54 + top }, `${id}, ${name}`);
        assert.ok(Math.abs(at.home - top - 5) <= 1, `${id}, ${name}: the Home button at ${at.home}`);
        await p.click(`#win-${id} [data-win="close"]`);
        await p.waitForFunction(() => !document.querySelector('.area.apps'));
      }
    }
    await p.close();
    assert.deepEqual(k.errors, []);
  });
});

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// An app's name is on the screen once in the OS view: in its window's title bar. Not in the line at the top (a screen
// reader still hears it there), and not again inside Kriya's own tools; on Classic's canvas and in a tab of their own
// those look as before.

describe('An app’s name is there once', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => {
    k = await kriyaOne({ on: true, testApps: false, tools: 'web-browser,music-player' });
    // Only its page is looked at: its live view would start a real browser.
    await k.ctx.route('**/tools/web-browser/app/api/**', (r) => r.abort());
  });
  after(async () => void (await k?.close()));
  /** How often it can be seen, outside Kriya's own window and the bar of apps. */
  const seen = (p: Page, name: string) => p.evaluate((n) => {
    let count = 0;
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const e = walk.currentNode.parentElement!;
      const r = e.getBoundingClientRect();
      if (walk.currentNode.textContent!.includes(n) && r.width > 2 && r.height > 2 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !e.closest('#kriya, #dock, #home, #conv, script, [inert]')) count++;
    }
    return count;
  }, name);
  const until = async (f: () => Promise<boolean>) => {
    for (let i = 0; i < 60; i++, await new Promise((r) => setTimeout(r, 50))) if (await f()) return;
    assert.fail('Kriya’s window covers the buttons');
  };
  for (const phone of [false, true]) {
    test(phone ? 'on a phone' : 'on a computer', async () => {
      const p = await k.page('/universe');
      await p.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
      await p.waitForSelector('#dock [data-id="tool:web-browser"]', { state: 'attached' });
      if (!phone) assert.equal(await p.locator('#s-front').innerText(), 'Desktop');
      for (const [id, name] of [['tool:web-browser', 'Web Browser'], ['tool:music-player', 'Music Player'], ['sheet', 'Sheets']]) {
        await p.locator(`#dock [data-id="${id}"]`).evaluate((b: HTMLElement) => b.click());
        await p.locator('.win:not(.off) .win-name', { hasText: name! }).waitFor();
        assert.equal(await seen(p, name!), 1, name);
        assert.match((await p.locator('#s-front').textContent())!, new RegExp(name!), 'told to who cannot see it');
      }
      await p.locator('#dock [data-id="tool:web-browser"]').evaluate((b: HTMLElement) => b.click());
      let tool = p.frames().find((f) => f.url().includes('/tools/web-browser/app/'));
      for (let i = 0; i < 100 && !tool; i++, await p.waitForTimeout(50)) tool = p.frames().find((f) => f.url().includes('/tools/web-browser/app/'));
      assert.ok(tool, 'the tool’s page is there');
      await tool.locator('#url').waitFor();
      assert.equal(await tool.locator('.brand, .mark').filter({ visible: true }).count(), 0);
      const bar = (await tool.locator('header.bar').evaluate((e) => [e.getBoundingClientRect().height, e.scrollWidth - e.clientWidth])) as number[];
      assert.ok(bar[0]! <= 42 && bar[1]! <= 0, `one slim row, nothing cut off: ${bar}`);
      if (!phone) {
        // Kriya's small window, in its home place, stands on none of the tool's buttons.
        await until(async () => {
          const k = (await p.locator('#kriya').boundingBox())!;
          const b = (await tool!.locator('#opts').boundingBox())!;
          return b.x + b.width <= k.x;
        });
      }
      for (const id of ['back', 'reload', 'url', 'ground', 'ctl', 'opts']) assert.ok(await tool.locator(`#${id}`).isVisible(), id);
      await p.close();
    });
  }
  test('Web Browser in a tab of its own, as on Classic’s canvas, keeps its name', async () => {
    const p = await k.page('/tools/web-browser/app/');
    await p.locator('.brand .name', { hasText: 'Web Browser' }).waitFor();
    assert.ok((await p.locator('header.bar').boundingBox())!.height >= 50);
    await p.close();
  });
});

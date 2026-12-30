import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { shell } from './osshell-one.ts';

// The OS view after a rest (IDLE1) with Deny and the worker's preview: a page nobody touched for a long time, and one that
// was hidden, still shows what is new: the workers, an open preview, what waits for a yes or no, and the clock.

describe('the OS view after a long rest', () => {
  let x: Awaited<ReturnType<typeof shell>>;
  before(async () => void (x = await shell({ asks: true })));
  after(async () => void (await x?.close()));
  const ask = async (title: string) => (await x.k.master('request_approval', { title, details: 'For everyone with the link.' })).approval_id as string;
  const news = (text: string) => x.hosts((all) => all.map((w) => (w.id === 'hw-asks' ? { ...w, awaitingAnswer: false, question: null, status: 'working', progress: [{ ts: new Date().toISOString(), text }] } : w)));
  /** The page's own clock goes on by `min` minutes; what waited for then runs as it would (Playwright's clock). */
  const rest = (p: Page, min: number) => p.clock.fastForward(min * 60_000);
  const hide = (p: Page, hidden: boolean) => p.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  const time = (p: Page) => p.locator('#s-time').textContent();

  for (const how of ['nobody touched it', 'it was hidden'] as const)
    test(`${how}: workers, preview, Deny and clock all go on`, { timeout: 90_000 }, async () => {
      const p = await x.k.ctx.newPage();
      await p.clock.install();
      await p.setViewportSize({ width: 1440, height: 900 });
      await p.goto(`${x.k.base}/universe`);
      await p.waitForSelector('#kriya textarea');
      await p.click('#kriya [data-form="right"]');
      const tile = p.locator('.ws-item[data-worker-id="hw-asks"]');
      await tile.click();
      const preview = p.locator('#worker-popover');
      await p.locator('#worker-popover:popover-open').waitFor();
      const was = await time(p);

      if (how === 'it was hidden') await hide(p, true);
      await rest(p, 7);
      const said = `After the rest, ${how}`;
      news(said);
      const id = await ask(`Publish it, ${how}?`);
      if (how === 'it was hidden') await hide(p, false);
      await x.until(async () => (await time(p)) !== was, 'the clock');
      await x.until(async () => (await tile.getAttribute('aria-label'))!.includes(said), 'the strip', 20_000);
      await x.until(async () => (await preview.innerText()).includes(said), 'the preview');
      const w = p.locator('[data-w="approvals"]');
      await w.getByText(`Publish it, ${how}?`).waitFor();
      const card = p.locator('#kriya .k-q', { hasText: how });
      await card.waitFor();

      await p.keyboard.press('Escape');
      await p.waitForTimeout(450);
      await card.getByRole('button', { name: /^Deny/ }).click();
      await x.until(async () => /^Denied/.test((await x.k.master('get_approval', { approval_id: id })).comment ?? ''), 'denied');
      await w.getByText('Nothing waits for you').waitFor();
      // And the next minute, too.
      const then = await time(p);
      await rest(p, 1);
      await x.until(async () => (await time(p)) !== then, 'the clock a minute later');
      await p.close();
    });

  test('no errors in the page', () => assert.deepEqual([x.k.errors, x.bad], [[], []]));
});

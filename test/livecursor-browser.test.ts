import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// An older app is loaded anew behind the shown page when its data changed, then takes its place (web/bridge.js,
// web/universe/panels/tool.js, web/app/canvas.js): the cursor is in the same field afterwards, and what the person types
// arrives; it is never taken from another place. In the OS view and in Classic.
const root = path.resolve(import.meta.dirname, '..');
const SLUG = 'tasks-old';
const LETTERS = 'abcdefghij';

describe('The cursor when an older app is loaded anew', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let file = '';
  let n = 0;
  const pages = {} as Record<'OS view' | 'Classic', { p: Page; sel: string; chat: string }>;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (f: () => Promise<boolean>, what: string, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(15)) if (await f().catch(() => false)) return;
    assert.fail(`never: ${what}`);
  };
  const outside = () => fs.writeFileSync(file, JSON.stringify([{ text: `Outside ${++n}.` }, { text: 'Made up.' }]));

  before(async () => {
    k = await kriyaOne({ on: true, engine: true, testApps: false, prepare: (home: string) => {
      const dir = path.join(home, 'tools', SLUG);
      fs.cpSync(path.join(root, 'test/fixtures/taskbook'), dir, { recursive: true });
      const page = path.join(dir, 'index.html');
      fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace('<nav>', '<input id="other" placeholder="Another field"><nav>'));
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug: SLUG, name: 'Old', description: 'A list.', summary: 'A list.', app: { start: 'start.mjs' }, window: { width: 420, height: 420 }, secrets: [], workers: false }));
      fs.mkdirSync(path.join(dir, 'state'));
      file = path.join(dir, 'state', 'items.json');
      outside();
    } });
    const p = await k.page('/universe');
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForSelector('#kriya textarea');
    await p.evaluate((id) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!.click(), `tool:${SLUG}`);
    pages['OS view'] = { p, sel: `#win-tool-${SLUG} iframe`, chat: '#kriya textarea' };
    const item = await k.agent('canvas_open_tool', { tool: SLUG });
    assert.ok(item.item_id, JSON.stringify(item));
    pages.Classic = { p: await k.page('/'), sel: 'iframe.frame', chat: 'textarea:visible' };
  });
  after(async () => void (await k?.close()));

  for (const where of ['OS view', 'Classic'] as const) {
    const on = () => {
      const { p, sel, chat } = pages[where];
      const shown = p.locator(`${sel}:not([style*="hidden"])`).first();
      return { p, sel, chat, shown, app: shown.contentFrame() };
    };
    /** The cursor in the empty field, no key for a while, the last change shown and nothing being replaced. */
    async function ready() {
      const o = on();
      await o.p.bringToFront();
      await o.app.locator('#new').fill(''); // it is not replaced while words stand in it
      await until(async () => (await o.app.locator('li', { hasText: `Outside ${n}.` }).count()) === 1 && (await o.p.locator(o.sel).count()) === 1, 'at rest');
      await o.app.locator('#new').click();
      await wait(1800);
      await o.shown.evaluate((e) => void ((e as any).old = true));
      return o;
    }
    const replaced = (o: ReturnType<typeof on>) => until(async () => (await o.p.locator(o.sel).count()) === 1 && (await o.shown.evaluate((e) => !(e as any).old)), 'the page is replaced');
    const cursor = (o: ReturnType<typeof on>) => o.app.locator('body').evaluate(() => (document.hasFocus() ? document.activeElement!.id : 'not here'));

    // From the swap on, not from the change: what is typed while the new page still loads unseen (mostly 60 ms) can be lost (known).
    test(`${where}: letters typed after the swap all arrive, soon and seconds later`, { timeout: 120_000 }, async () => {
      const lost: string[] = [];
      for (const delay of [200, 800, 2300]) {
        const o = await ready();
        // Told once, not asked again and again: looking at the frames meanwhile can keep the cursor where it was.
        const swapped = o.shown.evaluate((e) => new Promise<void>((ok) => new MutationObserver((_, m) => e.isConnected || (m.disconnect(), ok())).observe(document.body, { childList: true, subtree: true })));
        outside();
        await swapped;
        await wait(delay);
        for (const c of LETTERS) await o.p.keyboard.press(c), await wait(40);
        const text = await o.app.locator('#new').inputValue();
        console.log(`${where}, first key ${delay} ms after the swap: ${LETTERS.length - text.length} of ${LETTERS.length} lost`);
        if (text !== LETTERS) lost.push(`${delay} ms: “${text}”`);
      }
      assert.deepEqual(lost, []);
    });

    test(`${where}: after the swap the cursor is back in its field; it is not taken from Kriya’s box or another field`, { timeout: 60_000 }, async () => {
      let o = await ready();
      outside();
      await replaced(o);
      await until(async () => (await cursor(o)) === 'new', 'the cursor is back');
      // The person is in Kriya's box.
      o = await ready();
      await o.p.locator(o.chat).first().click();
      outside();
      await replaced(o);
      await wait(400);
      await o.p.keyboard.type('hello');
      assert.equal(await o.p.locator(o.chat).first().inputValue(), 'hello');
      assert.equal(await o.app.locator('#new').inputValue(), '');
      await o.p.locator(o.chat).first().fill('');
      // The person goes to Kriya's box, or to another field of the app, just as the page is replaced: they stay there.
      for (const to of ['Kriya', 'other'] as const) {
        o = await ready();
        await o.p.evaluate(([sel, chat, to]) => {
          const old = document.querySelector(sel)!;
          new MutationObserver((_, m) => {
            if (old.isConnected) return;
            m.disconnect();
            if (to === 'Kriya') [...document.querySelectorAll<HTMLElement>(chat.replace(':visible', ''))].find((x) => x.getClientRects().length)!.focus();
          }).observe(document.body, { childList: true, subtree: true });
        }, [o.sel, o.chat, to]);
        outside();
        await replaced(o);
        if (to === 'other') await o.app.locator('#other').focus();
        await wait(400);
        await o.p.keyboard.type('hi');
        assert.equal(await (to === 'Kriya' ? o.p.locator(o.chat).first() : o.app.locator('#other')).inputValue(), 'hi', to);
        assert.equal(await o.app.locator('#new').inputValue(), '', to);
        await o.p.locator(o.chat).first().fill('');
        await o.app.locator('#other').fill('');
      }
      assert.deepEqual(k.errors, []);
    });
  }
});

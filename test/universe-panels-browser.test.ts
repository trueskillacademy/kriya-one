import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// The OS view's Whiteboard in a whole Kriya One: the same items as the main window, both ways, nothing lost there. The
// panels by themselves, AI Workforce too: os-panels-browser.test.ts.

describe('The OS view: Whiteboard and Kriya’s own canvas', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => void (k = await kriyaOne({ on: true })));
  after(async () => void (await k?.close()));
  const desk = async () => {
    const p = await k.page('/universe');
    await p.waitForSelector('.dock [data-id="whiteboard"]');
    return p;
  };
  /** UNIVERSE_SHOTS=<folder>: a picture of what is on the screen, light and dark. */
  const shot = async (p: Page, name: string) => {
    if (!process.env.UNIVERSE_SHOTS) return;
    for (const colorScheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme });
      await p.waitForTimeout(300);
      await p.screenshot({ path: `${process.env.UNIVERSE_SHOTS}/${name}-${colorScheme}.png` });
    }
  };
  const until = async (f: () => Promise<boolean>, what: string) => {
    for (const end = Date.now() + 8000; Date.now() < end; await new Promise((r) => setTimeout(r, 80))) if (await f().catch(() => false)) return;
    assert.fail(`never: ${what}`);
  };

  test('Whiteboard: the same items both ways, and Kriya’s own page loses nothing', async () => {
    const html = (t: string) => `<!doctype html><title>${t}</title><h1>${t}</h1><input id="typed"><script>UPA.onState && UPA.onState((s) => (document.title = JSON.stringify(s)))</script>`;
    const a = await k.agent('canvas_show', { title: 'Budget', html: html('Budget one') });
    assert.ok(!a.error, JSON.stringify(a));
    const panel = await k.page('/');
    const inPanel = panel.frameLocator('iframe.frame');
    await inPanel.locator('#typed').fill('half a sentence');
    const d = await desk();
    await d.click('.dock [data-id="whiteboard"]');
    const inDesk = (n: number) => d.frameLocator('.canvas-body > iframe.frame:not([hidden])').nth(n);
    await inDesk(0).locator('h1', { hasText: 'Budget one' }).waitFor();
    const src = await d.locator('.canvas-body > iframe.frame').first().getAttribute('src');
    assert.match(src!, /\/_c\/[\w-]{32}\/canvas\//);
    assert.match((await d.locator('.canvas-body > iframe.frame').first().getAttribute('sandbox'))!, /allow-scripts/);
    // A second item shows in both; the first stays loaded behind it.
    await k.agent('canvas_show', { title: 'Plan', html: html('Plan one') });
    await until(async () => (await d.locator('#item-tabs > button').count()) === 2, 'the second tab');
    await d.locator('#item-tabs > button', { hasText: 'Plan' }).click();
    await inDesk(0).locator('h1', { hasText: 'Plan one' }).waitFor();
    assert.equal(await d.locator('.canvas-body > iframe.frame').count(), 2);
    await d.locator('#item-tabs > button', { hasText: 'Budget' }).click();
    assert.equal(await d.locator('.canvas-body > iframe.frame').count(), 2);
    // Kriya's window never reloaded its page because the desk opened.
    await panel.locator('#item-tabs button', { hasText: 'Budget' }).click();
    // A new version shows in both.
    const two = await k.agent('canvas_show', { item_id: a.item_id, title: 'Budget', html: html('Budget two'), note: 'new' });
    assert.equal(two.version, 2, JSON.stringify(two));
    await inDesk(0).locator('h1', { hasText: 'Budget two' }).waitFor();
    // The version picker is Classic's: the older version shows in both.
    await d.locator('.item-bar select').selectOption('1');
    await inDesk(0).locator('h1', { hasText: 'Budget one' }).waitFor();
    await inPanel.locator('h1', { hasText: 'Budget one' }).waitFor();
    await shot(d, '7-canvas');
    // Closed on the desk (the keyboard): gone in Kriya; closed in Kriya: gone on the desk.
    await d.locator('#item-tabs > button', { hasText: 'Plan' }).click();
    await d.locator('#item-tabs > button.active').focus();
    await d.keyboard.press('Delete');
    await until(async () => (await panel.locator('#item-tabs button', { hasText: 'Plan' }).count()) === 0, 'Plan is gone in Kriya');
    await panel.locator('#item-tabs .x').first().click();
    await d.locator('.wb-none', { hasText: 'Nothing is on the whiteboard' }).waitFor();
    await d.close();
    await panel.close();
  });

  test('opening the desk leaves a half-typed page in Kriya’s window as it is', async () => {
    await k.agent('canvas_show', { title: 'Form', html: '<!doctype html><title>Form</title><input id="typed">' });
    const panel = await k.page('/');
    const typed = panel.frameLocator('iframe.frame').locator('#typed');
    await typed.fill('half a sentence');
    const d = await desk();
    await d.click('.dock [data-id="whiteboard"]');
    await d.frameLocator('.canvas-body > iframe.frame').locator('#typed').waitFor();
    assert.equal(await typed.inputValue(), 'half a sentence');
    await d.close();
    assert.equal(await typed.inputValue(), 'half a sentence');
    await panel.close();
  });

  test('“show me the worker for …” is a small thing: straight to that tab', async () => {
    const d = await desk();
    const r = await d.evaluate(async () => (await (await import('/ui/panelauth.js' as any)).panelFetch('/api/universe/say', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'a1', text: 'Show me the Tax research worker', via: 'typed' }) })).json());
    assert.deepEqual(r.act, { do: 'open', app: 'workforce', tab: 'tax research' });
    await d.close();
    assert.deepEqual(k.errors, []);
  });
});

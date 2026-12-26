import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// Kriya Universe's two apps that show what Kriya has, in a whole Kriya One: Canvas (the same items as the main window, both
// ways, nothing lost there) and Workers (every worker's live screen, only for watching).

describe('Kriya Universe: Canvas and Workers', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  before(async () => void (k = await kriyaOne({ on: true })));
  after(async () => void (await k?.close()));
  const desk = async () => {
    const p = await k.page('/universe');
    await p.waitForSelector('.dock [data-id="canvas"]');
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

  test('Canvas: the same items both ways, and Kriya’s own page loses nothing', async () => {
    const html = (t: string) => `<!doctype html><title>${t}</title><h1>${t}</h1><input id="typed"><script>UPA.onState && UPA.onState((s) => (document.title = JSON.stringify(s)))</script>`;
    const a = await k.agent('canvas_show', { title: 'Budget', html: html('Budget one') });
    assert.ok(!a.error, JSON.stringify(a));
    const panel = await k.page('/');
    const inPanel = panel.frameLocator('iframe.frame');
    await inPanel.locator('#typed').fill('half a sentence');
    const d = await desk();
    await d.click('.dock [data-id="canvas"]');
    const inDesk = (n: number) => d.frameLocator('.tab-body > iframe:not([hidden])').nth(n);
    await inDesk(0).locator('h1', { hasText: 'Budget one' }).waitFor();
    const src = await d.locator('.tab-body > iframe').first().getAttribute('src');
    assert.match(src!, /\/_c\/[\w-]{32}\/canvas\//);
    assert.match((await d.locator('.tab-body > iframe').first().getAttribute('sandbox'))!, /allow-scripts/);
    // A second item shows in both; the first stays loaded behind it.
    await k.agent('canvas_show', { title: 'Plan', html: html('Plan one') });
    await until(async () => (await d.locator('.tab').count()) === 2, 'the second tab');
    await d.locator('.tab', { hasText: 'Plan' }).click();
    await inDesk(0).locator('h1', { hasText: 'Plan one' }).waitFor();
    assert.equal(await d.locator('.tab-body > iframe').count(), 2);
    await d.locator('.tab', { hasText: 'Budget' }).click();
    assert.equal(await d.locator('.tab-body > iframe').count(), 2);
    // Kriya's window never reloaded its page because the desk opened.
    await panel.locator('#item-tabs button', { hasText: 'Budget' }).click();
    // A new version shows in both. Looking at the first one is only for the desk.
    const two = await k.agent('canvas_show', { item_id: a.item_id, title: 'Budget', html: html('Budget two'), note: 'new' });
    assert.equal(two.version, 2, JSON.stringify(two));
    await inDesk(0).locator('h1', { hasText: 'Budget two' }).waitFor();
    assert.deepEqual(await d.locator('.ver').allTextContents(), ['Version 2, newest', 'Version 1']);
    await d.locator('.ver', { hasText: 'Version 1' }).click();
    await inDesk(0).locator('h1', { hasText: 'Budget one' }).waitFor();
    await inPanel.locator('h1', { hasText: 'Budget two' }).waitFor();
    await shot(d, '7-canvas');
    // Closed on the desk (the keyboard): gone in Kriya; closed in Kriya: gone on the desk.
    await d.locator('.tab', { hasText: 'Plan' }).click();
    await d.locator('.tab[aria-selected="true"]').focus();
    await d.keyboard.press('Delete');
    await until(async () => (await panel.locator('#item-tabs button', { hasText: 'Plan' }).count()) === 0, 'Plan is gone in Kriya');
    await panel.locator('#item-tabs .x').first().click();
    await d.locator('.none', { hasText: 'Nothing is open' }).waitFor();
    await d.close();
    await panel.close();
  });

  test('opening the desk leaves a half-typed page in Kriya’s window as it is', async () => {
    await k.agent('canvas_show', { title: 'Form', html: '<!doctype html><title>Form</title><input id="typed">' });
    const panel = await k.page('/');
    const typed = panel.frameLocator('iframe.frame').locator('#typed');
    await typed.fill('half a sentence');
    const d = await desk();
    await d.click('.dock [data-id="canvas"]');
    await d.frameLocator('.tab-body > iframe').locator('#typed').waitFor();
    assert.equal(await typed.inputValue(), 'half a sentence');
    await d.close();
    assert.equal(await typed.inputValue(), 'half a sentence');
    await panel.close();
  });

  test('Workers: every worker has a tab, only the one on the screen is fetched, and nothing can be changed there', async () => {
    const d = await desk();
    const asked: string[] = [];
    d.on('request', (r) => asked.push(`${r.method()} ${new URL(r.url()).pathname}`));
    await d.click('.dock [data-id="workers"]');
    await d.locator('.tab', { hasText: 'Tax research' }).waitFor();
    assert.equal(await d.locator('.tab').count(), 24);
    assert.match((await d.locator('.many-n').textContent())!, /24/);
    await d.locator('.tab', { hasText: 'Tax research' }).click();
    await d.locator('.term', { hasText: /reading page \d+/ }).waitFor();
    const n = async () => Number((await d.locator('.term').textContent())!.match(/reading page (\d+)\s*$/)?.[1]);
    const was = await n();
    await until(async () => (await n()) > was + 2, 'the screen is live');
    assert.match((await d.locator('.item-line').textContent())!, /Tax research.*ready.*Claude Code.*This computer/);
    await shot(d, '8-workers');
    asked.length = 0;
    await d.waitForTimeout(3200);
    const screens = asked.filter((x) => /worker/.test(x));
    assert.ok(screens.length && screens.every((x) => x === 'GET /api/workers/wtax1/screen'), asked.join(', '));
    // Another engine, found by typing its name.
    await d.fill('.find', 'build');
    assert.equal(await d.locator('.tab:visible').count(), 1);
    await d.press('.find', 'Enter');
    await d.locator('.item-line', { hasText: /Build the site.*Antigravity/ }).waitFor();
    assert.ok(await d.locator('.term').isVisible());
    // The keyboard: arrows go through the tabs. A finished worker shows its steps.
    await d.keyboard.press('End');
    await d.locator('.wk-tx-pane:visible').waitFor();
    await shot(d, '9-workers-finished');
    // Watching only.
    assert.deepEqual(await d.locator('#win-workers').evaluate((el) => [...el.querySelectorAll('button, input, textarea, select')].map((b) => (b.textContent || b.getAttribute('placeholder') || b.getAttribute('title') || '').trim()).filter((t) => /stop|send|message|start|type/i.test(t))), []);
    // Not on the screen: nothing is fetched.
    await d.click('.dock [data-id="canvas"]');
    asked.length = 0;
    await d.waitForTimeout(2200);
    assert.deepEqual(asked.filter((x) => /workers/.test(x)), []);
    await d.close();
  });

  test('both fill the screen; controls are clear of Kriya’s window where it first stands, the last line can be scrolled clear of the bar of apps', async () => {
    await k.agent('canvas_show', { title: 'Long', html: '<!doctype html><title>Long</title><body style="margin:0">' + '<p>line</p>'.repeat(80) + '<p id="end">the end</p>' });
    for (const [width, height] of [[1280, 800], [1920, 1080]] as const) {
      const d = await desk();
      await d.setViewportSize({ width, height });
      const box = (sel: string) => d.locator(sel).first().boundingBox().then((b) => b!);
      const clear = async (sel: string) => {
        const [b, w] = [await box(sel), await box('#float')];
        assert.ok(b.x + b.width <= w.x || b.x >= w.x + w.width || b.y + b.height <= w.y || b.y >= w.y + w.height, `${sel} is under Kriya's window at ${width}`);
      };
      await d.click('.dock [data-id="workers"]');
      await d.locator('.tab', { hasText: 'Tax research' }).click();
      await d.locator('.term', { hasText: /reading page \d{2,}/ }).waitFor();
      const area = await box('#area');
      const term = await box('#win-workers .term');
      assert.deepEqual([term.x, Math.round(term.width), Math.round(term.y + term.height)], [10, width - 20, height - 88], `the terminal fills the window: ${JSON.stringify(area)}`);
      for (const c of ['#win-workers .find', '#win-workers .many-n', '#win-workers .item-line .btn', '#win-workers .turn:last-of-type']) await clear(c);
      assert.match((await d.locator('#win-workers .many-n').textContent())!, /^24 workers$/);
      assert.ok(await d.locator('#win-workers .tabs.more-r').count(), 'a sign that there are more tabs');
      const end = await d.locator('#win-workers .term').evaluate((el: any) => ((el.scrollTop = el.scrollHeight), parseFloat(getComputedStyle(el).paddingBottom)));
      const dock = await box('.dock');
      assert.ok(term.y + term.height - end <= dock.y, 'the last line is above the bar');
      await d.click('.dock [data-id="canvas"]');
      await d.locator('#win-canvas .tab', { hasText: 'Long' }).click();
      const last = d.frameLocator('#win-canvas .tab-body > iframe:not([hidden])').locator('#end');
      await last.waitFor();
      const page = await box('#win-canvas .tab-body > iframe:not([hidden])');
      assert.deepEqual([page.x, page.width, Math.round(page.y + page.height)], [10, width - 20, height - 88]);
      await d.mouse.move(300, 400);
      for (let i = 0; i < 12; i++) await d.mouse.wheel(0, 900), await d.waitForTimeout(60);
      await until(async () => { const b = (await last.boundingBox())!; return b.y + b.height <= dock.y; }, `the page's end is above the bar at ${width}`);
      // Kriya's window moves.
      const w = await box('#drag');
      await d.mouse.move(w.x + 120, w.y + 12);
      await d.mouse.down();
      await d.mouse.move(400, 500, { steps: 4 });
      await d.mouse.up();
      await until(async () => { const m = await box('#float'); return Math.abs(m.x - 280) < 6 && Math.abs(m.y - Math.min(488, height - 88 - m.height)) < 6; }, `moved at ${width}`);
      await d.close();
    }
  });

  test('“show me the worker for …” is a small thing: straight to that tab', async () => {
    const d = await desk();
    const r = await d.evaluate(async () => (await (await import('/ui/panelauth.js' as any)).panelFetch('/api/universe/say', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'a1', text: 'Show me the Tax research worker', via: 'typed' }) })).json());
    assert.deepEqual(r.act, { do: 'open', app: 'workers', tab: 'tax research' });
    await d.close();
    assert.deepEqual(k.errors, []);
  });
});

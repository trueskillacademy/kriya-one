import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Locator, Page } from 'playwright-core';
import { shell } from './osshell-one.ts';

// The worker strip in the OS view (web/universe/kriya/strip.js): Classic's own, on a computer in Kriya's window at a side, on a
// phone in the chat. The strip in Classic: worker-strip-browser.test.ts.

type Shell = Awaited<ReturnType<typeof shell>>;

describe('The worker strip in the OS view', () => {
  let x: Shell;
  let k: Shell['k'];
  let bad: Shell['bad'];
  let until: Shell['until'];
  let shot: Shell['shot'];
  let desk: Shell['desk'];
  let phone: Shell['phone'];
  let front: Shell['front'];
  let narrow: Shell['narrow'];
  const strip = (p: Page) => p.locator('#worker-strip');
  const tile = (p: Page, id: string) => p.locator(`.ws-item[data-worker-id="${id}"]`);
  const above = async (p: Page, box: Locator) => {
    const [a, b] = [(await strip(p).boundingBox())!, (await box.boundingBox())!];
    assert.ok(a.y + a.height <= b.y && b.y - a.y - a.height < 14, `the strip ${JSON.stringify(a)} is right above the message box ${JSON.stringify(b)}`);
  };
  before(async () => {
    x = await shell();
    ({ k, bad, until, shot, desk, phone, front, narrow } = x);
  });
  after(async () => void (await x?.close()));

  test('the strip on a computer: at either side, not in the small window or the icon; it looks as in Classic', async () => {
    const p = await desk();
    await p.waitForTimeout(400);
    assert.equal(await strip(p).count(), 0, 'not in the small window');
    await shot(p, 'desktop-strip-none-small-window');
    for (const side of ['left', 'right']) {
      await p.click(`#kriya [data-form="${side}"]`);
      await tile(p, 'hw-asks').waitFor();
      await above(p, p.locator('#kriya > .k-ask'));
      assert.equal(await p.locator('.ws-item').first().getAttribute('data-worker-id'), 'hw-asks', 'who asks comes first');
      assert.match((await p.locator('#ws-more').textContent())!, /^\+\d$/);
      await shot(p, `desktop-strip-${side}`);
    }
    // The same computed styles as Classic's.
    const c = await k.page('/');
    await c.setViewportSize({ width: 1440, height: 900 });
    await tile(c, 'hw-asks').waitFor();
    const look = (x: Page) => x.evaluate(() => {
      const props = ['color', 'background-color', 'border-top-color', 'border-top-style', 'border-top-width', 'border-top-left-radius', 'width', 'height', 'font-size', 'font-weight', 'font-family', 'padding', 'gap', 'display', 'opacity', 'animation-name', 'mask-size'];
      const all = [...document.querySelectorAll('.ws-item[data-worker-id^="hw-"], .ws-item[data-worker-id^="hw-"] *, #ws-more, #ws-all .lbl')];
      return all.map((e) => `${e.tagName}.${e.getAttribute('class')} ${props.map((q) => `${q}: ${getComputedStyle(e).getPropertyValue(q)}`).join('; ')}`);
    });
    const details = async (q: Page) => {
      await tile(q, 'hw-asks').hover();
      await q.locator('#worker-popover:popover-open').waitFor();
      await q.waitForTimeout(400);
      return q.evaluate(() => [...document.querySelectorAll('#worker-popover, #worker-popover *')].filter((e) => !e.closest('svg') || e.matches('svg')).map((e) => {
        const c = getComputedStyle(e);
        return `${e.tagName}.${e.getAttribute('class')} ${['color', 'background-color', 'border-top-color', 'border-top-width', 'border-top-left-radius', 'font-size', 'font-weight', 'font-family', 'padding', 'gap', 'display', 'min-height'].map((n) => `${n}: ${c.getPropertyValue(n)}`).join('; ')}`;
      }));
    };
    for (const mode of ['light', 'dark']) {
      for (const x of [c, p]) await x.evaluate((m) => (document.documentElement.dataset.theme = m), mode), await x.emulateMedia({ reducedMotion: 'no-preference' }), await x.mouse.move(700, 300);
      await p.waitForTimeout(300);
      const [a, b] = [await look(c), await look(p)];
      assert.ok(a.length > 8, `${a.length}`);
      assert.deepEqual(b, a, mode);
      await c.bringToFront();
      const want = await details(c);
      await p.bringToFront();
      assert.deepEqual(await details(p), want, `the details, ${mode}`);
    }
    await c.close();
    await p.click('#kriya [data-form="mini"]');
    await until(async () => (await strip(p).count()) === 0, 'not beside the icon');
    await p.click('#kriya .k-grow');
    await tile(p, 'hw-asks').waitFor();
    await p.click('#kriya [data-form="float"]');
    await until(async () => (await strip(p).count()) === 0, 'gone with the small window');
    await p.close();
  });

  test('the strip on a computer: details, the rest behind +N, live news, a click shows the preview and its button opens that worker', async () => {
    const p = await desk();
    await p.click('#kriya [data-form="right"]');
    await tile(p, 'hw-asks').hover();
    await p.locator('#worker-popover:popover-open').waitFor();
    assert.match(await p.locator('#worker-popover').innerText(), /package-check[\s\S]*on Build Box[\s\S]*May I run the check\?/);
    await shot(p, 'desktop-strip-details');
    await tile(p, 'hw-asks').click();
    await p.mouse.move(700, 300);
    await p.waitForTimeout(400);
    assert.equal(await p.locator('#worker-popover:popover-open').count(), 1, 'it stays');
    assert.equal(await p.locator('#win-workforce').count(), 0, 'the click opened nothing else');
    await p.keyboard.press('Escape');
    await until(async () => (await p.locator('#worker-popover:popover-open').count()) === 0, 'Esc closes it');
    await tile(p, 'hw-asks').click();
    await p.click('#ws-pop-open');
    await p.locator('#win-workforce h2', { hasText: 'package-check' }).waitFor();
    assert.equal(await p.locator('#worker-popover:popover-open').count(), 0);
    await until(async () => (await tile(p, 'hw-asks').getAttribute('class'))!.includes('is-selected'), 'it is marked');
    await shot(p, 'desktop-strip-worker-open');
    await p.click('#ws-more');
    const row = p.locator('.ws-ov-row').last();
    await shot(p, 'desktop-strip-more');
    const name = (await row.locator('.ws-ov-title').textContent())!;
    await row.click();
    await p.locator('#worker-popover:popover-open').waitFor();
    assert.equal(await p.locator('#ws-pop-name').textContent(), name);
    await p.click('#ws-pop-open');
    await p.locator('#win-workforce h2', { hasText: name }).waitFor();
    await p.evaluate(() => ((document.querySelector('.ws-item[data-worker-id="hw-asks"]') as any).same = 1));
    x.hosts((all) => all.map((w) => (w.id === 'hw-asks' ? { ...w, awaitingAnswer: false, status: 'working', progress: [{ ts: new Date().toISOString(), text: 'All checked' }] } : w)));
    await until(async () => (await tile(p, 'hw-asks').getAttribute('aria-label'))!.includes('All checked'), 'the news', 15_000);
    assert.equal(await p.evaluate(() => (document.querySelector('.ws-item[data-worker-id="hw-asks"]') as any).same), 1);
    await p.click('#kriya [data-form="float"]');
    await p.click('#win-workforce [data-win="close"]');
    await p.close();
  });

  test('the strip on a phone: in the chat, one tap shows the preview as a sheet, its button opens the worker', async () => {
    const p = await phone();
    await p.tap('[data-tab-to="kriya"]');
    await tile(p, 'hw-asks').waitFor();
    await above(p, p.locator('#conv > .k-ask'));
    await narrow(p);
    await shot(p, 'phone-strip');
    const pop = p.locator('#worker-popover:popover-open');
    await tile(p, 'w-one').tap();
    await pop.waitFor();
    await p.waitForTimeout(300);
    assert.match(await pop.innerText(), /site-draft[\s\S]*Do site-draft/);
    const b = (await pop.boundingBox())!;
    assert.ok(b.x <= 1 && b.width >= 388 && Math.abs(b.y + b.height - 844) <= 1, JSON.stringify(b));
    for (const id of ['#ws-pop-open', '#ws-pop-close']) assert.ok((await p.locator(id).boundingBox())!.height >= 44, id);
    assert.equal(await front(p), null, 'the tap opened nothing else');
    await narrow(p);
    await shot(p, 'phone-strip-details');
    await p.touchscreen.tap(195, 100);
    await until(async () => (await pop.count()) === 0, 'a tap outside closes it');
    await tile(p, 'w-one').tap();
    await p.tap('#ws-pop-open');
    await p.locator('#win-workforce h2', { hasText: 'site-draft' }).waitFor();
    assert.equal(await p.getAttribute('body', 'data-tab'), 'desk');
    await shot(p, 'phone-strip-worker-open');
    await p.close();
  });

  test('no errors in the page', () => assert.deepEqual([k.errors, bad], [[], []]));
});

test('no workers: no strip and no gap, on a computer and on a phone', async () => {
  const x = await shell({ workers: false });
  try {
    const p = await x.desk();
    await p.click('#kriya [data-form="right"]');
    const none = async (q: Page, at: string) => {
      await q.waitForSelector(`${at} textarea`);
      await q.waitForTimeout(700);
      assert.equal(await q.locator('.kw-ws:visible').count(), 0);
      const gap = await q.evaluate((a) => document.querySelector(`${a} > .k-ask`)!.getBoundingClientRect().top - document.querySelector(`${a} > .k-logbox`)!.getBoundingClientRect().bottom, at);
      assert.ok(gap <= 1, `a gap of ${gap} px`);
    };
    await none(p, '#kriya');
    await x.shot(p, 'desktop-strip-no-workers');
    await p.close();
    const m = await x.phone();
    await m.tap('[data-tab-to="kriya"]');
    await none(m, '#conv');
    await x.shot(m, 'phone-strip-no-workers');
    await m.close();
    assert.deepEqual([x.k.errors, x.bad], [[], []]);
  } finally {
    await x.close();
  }
});

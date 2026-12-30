import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { joinMachine } from './ossettings-machine.ts';
import { kriyaOne } from './universe-one.ts';

// Settings in the OS view is Classic's own page (web/one.html, web/one/) in a window: every section and part in both
// modes is what Classic shows, plus the OS view's own section; the mode is one choice for both; links land; the
// desktop's address stays; its layout follows the window; Your computers works, with two made-up computers.
describe('Settings in the OS view is Classic’s page', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let classic: Page;
  let p: Page;
  const bye: (() => void)[] = [];
  const W = '#win-settings';
  before(async () => {
    k = await kriyaOne({ testApps: false });
    p = await k.ctx.newPage();
    classic = await k.ctx.newPage();
    for (const x of [p, classic]) x.on('pageerror', (e) => k.errors.push(e.message));
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('#kriya textarea');
    for (const n of ['studio-pc', 'lab-box']) bye.push(await joinMachine(p, k.base, n));
    await classic.goto(`${k.base}/setup#settings`);
    await classic.waitForSelector('#app[data-page]');
    await p.click('#set');
    await p.waitForSelector(`${W} #app[data-page]`, { timeout: 20_000 });
  });
  after(async () => {
    bye.forEach((f) => f());
    await k?.close();
  });
  const until = async (f: () => Promise<boolean>, what: string, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 60))) if (await f().catch(() => false)) return;
    assert.fail(`never: ${what}`);
  };
  const go = (x: Page, to: string) => x.evaluate(async (h) => { (await import('/ui/one/place.js' as any)).place.hash = h; }, to);
  const pick = (x: Page, mode: string) => x.locator(`.mode-seg input[value="${mode}"]`).click();
  /** What the page says about itself: the list, and the page that shows. */
  const nav = (x: Page) => x.evaluate(() => [...document.querySelectorAll('#s-nav a[data-nav], #s-nav a[data-nav-card]')].map((a) => `${a.getAttribute('href')} ${a.querySelector('.s-nav-text > span')?.textContent ?? a.textContent}`));
  const shown = (x: Page) => x.evaluate(() => {
    const app = document.querySelector<HTMLElement>('#app')!;
    return { page: app.dataset.page, sub: app.dataset.sub, h1: app.querySelector('h1')!.textContent, cards: [...app.querySelectorAll<HTMLElement>(':scope > [data-setting]')].map((c) => `${c.dataset.setting}: ${c.querySelector('h2')?.textContent ?? ''}`), broken: /could not be shown/.test(app.textContent!), odd: [...app.querySelectorAll('*')].flatMap((e) => [...e.childNodes]).filter((n) => n.nodeType === 3 && /^(null|undefined|\[object Object\]|NaN)$/.test(n.nodeValue!.trim())).map((n) => n.parentElement!.outerHTML.slice(0, 120)) };
  });

  for (const mode of ['express', 'advanced']) {
    test(`${mode}: every section and part Classic has, the same, without an error; and the OS view’s own`, async () => {
      await pick(p, mode);
      await until(async () => (await p.locator(`${W} #app`).getAttribute('data-page'))!.startsWith(mode), mode);
      await classic.reload(); // the choice was made in the OS view: Classic has it
      await classic.waitForSelector(`#app[data-page^="${mode}:"]`);
      const mine = await nav(p);
      assert.deepEqual(mine.filter((x) => !/os-view/.test(x)), await nav(classic));
      assert.deepEqual(mine.filter((x) => /os-view/.test(x)), ['#settings/os-view OS view']);
      const parts = await p.evaluate(async () => (await import('/ui/one/sections.js' as any)).sections().flatMap((s: any) => s.subs.map((x: any) => `${s.id}/${x.key}`)));
      assert.ok(parts.length > (mode === 'express' ? 12 : 25), parts.join());
      for (const part of parts) {
        await Promise.all([p, classic].map((x) => go(x, `#settings/${part}`)));
        const a = await shown(p);
        assert.equal(a.page, `${mode}:${part}`);
        assert.equal(a.broken, false, part);
        assert.deepEqual(a.odd, [], `${part}: a word that is no word`);
        if (!part.startsWith('os-view')) assert.deepEqual(a, await shown(classic), part);
      }
      await p.waitForTimeout(600); // what the last cards load
      assert.deepEqual(k.errors, []);
      assert.equal(new URL(p.url()).pathname + new URL(p.url()).hash, '/universe', 'the desktop’s address');
    });
  }

  test('Your computers: the map, a computer’s own window with its styles and tabs, the address of a click', async () => {
    await go(p, '#settings/computers');
    await p.locator(`${W} [data-setting="computersmap"] [data-node]`, { hasText: 'lab-box' }).waitFor();
    await p.locator(`${W} [data-setting="machines"]`, { hasText: 'studio-pc' }).waitFor();
    await p.locator(`${W} [data-setting="machines"] .mc-row-trigger`).first().click();
    const d = p.locator('dialog.mc-dialog[open]');
    await d.waitFor();
    assert.equal(await d.evaluate((x) => !!x.closest('.set-root')), true, 'it wears the page’s styles');
    assert.equal(await d.locator('.mc-dlg-head').evaluate((x) => getComputedStyle(x).display), 'grid');
    for (const t of await d.locator('[role=tab]').all()) {
      await t.click();
      assert.equal(await t.getAttribute('aria-selected'), 'true');
    }
    await p.keyboard.press('Escape');
    await until(async () => (await p.locator('dialog[open]').count()) === 0, 'closed');
    assert.deepEqual(k.errors, []);
  });

  test('links land: an Advanced part in Express with its banner, a card’s address, a click; the search finds both', async () => {
    await go(p, '#settings');
    await pick(p, 'express');
    await go(p, '#settings/computers/machines');
    await p.locator(`${W} [data-adv-banner]`).waitFor();
    await p.evaluate(() => (location.hash = '#settings/files/shares')); // a card that sets the address itself
    await p.locator(`${W} [data-setting="shares"]`).waitFor();
    assert.equal(new URL(p.url()).hash, '');
    await p.locator(`${W} #s-nav a[data-nav="look"]`).click();
    await p.locator(`${W} [data-setting="theme"]`).waitFor();
    assert.equal(new URL(p.url()).hash, '');
    await p.locator(`${W} #s-nav a[data-nav="home"]`).click();
    await p.fill(`${W} input[name="settings-search"]`, 'gortex');
    await p.locator(`${W} [data-hits="advanced"] a`).first().click();
    await until(async () => (await p.locator(`${W} #app`).getAttribute('data-page'))!.startsWith('advanced:'), 'Advanced');
    await pick(p, 'express');
  });

  test('a list’s page in the window (SET1): the button, the search, a filter, the way back; the desktop’s address stays', async () => {
    await go(p, '#settings');
    await pick(p, 'advanced');
    await go(p, '#settings/work/skills');
    await p.locator(`${W} [data-manage="skills"]`).click();
    const rows = p.locator(`${W} [data-list="skills"] ul.list > li`);
    await rows.first().waitFor();
    assert.equal(await p.textContent(`${W} h1`), 'All skills');
    const all = await rows.count();
    await p.fill(`${W} [data-list-search]`, 'write-a-skill');
    assert.equal(await rows.count(), 1);
    if (process.env.SET1_SCREENSHOTS) await p.screenshot({ path: `${process.env.SET1_SCREENSHOTS}/skills-page-os-view-1280-light.png` });
    await p.press(`${W} [data-list-search]`, 'Escape');
    assert.equal(await rows.count(), all);
    await p.locator(`${W} [data-f="off"]`).click();
    assert.equal(await rows.count(), 0);
    await p.locator(`${W} [data-list-back]`).click();
    await p.locator(`${W} #skills [data-summary]`).waitFor();
    // From elsewhere (the assistant, a link), with a query.
    await go(p, '#settings/work/skills/all?q=office');
    await until(async () => (await rows.count()) >= 1 && (await rows.count()) < all, 'the query of the link');
    assert.equal(await p.inputValue(`${W} [data-list-search]`), 'office');
    assert.equal(new URL(p.url()).hash, '');
    assert.deepEqual(k.errors, []);
    await pick(p, 'express');
  });

  test('what is half typed stays over a look at another app; it says so; a save is kept, and a new start shows it', async () => {
    await go(p, '#settings/assistant/brand');
    const name = p.locator(`${W} [data-setting="brand"] input[name="name"]`);
    await name.fill('Lamp Shop');
    await p.locator(`${W} #save-state[data-state="dirty"]`).waitFor();
    await p.click(`${W} [data-win="min"]`);
    await p.locator(W).waitFor({ state: 'hidden' });
    await p.locator('#dock button[aria-label^="Files"]').first().click();
    await p.locator('#win-files .osp').first().waitFor();
    await p.click('#set');
    assert.equal(await name.inputValue(), 'Lamp Shop');
    // With less motion, all of it is there with the window, not one level after the other.
    const deep = await p.evaluate(async () => {
      const see = () => getComputedStyle(document.querySelector('#win-settings [data-setting="brand"] input[name="name"]')!).visibility;
      document.querySelector<HTMLElement>('#win-settings [data-win="min"]')!.click();
      const off = see();
      document.querySelector<HTMLElement>('#set')!.click();
      return [off, see()];
    });
    assert.deepEqual(deep, ['hidden', 'visible']);
    await p.locator(`${W} [data-setting="brand"] button`, { hasText: /^Save/ }).click();
    await until(async () => (await p.evaluate(async () => (await (await fetch('/api/one/state')).json()).name)) === 'Lamp Shop', 'saved');
    await p.click(`${W} [data-win="close"]`);
    await classic.reload(); // Express, as it was left in the OS view
    await classic.waitForSelector('#app[data-page^="express:"]');
    await pick(classic, 'advanced'); // and changed there
    await until(async () => (await p.evaluate(async () => (await (await fetch('/api/one/state')).json()).prefs.settingsMode)) === 'advanced', 'kept');
    await p.click('#set');
    await p.waitForSelector(`${W} #app[data-page="advanced:home"]`);
    await p.reload();
    await p.waitForSelector('#kriya textarea');
    if (!(await p.locator(W).isVisible())) await p.click('#set');
    await p.waitForSelector(`${W} #app[data-page^="advanced:"]`, { timeout: 20_000 });
    assert.equal(await p.locator(`${W} [data-readonly]`).count(), 0);
  });

  test('its layout follows the window: beside Kriya at the left, narrow, and on a phone', async () => {
    const cols = () => p.locator(`${W} .s-layout`).evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
    const fits = () => p.locator(`${W} .set-page`).evaluate((e) => e.scrollWidth <= e.clientWidth);
    await p.click('button[data-form="left"]');
    await until(async () => (await cols()) === 2 && (await fits()), 'two columns');
    await p.setViewportSize({ width: 1180, height: 800 });
    await until(async () => (await cols()) === 1 && (await fits()), 'one column in a narrow window on a wide screen');
    const m = await k.ctx.newPage();
    m.on('pageerror', (e) => k.errors.push(e.message));
    await p.close();
    await m.setViewportSize({ width: 390, height: 844 });
    await m.goto(`${k.base}/universe`);
    if (await m.locator('#gone').isVisible()) await m.click('#gone-here');
    await m.locator('#talk .k-orb').waitFor();
    await m.evaluate(() => document.querySelector<HTMLElement>('#set')!.click());
    await m.waitForSelector(`${W} #app[data-page]`, { timeout: 20_000 });
    for (const to of ['#settings', '#settings/computers', '#settings/voice', '#settings/os-view']) {
      await go(m, to);
      await m.waitForTimeout(250);
      const [s, c] = await m.locator(`${W} .set-page`).evaluate((e) => [e.scrollWidth, e.clientWidth]);
      assert.ok(s! <= c!, `${to}: ${s} in ${c}`);
    }
    assert.deepEqual(k.errors, []);
  });
});

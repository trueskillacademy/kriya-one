import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// An open app shows by itself what changed in its data (server/livedata.ts, web/bridge.js), in the OS view and in Classic,
// also one made before there was that; and never at the cost of what the person is doing in it.
const root = path.resolve(import.meta.dirname, '..');
const KINDS = { plain: 'Plain', focus: 'Focus', listens: 'Listens' } as const;
type Kind = keyof typeof KINDS;

describe('Live data in open apps', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  let c: Page;
  const slug = (kind: Kind) => `tasks-${kind}`;
  let toolsDir = '';
  const until = async (f: () => Promise<boolean>, what: string, ms = 8000) => {
    const from = performance.now();
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 15))) if (await f().catch(() => false)) return performance.now() - from;
    assert.fail(`never: ${what}`);
  };
  /** Kriya writes into the app's data behind its back, as it does with a tool that has no verbs. */
  const add = (kind: Kind, text: string) => {
    const f = path.join(toolsDir, slug(kind), 'state', 'items.json');
    const l = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : [];
    fs.writeFileSync(f, JSON.stringify([...l, { text }]));
  };
  const win = (kind: Kind) => `#win-tool-${slug(kind)}`;
  const app = (kind: Kind, x = p) => x.locator(`${win(kind)} iframe.tool-frame:not([style*="hidden"])`).contentFrame();
  const open = async (kind: Kind, x = p) => {
    await x.evaluate((id) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!.click(), `tool:${slug(kind)}`);
    await app(kind, x).locator('#list').waitFor({ state: 'attached' });
  };
  const has = (kind: Kind, text: string, x = p) => async () => (await app(kind, x).locator('li', { hasText: text }).count()) === 1;

  before(async () => {
    k = await kriyaOne({ on: true, engine: true, testApps: false, prepare: (home: string) => {
      toolsDir = path.join(home, 'tools');
      for (const [kind, name] of Object.entries(KINDS)) {
        const dir = path.join(toolsDir, `tasks-${kind}`);
        fs.cpSync(path.join(root, 'test/fixtures/taskbook'), dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'index.html'), fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replace("HOW = 'plain'", `HOW = '${kind}'`));
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug: `tasks-${kind}`, name, description: 'A list.', summary: 'A list.', app: { start: 'start.mjs' }, window: { width: 420, height: 420 }, secrets: [], workers: false }));
        fs.mkdirSync(path.join(dir, 'state'));
        fs.writeFileSync(path.join(dir, 'state', 'items.json'), JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ text: `Task number ${i + 1}.` }))));
      }
    } });
    p = await k.page('/universe');
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForSelector('#kriya textarea');
    for (const kind of Object.keys(KINDS) as Kind[]) await open(kind), await until(has(kind, 'Task number 30.'), 'the list');
    c = await k.page('/');
  });
  after(async () => void (await k?.close()));

  test('an app that listens shows a change in well under a second; an older one within two; without a reload where it can', async () => {
    for (const [kind, ms] of [['listens', 1000], ['focus', 2000], ['plain', 2000]] as const) {
      await p.locator(`${win(kind)} iframe`).evaluate((e) => ((e as any).mark = true));
      const took: number[] = [];
      for (const n of ['one', 'two', 'three']) {
        add(kind, `Buy ${n}`);
        took.push(await until(has(kind, `Buy ${n}`), `${kind}: ${n}`));
      }
      console.log(`${kind}: ${took.map(Math.round).join(', ')} ms`);
      assert.ok(Math.max(...took) < ms, `${kind}: ${took}`);
      assert.equal(await p.locator(`${win(kind)} iframe`).evaluate((e) => (e as any).mark === true), kind !== 'plain', `${kind}: the same page`);
    }
  });

  test('put away, behind another window, in Classic’s canvas and on another device at once', async () => {
    const item = await k.agent('canvas_open_tool', { tool: slug('listens') });
    assert.ok(item.item_id, JSON.stringify(item));
    const inClassic = c.locator('iframe.frame').contentFrame();
    await inClassic.locator('li').first().waitFor();
    await p.click(`${win('listens')} .win-top [aria-label^="Minimise"]`);
    for (const kind of Object.keys(KINDS) as Kind[]) add(kind, 'While away');
    for (const kind of Object.keys(KINDS) as Kind[]) await until(has(kind, 'While away'), `${kind}, not in front`);
    await until(async () => (await inClassic.locator('li', { hasText: 'While away' }).count()) === 1, 'Classic');
    // What the person adds in one shows in the other, once.
    await inClassic.locator('#new').fill('From Classic');
    await inClassic.locator('#new').press('Enter');
    await until(has('listens', 'From Classic'), 'the other window');
    await open('listens');
  });

  test('Kriya sets what an open app shows and reads it back: from the dock, minimised, behind, and in two windows', async () => {
    const pressed = (x = p) => app('listens', x).locator('[data-filter][aria-pressed="true"]').getAttribute('data-filter');
    // It has an item since Classic opened it; closed there, the window has none that is open.
    for (const i of (await k.master('canvas_list', {})).items) await k.master('canvas_close', { item_id: i.id });
    await p.click('#win-tool-tasks-listens .win-top [aria-label^="Close"]');
    await open('listens');
    await p.locator(`${win('listens')} iframe`).evaluate((e) => ((e as any).mark = true));
    const first = await k.master('canvas_get_state', { tool: slug('listens') });
    assert.deepEqual(first.state, { filter: 'all' }, JSON.stringify(first));
    add('listens', 'Milk');
    await until(has('listens', 'Milk'), 'Milk');
    const from = performance.now();
    const set = await k.master('canvas_set_state', { tool: slug('listens'), state: { filter: 'short' } });
    await until(async () => (await pressed()) === 'short', 'Kriya’s filter');
    console.log(`state set by Kriya: ${Math.round(performance.now() - from)} ms with the call`);
    assert.equal(await app('listens').locator('li').count(), 1);
    // The person changes it: Kriya reads that.
    await app('listens').locator('[data-filter="all"]').click();
    await until(async () => (await k.master('canvas_get_state', { tool: slug('listens') })).state.filter === 'all', 'read back');
    await p.click(`${win('listens')} .win-top [aria-label^="Minimise"]`);
    await k.master('canvas_set_state', { tool: slug('listens'), state: { filter: 'short' } });
    await until(async () => (await pressed()) === 'short', 'minimised');
    assert.equal(await p.locator(`${win('listens')} iframe`).evaluate((e) => (e as any).mark), true, 'never loaded again');
    // Classic has the same item: both follow.
    await k.master('canvas_open_tool', { tool: slug('listens'), item_id: set.item_id });
    const inClassic = c.locator('iframe.frame:not([hidden])').contentFrame();
    await until(async () => (await inClassic.locator('[data-filter="short"]').getAttribute('aria-pressed')) === 'true', 'Classic');
    await k.master('canvas_set_state', { item_id: set.item_id, state: { filter: 'all' } });
    await until(async () => (await pressed()) === 'all' && (await inClassic.locator('[data-filter="all"]').getAttribute('aria-pressed')) === 'true', 'both');
    // The others were not touched.
    assert.equal(await app('focus').locator('[data-filter="all"]').getAttribute('aria-pressed'), 'true');
    await open('listens');
  });

  test('half-typed words, an open dialog, the scroll and the chosen view stay; then it catches up', async () => {
    for (const kind of ['plain', 'focus'] as const) {
      await open(kind);
      const a = app(kind);
      await a.locator('#new').click();
      await p.keyboard.type('half a sen');
      add(kind, `Meanwhile`);
      await p.waitForTimeout(2300);
      await p.keyboard.type('tence');
      assert.equal(await a.locator('#new').inputValue(), 'half a sentence', kind);
      await p.keyboard.press('Enter');
      await until(has(kind, 'half a sentence'), 'saved');
      await until(has(kind, 'Meanwhile'), `${kind}: caught up`);
      await a.locator('#ask').click();
      add(kind, 'Behind the dialog');
      await p.waitForTimeout(1500);
      assert.equal(await a.locator('#dlg').isVisible(), true, `${kind}: the dialog`);
      await a.locator('#no').click();
      await until(has(kind, 'Behind the dialog'), `${kind}: after the dialog`);
      await a.locator('html').evaluate(() => scrollTo(0, 500));
      add(kind, 'Scrolled');
      await until(has(kind, 'Scrolled'), 'there');
      await until(async () => (await app(kind).locator('html').evaluate(() => scrollY)) === 500, `${kind}: where it was`);
    }
    await app('focus').locator('[data-filter="short"]').click();
    add('focus', 'Tea');
    await until(has('focus', 'Tea'), 'Tea');
    assert.equal(await app('focus').locator('[data-filter="short"]').getAttribute('aria-pressed'), 'true');
  });

  test('nothing changed: nothing is loaded again and nothing moves', async () => {
    const f = path.join(toolsDir, slug('plain'), 'state', 'items.json');
    await p.locator(`${win('plain')} iframe`).evaluate((e) => ((e as any).mark = true));
    const loads = await app('plain').locator('html').evaluate(() => (window as any).loads);
    fs.writeFileSync(f, fs.readFileSync(f)); // the same again
    fs.writeFileSync(path.join(path.dirname(f), 'app.log'), 'noise');
    await p.waitForTimeout(1500);
    assert.equal(await p.locator(`${win('plain')} iframe`).evaluate((e) => (e as any).mark), true);
    assert.equal(await app('plain').locator('html').evaluate(() => (window as any).loads), loads);
  });

  test('after Kriya was away the open apps catch up by themselves', async () => {
    await k.restart(() => { for (const kind of Object.keys(KINDS) as Kind[]) add(kind, 'While Kriya was off'); });
    for (const kind of Object.keys(KINDS) as Kind[]) await until(has(kind, 'While Kriya was off'), `${kind} after the restart`, 30_000);
    add('listens', 'And after');
    await until(has('listens', 'And after'), 'the watch is back');
  });

  test('on a phone', async () => {
    const phone = await k.ctx.browser()!.newContext({ storageState: await k.ctx.storageState(), viewport: { width: 390, height: 844 }, hasTouch: true });
    const m = await phone.newPage();
    m.on('pageerror', (e) => k.errors.push(e.message));
    await m.goto(`${k.base}/universe`);
    await m.waitForSelector('[data-id]', { state: 'attached' });
    for (const kind of Object.keys(KINDS) as Kind[]) {
      await open(kind, m);
      await until(has(kind, 'While Kriya was off', m), 'the list');
      add(kind, 'On the phone');
      await until(has(kind, 'On the phone', m), `${kind} on the phone`);
    }
    await phone.close();
    assert.deepEqual(k.errors, []);
  });
});

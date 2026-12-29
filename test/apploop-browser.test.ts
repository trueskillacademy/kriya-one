import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { kriyaOne } from './universe-one.ts';

// APPLOOP1: every state a page sends comes back to it, so a page that answers a state with a state goes round for ever
// after two quick changes. web/bridge.js lets it settle on what the person chose; a page made right notices nothing.
const FIX = path.resolve(import.meta.dirname, 'fixtures/apploop');
const KINDS = ['right', 'answers', 'around', 'late'] as const;
type Kind = (typeof KINDS)[number];

describe('Apps that answer a state with a state', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let p: Page;
  let c: Page;
  const warned: string[] = [];
  const slug = (kind: Kind) => `days-${kind}`;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const app = (kind: Kind) => p.locator(`#win-tool-${slug(kind)} iframe.tool-frame`).contentFrame();
  const classic = () => c.locator('iframe.frame:not([hidden])').contentFrame();
  type App = ReturnType<typeof app>;
  const state = async (kind: Kind) => (await k.master('canvas_get_state', { tool: slug(kind) })).state;
  const drawn = (a: App) => a.locator('html').evaluate(() => (window as any).drawn.length as number);
  /** Real mouse clicks, `gap` ms apart: sent one after the other without waiting for the page to be done with each. */
  const click = async (a: App, ids: string[], gap = 40) => {
    const at = new Map<string, { x: number; y: number }>();
    for (const id of new Set(ids)) {
      const b = (await a.locator(`#${id}`).boundingBox())!;
      at.set(id, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    }
    const page = a.owner().page();
    const sent: Promise<void>[] = [];
    for (const id of ids) sent.push(page.mouse.click(at.get(id)!.x, at.get(id)!.y)), await wait(gap);
    await Promise.all(sent);
  };
  const until = async (f: () => Promise<boolean>, what: string, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (await f().catch(() => false)) return;
    assert.fail(`never: ${what}`);
  };
  /** Three seconds later the page and what Kriya reads stay still, on `day`. */
  const settled = async (kind: Kind, day: number, pages: App[] = [app(kind)]) => {
    await wait(3000);
    const from = await Promise.all(pages.map(drawn));
    await wait(1500);
    const to = await Promise.all(pages.map(drawn));
    assert.deepEqual(to, from, `${kind}: drawn again and again`);
    for (const a of pages) assert.equal(await a.locator('#day').textContent(), String(day), `${kind}: what is shown`);
    assert.equal((await state(kind)).day, day, `${kind}: what Kriya reads`);
  };
  const reset = async (kind: Kind) => {
    await k.master('canvas_set_state', { tool: slug(kind), state: { day: 0 } });
    await until(async () => (await app(kind).locator('#day').textContent()) === '0', 'back to 0');
    await wait(1500);
    warned.length = 0;
  };

  before(async () => {
    k = await kriyaOne({ engine: true, testApps: false, prepare: (home: string) => {
      for (const kind of KINDS) {
        const dir = path.join(home, 'tools', slug(kind));
        fs.cpSync(FIX, dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'index.html'), fs.readFileSync(path.join(FIX, 'index.html'), 'utf8').replace("HOW = 'right'", `HOW = '${kind}'`));
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug: slug(kind), name: `Days ${kind}`, description: 'Days.', summary: 'Days.', app: { start: 'start.mjs' }, window: { width: 420, height: 320 }, secrets: [], workers: false }));
      }
    } });
    // An ordinary connection (another device, not this machine): two quick changes are under way together.
    await k.ctx.route(/\/api\/canvas\/[\w-]+\/state$/, async (r) => (await wait(120), r.continue().catch(() => {})));
    p = await k.page('/universe');
    p.on('console', (m) => m.type() === 'warning' && /UPA/.test(m.text()) && warned.push(m.text()));
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForSelector('#kriya textarea');
    for (const kind of KINDS) {
      await p.evaluate((id) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!.click(), `tool:${slug(kind)}`);
      await app(kind).locator('#next').waitFor();
      await k.master('canvas_get_state', { tool: slug(kind) }); // from now on it is an item, with a state both have
    }
    await wait(1500);
  });
  after(async () => void (await k?.close()));
  const front = (kind: Kind) => p.evaluate((id) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!.click(), `tool:${slug(kind)}`);

  test('the calendar’s fault: Next, Next settles on the last choice', async () => {
    await front('answers');
    await reset('answers');
    await click(app('answers'), ['next', 'next']);
    await settled('answers', 2);
  });

  test('the longer way round (state → its data → state) settles on the last choice, with one warning at most', async () => {
    await front('around');
    for (const gap of [60, 130, 200, 260]) {
      await reset('around');
      await click(app('around'), ['next', 'next'], gap);
      await settled('around', 2);
      assert.ok(warned.length <= 1, warned.join('\n'));
    }
  });

  test('a page that answers a while later settles on what the person chose, with one warning at most', async () => {
    await front('late');
    const said: string[] = [];
    for (const gap of [100, 160, 200, 240, 300]) { // before, while and after the first change comes back
      await reset('late');
      await click(app('late'), ['next', 'next'], gap);
      await settled('late', 2);
      said.push(...warned);
    }
    assert.ok(said.length <= 1, said.join('\n'));
    // The person goes on: it is not dead.
    await click(app('late'), ['next']);
    await settled('late', 3);
  });

  /** Next, and Next again the moment the first has come back: the page's answer to the first is still to come. */
  const nextNext = async (a: App) => {
    await a.locator('html').evaluate(() => ((window as any).told = []));
    await click(a, ['next']);
    await until(async () => await a.locator('html').evaluate(() => (window as any).told.includes(1)), 'the first came back');
    await click(a, ['next']);
  };
  test('an answer that comes after the next click does not take the click back', async () => {
    await front('late');
    for (let i = 0; i < 3; i++) {
      await reset('late');
      await nextNext(app('late'));
      await settled('late', 2);
    }
  });

  test('a page that always answers with another state is stopped after a few rounds, says so once, and can still be used', async () => {
    await front('right');
    await reset('right');
    let posts = 0;
    const count = (r: import('playwright-core').Request) => void (r.method() === 'POST' && /\/state$/.test(new URL(r.url()).pathname) && posts++);
    p.on('request', count);
    const a = app('right');
    await a.locator('html').evaluate(() => {
      const U = (window as any).UPA;
      (window as any).spin = true;
      U.onState((s: any) => (window as any).spin && s.spin && setTimeout(() => U.setState({ spin: s.spin === 'a' ? 'b' : 'a' }), 30));
      U.setState({ spin: 'a' });
    });
    await wait(5000);
    const after = posts;
    await wait(1500);
    assert.equal(posts, after, 'still sending');
    assert.ok(posts >= 4 && posts <= 14, `${posts} sent`);
    assert.equal(warned.length, 1, warned.join('\n'));
    p.off('request', count);
    await click(a, ['next', 'next']);
    await until(async () => (await state('right')).day === 2, 'a click still counts');
    await a.locator('html').evaluate(() => ((window as any).spin = false));
    await wait(1500);
  });

  test('a slideshow that begins again with its few pictures goes on', async () => {
    await reset('right');
    const a = app('right');
    const all: number[] = [];
    void a.locator('html').evaluate(async () => {
      for (let i = 0; i < 15; i++) (window as any).UPA.setState({ picture: i % 2 }), await new Promise((r) => setTimeout(r, 1000));
      (window as any).UPA.setState({ picture: 'end' });
    });
    await until(async () => (all.push((await state('right')).picture), all.at(-1) === ('end' as any)), 'the end', 20_000);
    assert.ok(all.filter((x, i) => x !== all[i - 1]).length >= 14, 'every picture');
    assert.deepEqual(warned, []);
  });

  test('a correct page: fast real clicks there and back all count, the last one wins, nothing is stopped', async () => {
    await front('right');
    await reset('right');
    const a = app('right');
    await click(a, Array.from({ length: 30 }, (_, i) => (i % 2 ? 'prev' : 'next')));
    await click(a, ['next', 'next', 'next']);
    await settled('right', 3);
    await click(a, Array.from({ length: 12 }, (_, i) => (i % 2 ? 'prev' : 'next')), 150);
    await click(a, ['prev']);
    await settled('right', 2);
    assert.deepEqual(warned, []);
  });

  test('typing, dragging a slider and an animation with ever new states go through', async () => {
    await front('right');
    await reset('right');
    const a = app('right');
    await a.locator('#words').click();
    await p.keyboard.type('hello there, hello there', { delay: 15 });
    await until(async () => (await state('right')).words === 'hello there, hello there', 'the words');
    const box = (await a.locator('#slide').boundingBox())!;
    await p.mouse.move(box.x + 8, box.y + box.height / 2);
    await p.mouse.down();
    for (let i = 0; i < 3; i++) for (const x of [0.9, 0.1]) await p.mouse.move(box.x + box.width * x, box.y + box.height / 2, { steps: 4 });
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 2 });
    await p.mouse.up();
    const at = Number(await a.locator('#slide').inputValue());
    assert.ok(at > 30 && at < 70, String(at));
    await until(async () => (await state('right')).slide === at, 'the slider');
    const sent = await a.locator('html').evaluate(async () => {
      for (let i = 1; i <= 120; i++) (window as any).UPA.setState({ frame: i, busy: i % 2 === 0 }), await new Promise((r) => setTimeout(r, 16));
      return 120;
    });
    await until(async () => (await state('right')).frame === sent, 'the last frame');
    assert.deepEqual(warned, []);
  });

  test('a search that is sent after a pause may go back to the words before', async () => {
    await front('right');
    await reset('right');
    const a = app('right');
    await a.locator('#words').evaluate((e) => {
      let t = 0;
      (e as HTMLInputElement).oninput = () => (clearTimeout(t), (t = window.setTimeout(() => (window as any).UPA.setState({ search: (e as HTMLInputElement).value }), 200)));
      (e as HTMLInputElement).value = '';
    });
    await a.locator('#words').click();
    for (const key of ['a', 'b', 'c', 'Backspace', 'c', 'Backspace', 'Backspace']) await p.keyboard.press(key), await wait(260);
    await until(async () => (await state('right')).search === 'a', 'the last search');
    await wait(1000);
    assert.equal((await state('right')).search, 'a');
    assert.deepEqual(warned, []);
  });

  test('a setState that changes nothing is not sent; one that goes back while the change is on its way is', async () => {
    await reset('right');
    let posts = 0;
    const count = (r: import('playwright-core').Request) => void (r.method() === 'POST' && /\/state$/.test(new URL(r.url()).pathname) && posts++);
    p.on('request', count);
    const a = app('right');
    await a.locator('html').evaluate(async () => {
      const U = (window as any).UPA;
      for (let i = 0; i < 5; i++) await U.setState({ day: 0 });
    });
    assert.equal(posts, 0, 'nothing changed');
    await a.locator('html').evaluate(() => {
      const U = (window as any).UPA;
      void U.setState({ list: [1] });
      void U.setState({ list: [] });
      void U.setState({ list: [1] });
    });
    await until(async () => posts === 3 && JSON.stringify((await state('right')).list) === '[1]', 'all three');
    // An app may change the object it was given and send that: it is a change.
    await a.locator('html').evaluate(async () => {
      const U = (window as any).UPA;
      U.state.list.push(2);
      await U.setState(U.state);
    });
    assert.deepEqual((await state('right')).list, [1, 2]);
    p.off('request', count);
  });

  for (const kind of KINDS)
    test(`two windows on the same app agree: ${kind}`, async () => {
      if (!c) (c = await k.page('/')), await wait(2500); // until here there was one window
      await front(kind);
      await k.master('canvas_open_tool', { tool: slug(kind) });
      await until(async () => (await classic().locator('title').textContent())!.startsWith('Days') && (await classic().locator('html').evaluate(() => location.pathname)).includes(slug(kind)), 'open in Classic too');
      for (const gap of kind === 'late' ? [40, 200, 260] : [40]) {
        await reset(kind);
        await until(async () => (await classic().locator('#day').textContent()) === '0', 'both at 0');
        await click(app(kind), ['next', 'next'], gap);
        await settled(kind, 2, [app(kind), classic()]);
      }
      if (kind === 'late') {
        await reset(kind);
        await until(async () => (await classic().locator('#day').textContent()) === '0', 'both at 0');
        await nextNext(app(kind));
        await settled(kind, 2, [app(kind), classic()]);
      }
      await click(classic(), ['next', 'next', 'next']);
      await settled(kind, 5, [app(kind), classic()]);
      // And Kriya still sets what both show.
      await k.master('canvas_set_state', { tool: slug(kind), state: { day: 9 } });
      await settled(kind, 9, [app(kind), classic()]);
    });

  test('no script errors', () => assert.deepEqual(k.errors, []));
});

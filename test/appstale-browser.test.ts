import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { FrameLocator, Page } from 'playwright-core';
import { freePort } from './harness.ts';
import { kriyaOne } from './universe-one.ts';

// APPSTALE1: an app that was open while the phone slept, the connection was lost or the browser kept the page aside shows
// what its state is NOW, not what it was. Once for all apps, in the OS view and in Classic; and nothing is drawn again when
// nothing changed, nothing the person types is lost, and what they chose meanwhile stays.
const FIX = path.resolve(import.meta.dirname, 'fixtures');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => Promise<boolean>, what: string, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(30)) if (await f().catch(() => false)) return;
  assert.fail(`never: ${what}`);
};

/** The way between the browser and Kriya: `cut` nothing gets through, `deaf` it stays open and what Kriya says is lost. */
async function line(to: number) {
  const at = await freePort(2);
  const way = { at, cut: false, deaf: false, drop: () => pairs.forEach((s) => s.destroy()) };
  const pairs = new Set<net.Socket>();
  const servers = [0, 1].map((n) => net.createServer((a) => {
    if (way.cut) return void a.destroy();
    const b = net.connect(to + n, '127.0.0.1');
    for (const s of [a, b]) pairs.add(s), s.on('error', () => {}), s.on('close', () => (pairs.delete(s), a.destroy(), b.destroy()));
    a.on('data', (d) => b.write(d));
    b.on('data', (d) => way.deaf || a.write(d));
  }).listen(at + n, '127.0.0.1'));
  return Object.assign(way, { close: () => (way.drop(), servers.forEach((s) => s.close())) });
}

for (const view of ['OS view', 'Classic'] as const) describe(`An open app after the page slept: ${view}`, () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  let way: Awaited<ReturnType<typeof line>>;
  let p: Page;
  let base = '';
  const os = view === 'OS view';
  const app = (slug: string, x = p): FrameLocator => os ? x.locator(`#win-tool-${slug} iframe.tool-frame`).contentFrame() : x.locator('iframe.frame:not([hidden])').contentFrame();
  const open = async (slug: string, x = p) => {
    if (os) await x.evaluate((id) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!.click(), `tool:${slug}`);
    else await k.master('canvas_open_tool', { tool: slug });
    await until(async () => (await app(slug, x).locator('title').textContent()) === (slug.startsWith('list-') ? 'Tasks' : slug === 'answers' ? 'Days' : 'Viewer'), `${slug} is open`);
  };
  const set = async (state: object, tool = 'viewer') => {
    const r = await k.master('canvas_set_state', { tool, state });
    assert.ok(!r.error, JSON.stringify(r));
  };
  const model = (x = p) => app('viewer', x).locator('#model').textContent();
  const shows = (name: string, x = p) => until(async () => (await model(x)) === name, `${name} is shown`);
  const draws = () => app('viewer').locator('html').evaluate(() => (window as any).draws as number);
  /** The screen goes off and on again, as the page sees it. */
  const screen = (on: boolean, x = p) => x.evaluate((on) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (on ? 'visible' : 'hidden') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !on });
    document.dispatchEvent(new Event('visibilitychange'));
  }, on);
  const asleep = async (meanwhile: () => Promise<unknown>, x = p) => {
    await screen(false, x);
    way.deaf = true;
    try {
      await meanwhile();
      await wait(300);
    } finally {
      way.deaf = false;
      await screen(true, x);
    }
  };
  const away = async (meanwhile: () => Promise<unknown>) => {
    way.cut = true;
    way.drop();
    try {
      await meanwhile();
      await wait(300);
    } finally {
      way.cut = false;
    }
  };
  const start = async (model: string) => {
    await set({ model, view: 'front', note: '' });
    await shows(model);
    await wait(400);
  };

  before(async () => {
    k = await kriyaOne({ engine: true, testApps: false, main: path.join(FIX, 'clock-main.mjs'), prepare: (home: string) => {
      const put = (slug: string, from: string, how = (s: string) => s) => {
        const dir = path.join(home, 'tools', slug);
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(path.join(FIX, 'apploop/start.mjs'), path.join(dir, 'start.mjs'));
        fs.writeFileSync(path.join(dir, 'index.html'), how(fs.readFileSync(path.join(FIX, from, 'index.html'), 'utf8')));
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ slug, name: slug, description: 'An app.', summary: 'An app.', app: { start: 'start.mjs' }, window: { width: 420, height: 320 }, secrets: [], workers: false }));
      };
      put('viewer', 'viewer');
      put('fresh', 'viewer');
      for (const how of ['listens', 'plain']) {
        put(`list-${how}`, 'taskbook', (s) => s.replace("HOW = 'plain'", `HOW = '${how}'`));
        fs.copyFileSync(path.join(FIX, 'taskbook/start.mjs'), path.join(home, 'tools', `list-${how}`, 'start.mjs'));
        fs.mkdirSync(path.join(home, 'tools', `list-${how}`, 'state'));
        fs.writeFileSync(path.join(home, 'tools', `list-${how}`, 'state', 'items.json'), JSON.stringify([{ text: `Old in ${how}` }]));
      }
      put('answers', 'apploop', (s) => s.replace("HOW = 'right'", "HOW = 'answers'"));
    } });
    way = await line(Number(new URL(k.base).port));
    base = `http://localhost:${way.at}`;
    p = await k.ctx.newPage();
    p.on('pageerror', (e) => k.errors.push(e.message));
    await p.goto(base + (os ? '/universe' : '/'));
    await p.waitForSelector(os ? '#kriya textarea' : '#composer textarea, #input');
    await until(async () => !(await k.master('canvas_list', {})).error, 'Kriya’s session');
    await open('viewer');
    await start('House');
  });
  after(async () => {
    way?.close();
    await k?.close();
  });

  test('the screen was off: the finished model is there, drawn once', async () => {
    await start('Farm 1');
    const from = await draws();
    await asleep(() => set({ model: 'Farm 2' }));
    await shows('Farm 2');
    await wait(700);
    assert.equal(await draws(), from + 1);
  });

  test('the connection was lost', async () => {
    await start('Farm 3');
    await away(() => set({ model: 'Farm 4' }));
    await shows('Farm 4');
    await set({ model: 'Farm 5' });
    await shows('Farm 5'); // and it goes on hearing
  });

  test('the browser brings the page back from its cache', async () => {
    await start('Farm 6');
    await screen(false);
    way.deaf = true;
    await set({ model: 'Farm 7' });
    await wait(300);
    way.deaf = false;
    await p.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await shows('Farm 7');
  });

  test('a long sleep: what the page may load had run out', async () => {
    await start('Farm 8');
    await asleep(async () => {
      await set({ model: 'Farm 9' });
      fs.writeFileSync(path.join(k.home, 'clock'), String(40 * 60_000)); // server/canvasorigin.ts IDLE_MS is 30 minutes
      await wait(200);
    });
    await shows('Farm 9');
    await app('viewer').locator('#plan').click(); // and it can be used
    await until(async () => (await k.master('canvas_get_state', { tool: 'viewer' })).state.view === 'plan', 'the choice reached Kriya');
  });

  test('nothing changed: nothing is drawn again', async () => {
    await start('Farm 10');
    const from = await draws();
    for (let i = 0; i < 5; i++) await asleep(async () => {});
    await away(async () => {});
    await wait(5000);
    assert.equal(await draws(), from);
  });

  test('what is being typed stays; the state comes when the person is done', async () => {
    await start('Farm 11');
    const note = app('viewer').locator('#note');
    await note.click();
    await p.keyboard.type('half a sen');
    await asleep(() => set({ model: 'Farm 12', note: 'from Kriya' }));
    await wait(2500);
    await p.keyboard.type('tence');
    assert.equal(await note.inputValue(), 'half a sentence');
    await note.evaluate((e) => (e as HTMLElement).blur());
    await shows('Farm 12');
  });

  test('what was chosen here while the connection was lost stays, and Kriya hears of it', async () => {
    await start('Farm 13');
    await away(async () => {
      await app('viewer').locator('#plan').click();
      await wait(300);
      await set({ model: 'Farm 14' });
    });
    await shows('Farm 14');
    await until(async () => (await k.master('canvas_get_state', { tool: 'viewer' })).state.view === 'plan', 'the choice reached Kriya');
    assert.equal(await app('viewer').locator('#view').textContent(), 'plan');
  });

  test('Kriya changed the same thing after that: Kriya’s is the newest', async () => {
    await start('Farm 15');
    await away(async () => {
      await app('viewer').locator('#plan').click();
      await wait(1200);
      await set({ view: 'side' });
    });
    await until(async () => (await app('viewer').locator('#view').textContent()) === 'side', 'the later one');
    await wait(1500);
    assert.equal((await k.master('canvas_get_state', { tool: 'viewer' })).state.view, 'side');
  });

  for (const how of ['listens', 'plain']) test(`its data changed while the screen was off for long: an app that ${how === 'plain' ? 'does not listen' : 'listens'}`, async () => {
    const list = () => os ? p.locator(`#win-tool-list-${how} iframe.tool-frame:not([style*="hidden"])`).contentFrame() : app(`list-${how}`);
    const has = (text: string) => until(async () => (await list().locator('li', { hasText: text }).count()) === 1, text);
    await open(`list-${how}`);
    await has(`Old in ${how}`);
    await asleep(async () => {
      fs.writeFileSync(path.join(k.home, 'tools', `list-${how}`, 'state', 'items.json'), JSON.stringify([{ text: 'Milk' }]));
      const clock = path.join(k.home, 'clock');
      fs.writeFileSync(clock, String((fs.existsSync(clock) ? Number(fs.readFileSync(clock, 'utf8')) : 0) + 40 * 60_000));
      await wait(1500);
    });
    await has('Milk');
  });

  test('an app that answers a state with a state stays quiet', async () => {
    await open('answers');
    await set({ day: 3 }, 'answers');
    const a = app('answers');
    const drawn = () => a.locator('html').evaluate(() => (window as any).drawn.length as number);
    await until(async () => (await a.locator('#day').textContent()) === '3', 'day 3');
    await wait(1200);
    let posts = 0;
    p.on('request', (r) => void (r.method() === 'POST' && /\/state$/.test(new URL(r.url()).pathname) && posts++));
    const from = await drawn();
    for (let i = 0; i < 3; i++) await asleep(async () => {});
    await wait(1500);
    assert.deepEqual([await drawn(), posts], [from, 0], 'nothing changed');
    await asleep(() => set({ day: 5 }, 'answers'));
    await until(async () => (await a.locator('#day').textContent()) === '5', 'day 5');
    await wait(2500);
    assert.deepEqual([await drawn() - from, posts <= 1], [1, true], `drawn once, ${posts} sent`);
  });

  if (os) test('opened from the dock, and Kriya reached it only while it was away', async () => {
    await open('fresh');
    await away(() => set({ model: 'First' }, 'fresh'));
    await until(async () => (await app('fresh').locator('#model').textContent()) === 'First', 'the first state');
  });

  test('the page by itself, in a tab of its own', async () => {
    const { item_id } = await k.master('canvas_set_state', { tool: 'viewer', state: { model: 'Tab 1' } });
    const t = await k.ctx.newPage();
    await t.goto(`${base}/tools/viewer/app/?item=${item_id}`);
    const now = (name: string) => until(async () => (await t.locator('#model').textContent()) === name, name);
    await now('Tab 1');
    await wait(500);
    await asleep(() => set({ model: 'Tab 2' }), t);
    await now('Tab 2');
    await away(() => set({ model: 'Tab 3' }));
    await now('Tab 3');
    await t.close();
  });

  test('on a phone; and opened again, it has the newest', async () => {
    const phone = await k.ctx.browser()!.newContext({ storageState: await k.ctx.storageState(), viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const m = await phone.newPage();
    m.on('pageerror', (e) => k.errors.push(e.message));
    await m.goto(base + (os ? '/universe' : '/'));
    if (os) await m.waitForSelector('[data-id]', { state: 'attached' });
    else await m.waitForSelector('iframe.frame', { state: 'attached' });
    await open('viewer', m);
    await set({ model: 'Barn 1', note: '' });
    await shows('Barn 1', m);
    await asleep(() => set({ model: 'Barn 2' }), m);
    await shows('Barn 2', m);
    if (process.env.SHOTS) for (const colorScheme of ['light', 'dark'] as const) {
      await m.emulateMedia({ colorScheme });
      if (!os) await m.evaluate(() => [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent?.trim() === 'Canvas')!.click());
      await wait(400);
      await m.screenshot({ path: path.join(process.env.SHOTS, `${os ? 'osview' : 'classic'}-phone-${colorScheme}.png`) });
    }
    await set({ model: 'Barn 3' });
    await m.reload();
    if (os) await m.waitForSelector('[data-id]', { state: 'attached' }), await open('viewer', m);
    await shows('Barn 3', m);
    await phone.close();
    assert.deepEqual(k.errors, []);
  });
});

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { tmpDir } from './harness.ts';
import { kriyaOne } from './universe-one.ts';

// WAKELOCK2: "In use" also keeps the screen awake while Kriya works on what was typed on this device, for a limited time, in
// both views; what was typed on another device does not. A refused lock is asked for again by itself.
// navigator.wakeLock is played by a stand-in that tells each change in the console (asking the page counts as a press).

describe('Keep the screen awake while Kriya works on a typed request', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  const now = new WeakMap<Page, { held: number; asked: number }>();
  const open = async (at: string, o: { mode?: string; work?: number; refuse?: number; stream?: boolean } = {}) => {
    const p = await k.ctx.newPage();
    now.set(p, { held: 0, asked: 0 });
    p.on('console', (m) => m.text().startsWith('WAKE ') && now.set(p, JSON.parse(m.text().slice(5))));
    p.on('pageerror', (e) => k.errors.push(e.message));
    await p.addInitScript((x) => {
      const w = { asked: 0, held: 0 };
      const tell = () => console.log(`WAKE ${JSON.stringify(w)}`);
      if (x.stream) {
        const Real = window.EventSource;
        window.EventSource = class extends Real {
          constructor(u: string | URL, i?: EventSourceInit) {
            super(u, i);
            if (String(u).includes('/api/events')) (window as any).stream = this;
          }
        } as typeof EventSource;
      }
      localStorage.setItem('upa.keepAwake', x.mode ?? 'voice');
      localStorage.setItem('upa.wakeLingerMs', '500');
      localStorage.setItem('upa.wakeWorkMs', String(x.work ?? 60_000));
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
        w.asked++;
        tell();
        if (w.asked <= (x.refuse ?? 0)) throw new DOMException('no', 'NotAllowedError');
        w.held++;
        tell();
        const s = Object.assign(new EventTarget(), { released: false, release: async () => {
          if (s.released) return;
          s.released = true;
          w.held--;
          tell();
          s.dispatchEvent(new Event('release'));
        } });
        return s;
      } } });
    }, o);
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(k.base + at);
    return p;
  };
  const held = (p: Page) => now.get(p)!.held;
  const until = async (p: Page, n: number, what: string, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(40)) if (held(p) === n) return;
    assert.fail(`never ${n}: ${what}`);
  };
  /** Held all the time for ms. */
  const stays = async (p: Page, ms: number, what: string) => {
    for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(40)) assert.equal(held(p), 1, what);
  };
  const VIEWS = {
    os: { at: '/universe', async type(p: Page, text: string) {
      await p.click('[data-tab-to="kriya"]');
      await p.locator('#conv textarea').fill(text);
      await p.locator('#conv textarea').press('Enter');
    } },
    classic: { at: '/', async type(p: Page, text: string) {
      await p.locator('#input').fill(text);
      await p.locator('#input').press('Enter');
    } },
  };
  before(async () => void (k = await kriyaOne({ engine: true, testApps: false })));
  after(async () => void (await k?.close()));
  afterEach(async () => void (await Promise.all(k.ctx.pages().map((p) => p.close()))));

  for (const [name, v] of Object.entries(VIEWS)) {
    test(`${name}: held for as long as Kriya works on it, then let go`, { timeout: 60_000 }, async () => {
      const p = await open(v.at);
      await v.type(p, 'think 6');
      await until(p, 1, 'typed');
      await p.waitForTimeout(1500); // Kriya has begun; the linger after the last key is over
      await stays(p, 3000, 'Kriya works on it');
      await until(p, 0, 'let go after the answer', 15_000);
      assert.deepEqual(k.errors, []);
    });

    test(`${name}: a turn that never ends lets the screen sleep after the limit`, { timeout: 60_000 }, async () => {
      const p = await open(v.at, { work: 3000 });
      await v.type(p, 'think 14');
      await p.waitForTimeout(1500);
      await until(p, 1, 'Kriya works on it', 1500);
      await until(p, 0, 'the limit', 8000);
      await p.waitForTimeout(2000);
      assert.equal(held(p), 0, 'and it stays let go');
      await p.waitForTimeout(8000); // the turn ends before the next test
    });
  }

  test('classic: the connection is lost for a while during the work: still held, and let go after the answer', { timeout: 60_000 }, async () => {
    const q = await open('/', { stream: true });
    await VIEWS.classic.type(q, 'think 24');
    await q.waitForTimeout(1500); // sent, and the linger after the last key is over
    // From here on the page hears only what the test says. Known fault, not covered here: a page that loads in a pause of under
    // 1.5 s between two turns can go on showing "idle", for the server (master.ts publishView) never told anyone of the pause.
    await q.evaluate(() => {
      const { stream } = window as any;
      const hear = stream.onmessage;
      stream.onmessage = null;
      (window as any).master = (status: string) => hear({ data: JSON.stringify({ type: 'master', status: { status, inbox: 0, contextPct: null } }) });
      (window as any).master('working');
    });
    await until(q, 1, 'Kriya works on it');
    // The stream fails: after 8 s the panel no longer knows what the assistant does (UI5), which is not "it is idle".
    await q.evaluate(() => (window as any).stream.onerror());
    await stays(q, 16_000, 'Kriya still works on it');
    assert.match((await q.locator('#status-blob').getAttribute('aria-label')) ?? '', /^Connecting/, 'the panel did not know');
    await q.evaluate(() => (window as any).master('idle'));
    await until(q, 0, 'let go after the answer');
    await q.waitForTimeout(8000); // the turn ends before the next test
  });

  test('typed on another device: this screen may sleep', { timeout: 60_000 }, async () => {
    const [mine, other] = [await open('/universe'), await open('/')];
    await other.bringToFront();
    await VIEWS.classic.type(other, 'think 5');
    await until(other, 1, 'typed there');
    await other.waitForTimeout(2500);
    assert.equal(now.get(mine)!.asked, 0);
  });

  test('always, and the phone refuses twice: held without a touch', { timeout: 60_000 }, async () => {
    const p = await open('/universe', { mode: 'always', refuse: 2 });
    await until(p, 1, 'asked for again', 15_000);
    assert.equal(now.get(p)!.asked, 3);
  });

  // ---- the setting: one choice for both views, used at once, with what the lock really does below it
  const SHOTS = process.env.KRIYA_SHOTS || tmpDir('wake-shots');
  const line = (p: Page) => p.locator('[data-wake]');
  const is = (p: Page, what: string) => p.locator(`[data-wake="${what}"]`).waitFor();
  const pick = (p: Page, name: string) => p.getByRole('radiogroup', { name: 'Keep screen awake' }).getByRole('radio', { name, exact: true }).click();
  const chosen = (p: Page) => p.getByRole('radiogroup', { name: 'Keep screen awake' }).locator('[aria-checked="true"]').innerText();
  const openOs = async (p: Page) => {
    await p.locator('#home, #icons').getByText('Settings', { exact: true }).first().click();
    await p.locator('#win-settings #app[data-page]').waitFor({ timeout: 20_000 });
    await p.evaluate(async () => { (await import('/ui/one/place.js' as any)).place.hash = '#settings/voice/awake'; });
    await line(p).waitFor();
  };
  const openClassic = async (p: Page) => {
    await p.waitForFunction(() => (window as any).kriyaWake);
    await p.evaluate(async () => (await import('/ui/app/settings-menu.js' as any)).settings('voice'));
    await line(p).scrollIntoViewIfNeeded();
  };
  const VIEW = { os: ['/universe', openOs], classic: ['/', openClassic] } as const;
  for (const [name, [at, show]] of Object.entries(VIEW)) {
    for (const theme of ['light', 'dark'] as const) {
      test(`the setting on a phone, ${name}, ${theme}: Off, In use, Always, the real state, a refusal`, { timeout: 60_000 }, async () => {
        const p = await open(at, { refuse: 0 });
        await p.emulateMedia({ colorScheme: theme });
        await show(p);
        await pick(p, 'Always');
        await until(p, 1, 'Always, at once');
        await p.waitForTimeout(1500);
        assert.equal(held(p), 1, 'and it stays');
        await is(p, 'awake');
        await p.screenshot({ path: path.join(SHOTS, `awake-${name}-phone-${theme}.png`) });
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
        await pick(p, 'Off');
        await until(p, 0, 'Off, at once');
        await is(p, 'off');
        await pick(p, 'In use');
        await until(p, 0, 'idle'); // the linger is half a second here
        await is(p, 'idle');
        await p.evaluate(() => Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => { throw new DOMException('no', 'NotAllowedError'); } } }));
        await pick(p, 'Always');
        await is(p, 'refused');
        assert.match(await line(p).innerText(), /battery saver/);
        await p.screenshot({ path: path.join(SHOTS, `refused-${name}-phone-${theme}.png`) });
        assert.deepEqual(k.errors, []);
      });
    }
  }

  test('one choice for both views: changed in one tab, it is used and shown in the other at once', { timeout: 60_000 }, async () => {
    const os = await open('/universe');
    const classic = await open('/');
    await openOs(os);
    await openClassic(classic);
    await os.bringToFront();
    await pick(os, 'Always');
    await until(classic, 1, 'Classic holds it too');
    assert.equal(await chosen(classic), 'Always');
    await classic.bringToFront();
    await pick(classic, 'Off');
    await until(os, 0, 'and lets go');
    assert.equal(await chosen(os), 'Off');
  });

  test('without the API, or without https, the setting says so; the search finds it in both modes', { timeout: 60_000 }, async () => {
    const p = await k.ctx.newPage();
    await p.addInitScript(() => {
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined });
      Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
    });
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(`${k.base}/universe`);
    await openOs(p);
    await is(p, 'insecure');
    assert.match(await line(p).innerText(), /https/);
    const found = await p.evaluate(async () => {
      const R = await import('/ui/one/routes.js' as any);
      return ['express', 'advanced'].map((m) => R.search('screen awake', m).here[0]?.href);
    });
    assert.deepEqual(found, ['#settings/voice/awake', '#settings/voice/awake']);
  });
});

import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { MIC } from './oshandsfree-cases.ts';
import { kriyaOne } from './universe-one.ts';

// OSWAKE1: the screen stays awake while the OS view is in use (web/wakelock.js, web/app/wake.js, as in Classic), with
// navigator.wakeLock played by a stand-in that counts: held by a recording, and by a press or a key, also inside an app's
// own frame; let go when idle; asked for again when the page is back in front; never when the setting is off.

describe('Keep the screen awake in the OS view', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;
  const LINGER = 1500; // instead of a minute
  // The page tells each change in its console: asking the page (evaluate) counts as a person's press in Chromium.
  const now = new WeakMap<Page, { held: number; asked: number }>();
  const open = async (mode: string, linger = LINGER) => {
    const p = await k.ctx.newPage();
    now.set(p, { held: 0, asked: 0 });
    p.on('console', (m) => m.text().startsWith('WAKE ') && now.set(p, JSON.parse(m.text().slice(5))));
    p.on('pageerror', (e) => k.errors.push(e.message));
    await p.addInitScript(([m, l]) => {
      const w = window as any;
      w.__wake = { asked: 0, held: 0 };
      const tell = () => console.log(`WAKE ${JSON.stringify(w.__wake)}`);
      try {
        localStorage.setItem('upa.keepAwake', m as string);
        localStorage.setItem('upa.wakeLingerMs', String(l));
      } catch {}
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
        w.__wake.asked++;
        w.__wake.held++;
        tell();
        const s = Object.assign(new EventTarget(), { released: false, release: async () => {
          if (s.released) return;
          s.released = true;
          w.__wake.held--;
          tell();
          s.dispatchEvent(new Event('release'));
        } });
        w.__last = s;
        return s;
      } } });
    }, [mode, linger] as const);
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(`${k.base}/universe`);
    await p.locator('#talk .k-orb').waitFor();
    return p;
  };
  const held = (p: Page) => now.get(p)!.held;
  const until = async (p: Page, n: number, what: string, ms = 5000) => {
    for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(40)) if (held(p) === n) return;
    assert.fail(`never ${n}: ${what}; ${JSON.stringify(await p.evaluate(() => (window as any).kriyaWake?.state() ?? 'no wake lock here'))}`);
  };
  before(async () => {
    k = await kriyaOne({ on: true });
    await k.ctx.addInitScript(MIC);
    await k.ctx.route('**/api/voice/status**', (r) => r.fulfill({ json: { engine: 'native', asr: true, tts: true } }));
    await k.ctx.route('**/api/voice/transcribe**', (r) => r.fulfill({ json: { text: '' } }));
  });
  after(async () => void (await k?.close()));

  afterEach(async () => void (await Promise.all(k.ctx.pages().map((p) => p.close())))); // one page listens at a time

  test('in use: a press holds it, idle lets it go, a press or a key inside an app’s own frame holds it again', async () => {
    const p = await open('voice');
    assert.equal(held(p), 0, 'nothing happened yet');
    await p.click('[data-tab-to="kriya"]');
    await until(p, 1, 'a press on the page');
    await until(p, 0, 'let go when idle');
    await p.click('[data-tab-to="desk"]');
    await p.locator('#home, #icons').getByText('Test Table', { exact: true }).first().click();
    const add = p.frameLocator('#win-test iframe').getByRole('button', { name: 'Add a line' });
    await add.waitFor();
    await until(p, 0, 'let go when idle, with the app open', 9000);
    await add.click();
    await until(p, 1, 'a press inside the app');
    await until(p, 0, 'idle again', 9000);
    await p.keyboard.type('x'); // the new line has the keyboard
    await until(p, 1, 'a key inside the app');
    await until(p, 0, 'idle again', 9000);
    // Back in front while still wanted: asked for again.
    await add.click();
    await until(p, 1, 'held');
    const { asked } = now.get(p)!;
    await p.evaluate(() => {
      const show = (v: string) => (Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }), document.dispatchEvent(new Event('visibilitychange')));
      show('hidden');
      void (window as any).__last.release();
      setTimeout(() => show('visible'), 600);
    });
    await until(p, 0, 'hidden', 400);
    await until(p, 1, 'asked for again in front');
    assert.ok(now.get(p)!.asked > asked);
    await p.close();
  });

  test('a recording holds it for as long as it runs, however long nobody touches the screen', async () => {
    const p = await open('voice', 300);
    await p.click('[data-tab-to="kriya"]');
    await p.click('#conv .k-gear');
    await p.click('.kw-pop [data-way="hands"]');
    for (const end = Date.now() + 10_000; Date.now() < end; await p.waitForTimeout(50)) if (await p.evaluate(async () => (await import('/ui/voice.js' as any)).handsFreeState().phase) === 'listening') break;
    await until(p, 0, 'only listening does not hold it');
    await p.evaluate(() => void (window as any).__say([[0, 0.4], [2.5, 0]]));
    await until(p, 1, 'recording');
    await p.waitForTimeout(1500);
    assert.equal(held(p), 1);
    await until(p, 0, 'over', 9000);
    await p.close();
  });

  test('off: never; always: from the start, and it stays', async () => {
    const off = await open('off');
    await off.click('[data-tab-to="kriya"]');
    await off.waitForTimeout(800);
    assert.equal(now.get(off)!.asked, 0);
    await off.close();
    const always = await open('always');
    await until(always, 1, 'without a press');
    await always.waitForTimeout(2500);
    assert.equal(held(always), 1);
    await always.close();
    assert.deepEqual(k.errors, []);
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { launchChromium } from './fixtures.ts';

// The one start screen (web/shared/kriya-start.js) alone on a page with no Kriya styles: the countdown and everything that
// ends it, a saved engine that is gone, a start that fails, keyboard and screen reader. SCREENSHOT_DIR: pictures too.

const JS = path.resolve(import.meta.dirname, '..', 'web', 'shared', 'kriya-start.js');
const SHOTS = process.env.SCREENSHOT_DIR || '';
const DATA = {
  engines: [
    { id: 'claude', label: 'Claude Code', ready: true, models: [{ id: 'sonnet', label: 'Sonnet' }, { id: 'opus', label: 'Opus' }], efforts: ['low', 'medium', 'high'] },
    { id: 'codex', label: 'Codex', ready: false, why: 'Kriya can’t check its commands yet.', models: [], efforts: [] },
    { id: 'local', label: 'Local model', ready: true, models: [{ id: 'qwen', label: 'Qwen' }], efforts: [] },
  ],
  last: { engine: 'claude', model: 'opus', effort: 'high', auto: true } as any,
};
const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>An app</title>
<style>:root{color-scheme:light dark} body{margin:16px;font-family:serif} button{background:red;font-size:40px} p{color:lime}</style>
<main><button id="other">Other</button><kriya-start app-name="Live Captions"></kriya-start></main><script type="module" src="/kriya-start.js"></script></html>`;

describe('kriya-start alone on a page', { concurrency: 4 }, () => {
  let browser: Browser;
  let server: http.Server;
  let base = '';
  before(async () => {
    server = http.createServer((q, r) => (q.url === '/kriya-start.js' ? r.writeHead(200, { 'content-type': 'text/javascript' }).end(fs.readFileSync(JS)) : r.writeHead(200, { 'content-type': 'text/html' }).end(PAGE)));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
    browser = await launchChromium();
  });
  after(async () => {
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
  });

  async function open(o: { data?: any; seconds?: string; viewport?: { width: number; height: number }; scheme?: 'light' | 'dark'; fail?: string[]; wait?: boolean; clock?: boolean } = {}) {
    const ctx = await browser.newContext({ viewport: o.viewport ?? { width: 480, height: 640 }, colorScheme: o.scheme ?? 'light' });
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000);
    const errors: string[] = [];
    p.on('pageerror', (e) => errors.push(e.message));
    if (o.clock) await p.clock.install();
    await p.goto(base);
    await p.evaluate(({ data, seconds, fail }) => {
      const w = window as any;
      w.log = [];
      w.data = data;
      w.fail = fail;
      const el = document.querySelector('kriya-start') as any;
      if (seconds) el.setAttribute('seconds', seconds);
      for (const n of ['kriya-started', 'kriya-cancelled']) el.addEventListener(n, (e: any) => w.log.push([n, e.detail?.choice ?? null]));
      el.source = {
        engines: async () => ((w.asked = (w.asked ?? 0) + 1), structuredClone(w.asked <= (w.data.empty ?? 0) ? { engines: [], last: w.data.last } : w.data)),
        save: async (c: any) => void w.log.push(['save', c]),
        start: async (c: any) => {
          w.log.push(['start', c]);
          const why = w.fail.shift();
          if (why) throw new Error(why);
        },
      };
    }, { data: o.data ?? DATA, seconds: o.seconds ?? '', fail: o.fail ?? [] });
    if (o.wait !== false) await p.waitForSelector('[data-do]');
    const log = () => p.evaluate(() => (window as any).log as [string, any][]);
    const line = async () => (await p.textContent('#s-line'))!;
    return { ctx, p, log, line, errors, done: async () => (assert.deepEqual(errors, []), await ctx.close()) };
  }
  const focus = (p: Page) => p.evaluate(() => document.querySelector('kriya-start')!.shadowRoot!.activeElement?.id ?? '');
  const settle = (p: Page) => p.waitForTimeout(450); // a button that has only just come takes no click

  test('3, 2, 1, connected: saved, started and told once; nothing before', async () => {
    const x = await open();
    assert.match(await x.line(), /Starting in 3/);
    assert.deepEqual(await x.log(), []);
    await x.p.waitForFunction(() => (window as any).log.length === 3, null, { timeout: 6000 });
    const c = DATA.last;
    assert.deepEqual(await x.log(), [['save', c], ['start', c], ['kriya-started', c]]);
    assert.equal(await x.p.isVisible('kriya-start'), false, 'out of the way');
    await x.done();
  });

  test('Kriya has just started and names no engine yet: it asks again by itself, then counts down', async () => {
    const x = await open({ data: { ...DATA, empty: 2 } });
    assert.match(await x.line(), /Starting in 3/);
    assert.equal(await x.p.evaluate(() => (window as any).asked), 3);
    await x.done();
  });

  test('a key while it still asks: no countdown afterwards', async () => {
    const x = await open({ data: { ...DATA, empty: 2 }, wait: false });
    assert.match(await x.line(), /Looking for/);
    await x.p.keyboard.press('a');
    await x.p.waitForSelector('[data-do=start]');
    assert.match(await x.line(), /Ready when you are/);
    await x.done();
  });

  test('no engine for good: it says so after a while, and Look again asks anew; taken off the page it stops asking', async () => {
    const x = await open({ data: { ...DATA, empty: 99 }, wait: false, clock: true });
    await x.p.clock.runFor(30_000);
    await x.p.waitForSelector('[data-do=reload]');
    assert.match(await x.line(), /No AI model is ready/);
    const n = await x.p.evaluate(() => (window as any).asked);
    assert.ok(n > 5 && n < 40, String(n));
    await x.p.click('[data-do=reload]');
    await x.p.waitForFunction((was) => (window as any).asked > was, n);
    await x.p.evaluate(() => document.querySelector('kriya-start')!.remove());
    const m = await x.p.evaluate(() => (window as any).asked);
    await x.p.clock.runFor(10_000);
    assert.ok((await x.p.evaluate(() => (window as any).asked)) <= m + 1);
    await x.done();
  });

  test('seconds; Start now does not wait', async () => {
    const x = await open({ seconds: '9' });
    assert.match(await x.line(), /Starting in 9/);
    await settle(x.p);
    await x.p.click('[data-do=start]');
    await x.p.waitForFunction(() => (window as any).log.length === 3);
    assert.ok(!(await x.log()).some((l) => l[0] === 'kriya-cancelled'));
    await x.done();
  });

  test('Change, any click and any key end the countdown for good, and say so once', async () => {
    const ways: [string, (p: Page) => Promise<unknown>][] = [
      ['Change', async (p) => (await settle(p), p.click('[data-do=wait]'))],
      ['Change by keyboard', async (p) => {
        await p.evaluate(() => (document.querySelector('kriya-start')!.shadowRoot!.querySelector('[data-do=wait]') as HTMLElement).focus());
        await p.keyboard.press('Enter');
        await p.waitForFunction(() => document.querySelector('kriya-start')!.shadowRoot!.activeElement?.id === 'b-engine');
      }],
      ['a click elsewhere', (p) => p.click('#other')],
      ['a key', (p) => p.keyboard.press('a')],
      ['Tab', (p) => p.keyboard.press('Tab')],
      ['a list', (p) => p.click('#b-model')],
      ['hold()', (p) => p.evaluate(() => (document.querySelector('kriya-start') as any).hold())],
    ];
    await Promise.all(ways.map(async ([name, act]) => {
      const x = await open();
      await act(x.p);
      await x.p.waitForTimeout(3700);
      assert.deepEqual(await x.log(), [['kriya-cancelled', null]], name);
      assert.doesNotMatch(await x.line(), /Starting/, name);
      assert.ok(await x.p.isVisible('[data-do=start]'), name);
      await x.done();
    }));
  });

  test('taken off the page while it counts: it never starts', async () => {
    const x = await open();
    await x.p.evaluate(() => document.querySelector('kriya-start')!.remove());
    await x.p.waitForTimeout(3600);
    assert.deepEqual(await x.log(), []);
    await x.done();
  });

  test('the saved engine is gone or not ready: no countdown, and why; the first time too', async () => {
    for (const [last, why] of [[{ ...DATA.last, engine: 'codex' }, /Codex: Kriya can’t check/], [{ ...DATA.last, engine: 'agy' }, /agy is not here any more/], [{ ...DATA.last, model: 'old' }, /not offered any more/], [null, /^$/]] as const) {
      const x = await open({ data: { ...DATA, last } });
      assert.match((await x.p.textContent('#s-why'))!, why);
      assert.doesNotMatch(await x.line(), /Starting/);
      assert.equal(await x.p.isVisible('[data-do=wait]'), false);
      await x.p.waitForTimeout(400);
      assert.deepEqual(await x.log(), []);
      await x.done();
    }
  });

  test('choosing by keyboard: an engine that is not ready is shown with its reason and can’t be chosen', async () => {
    const x = await open({ data: { ...DATA, last: null } });
    const { p } = x;
    await p.focus('#b-engine');
    await p.keyboard.press('ArrowDown');
    const off = p.locator('[role=option][aria-disabled=true]');
    assert.match((await off.textContent())!, /Codex.*Kriya can’t check its commands yet/);
    await off.click({ force: true });
    assert.equal(await p.textContent('#b-engine span'), 'Claude Code');
    await p.keyboard.press('ArrowDown');
    assert.match((await p.locator('[role=option].at').textContent())!, /Codex/, 'a screen reader can read it');
    await p.keyboard.press('Enter');
    assert.equal(await p.getAttribute('#b-engine', 'aria-expanded'), 'true', 'nothing chosen');
    await p.keyboard.press('End');
    await p.keyboard.press('Enter');
    assert.equal(await p.textContent('#b-engine span'), 'Local model');
    assert.equal(await p.isVisible('#b-effort'), false, 'a model without efforts');
    await p.keyboard.press('Tab');
    assert.equal(await focus(p), 'b-model');
    await p.keyboard.press('Space');
    await p.keyboard.press('Escape');
    assert.equal(await p.getAttribute('#b-model', 'aria-expanded'), 'false');
    await p.keyboard.press('Tab');
    assert.equal(await focus(p), 'c-auto');
    await p.keyboard.press('Space');
    await p.keyboard.press('Tab');
    await settle(p);
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => (window as any).log.length === 3);
    const c = { engine: 'local', model: 'qwen', effort: '', auto: false };
    assert.deepEqual(await x.log(), [['save', c], ['start', c], ['kriya-started', c]]);
    await x.done();
  });

  test('auto off is kept at once, and the next opening waits', async () => {
    const x = await open({ data: { ...DATA, last: DATA.last } });
    await x.p.click('#c-auto');
    await x.p.waitForFunction(() => (window as any).log.some((l: any) => l[0] === 'save'));
    assert.deepEqual((await x.log()).find((l) => l[0] === 'save')![1], { ...DATA.last, auto: false });
    await x.p.evaluate(() => ((window as any).data.last.auto = false, (document.querySelector('kriya-start') as any).open()));
    await settle(x.p);
    assert.doesNotMatch(await x.line(), /Starting/);
    assert.equal(await x.p.isChecked('#c-auto'), false);
    await x.done();
  });

  test('a start that fails says why, waits, and does not count again', async () => {
    const x = await open({ fail: ['Claude Code is signed out.'] });
    await x.p.waitForSelector('#s-why:has-text("Claude Code is signed out.")', { timeout: 6000 });
    await x.p.waitForTimeout(3500);
    assert.deepEqual((await x.log()).map((l) => l[0]), ['save', 'start']);
    await x.p.click('[data-do=start]');
    await x.p.waitForFunction(() => (window as any).log.some((l: any) => l[0] === 'kriya-started'));
    await x.done();
  });

  test('no engine ready, and Kriya that doesn’t answer: said, with a way on', async () => {
    const x = await open({ data: { engines: [DATA.engines[1]], last: null } });
    assert.match(await x.line(), /No AI model is ready/);
    assert.match((await x.p.textContent('#s-none'))!, /Codex: Kriya can’t check/);
    await x.p.evaluate((d) => ((window as any).data = d), DATA);
    await settle(x.p);
    await x.p.click('[data-do=reload]');
    await x.p.waitForSelector('[data-do=start]');
    await x.p.evaluate(() => {
      const el = document.querySelector('kriya-start') as any;
      el.source = { engines: () => Promise.reject(new Error('Kriya is not running.')), save: async () => {}, start: async () => {} };
    });
    await x.p.waitForSelector('#s-why:has-text("Kriya is not running.")');
    assert.ok(await x.p.isVisible('[data-do=reload]'));
    await x.done();
  });

  test('a script’s click starts nothing; the screen reader hears the countdown once', async () => {
    const x = await open({ data: { ...DATA, last: null } });
    await settle(x.p);
    await x.p.locator('[data-do=start]').evaluate((b: HTMLElement) => b.click());
    assert.deepEqual(await x.log(), []);
    await x.done();
    const y = await open();
    const said = await y.p.textContent('[role=status]');
    assert.match(said!, /Starting by itself in 3 seconds\. Claude Code, Opus, effort High\./);
    await y.p.waitForTimeout(1300);
    assert.match(await y.line(), /Starting in [12]/);
    assert.equal(await y.p.textContent('[role=status]'), said);
    await y.done();
  });

  test('its own look: the page’s styles don’t reach in; readable in light and dark; nothing sticks out on a phone', async () => {
    for (const scheme of ['light', 'dark'] as const) for (const [name, viewport] of [['desktop', { width: 900, height: 640 }], ['phone', { width: 320, height: 640 }]] as const) {
      const x = await open({ scheme, viewport, data: { ...DATA, last: { ...DATA.last, auto: undefined } } });
      const look = await x.p.evaluate(() => {
        const r = document.querySelector('kriya-start')!.shadowRoot!;
        const of = (s: string) => getComputedStyle(r.querySelector(s)!);
        const lum = (c: string) => {
          const [a, b, d] = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => (+v / 255 <= 0.03928 ? +v / 255 / 12.92 : ((+v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
          return 0.2126 * a + 0.7152 * b + 0.0722 * d;
        };
        const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
        return { size: of('[data-do=start]').fontSize, text: ratio(of('#s-line').color, of('.box').backgroundColor), go: ratio(of('[data-do=start]').color, of('[data-do=start]').backgroundColor), wide: document.documentElement.scrollWidth - innerWidth };
      });
      assert.ok(parseFloat(look.size) < 20, look.size);
      assert.ok(look.text >= 7, `${scheme} ${look.text}`);
      assert.ok(look.go >= 4.5, `${scheme} ${look.go}`);
      assert.ok(look.wide <= 0, `${name}: ${look.wide}px too wide`);
      if (SHOTS) {
        await x.p.screenshot({ path: path.join(SHOTS, `alone-${name}-${scheme}-ready.png`) });
        await x.p.click('#b-engine');
        await x.p.screenshot({ path: path.join(SHOTS, `alone-${name}-${scheme}-choosing.png`) });
        const y = await open({ scheme, viewport });
        await y.p.screenshot({ path: path.join(SHOTS, `alone-${name}-${scheme}-counting.png`) });
        await y.done();
      }
      await x.done();
    }
  });
});

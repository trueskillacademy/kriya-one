import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';

// 0.4.8: hold ▼ / ▲ on a presenter that sends the same key while a button is held (a Norwii whose → / ← reach Kriya
// One through the Kriya Host clicker: a key down, the OS's autorepeat, the release; host/clicker.go). The real
// web/clicker.js in headless Chromium, with stub handlers that record what runs, fed the events a Kriya Host sends
// (clickerFromHost: {type:'key', key, code, down, repeat, id, seize}) with real timing. Single and double press of
// next / prev, and a hold with and without autorepeat; review mode; and the TV / desk bridge's own actions unchanged.
// Before the fix a held → was just a press (next); hold ▼ never cancelled. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' };

let server: http.Server;
let base = '';
let browser: Browser;
let page: Page;

before(async () => {
  if (skip) return;
  // web/ at /ui/ and a blank page; every /api/ call 404s (no staff map, no host clicker list: this browser's map).
  server = http.createServer((q, s) => {
    const p = decodeURIComponent(new URL(q.url ?? '/', 'http://x').pathname);
    if (p === '/') return void (s.setHeader('content-type', 'text/html'), s.end('<!doctype html><meta charset="utf-8"><title>clicker</title><body><h1>clicker</h1></body>'));
    if (p.startsWith('/ui/')) {
      const f = path.join(REPO, 'web', p.slice(4));
      if (f.startsWith(path.join(REPO, 'web')) && fs.existsSync(f) && fs.statSync(f).isFile()) return void (s.setHeader('content-type', TYPES[path.extname(f)] ?? 'application/octet-stream'), s.end(fs.readFileSync(f)));
    }
    s.statusCode = 404;
    s.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME });
  page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(base);
  // A map like the founder's: → next and ← prev, learned as single presses; the USB clicker's defaults beside them.
  await page.evaluate(async () => {
    const M = await import('/ui/clicker-map.js' as any);
    const learned = [...M.loadBindings(null), { input: { type: 'key', key: 'ArrowRight' }, gesture: 'press', action: 'next' }, { input: { type: 'key', key: 'ArrowLeft' }, gesture: 'press', action: 'prev' }];
    localStorage.setItem(M.MAP_KEY, JSON.stringify({ v: M.MAP_VERSION, bindings: learned }));
    const C = await import('/ui/clicker.js' as any);
    const w = window as any;
    w.__calls = [];
    w.__review = false;
    const rec = (name: string) => (...a: unknown[]) => void w.__calls.push(a.length ? `${name}(${a.join(',')})` : name);
    C.initClicker({ talkToAssistant: rec('talk'), talkToItem: rec('answer'), step: rec('step'), repeat: rec('repeat'), cancel: rec('cancel'), toast: () => {}, reviewing: () => w.__review, scroll: rec('scroll'), reviewMode: () => ((w.__review = !w.__review), w.__calls.push(`reviewmode(${w.__review ? 'on' : 'off'})`)) });
    C.clickerFromHost({ type: 'hello', devices: [{ name: 'Norwii N9S Keyboard', vid: '3243', pid: '0122', kind: 'keys', grabbed: true }], configured: true, seize: true, enabled: true }, { machine: 'desk', label: 'Desk', mine: true });
    let seq = 0;
    // One button, as Kriya Host sends it: a list of 'down' | 'repeat' | 'up' | <ms to wait>, in the page (real timers).
    w.__press = async (key: string, code: string, steps: Array<string | number>) => {
      for (const s of steps) {
        if (typeof s === 'number') await new Promise((r) => setTimeout(r, s));
        else C.clickerFromHost({ type: 'key', key, code, down: s !== 'up', repeat: s === 'repeat', id: `hTEST-${++seq}`, at: Date.now(), seize: true }, { machine: 'desk', label: 'Desk', mine: true });
      }
    };
    w.__bridge = (d: unknown) => C.fromBridge(d);
  });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.close();
});

/** Linux autorepeat: value 1, then value 2 every 33 ms from 250 ms on, then value 0 (held `ms`). */
function autorepeat(ms: number): Array<string | number> {
  const s: Array<string | number> = ['down', 250];
  for (let t = 250; t + 33 <= ms; t += 33) s.push('repeat', 33);
  s.push('up');
  return s;
}

async function run(key: string, code: string, steps: Array<string | number>, review = false): Promise<string[]> {
  await page.evaluate((r) => (((window as any).__calls = []), ((window as any).__review = r)), review);
  await page.evaluate(({ key, code, steps }) => (window as any).__press(key, code, steps), { key, code, steps });
  await new Promise((r) => setTimeout(r, 700)); // the double-press window and any timer have run out
  return page.evaluate(() => (window as any).__calls);
}

describe('hold ▼ / ▲ through the Kriya Host clicker (web/clicker.js clickerFromHost)', { skip }, () => {
  for (const [key, code, d, hold] of [
    ['ArrowRight', 'KEY_RIGHT', 1, 'cancel'],
    ['ArrowLeft', 'KEY_LEFT', -1, 'repeat'],
    ['PageDown', 'KEY_PAGEDOWN', 1, 'cancel'],
    ['PageUp', 'KEY_PAGEUP', -1, 'repeat'],
  ] as const) {
    test(`${code}: one press steps one tab`, async () => {
      assert.deepEqual(await run(key, code, ['down', 90, 'up']), [`step(${d})`]);
    });
    test(`${code}: two quick presses step twice`, async () => {
      assert.deepEqual(await run(key, code, ['down', 80, 'up', 120, 'down', 80, 'up']), [`step(${d})`, `step(${d})`]);
    });
    test(`${code}: held 1.2 s with autorepeat = ${hold}, once, and no step`, async () => {
      assert.deepEqual(await run(key, code, autorepeat(1200)), [hold]);
    });
    test(`${code}: held 0.9 s with no autorepeat = ${hold}`, async () => {
      assert.deepEqual(await run(key, code, ['down', 900, 'up']), [hold]);
    });
    test(`${code}: in review mode a press scrolls a page, a hold half a page`, async () => {
      assert.deepEqual(await run(key, code, ['down', 90, 'up'], true), [`scroll(${d})`]);
      assert.deepEqual(await run(key, code, autorepeat(1000), true), [`scroll(${d},0.5)`]);
    });
  }

  test('the hold\'s cancel comes while it is still held, not on the release', async () => {
    await page.evaluate(() => (((window as any).__calls = []), ((window as any).__review = false)));
    // Held 250 + 15 × 33 ≈ 750 ms, past the long press (550 ms), and not let go yet.
    await page.evaluate((steps) => (window as any).__press('ArrowRight', 'KEY_RIGHT', steps), autorepeat(750).slice(0, -1));
    assert.deepEqual(await page.evaluate(() => (window as any).__calls), ['cancel']);
    await page.evaluate(() => (window as any).__press('ArrowRight', 'KEY_RIGHT', ['up']));
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(await page.evaluate(() => (window as any).__calls), ['cancel'], 'the release does nothing more');
  });

  test('the USB clicker\'s own hold keys ("." / F5) and the TV / desk bridge\'s actions are unchanged', async () => {
    assert.deepEqual(await run('.', 'KEY_DOT', ['down', 60, 'up']), ['cancel']);
    assert.deepEqual(await run('F5', 'KEY_F5', ['down', 60, 'up']), ['repeat']);
    await page.evaluate(() => ((window as any).__calls = []));
    // The desk bridge (Kriya Desktop): its mapped buttons come as actions, a hold as phase down / up.
    await page.evaluate(() => (window as any).__bridge({ type: 'action', action: 'next', code: 'KEY_PAGEDOWN', id: 'b-1' }));
    await page.evaluate(() => (window as any).__bridge({ type: 'action', action: 'cancel', code: 'KEY_B', phase: 'down', id: 'b-2' }));
    await page.evaluate(() => (window as any).__bridge({ type: 'action', action: 'cancel', code: 'KEY_B', phase: 'up', id: 'b-3' }));
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(await page.evaluate(() => (window as any).__calls), ['step(1)', 'cancel']);
  });

  // R5d (0.4.9): the Norwii BLE Presenter Dongle (3243:03f2) sends one b when ▼ is held and GUI+Enter, Alt+GUI+P,
  // Shift+F5 when ▲ is held; Kriya Host (host/clicker_norwii.go) turns them into what the founder asked for: hold ▼ =
  // Review mode on/off ({type:'action', action:'reviewmode'}, once per hold), hold ▲ = a plain F5 (repeat).
  test('the Norwii dongle through Kriya Host: hold ▼ turns review mode on, then off; hold ▲ repeats', async () => {
    const host = (ev: Record<string, unknown>) => page.evaluate((e) => (window as any).__host(e), ev);
    await page.evaluate(async () => {
      const C = await import('/ui/clicker.js' as any);
      let n = 0;
      (window as any).__host = (e: Record<string, unknown>) => C.clickerFromHost({ ...e, id: `hR5D-${++n}`, at: Date.now(), seize: true }, { machine: 'desk', label: 'Desk', mine: true });
      (window as any).__calls = [];
      (window as any).__review = false;
    });
    await host({ type: 'action', action: 'reviewmode', code: 'KEY_B', down: true });
    await new Promise((r) => setTimeout(r, 400));
    await host({ type: 'action', action: 'reviewmode', code: 'KEY_B', down: true });
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(await page.evaluate(() => (window as any).__calls), ['reviewmode(on)', 'reviewmode(off)']);
    await page.evaluate(() => ((window as any).__calls = []));
    await host({ type: 'key', key: 'F5', code: 'KEY_F5', down: true });
    await new Promise((r) => setTimeout(r, 10));
    await host({ type: 'key', key: 'F5', code: 'KEY_F5', down: false });
    await new Promise((r) => setTimeout(r, 700));
    assert.deepEqual(await page.evaluate(() => (window as any).__calls), ['repeat']);
  });
});

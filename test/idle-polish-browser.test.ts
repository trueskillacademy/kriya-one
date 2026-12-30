import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { kriyaOne } from './universe-one.ts';

// IDLE1: the pulsing Help badge stops after a few pulses (still from the start with reduced motion); idle timers that
// show nothing do not fire continuously in Classic or OS view; keep-awake, live updates and "Thinking" keep working.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;

describe('IDLE1 · idle animations and timers in Classic and OS view', () => {
  let k: Awaited<ReturnType<typeof kriyaOne>>;

  before(async () => {
    if (skip) return;
    k = await kriyaOne();
  });
  after(async () => {
    await k?.close();
  });

  test('Classic: fresh Help badge pulses finitely (not infinite), stays visible, and is still under reduced motion', { skip, timeout: 60_000 }, async () => {
    const ctx = await k.ctx.browser()!.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', reducedMotion: 'no-preference', storageState: await k.ctx.storageState() });
    const p = await ctx.newPage();
    await p.goto(`${k.base}/?classic=1`);
    await p.waitForSelector('#btn-help.fresh', { timeout: 20_000 });
    const normal = await p.evaluate(() => {
      const s = getComputedStyle(document.getElementById('btn-help')!, '::after');
      return { content: s.content, name: s.animationName, iter: s.animationIterationCount };
    });
    assert.notEqual(normal.content, 'none', 'amber dot stays drawn');
    assert.equal(normal.name, 'help-pulse');
    assert.notEqual(normal.iter, 'infinite', 'Help badge must not pulse infinitely');
    const iters = Number(normal.iter);
    assert.ok(Number.isFinite(iters) && iters >= 2 && iters <= 5, `expected a few pulses (2-5), got ${normal.iter}`);

    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.waitForTimeout(100);
    const reduced = await p.evaluate(() => {
      const s = getComputedStyle(document.getElementById('btn-help')!, '::after');
      return { content: s.content, name: s.animationName };
    });
    assert.notEqual(reduced.content, 'none', 'amber dot still visible with reduced motion');
    assert.equal(reduced.name, 'none', 'no animation with prefers-reduced-motion: reduce');
    await ctx.close();
  });

  test('Classic: hidden clock, idle focus sink, cues and top-level updates do not spin timers while idle; Thinking and live updates still work', { skip, timeout: 60_000 }, async () => {
    const ctx = await k.ctx.browser()!.newContext({ viewport: { width: 1400, height: 800 }, colorScheme: 'light', storageState: await k.ctx.storageState() });
    const p = await ctx.newPage();
    await p.addInitScript(() => {
      const RealES = window.EventSource;
      window.EventSource = class extends RealES {
        constructor(u: string | URL, o?: EventSourceInit) {
          super(u, o);
          if (String(u).includes('/api/events')) (window as any).__es = this;
        }
      } as typeof EventSource;
      const origSetInterval = window.setInterval.bind(window);
      const origClearInterval = window.clearInterval.bind(window);
      const active = new Map<number, { ms: number; stack: string; fires: number }>();
      (window as any).__activeIntervals = active;
      window.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        const stack = new Error().stack || '';
        const entry = { ms: Number(ms) || 0, stack, fires: 0 };
        const id = origSetInterval((...a: unknown[]) => {
          entry.fires++;
          if (typeof fn === 'function') fn(...a);
        }, ms, ...args);
        active.set(id, entry);
        return id;
      }) as typeof window.setInterval;
      window.clearInterval = ((id?: number) => {
        if (id != null) active.delete(id);
        return origClearInterval(id);
      }) as typeof window.clearInterval;
    });
    await p.goto(`${k.base}/?classic=1`);
    await p.waitForSelector('#input', { timeout: 20_000 });
    await p.waitForFunction(() => (window as any).__es?.readyState === 1, null, { timeout: 15_000 });

    // With compact-bar active (default), #clock is hidden (display:none) and should not mutate every second.
    const c1 = await p.evaluate(() => ({ hidden: document.getElementById('clock')!.offsetParent === null, text: document.getElementById('clock')!.textContent }));
    assert.equal(c1.hidden, true, 'clock is hidden in compact-bar');
    await p.waitForTimeout(2300);
    const c2 = await p.evaluate(() => document.getElementById('clock')!.textContent);
    assert.equal(c2, c1.text, 'hidden #clock must not update while hidden');

    // Inspect active short intervals (<= 5s): no interval from layout.js, cues.js, updates.js, or idle.js should be firing while idle.
    const offenders = await p.evaluate(() => {
      const out: { ms: number; fires: number; src: string }[] = [];
      for (const v of (window as any).__activeIntervals.values()) {
        if (v.ms <= 5000 && /(layout|cues|updates|idle)\.js/.test(v.stack)) {
          out.push({ ms: v.ms, fires: v.fires, src: v.stack.split('\n').slice(1, 3).join(' | ') });
        }
      }
      return out;
    });
    assert.deepEqual(offenders, [], `idle Classic timers still running: ${JSON.stringify(offenders)}`);

    // Turning compact-bar off shows #clock and resumes updating it every second.
    await p.evaluate(async () => {
      const mod = '/ui/app/master-status.js';
      const m = await import(mod);
      m.setCompactBar(false);
    });
    const shown1 = await p.evaluate(() => ({ visible: document.getElementById('clock')!.offsetParent !== null, text: document.getElementById('clock')!.textContent }));
    assert.equal(shown1.visible, true);
    await p.waitForTimeout(1500);
    const shown2 = await p.evaluate(() => document.getElementById('clock')!.textContent);
    assert.notEqual(shown2, shown1.text, 'visible #clock must update once compact-bar is off');

    // "Thinking" and live updates (SSE) still work.
    await p.evaluate(() => {
      (window as any).__es.onmessage({ data: JSON.stringify({ type: 'master', status: { status: 'working', activity: 'Checking', inbox: 0, contextPct: null } }) });
    });
    await p.waitForFunction(() => !(document.getElementById('thinking') as HTMLElement).hidden, null, { timeout: 5000 });
    await p.evaluate(() => {
      (window as any).__es.onmessage({ data: JSON.stringify({ type: 'chat', message: { id: 'live-1', ts: new Date().toISOString(), role: 'assistant', text: 'Live update ok' } }) });
      (window as any).__es.onmessage({ data: JSON.stringify({ type: 'master', status: { status: 'idle', activity: null, inbox: 0, contextPct: null } }) });
    });
    await p.waitForFunction(() => (document.getElementById('thinking') as HTMLElement).hidden, null, { timeout: 5000 });
    assert.match((await p.locator('#messages').textContent()) ?? '', /Live update ok/);
    await ctx.close();
  });

  test('OS view: no 120ms frame watcher or 1s clock interval while idle with no multiple windows', { skip, timeout: 60_000 }, async () => {
    const ctx = await k.ctx.browser()!.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', storageState: await k.ctx.storageState() });
    const p = await ctx.newPage();
    await p.addInitScript(() => {
      const origSetInterval = window.setInterval.bind(window);
      const origClearInterval = window.clearInterval.bind(window);
      const active = new Map<number, { ms: number; stack: string; fires: number }>();
      (window as any).__activeIntervals = active;
      window.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        const stack = new Error().stack || '';
        const entry = { ms: Number(ms) || 0, stack, fires: 0 };
        const id = origSetInterval((...a: unknown[]) => {
          entry.fires++;
          if (typeof fn === 'function') fn(...a);
        }, ms, ...args);
        active.set(id, entry);
        return id;
      }) as typeof window.setInterval;
      window.clearInterval = ((id?: number) => {
        if (id != null) active.delete(id);
        return origClearInterval(id);
      }) as typeof window.clearInterval;
    });
    await p.goto(`${k.base}/universe`);
    await p.waitForSelector('#s-time', { timeout: 20_000 });
    await p.waitForTimeout(1500);

    const timeText = (await p.locator('#s-time').textContent()) ?? '';
    assert.match(timeText, /\d{2}:\d{2}/, 'top-bar clock is drawn');

    const offenders = await p.evaluate(() => {
      const out: { ms: number; fires: number; src: string }[] = [];
      for (const v of (window as any).__activeIntervals.values()) {
        if (v.ms <= 1000 && /universe\.js/.test(v.stack) && !/wake\.js/.test(v.stack)) {
          out.push({ ms: v.ms, fires: v.fires, src: v.stack.split('\n').slice(1, 3).join(' | ') });
        }
      }
      return out;
    });
    assert.deepEqual(offenders, [], `idle OS view timers still running: ${JSON.stringify(offenders)}`);
    await ctx.close();
  });
});

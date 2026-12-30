import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import { freePort } from './harness.ts';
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

  test('Classic: focused same-origin and cross-origin iframes poll focus changes without top-window events, re-arm idle focus return, and stop polling once focus leaves', { skip, timeout: 90_000 }, async () => {
    // Serve a genuine cross-origin page on a separate local port so Chromium enforces real cross-origin iframe isolation.
    const xPort = await freePort(1);
    const xSrv = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><button id="xbtn" style="width:100px;height:40px">Cross</button>');
    });
    await new Promise<void>((r) => xSrv.listen(xPort, '127.0.0.1', () => r()));
    const ctx = await k.ctx.browser()!.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', storageState: await k.ctx.storageState() });
    const p = await ctx.newPage();
    try {
      await p.addInitScript(() => {
        const realNow = Date.now.bind(Date);
        (window as any).__clockOffset = 0;
        Date.now = () => realNow() + (window as any).__clockOffset;

        const origHasFocus = Document.prototype.hasFocus;
        (window as any).__hasFocusOverride = null;
        Document.prototype.hasFocus = function () {
          if (typeof (window as any).__hasFocusOverride === 'boolean') return (window as any).__hasFocusOverride;
          return origHasFocus.call(this);
        };
        // Network-isolated sandboxes only have loopback up, which makes Chromium report navigator.onLine = false.
        Object.defineProperty(Navigator.prototype, 'onLine', { get: () => true, configurable: true });

        const origSetInterval = window.setInterval.bind(window);
        const origClearInterval = window.clearInterval.bind(window);
        const active = new Map<number, { ms: number; stack: string }>();
        (window as any).__activeIntervals = active;
        window.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
          const stack = new Error().stack || '';
          const id = origSetInterval(fn, ms, ...args);
          active.set(id, { ms: Number(ms) || 0, stack });
          return id;
        }) as typeof window.setInterval;
        window.clearInterval = ((id?: number) => {
          if (id != null) active.delete(id);
          return origClearInterval(id);
        }) as typeof window.clearInterval;

        // Compress only idle.js's 2-minute one-shot timeout so the test doesn't sleep 120s; keep real 1s/5s polls.
        const origSetTimeout = window.setTimeout.bind(window);
        window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
          const stack = new Error().stack || '';
          const delay = /idle\.js/.test(stack) && Number(ms) >= 60_000 ? 250 : ms;
          return origSetTimeout(fn, delay, ...args);
        }) as typeof window.setTimeout;

        const origFetch = window.fetch.bind(window);
        (window as any).__activeReports = [];
        (window as any).__updateClaims = [];
        window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url.includes('/api/panel/active') && init?.body) {
            try {
              (window as any).__activeReports.push(JSON.parse(String(init.body)));
            } catch {}
          }
          if (url.includes('/api/voice/updates/claim') && init?.body) {
            try {
              (window as any).__updateClaims.push(JSON.parse(String(init.body)));
            } catch {}
            return new Response(JSON.stringify({ ids: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return origFetch(input, init);
        }) as typeof window.fetch;
      });

      await p.goto(`${k.base}/?classic=1`);
      await p.waitForSelector('#input', { timeout: 20_000 });
      await p.waitForTimeout(300);

      const getPolls = () =>
        p.evaluate(() => {
          const out: { file: string; ms: number }[] = [];
          for (const v of (window as any).__activeIntervals.values()) {
            const m = /(updates|idle)\.js/.exec(v.stack);
            if (m) out.push({ file: `${m[1]}.js`, ms: v.ms });
          }
          return out.sort((a, b) => a.file.localeCompare(b.file));
        });

      // Baseline: focus on #input -> NO updates.js or idle.js intervals.
      await p.locator('#input').focus();
      await p.waitForTimeout(100);
      assert.deepEqual(await getPolls(), [], 'no updates.js or idle.js poll while non-iframe element is focused');

      // Test both a same-origin iframe and a cross-origin iframe.
      for (const kind of ['same-origin', 'cross-origin'] as const) {
        const frameId = `test-frame-${kind}`;
        const src = kind === 'same-origin' ? 'about:blank' : `http://127.0.0.1:${xPort}/`;
        await p.evaluate(
          ({ frameId, src, kind }) => {
            document.getElementById(frameId)?.remove();
            const f = document.createElement('iframe');
            f.id = frameId;
            f.style.cssText = 'position:fixed;left:40px;top:80px;width:160px;height:80px;z-index:9999;background:#fff;border:1px solid #888';
            f.src = src;
            document.body.append(f);
            if (kind === 'same-origin') {
              f.contentDocument!.open();
              f.contentDocument!.write('<!doctype html><button id="sbtn" style="width:100px;height:40px">Same</button>');
              f.contentDocument!.close();
            }
          },
          { frameId, src, kind },
        );
        if (kind === 'cross-origin') {
          await p.waitForFunction((id) => {
            const el = document.getElementById(id) as HTMLIFrameElement | null;
            return !!el && el.getBoundingClientRect().width > 0;
          }, frameId);
          await p.waitForTimeout(300);
        }

        // Click inside the iframe so the browser genuinely moves focus into it (fires window blur in top window).
        const box = await p.locator(`#${frameId}`).boundingBox();
        assert.ok(box, `${kind} iframe has bounding box`);
        await p.mouse.click(box.x + 40, box.y + 20);
        await p.waitForTimeout(150);
        const activeTag = await p.evaluate(() => document.activeElement?.tagName);
        assert.equal(activeTag, 'IFRAME', `${kind} iframe must hold focus`);

        // Both polls must now be running: updates.js at 1000ms and idle.js at 5000ms.
        const polls = await getPolls();
        assert.deepEqual(
          polls,
          [
            { file: 'idle.js', ms: 5000 },
            { file: 'updates.js', ms: 1000 },
          ],
          `${kind}: updates.js (1s) and idle.js (5s) polls must run while iframe is focused`,
        );

        // Simulate switching to another OS program: document.hasFocus() -> false with NO top-window event.
        await p.evaluate(() => {
          (window as any).__activeReports.length = 0;
          (window as any).__updateClaims.length = 0;
          (window as any).__hasFocusOverride = false;
        });
        await p.waitForFunction(() => (window as any).__activeReports.some((r: any) => r.focused === false), null, { timeout: 3500 });

        // Let the 2-minute idle timer fire while another program has focus: focus must stay in the iframe.
        await p.evaluate(() => {
          (window as any).__clockOffset += 125_000;
        });
        await p.waitForTimeout(450);
        assert.equal(await p.evaluate(() => document.activeElement?.tagName), 'IFRAME', `${kind}: idle.js must not steal focus while another app has focus`);

        // Seed a waiting spoken update, then return from the other OS program: hasFocus() -> true with NO top-window event.
        await p.evaluate(async (uid) => {
          const stMod = '/ui/app/state.js';
          const { S } = await import(stMod);
          S.speakOn = true;
          S.updates = [{ id: uid, title: 'Worker', text: 'Finished task', stale: false }];
          (window as any).__activeReports.length = 0;
          (window as any).__updateClaims.length = 0;
          (window as any).__hasFocusOverride = true;
        }, `u-${kind}`);

        // updates.js (1s poll) must report focused:true AND start spoken updates claim.
        await p.waitForFunction(() => (window as any).__activeReports.some((r: any) => r.focused === true), null, { timeout: 3500 });
        await p.waitForFunction((uid) => (window as any).__updateClaims.some((c: any) => Array.isArray(c.ids) && c.ids.includes(uid)), `u-${kind}`, { timeout: 4500 });

        // idle.js (5s poll) must detect return of focus and take focus back out of the iframe to focusSink.
        await p.waitForFunction(() => document.activeElement?.tagName !== 'IFRAME', null, { timeout: 7500 });
        await p.waitForTimeout(150);
        assert.deepEqual(await getPolls(), [], `${kind}: polls must stop once focus leaves the iframe`);

        await p.evaluate((id) => {
          document.getElementById(id)?.remove();
          (window as any).__hasFocusOverride = null;
        }, frameId);
      }

      // Key-capture re-arm: idle timer fires on an element with data-kriya-keys="capture" -> leaves focus alone,
      // then re-arms every 5s so once capture is removed (without input), focus returns to focusSink.
      await p.evaluate(() => {
        const ta = document.createElement('textarea');
        ta.id = 'cap-test';
        ta.setAttribute('data-kriya-keys', 'capture');
        document.body.append(ta);
        ta.focus();
      });
      await p.evaluate(() => {
        (window as any).__clockOffset += 125_000;
      });
      await p.waitForTimeout(450);
      assert.equal(await p.evaluate(() => document.activeElement?.id), 'cap-test', 'key-captured element keeps focus when idle timer fires');
      await p.evaluate(() => {
        document.getElementById('cap-test')!.removeAttribute('data-kriya-keys');
      });
      await p.waitForFunction(() => document.activeElement?.id !== 'cap-test', null, { timeout: 7500 });
    } finally {
      await ctx.close();
      xSrv.close();
    }
  });

  test('Classic: #clock resumes ticking after leaving Review mode (3s) and TV mode (3s)', { skip, timeout: 60_000 }, async () => {
    const ctx = await k.ctx.browser()!.newContext({ viewport: { width: 1400, height: 800 }, colorScheme: 'light', storageState: await k.ctx.storageState() });
    const p = await ctx.newPage();
    try {
      await p.goto(`${k.base}/?classic=1`);
      await p.waitForSelector('#input', { timeout: 20_000 });
      // Show #clock by turning off compact-bar.
      await p.evaluate(async () => {
        const mod = '/ui/app/master-status.js';
        const { setCompactBar } = await import(mod);
        setCompactBar(false);
      });
      const t0 = await p.evaluate(() => ({ vis: document.getElementById('clock')!.offsetParent !== null, text: document.getElementById('clock')!.textContent }));
      assert.equal(t0.vis, true, '#clock is visible at 1400px with compact-bar off');

      // 1) Review mode hides .top (display:none) without resize/visibilitychange: enter for 3s, leave, clock must resume.
      await p.evaluate(() => document.body.classList.add('review'));
      assert.equal(await p.evaluate(() => document.getElementById('clock')!.offsetParent === null), true, '#clock hidden in Review mode');
      await p.waitForTimeout(3000);
      await p.evaluate(() => document.body.classList.remove('review'));
      await p.waitForTimeout(200);
      const afterReview1 = await p.evaluate(() => document.getElementById('clock')!.textContent);
      await p.waitForTimeout(2200);
      const afterReview2 = await p.evaluate(() => document.getElementById('clock')!.textContent);
      assert.notEqual(afterReview2, afterReview1, '#clock must resume ticking after leaving Review mode');

      // 2) TV mode: enter for 3s, leave, clock must go on ticking.
      await p.evaluate(async () => {
        const mod = '/ui/app/layout.js';
        const { setTv } = await import(mod);
        setTv(true);
      });
      await p.waitForTimeout(3000);
      await p.evaluate(async () => {
        const mod = '/ui/app/layout.js';
        const { setTv } = await import(mod);
        setTv(false);
      });
      await p.waitForTimeout(200);
      const afterTv1 = await p.evaluate(() => document.getElementById('clock')!.textContent);
      await p.waitForTimeout(2200);
      const afterTv2 = await p.evaluate(() => document.getElementById('clock')!.textContent);
      assert.notEqual(afterTv2, afterTv1, '#clock must keep ticking after leaving TV mode');
    } finally {
      await ctx.close();
    }
  });

  test('OS view: #s-time updates immediately on focus and pageshow after simulated sleep', { skip, timeout: 60_000 }, async () => {
    const ctx = await k.ctx.browser()!.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', storageState: await k.ctx.storageState() });
    const p = await ctx.newPage();
    try {
      await p.addInitScript(() => {
        const RealDate = Date;
        (window as any).__sleepMs = 0;
        const FakeDate = function (this: unknown, ...args: any[]) {
          if (new.target) {
            return args.length ? new (RealDate as any)(...args) : new RealDate(RealDate.now() + (window as any).__sleepMs);
          }
          return new RealDate(RealDate.now() + (window as any).__sleepMs).toString();
        } as any;
        FakeDate.prototype = RealDate.prototype;
        FakeDate.now = () => RealDate.now() + (window as any).__sleepMs;
        FakeDate.parse = RealDate.parse;
        FakeDate.UTC = RealDate.UTC;
        (window as any).Date = FakeDate;
      });
      await p.goto(`${k.base}/universe`);
      await p.waitForSelector('#s-time', { timeout: 20_000 });
      await p.waitForFunction(() => /\d{2}:\d{2}/.test(document.getElementById('s-time')?.textContent ?? ''), null, { timeout: 10_000 });

      const before = await p.locator('#s-time').textContent();
      // Simulate 2 hours of sleep (timers stood still): focus must sync #s-time at once.
      await p.evaluate(() => {
        (window as any).__sleepMs += 2 * 3600_000;
        window.dispatchEvent(new Event('focus'));
      });
      const afterFocus = await p.locator('#s-time').textContent();
      assert.notEqual(afterFocus, before, '#s-time must update immediately on focus after sleep');

      // Simulate another 2 hours of sleep: pageshow must sync #s-time at once.
      await p.evaluate(() => {
        (window as any).__sleepMs += 2 * 3600_000;
        window.dispatchEvent(new PageTransitionEvent('pageshow'));
      });
      const afterPageshow = await p.locator('#s-time').textContent();
      assert.notEqual(afterPageshow, afterFocus, '#s-time must update immediately on pageshow after sleep');
    } finally {
      await ctx.close();
    }
  });
});

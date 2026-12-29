import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWakeLock, wakeLine } from '../web/wakelock.js';

// Keep the screen awake (0.4.11 MV1, web/wakelock.js): the manager over a fake navigator.wakeLock, a fake document
// (visibilityState and its event) and a fake clock. Acquired while a reason is held, kept for the linger after, released
// when idle, hidden or off; asked for again when the page is back in front or the system let it go; a no-op without
// the API. The panel's wiring (a take, a reply) is in test/mobilevoice-browser.test.ts.

function fakes(opts: { fail?: string; asked?: number; pend?: (n: number) => Promise<void> | void } = {}) {
  let t = 0;
  const timers: { at: number; f: () => void; id: number }[] = [];
  let seq = 0;
  const listeners = new Map<string, Set<() => void>>();
  const doc = {
    visibilityState: 'visible',
    addEventListener: (k: string, f: () => void) => (listeners.get(k) ?? listeners.set(k, new Set()).get(k)!).add(f),
    removeEventListener: (k: string, f: () => void) => listeners.get(k)?.delete(f),
  };
  const sentinels: any[] = [];
  const nav = {
    wakeLock: {
      request: async (type: string) => {
        assert.equal(type, 'screen');
        opts.asked = (opts.asked ?? 0) + 1;
        if (opts.pend) await opts.pend(opts.asked);
        if (opts.fail) throw Object.assign(new Error('no'), { name: opts.fail });
        const rl = new Set<() => void>();
        const s: any = {
          released: false,
          type,
          release: async () => {
            if (s.released) return;
            s.released = true;
            for (const f of rl) f();
          },
          addEventListener: (k: string, f: () => void) => k === 'release' && rl.add(f),
        };
        sentinels.push(s);
        return s;
      },
    },
  };
  const env = {
    nav,
    doc,
    now: () => t,
    setTimer: (f: () => void, ms: number) => (timers.push({ at: t + ms, f, id: ++seq }), seq),
    clearTimer: (id: number) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    env,
    nav,
    doc,
    sentinels,
    flush,
    held: () => sentinels.filter((s) => !s.released).length,
    /** Move the clock on, running the timers that come due. */
    async advance(ms: number) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        t = next.at;
        next.f();
        await flush();
      }
      t = end;
      await flush();
    },
    async setVisible(v: boolean) {
      doc.visibilityState = v ? 'visible' : 'hidden';
      for (const f of listeners.get('visibilitychange') ?? []) f();
      await flush();
    },
  };
}

test('a reason held acquires the lock once; dropped, it lingers, then is released', async () => {
  const f = fakes();
  const wl = createWakeLock({ ...f.env, lingerMs: 60_000 });
  assert.equal(wl.supported, true);
  assert.equal(f.held(), 0, 'nothing until a reason');
  wl.hold('rec');
  wl.hold('rec');
  wl.hold('speaking');
  await f.flush();
  assert.equal(f.sentinels.length, 1, 'one request for several reasons');
  assert.equal(wl.state().active, true);
  assert.deepEqual(wl.state().reasons, ['rec', 'speaking']);
  wl.drop('rec');
  await f.flush();
  assert.equal(f.held(), 1, 'still a reason');
  wl.drop('speaking');
  await f.advance(59_000);
  assert.equal(f.held(), 1, 'lingers after the last reason');
  await f.advance(2_000);
  assert.equal(f.held(), 0, 'released after the linger');
  assert.equal(wl.state().active, false);
});

test('an interaction (poke) keeps it for the linger, and a later one extends it', async () => {
  const f = fakes();
  const wl = createWakeLock({ ...f.env, lingerMs: 30_000 });
  wl.poke();
  await f.flush();
  assert.equal(f.held(), 1);
  await f.advance(20_000);
  wl.poke();
  await f.advance(20_000);
  assert.equal(f.held(), 1, 'extended by the second poke');
  await f.advance(11_000);
  assert.equal(f.held(), 0);
  wl.poke(5 * 60_000); // voice-only mode's longer linger
  await f.advance(4 * 60_000);
  assert.equal(f.held(), 1);
  await f.advance(61_000);
  assert.equal(f.held(), 0);
});

test('hidden: let go (the browser does it too); back in front while wanted: acquired again', async () => {
  const f = fakes();
  const wl = createWakeLock(f.env);
  wl.hold('voice-only');
  await f.flush();
  assert.equal(f.held(), 1);
  await f.setVisible(false);
  assert.equal(f.held(), 0, 'released when hidden');
  assert.equal(wl.state().wanted, false);
  await f.setVisible(true);
  assert.equal(f.held(), 1, 're-acquired when visible again');
  assert.equal(f.sentinels.length, 2);
  wl.drop('voice-only');
  await f.advance(LINGER + 10);
  assert.equal(f.held(), 0);
  await f.setVisible(false);
  await f.setVisible(true);
  assert.equal(f.held(), 0, 'not wanted any more: not asked again');
});
const LINGER = 60_000;

test('released by the system while still wanted and in front: asked for again', async () => {
  const f = fakes();
  const wl = createWakeLock(f.env);
  wl.hold('rec');
  await f.flush();
  await f.sentinels[0].release();
  await f.flush();
  assert.equal(f.sentinels.length, 2, 'a new request');
  assert.equal(f.held(), 1);
  assert.equal(wl.state().active, true);
});

test('the setting: off never asks; always holds while visible with no reason; a change applies at once (sync)', async () => {
  const f = fakes();
  let mode: 'off' | 'voice' | 'always' = 'off';
  const wl = createWakeLock({ ...f.env, mode: () => mode });
  wl.hold('rec');
  wl.poke();
  await f.flush();
  assert.equal(f.sentinels.length, 0, 'off: no request');
  wl.drop('rec');
  mode = 'always';
  wl.sync();
  await f.flush();
  assert.equal(f.held(), 1, 'always: held with no reason');
  await f.advance(10 * 60_000);
  assert.equal(f.held(), 1, 'and kept');
  mode = 'off';
  wl.sync();
  await f.flush();
  assert.equal(f.held(), 0, 'turned off: released at once');
});

test('a request that fails (battery saver: NotAllowedError) is noted and nothing throws; unsupported: a no-op', async () => {
  const f = fakes({ fail: 'NotAllowedError' });
  const states: any[] = [];
  const wl = createWakeLock({ ...f.env, onChange: (s) => states.push(s) });
  wl.hold('rec');
  await f.flush();
  assert.equal(wl.state().active, false);
  assert.equal(wl.state().lastError, 'NotAllowedError');
  assert.ok(states.length > 0, 'told of the change');

  const none = createWakeLock({ nav: {}, doc: f.doc, now: f.env.now, setTimer: f.env.setTimer, clearTimer: f.env.clearTimer });
  assert.equal(none.supported, false);
  none.hold('rec');
  none.poke();
  none.drop('rec');
  await f.flush();
  assert.equal(none.state().active, false);
  assert.equal(none.state().requests, 0);
});

test('a lock that arrives after the reason ended (a quick take) is let go at once', async () => {
  const f = fakes();
  const wl = createWakeLock({ ...f.env, lingerMs: 0 });
  wl.hold('rec');
  wl.drop('rec'); // before the request resolved
  await f.advance(10);
  assert.equal(f.sentinels.length, 1);
  assert.equal(f.held(), 0, 'released on arrival');
  assert.equal(wl.state().active, false);
});

test('dispose releases and stops listening', async () => {
  const f = fakes();
  const wl = createWakeLock(f.env);
  wl.hold('rec');
  await f.flush();
  wl.dispose();
  await f.flush();
  assert.equal(f.held(), 0);
  await f.setVisible(false);
  await f.setVisible(true);
  assert.equal(f.held(), 0);
});

// WAKELOCK2: a lock that was refused, or lost while still wanted, is asked for again: with a growing pause, a limit, at
// the next tap, and never while the page is hidden.

test('refused once: asked for again by itself, with nothing touched', async () => {
  const o = { fail: 'NotAllowedError', asked: 0 } as { fail?: string; asked: number };
  const f = fakes(o);
  const wl = createWakeLock({ ...f.env, mode: () => 'always' });
  wl.sync();
  await f.flush();
  assert.equal(f.held(), 0);
  assert.equal(wl.state().refused, true);
  o.fail = undefined; // the battery saver is off
  await f.advance(10_000);
  assert.equal(f.held(), 1);
  assert.equal(wl.state().refused, false);
});

test('refused for ever: the pauses grow, it gives up, and coming back to the page starts again', async () => {
  const o = { fail: 'NotAllowedError', asked: 0 };
  const f = fakes(o);
  const wl = createWakeLock({ ...f.env, mode: () => 'always' });
  wl.sync();
  await f.advance(60_000);
  assert.ok(o.asked >= 4 && o.asked <= 7, `${o.asked} in the first minute`);
  await f.advance(60 * 60_000);
  const all = o.asked;
  assert.ok(all <= 12, `${all} in an hour`);
  await f.advance(60 * 60_000);
  assert.equal(o.asked, all, 'it has given up');
  await f.setVisible(false);
  await f.setVisible(true);
  await f.advance(60_000);
  assert.ok(o.asked > all + 2, 'a new start');
});

test('refused: a tap asks at once, but many taps and keys do not ask many times', async () => {
  const o = { fail: 'NotAllowedError', asked: 0 };
  const f = fakes(o);
  const wl = createWakeLock({ ...f.env, mode: () => 'always' });
  wl.sync();
  await f.advance(30 * 60_000);
  const all = o.asked;
  wl.poke();
  await f.flush();
  assert.equal(o.asked, all + 1, 'the tap');
  for (let i = 0; i < 100; i++) wl.poke(), await f.flush();
  assert.equal(o.asked, all + 1, 'not once for every key');
  o.fail = '';
  await f.advance(1100);
  wl.poke();
  await f.flush();
  assert.equal(f.held(), 1);
});

test('hidden: a refused lock is not asked for', async () => {
  const o = { fail: 'NotAllowedError', asked: 0 };
  const f = fakes(o);
  const wl = createWakeLock({ ...f.env, mode: () => 'always' });
  wl.sync();
  await f.flush();
  await f.setVisible(false);
  const n = o.asked;
  await f.advance(60 * 60_000);
  assert.equal(o.asked, n);
});

test('hidden while the request is on its way, back in front before its refusal: asked for again', async () => {
  let refuse = () => {};
  const f = fakes({ pend: (n) => (n === 1 ? new Promise<void>((_, no) => (refuse = () => no(Object.assign(new Error('hidden'), { name: 'NotAllowedError' })))) : undefined) });
  const wl = createWakeLock({ ...f.env, mode: () => 'always' });
  wl.sync();
  await f.flush();
  await f.setVisible(false);
  await f.setVisible(true);
  refuse();
  await f.advance(10_000);
  assert.equal(f.held(), 1);
  assert.equal(wl.state().active, true);
});

test('a request that is never answered does not block the next one', async () => {
  const f = fakes({ pend: (n) => (n === 1 ? new Promise<void>(() => {}) : undefined) });
  const wl = createWakeLock({ ...f.env, mode: () => 'always' });
  wl.sync();
  await f.advance(60_000);
  assert.equal(f.held(), 1);
});

test('two answers, the older one late: one lock is kept, and letting go lets go of all', async () => {
  let answer = () => {};
  const f = fakes({ pend: (n) => (n === 1 ? new Promise<void>((ok) => (answer = ok)) : undefined) });
  let mode: 'always' | 'off' = 'always';
  const wl = createWakeLock({ ...f.env, mode: () => mode });
  wl.sync();
  await f.advance(60_000);
  answer();
  await f.flush();
  assert.equal(f.held(), 1);
  mode = 'off';
  wl.sync();
  await f.flush();
  assert.equal(f.held(), 0);
});

test('a lock the system takes back at once, every time: not a fast loop', async () => {
  const f = fakes();
  const wl = createWakeLock({ ...f.env, mode: () => 'always' });
  const n = () => f.sentinels.length;
  wl.sync();
  await f.flush();
  for (let i = 0; i < 50; i++) {
    void f.sentinels.at(-1).release();
    await f.advance(100);
  }
  assert.ok(n() <= 5, `${n()} requests in 5 seconds`);
});

test('a lock that is already let go when it arrives is asked for again', async () => {
  const f = fakes();
  const real = f.nav.wakeLock.request;
  let first = true;
  f.nav.wakeLock.request = async (t: string) => {
    const s = await real(t);
    if (first) (first = false), await s.release();
    return s;
  };
  const wl = createWakeLock({ ...f.env, mode: () => 'always' });
  wl.sync();
  await f.flush();
  await f.advance(10_000);
  assert.equal(f.held(), 1);
});

test('what the setting says about the lock: its real state in one plain line', async () => {
  const o = { fail: '' };
  const f = fakes(o);
  let mode: 'off' | 'voice' | 'always' = 'voice';
  const wl = createWakeLock({ ...f.env, secure: true, mode: () => mode });
  const now = () => wakeLine(wl.state());
  assert.equal(now().is, 'idle');
  wl.poke();
  await f.flush();
  assert.equal(now().is, 'awake');
  await f.advance(61_000);
  assert.equal(now().is, 'idle');
  mode = 'off';
  wl.sync();
  assert.equal(now().is, 'off');
  mode = 'always';
  o.fail = 'NotAllowedError';
  wl.sync();
  await f.flush();
  assert.equal(now().is, 'refused');
  assert.match(now().text, /battery saver/i);
  const none = (secure: boolean) => wakeLine(createWakeLock({ ...f.env, nav: {}, secure } as any).state());
  assert.equal(none(false).is, 'insecure');
  assert.match(none(false).text, /https/);
  assert.equal(none(true).is, 'unsupported');
});

test('on(): everyone who shows the state is told, until they stop listening', async () => {
  const f = fakes();
  const wl = createWakeLock(f.env);
  const seen: boolean[] = [];
  const off = wl.on((s) => seen.push(s.active));
  wl.hold('rec');
  await f.flush();
  assert.equal(seen.at(-1), true);
  off();
  const n = seen.length;
  wl.drop('rec');
  assert.equal(seen.length, n);
});

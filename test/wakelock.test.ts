import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWakeLock } from '../web/wakelock.js';

// Keep the screen awake (0.4.11 MV1, web/wakelock.js): the manager over a fake navigator.wakeLock, a fake document
// (visibilityState and its event) and a fake clock. Acquired while a reason is held, kept for the linger after, released
// when idle, hidden or off; asked for again when the page is back in front or the system let it go; a no-op without
// the API. The panel's wiring (a take, a reply) is in test/mobilevoice-browser.test.ts.

function fakes(opts: { fail?: string } = {}) {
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

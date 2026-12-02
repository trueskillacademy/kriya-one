// The live view's key scrolling (item 85, app/keyscroll.js): the panel's ↑ ↓ PageUp PageDown in review mode become
// a swipe on the phone. Pure parts: the swipe's geometry (an arrow ~18% of the screen, a page key ~75%, centred, clear
// of the status and navigation bars, a pause before lifting so Android doesn't fling), and the runner that sends it
// step by step in order and queues only a few presses. The browser test (test/phonekeys.browser.mjs) runs it for real.
// Usage: node test/keyscroll-test.mjs
import assert from 'node:assert/strict';
import path from 'node:path';

const DIR = path.resolve(import.meta.dirname, '..');
const K = await import(path.join(DIR, 'app', 'keyscroll.js'));
let failed = 0;
const check = async (what, fn) => {
  try { await fn(); console.log(`PASS ${what}`); } catch (e) { failed++; console.log(`FAIL ${what}\n  ${e.stack}`); }
};
const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

await check('the distance: an arrow a short swipe, a page key about a screen, a fraction as asked', () => {
  assert.equal(K.distance('line'), K.LINE);
  assert.equal(K.distance('page'), K.PAGE);
  assert.ok(K.LINE >= 0.15 && K.LINE <= 0.2, `arrow ${K.LINE}`);
  assert.ok(K.PAGE >= 0.7 && K.PAGE <= 0.8, `page ${K.PAGE}`);
  assert.equal(K.distance(0.5), 0.5, 'half a page (the clicker\'s double press)');
  assert.equal(K.distance(1), K.BOTTOM - K.TOP, 'never past the bars');
  assert.equal(K.distance('nonsense'), K.LINE);
  assert.equal(K.distance(-1), K.LINE);
});

await check('down (dir 1): the finger swipes upward from below the middle, centred; up the other way', () => {
  for (const amount of ['line', 'page', 0.5]) {
    const s = K.swipeSteps(1, amount);
    const d = s[0].ev, u = s.at(-1).ev;
    assert.equal(d.t, 'touch'); assert.equal(d.a, 'down'); assert.equal(u.a, 'up');
    assert.ok(s.slice(1, -1).every((x) => x.ev.a === 'move'), 'moves in between');
    assert.ok(s.every((x) => x.ev.x === 0.5), 'centre x');
    assert.ok(d.y > u.y, `upward: ${d.y} → ${u.y}`);
    assert.ok(close(d.y - u.y, K.distance(amount), 1e-3), `${amount}: travels ${d.y - u.y}`);
    assert.ok(close((d.y + u.y) / 2, K.MID, 1e-3), 'centred on the main area');
    assert.ok(s.every((x) => x.ev.y >= K.TOP && x.ev.y <= K.BOTTOM), 'clear of the status and navigation bars');
    const ys = s.map((x) => x.ev.y);
    assert.ok(ys.every((y, i) => i === 0 || y <= ys[i - 1]), 'monotonic');
    const r = K.swipeSteps(-1, amount);
    assert.ok(r[0].ev.y < r.at(-1).ev.y, 'up: the finger swipes downward');
    assert.ok(close(r[0].ev.y, u.y, 1e-3) && close(r.at(-1).ev.y, d.y, 1e-3), 'the mirror image');
  }
  assert.ok(K.TOP >= 0.08 && K.BOTTOM <= 0.92, 'the bars');
});

await check('timing: ~150–250 ms of movement, then a still finger before lifting (no fling)', () => {
  const s = K.swipeSteps(1, 'page');
  assert.equal(s[0].at, 0);
  const lastMove = s.filter((x) => x.ev.a === 'move').at(-1);
  assert.ok(lastMove.at >= 150 && lastMove.at <= 250, `moves for ${lastMove.at} ms`);
  assert.ok(close(lastMove.ev.y, s.at(-1).ev.y), 'the last move is where it lifts');
  assert.ok(s.at(-1).at - lastMove.at >= 50, `held still ${s.at(-1).at - lastMove.at} ms`);
  assert.ok(s.every((x, i) => i === 0 || x.at > s[i - 1].at), 'in time order');
  assert.ok(s.length >= 5 && s.length <= 12, `${s.length} events`);
});

// A fake clock: sleep() resolves when run() reaches it.
function clock() {
  let t = 0;
  const due = [];
  return {
    now: () => t,
    sleep: (ms) => new Promise((r) => due.push({ at: t + Math.max(0, ms), r })),
    async run(ms) {
      const end = t + ms;
      for (;;) {
        await new Promise((r) => setImmediate(r));
        due.sort((a, b) => a.at - b.at);
        if (!due.length || due[0].at > end) break;
        const d = due.shift();
        t = Math.max(t, d.at);
        d.r();
      }
      t = end;
      await new Promise((r) => setImmediate(r));
    },
  };
}

await check('the runner: each event on its own, on time, in order; swipes one after another', async () => {
  const c = clock();
  const got = [];
  const sw = K.createSwiper({ post: async (events) => { got.push(...events.map((e) => ({ ...e, t: c.now() }))); }, now: c.now, sleep: c.sleep });
  sw.swipe(1, 'line');
  sw.swipe(-1, 'page');
  await c.run(2000);
  const ups = got.filter((e) => e.a === 'up');
  assert.equal(ups.length, 2, 'two swipes');
  assert.equal(got.length, K.swipeSteps(1, 'line').length + K.swipeSteps(-1, 'page').length, 'every event sent');
  const firstUp = got.indexOf(ups[0]);
  assert.equal(got[firstUp + 1].a, 'down', 'the second starts after the first lifted');
  const steps = K.swipeSteps(1, 'line');
  steps.forEach((s, i) => assert.equal(got[i].t, s.at, `event ${i} at ${s.at} ms`));
  assert.ok(got[firstUp + 1].y < got.at(-1).y, 'the second goes the other way (up)');
});

await check('the runner: a burst of presses queues only a few; a failed send still lifts the finger', async () => {
  const c = clock();
  const got = [];
  let fail = true;
  const sw = K.createSwiper({ post: async (events) => { if (fail && events[0].a === 'move') { fail = false; throw new Error('offline'); } got.push(...events); }, now: c.now, sleep: c.sleep });
  for (let i = 0; i < 10; i++) sw.swipe(1, 'line');
  assert.ok(sw.pending() <= K.MAX_QUEUE + 1, `pending ${sw.pending()}`);
  await c.run(10000);
  const downs = got.filter((e) => e.a === 'down').length, ups = got.filter((e) => e.a === 'up').length;
  assert.equal(downs, K.MAX_QUEUE + 1, `the one running and ${K.MAX_QUEUE} queued`);
  assert.equal(ups, downs, 'every down has its up');
  assert.equal(sw.pending(), 0);
});

await check('the messages: only from the panel (the parent window), only sane values', () => {
  const parent = {};
  const ok = (data) => K.readMessage({ source: parent, data }, parent);
  assert.deepEqual(ok({ upa: 'phone-keys', on: true, keys: ['ArrowUp', 'PageDown', 'x'], hint: '↑↓ PgUp/PgDn scroll the phone' }), { kind: 'state', on: true, keys: ['ArrowUp', 'PageDown'], hint: '↑↓ PgUp/PgDn scroll the phone', reserve: 0 });
  // The room the panel's review controls take at the top right (the header keeps it free).
  assert.equal(ok({ upa: 'phone-keys', on: false, keys: [], reserve: 152 }).reserve, 152);
  assert.equal(ok({ upa: 'phone-keys', on: false, keys: [], reserve: '152px' }).reserve, 0, 'a number only');
  assert.equal(ok({ upa: 'phone-keys', on: false, keys: [], reserve: 9999 }).reserve, 480, 'at most 480');
  assert.deepEqual(ok({ upa: 'phone-scroll', dir: 1, amount: 'page' }), { kind: 'scroll', dir: 1, amount: 'page' });
  assert.deepEqual(ok({ upa: 'phone-scroll', dir: -1, amount: 0.5 }), { kind: 'scroll', dir: -1, amount: 0.5 });
  assert.equal(ok({ upa: 'phone-scroll', dir: 2, amount: 'page' }), null, 'a direction is ±1');
  assert.equal(ok({ upa: 'phone-scroll', dir: 1, amount: 'far' }), null);
  assert.equal(ok({ upa: 'scroll', page: 1 }), null, 'the bridge\'s own messages are not ours');
  assert.equal(K.readMessage({ source: {}, data: { upa: 'phone-scroll', dir: 1, amount: 'page' } }, parent), null, 'another window');
  assert.equal(K.readMessage({ source: parent, data: { upa: 'phone-scroll', dir: 1, amount: 'page' } }, null), null, 'not framed');
  assert.equal(ok({ upa: 'phone-keys', on: true, keys: 'all', hint: 5 }).hint, K.HINT, 'a default hint');
});

await check('keys inside the view: only while routed, not in take control, the keys the panel allows, no modifiers', () => {
  const st = { on: true, keys: ['ArrowUp', 'ArrowDown', 'PageUp'] };
  const ev = (key, m = {}) => ({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...m });
  assert.deepEqual(K.keySwipe(ev('ArrowDown'), st, false), { dir: 1, amount: 'line' });
  assert.deepEqual(K.keySwipe(ev('PageUp'), st, false), { dir: -1, amount: 'page' });
  assert.equal(K.keySwipe(ev('PageDown'), st, false), null, 'not allowed by the panel (the clicker binds it)');
  assert.equal(K.keySwipe(ev('ArrowDown'), st, true), null, 'take control: the key goes to the phone as a key');
  assert.equal(K.keySwipe(ev('ArrowDown'), { ...st, on: false }, false), null);
  assert.equal(K.keySwipe(ev('ArrowLeft'), st, false), null);
  assert.equal(K.keySwipe(ev('ArrowDown', { altKey: true }), st, false), null);
});

console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);

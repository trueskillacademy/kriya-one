import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

// web/browserscroll.js (item 102): the clicker's scroll in the live browser view. The clicker's gestures come from
// web/clicker-map.js (a double ▼ in review mode is "scroll-down", half a page; a single ▼ a page), app.js reviewScroll
// hands them here, and here they become a message to the view, which wheels the remote page at the pointer. The browser
// test (tools/web-browser/test/scroll.browser.mjs) drives the real panel, view and remote page.
const W = path.join(import.meta.dirname, '..', 'web');
const B = await import(path.join(W, 'browserscroll.js'));
const M = await import(path.join(W, 'clicker-map.js'));

const browserItem = { id: 'c1', kind: 'tool', tool: 'web-browser', title: 'Browser · main', state: { session: 'main' } };
const key = (k: string) => ({ type: 'keydown', key: k, code: '', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });

/** The clicker's gesture engine on fake timers, with the default map: what a key pressed (once / twice quickly) fires. */
function gestures(reviewing: boolean) {
  let t = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  let n = 1;
  const fired: string[] = [];
  const g = M.createGestures({ fire: (a: string, i: any) => fired.push(`${a}:${i.gesture}`), wait: (f: () => void, ms: number) => (timers.set(n, { at: t + ms, f }), n++), clear: (id: number) => void timers.delete(id), now: () => t });
  const run = (ms: number) => { t += ms; for (const [id, x] of [...timers]) if (x.at <= t) (timers.delete(id), x.f()); };
  const press = (k: string) => { const m = M.matchKey(M.layered(M.loadBindings(null), reviewing), key(k)); g.down(m, true); g.up(m.id); };
  return { fired, press, run };
}

/** A fake panel window: the frame's postMessage and the replies. */
function fakeWindow() {
  const listeners = new Set<(e: any) => void>();
  const g = globalThis as any;
  g.addEventListener = (type: string, f: any) => type === 'message' && listeners.add(f);
  g.removeEventListener = (type: string, f: any) => type === 'message' && listeners.delete(f);
  g.window = g;
  const posted: any[] = [];
  const frameWin = { postMessage: (m: any) => posted.push(m) };
  const reply = (data: any) => { for (const f of [...listeners]) f({ source: frameWin, data }); };
  return { posted, frameWin, reply, listeners };
}

describe('the clicker\'s gestures in the live browser view', () => {
  test('review mode: a double ▼ is "scroll-down" (half a page), a double ▲ "scroll-up"; a single press stays next / prev', () => {
    const e = gestures(true);
    e.press('PageDown');
    e.run(100);
    e.press('PageDown');
    assert.deepEqual(e.fired, ['scroll-down:double']);
    e.press('PageUp');
    e.run(100);
    e.press('PageUp');
    assert.deepEqual(e.fired.slice(1), ['scroll-up:double']);
    e.press('PageDown');
    e.run(400);
    assert.deepEqual(e.fired.slice(2), ['next:press'], 'one ▼: next (in review mode reviewScroll: a page of the item)');
  });

  test('outside review mode the default map has no double ▼: a press is the next item, as before', () => {
    const e = gestures(false);
    e.press('PageDown');
    e.press('PageDown');
    assert.deepEqual(e.fired, ['next:press', 'next:press']);
  });
});

describe('the message to the view', () => {
  test('a browser live view is recognised; other items are not', () => {
    assert.equal(B.isBrowserView(browserItem), true);
    assert.equal(B.isBrowserView({ kind: 'tool', tool: 'android-device' }), false);
    assert.equal(B.isBrowserView({ kind: 'html' }), false);
    assert.equal(B.isBrowserView(null), false);
  });

  test('half a page for the double press, a page (80%) for a single one; the direction is ±1', () => {
    assert.deepEqual(B.scrollMessage('x', 1, 0.5), { upa: 'browser-scroll', id: 'x', dir: 1, frac: 0.5, watch: false });
    assert.deepEqual(B.scrollMessage('x', -1, 0.5, true), { upa: 'browser-scroll', id: 'x', dir: -1, frac: 0.5, watch: true });
    assert.deepEqual(B.scrollMessage('x', 1), { upa: 'browser-scroll', id: 'x', dir: 1, frac: 0.8, watch: false });
    assert.equal(B.scrollMessage('x', -3, 7).frac, 0.8, 'an odd fraction becomes a page');
    assert.equal(B.scrollMessage('x', -3, 7).dir, -1);
  });

  test('the answer: moved, the end (the bump), not in control (the hint), an error', () => {
    assert.equal(B.outcome({ moved: 340, name: 'cart drawer' }), 'moved');
    assert.equal(B.outcome({ moved: -200 }), 'moved');
    assert.equal(B.outcome({ moved: 0, end: true }), 'end');
    assert.equal(B.outcome({ moved: 0, reason: 'control' }), 'control');
    assert.equal(B.outcome({ moved: 0, reason: 'error', error: 'not connected' }), 'error');
    assert.equal(B.outcome({ moved: 0, reason: 'busy' }), 'busy', 'the assistant is mid-step (item 104)');
    assert.equal(B.outcome(null), 'none');
  });

  test('review mode\'s controls over the view\'s top right: the room the view keeps free', () => {
    const frame = { left: 0, top: 50, right: 1280, width: 1280 };
    assert.equal(B.reserveFor({ left: 1000, top: 60, right: 1270, width: 270 }, frame), 288);
    assert.equal(B.reserveFor({ left: 1000, top: 400, right: 1270, width: 270 }, frame), 0, 'lower down: not over the header');
    assert.equal(B.reserveFor(null, frame), 0, 'no controls (not in review mode)');
    assert.equal(B.reserveFor({ left: 0, top: 60, right: 1270, width: 0 }, frame), 0, 'hidden');
  });
});

describe('browserScroll: what reviewScroll asks first', () => {
  test('the browser view on screen: posts to it and answers true; another item: false, nothing posted', () => {
    const w = fakeWindow();
    const ends: number[] = [];
    const toasts: string[] = [];
    let item: any = browserItem;
    B.initBrowserScroll({ frame: () => ({ itemId: 'c1', el: { contentWindow: w.frameWin } }), item: () => item, reviewing: () => true, end: (d: number) => ends.push(d), toast: (t: string) => toasts.push(t) });
    B.setBrowserWatch(false); // this test: the b26 behaviour (Take control needed)
    // the double ▼ (scroll-down → reviewScroll(1, 0.5))
    assert.equal(B.browserScroll(1, 0.5), true);
    assert.equal(w.posted.length, 1);
    assert.deepEqual({ ...w.posted[0], id: '' }, { upa: 'browser-scroll', id: '', dir: 1, frac: 0.5, watch: false }, 'the setting off here (b26)');
    w.reply({ upa: 'browser-scroll:result', id: w.posted[0].id, moved: 350, name: 'cart drawer "Your cart"' });
    assert.deepEqual(ends, [], 'it moved: no bump');
    // at the end: the bump, the same as a canvas page
    B.browserScroll(-1, 0.5);
    w.reply({ upa: 'browser-scroll:result', id: w.posted[1].id, moved: 0, end: true });
    assert.deepEqual(ends, [-1]);
    // not in control: the hint, once in a while
    B.browserScroll(1, 0.5);
    w.reply({ upa: 'browser-scroll:result', id: w.posted[2].id, moved: 0, reason: 'control' });
    B.browserScroll(1, 0.5);
    w.reply({ upa: 'browser-scroll:result', id: w.posted[3].id, moved: 0, reason: 'control' });
    assert.deepEqual(toasts, [B.CONTROL_HINT], 'one hint, not one per press');
    assert.deepEqual(ends, [-1], 'not in control is not the end');
    // a reply from elsewhere, or for another id, is ignored
    B.browserScroll(1, 0.5);
    for (const f of [...w.listeners]) f({ source: {}, data: { upa: 'browser-scroll:result', id: w.posted[4].id, moved: 0, end: true } });
    w.reply({ upa: 'browser-scroll:result', id: 'other', moved: 0, end: true });
    assert.deepEqual(ends, [-1]);
    // another item on screen: reviewScroll goes on as before
    item = { kind: 'html', id: 'c2' };
    const before = w.posted.length;
    assert.equal(B.browserScroll(1, 0.5), false);
    assert.equal(w.posted.length, before);
  });
});

// Item 104: the clicker scroll scrolls the live view WITHOUT Take control (the user only watching). Settings → Clicker →
// "Scroll the live browser without Take control", on by default, per browser; off brings back b26 (control needed).
// The view lets only that scroll through (tools/web-browser/test/watchscroll-test.mjs: clicks and keys need control).
describe('scroll while watching (item 104): the setting', () => {
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };

  test('on by default; off and on again; a broken storage counts as on', () => {
    const s = store();
    assert.equal(B.watchPref(s), true, 'default on');
    B.saveWatchPref(s, false);
    assert.equal(s.m.get(B.WATCH_KEY), 'off');
    assert.equal(B.watchPref(s), false);
    B.saveWatchPref(s, true);
    assert.equal(B.watchPref(s), true);
    assert.equal(s.m.size, 0, 'on = nothing stored');
    assert.equal(B.watchPref({ getItem: () => { throw new Error('denied'); } }), true);
    assert.equal(B.watchPref(null), true);
  });

  test('the setting rides on every scroll message; toggling it changes the next one', () => {
    const w = fakeWindow();
    const toasts: string[] = [];
    const ends: number[] = [];
    const mem = store();
    (globalThis as any).localStorage = mem;
    B.initBrowserScroll({ frame: () => ({ itemId: 'c1', el: { contentWindow: w.frameWin } }), item: () => browserItem, reviewing: () => true, end: (d: number) => ends.push(d), toast: (t: string) => toasts.push(t) });
    B.setBrowserWatch(true);
    assert.equal(B.browserWatchOn(), true);
    B.browserScroll(1, 0.5);
    assert.equal(w.posted.at(-1).watch, true, 'watching: the view may scroll without control');
    // the view scrolled while the user only watched: no hint, no toast (the view's status line says "Scrolled by you")
    w.reply({ upa: 'browser-scroll:result', id: w.posted.at(-1).id, moved: 340, watch: true, line: 'the page scrolled 340 px down' });
    assert.deepEqual(toasts, []);
    B.setBrowserWatch(false);
    assert.equal(B.browserWatchOn(), false);
    B.browserScroll(1, 0.5);
    assert.equal(w.posted.at(-1).watch, false, 'off: b26, the view needs control');
    B.setBrowserWatch(true);
    B.browserScroll(-1, 0.5);
    assert.equal(w.posted.at(-1).watch, true);
    // the assistant was mid-step for too long: a short note, no bump
    w.reply({ upa: 'browser-scroll:result', id: w.posted.at(-1).id, moved: 0, reason: 'busy' });
    assert.deepEqual(toasts, [B.BUSY_HINT]);
    assert.deepEqual(ends, []);
    delete (globalThis as any).localStorage;
  });
});

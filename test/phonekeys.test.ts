import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

// web/phonekeys.js (item 85): with the phone's live view (the android-device tool app) in review mode or full screen,
// ↑ ↓ PageUp PageDown scroll inside the phone instead of the panel. The decisions are pure, so they run here; the
// browser test (tools/android-device/test/phonekeys.browser.mjs) drives the real panel and the device app.
const P = await import(path.join(import.meta.dirname, '..', 'web', 'phonekeys.js'));
const M = await import(path.join(import.meta.dirname, '..', 'web', 'clicker-map.js'));

const phone = { id: 'c1', kind: 'tool', tool: 'android-device', title: 'Your phone · Pixel' };
const page = { id: 'c2', kind: 'html', title: 'A page' };
const on = { pref: true, item: phone, reviewing: true, fullscreen: false, view: null };
const key = (k: string, mods: Record<string, boolean> = {}) => ({ key: k, code: '', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, defaultPrevented: false, ...mods });

describe('when the keys go to the phone', () => {
  test('the phone live view in review mode or full screen, the setting on', () => {
    assert.equal(P.routingActive(on), true);
    assert.equal(P.routingActive({ ...on, reviewing: false, fullscreen: true }), true, 'full screen without review mode');
    assert.equal(P.routingActive({ ...on, reviewing: false, fullscreen: false }), false, 'the normal panel: keys stay the panel\'s');
    assert.equal(P.routingActive({ ...on, pref: false }), false, 'the setting off');
    assert.equal(P.routingActive({ ...on, item: page }), false, 'another item');
    assert.equal(P.routingActive({ ...on, item: null }), false, 'no item');
    assert.equal(P.routingActive({ ...on, view: 'workers' }), false, 'a view over the canvas');
    assert.equal(P.routingActive({ ...on, item: { kind: 'tool', tool: 'music-player' } }), false, 'another tool');
  });

  test('the setting: on unless turned off, kept per browser', () => {
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    assert.equal(P.phoneKeysPref(st), true, 'on by default');
    P.savePhoneKeysPref(st, false);
    assert.equal(m.get(P.PREF_KEY), 'off');
    assert.equal(P.phoneKeysPref(st), false);
    P.savePhoneKeysPref(st, true);
    assert.equal(P.phoneKeysPref(st), true);
    assert.equal(P.phoneKeysPref(null), true, 'no storage: on');
    assert.equal(P.phoneKeysPref({ getItem: () => { throw new Error('denied'); } }), true, 'storage that throws: on');
    assert.equal(P.PREF_KEY, 'upa.phoneKeys');
  });
});

describe('routeKey: which key becomes which swipe', () => {
  test('↑ ↓ a short swipe, PageUp / PageDown a screen; down = further down the page', () => {
    assert.deepEqual(P.routeKey(key('ArrowDown'), on), { dir: 1, amount: 'line' });
    assert.deepEqual(P.routeKey(key('ArrowUp'), on), { dir: -1, amount: 'line' });
    assert.deepEqual(P.routeKey(key('PageDown'), on), { dir: 1, amount: 'page' });
    assert.deepEqual(P.routeKey(key('PageUp'), on), { dir: -1, amount: 'page' });
  });

  test('← → and other keys are left alone', () => {
    for (const k of ['ArrowLeft', 'ArrowRight', 'Home', 'End', ' ', 'Enter', 'Tab', 'Escape', 'r']) assert.equal(P.routeKey(key(k), on), null, k);
  });

  test('nothing is routed when routing is off', () => {
    assert.equal(P.routeKey(key('ArrowDown'), { ...on, pref: false }), null, 'setting off');
    assert.equal(P.routeKey(key('ArrowDown'), { ...on, reviewing: false }), null, 'not review mode or full screen');
    assert.equal(P.routeKey(key('PageDown'), { ...on, item: page }), null, 'another item');
  });

  test('modifiers, text boxes, dialogs and menus keep their keys (Alt PageDown switches items)', () => {
    assert.equal(P.routeKey(key('PageDown', { altKey: true }), on), null);
    assert.equal(P.routeKey(key('ArrowDown', { ctrlKey: true }), on), null);
    assert.equal(P.routeKey(key('ArrowDown', { metaKey: true }), on), null);
    assert.equal(P.routeKey(key('ArrowDown', { shiftKey: true }), on), null);
    assert.equal(P.routeKey(key('ArrowDown'), { ...on, typing: true }), null, 'the approval comment box');
    assert.equal(P.routeKey(key('ArrowDown'), { ...on, dialog: true }), null);
    assert.equal(P.routeKey(key('ArrowDown'), { ...on, menu: true }), null, 'the ⋯ menu moves with ↑ ↓');
  });

  test('a key the clicker took, or one bound in its map (approve / changes hands-free), is never swallowed', () => {
    assert.equal(P.routeKey(key('PageDown', { defaultPrevented: true }), on), null, 'the clicker acted on it');
    // A presenter whose ↓ is learned as "approve": with an approval pending it must still approve.
    const bindings = [...M.DEFAULT_BINDINGS, { input: { type: 'key', key: 'ArrowDown' }, gesture: 'press', action: 'approve' }, { input: { type: 'key', key: 'ArrowUp' }, gesture: 'press', action: 'changes', layer: 'review' }];
    const bound = (k: string) => P.boundAction(bindings, true, key(k));
    assert.equal(bound('ArrowDown'), 'approve');
    assert.equal(bound('ArrowUp'), 'changes', 'the review layer counts in review mode');
    assert.equal(P.boundAction(bindings, false, key('ArrowUp')), null, 'and not outside it');
    assert.equal(bound('PageDown'), 'next', 'the default clicker map binds ▼');
    assert.equal(P.routeKey(key('ArrowDown'), { ...on, pending: true, bound: bound('ArrowDown') }), null, 'approve keeps its key');
    assert.equal(P.routeKey(key('ArrowUp'), { ...on, pending: true, bound: bound('ArrowUp') }), null, 'changes keeps its key');
    // PageDown bound to "next": the clicker runs it, which in review mode is the reviewed item's scroll (phoneScroll).
    assert.equal(P.routeKey(key('PageDown'), { ...on, bound: 'next' }), null);
    // Unbound: the phone, approval pending or not.
    assert.deepEqual(P.routeKey(key('ArrowDown'), { ...on, pending: true, bound: null }), { dir: 1, amount: 'line' });
  });
});

describe('frameKeys: the keys the live view may take itself (the focus inside the frame)', () => {
  test('the four, less those the clicker binds to something else', () => {
    assert.deepEqual(P.frameKeys(M.DEFAULT_BINDINGS, true).sort(), ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp']);
    const b = [...M.DEFAULT_BINDINGS, { input: { type: 'key', key: 'ArrowDown' }, gesture: 'press', action: 'approve' }, { input: { type: 'key', key: 'PageUp' }, gesture: 'press', action: 'talk' }];
    assert.deepEqual(P.frameKeys(b, true).sort(), ['ArrowUp', 'PageDown']);
  });
});

describe('the clicker\'s scroll in review mode (reviewScroll) → a swipe on the phone', () => {
  test('a page, or the fraction the clicker asks for (half a page)', () => {
    assert.deepEqual(P.scrollMessage(1), { upa: 'phone-scroll', dir: 1, amount: 'page' });
    assert.deepEqual(P.scrollMessage(-1, 0.5), { upa: 'phone-scroll', dir: -1, amount: 0.5 });
    assert.deepEqual(P.scrollMessage(1, 7), { upa: 'phone-scroll', dir: 1, amount: 'page' }, 'nonsense: a page');
    assert.deepEqual(P.scrollMessage(-3), { upa: 'phone-scroll', dir: -1, amount: 'page' }, 'a direction, only ±1');
  });

  test('the state the live view is told (its hint and its own keys)', () => {
    assert.deepEqual(P.stateMessage(true, ['ArrowUp']), { upa: 'phone-keys', on: true, keys: ['ArrowUp'], hint: P.HINT, reserve: 0 });
    assert.deepEqual(P.stateMessage(false, ['ArrowUp']), { upa: 'phone-keys', on: false, keys: [], hint: P.HINT, reserve: 0 });
    // Review mode's controls sit over the view's top right: the view keeps that much of its header free (b20 fix).
    assert.equal(P.stateMessage(false, [], 151.6).reserve, 152, 'the controls\' width, whole pixels, also with the keys off');
    assert.equal(P.stateMessage(true, [], -4).reserve, 0);
    assert.equal(P.stateMessage(true, [], Number.NaN).reserve, 0);
    assert.equal(P.stateMessage(true, [], 5000).reserve, 480, 'at most 480');
    assert.match(P.HINT, /↑↓ PgUp\/PgDn scroll the phone/);
  });
});

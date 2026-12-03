import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

// web/canvaskeys.js: the clicker keys a canvas page hands over to the panel (without Kriya Host). The pure parts: which
// keys the page should hand over, what a forwarded key may do, the message check, the rate limit and the frame checks
// (with a stand-in document). The browser test (canvaskeys-browser.test.ts) drives the real panel and page.
const K = await import(path.join(import.meta.dirname, '..', 'web', 'canvaskeys.js'));
const M = await import(path.join(import.meta.dirname, '..', 'web', 'clicker-map.js'));

describe('canvas keys', () => {
  test('the default map: the presenter\'s keys, Tab / Enter / Esc only once the clicker was seen, only the global F8 while a bridge has it', () => {
    const before = K.canvasKeys(M.DEFAULT_BINDINGS, { seen: false });
    for (const k of ['PageUp', 'PageDown', 'F5', '.', 'b', 'F8', 'AudioVolumeUp', 'AudioVolumeDown']) assert.ok(before.includes(k), k);
    for (const k of ['Tab', 'Enter', 'Escape']) assert.ok(!before.includes(k), k);
    const after = K.canvasKeys(M.DEFAULT_BINDINGS, { seen: true });
    for (const k of ['Tab', 'Enter', 'Escape', 'PageDown']) assert.ok(after.includes(k), k);
    // A bridge / Kriya Host has the presenter: only F8 (a keyboard key, talk from anywhere: item U6) is handed over.
    assert.deepEqual(K.canvasKeys(M.DEFAULT_BINDINGS, { seen: true, off: true }), ['F8']);
  });

  test('a key bound only to an action a canvas key may not run is not handed over (the page keeps it)', () => {
    const b = [
      { input: { type: 'key', key: 'F9' }, gesture: 'press', action: 'approve' },
      { input: { type: 'key', key: 'F10' }, gesture: 'press', action: 'automation-a' },
      { input: { type: 'key', key: 'F11' }, gesture: 'press', action: 'next' },
      { input: { type: 'key', key: 'X', ctrl: true }, gesture: 'press', action: 'next' },
    ];
    assert.deepEqual(K.canvasKeys(b, { seen: true }), ['F11']);
  });

  test('the allowlist: navigation, scrolling, volume, takes the user speaks, point & pin; nothing that decides or sends', () => {
    for (const a of ['talk', 'answer', 'cancel', 'repeat', 'prev', 'next', 'page-down', 'page-up', 'scroll-down', 'scroll-up', 'volume-up', 'volume-down', 'point', 'pin']) assert.ok(K.CANVAS_ACTIONS.has(a), a);
    for (const a of ['approve', 'changes', 'review', 'automation-a', 'automation-b', 'automation-c', 'dictate-secret', 'play-updates']) assert.ok(!K.CANVAS_ACTIONS.has(a), a);
    for (const a of K.CANVAS_ACTIONS) assert.ok(M.ACTION_IDS.includes(a), `${a} is an action`);
  });

  test('the message check', () => {
    assert.deepEqual(K.cleanKeyMsg({ upa: 'clicker-key', key: 'PageDown', code: 'PageDown', up: false, shiftKey: true, extra: 1 }), { key: 'PageDown', code: 'PageDown', up: false, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false });
    assert.equal(K.cleanKeyMsg({ upa: 'clicker-key', key: 'ArrowLeft', ctrlKey: true }).ctrlKey, true, 'a keyboard shortcut\'s Ctrl (web/shortcuts.js)');
    assert.equal(K.cleanKeyMsg({ upa: 'clicker-key', key: 3 }), null);
    assert.equal(K.cleanKeyMsg({ upa: 'clicker-key', key: '' }), null);
    assert.equal(K.cleanKeyMsg({ upa: 'clicker-key', key: 'x'.repeat(31) }), null);
    assert.equal(K.cleanKeyMsg({ type: 'upa:key', key: 'PageDown' }), null);
    assert.equal(K.cleanKeyMsg({ upa: 'clicker-key', key: 'b', up: 'yes' })!.up, false);
  });

  test('at most RATE presses a second', () => {
    let t = 0;
    const ok = K.createRate(10, 1000, () => t);
    const n = Array.from({ length: 15 }, () => ok()).filter(Boolean).length;
    assert.equal(n, 10);
    t = 999;
    assert.equal(ok(), false);
    t = 1000;
    assert.equal(ok(), true);
  });

  test('only the panel\'s own sandboxed canvas frame, from the origin it loaded, with the focus', () => {
    const win = (n: string) => ({ n });
    const canvasWin = win('canvas');
    const toolWin = win('tool');
    const plainWin = win('plain');
    const frame = (src: string, w: unknown, sandbox = true) => ({ contentWindow: w, getAttribute: (a: string) => (a === 'src' ? src : null), sandbox });
    const canvas = frame('http://127.0.0.1:8910/_c/abcdefghijklmnopqrstuvwxyz012345/canvas/c1/v1/index.html', canvasWin);
    const tool = frame('/tools/music-player/app/', toolWin);
    const plain = frame('http://evil.test/page.html', plainWin);
    const doc = { baseURI: 'http://127.0.0.1:8810/', activeElement: canvas as unknown, focus: true, hasFocus() { return this.focus; }, querySelectorAll: () => [canvas, tool, plain] };
    const ev = (source: unknown, origin: string) => ({ source, origin });
    assert.equal(K.canvasFrameOf(ev(canvasWin, 'http://127.0.0.1:8910'), doc), canvas);
    assert.equal(K.canvasFrameOf(ev(canvasWin, 'null'), doc), canvas, 'the opaque fallback');
    assert.equal(K.canvasFrameOf(ev(canvasWin, 'http://evil.test'), doc), null, 'the frame went to another origin');
    assert.equal(K.canvasFrameOf(ev(toolWin, 'null'), doc), tool);
    assert.equal(K.canvasFrameOf(ev(plainWin, 'http://evil.test'), doc), null, 'not a canvas page');
    assert.equal(K.canvasFrameOf(ev(win('nested'), 'null'), doc), null, 'a window that is none of the frames (a nested frame, a popup)');
    assert.equal(K.focusedCanvasFrame(ev(canvasWin, 'null'), doc), canvas);
    assert.equal(K.focusedCanvasFrame(ev(toolWin, 'null'), doc), null, 'not the focused one');
    doc.focus = false;
    assert.equal(K.focusedCanvasFrame(ev(canvasWin, 'null'), doc), null, 'the window has no focus');
  });
});

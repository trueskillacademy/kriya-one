import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

const KC = await import(path.join(import.meta.dirname, '..', 'web', 'keycapture.js'));

type MockEl = {
  attrs?: Record<string, string>;
  classes?: string[];
  parent?: MockEl | null;
  host?: MockEl | null;
  shadowRoot?: { activeElement?: MockEl | null } | null;
  closest: (sel: string) => MockEl | null;
  getRootNode: () => { host?: MockEl | null };
};

function el(opts: { attrs?: Record<string, string>; classes?: string[]; parent?: MockEl | null; host?: MockEl | null; shadowRoot?: { activeElement?: MockEl | null } | null } = {}): MockEl {
  const node: MockEl = {
    ...opts,
    closest(sel: string) {
      const wantCapture = sel.includes('[data-kriya-keys="capture"]');
      const wantXterm = sel.includes('.xterm');
      for (let cur: MockEl | null | undefined = node; cur; cur = cur.parent) {
        if (wantCapture && cur.attrs?.['data-kriya-keys'] === 'capture') return cur;
        if (wantXterm && cur.classes?.includes('xterm')) return cur;
      }
      return null;
    },
    getRootNode() {
      let cur: MockEl = node;
      while (cur.parent) cur = cur.parent;
      return { host: cur.host ?? null };
    },
  };
  return node;
}

describe('web/keycapture.js', () => {
  test('matches data-kriya-keys="capture" on element or ancestor', () => {
    const surface = el({ attrs: { 'data-kriya-keys': 'capture' } });
    const inner = el({ parent: surface });
    assert.equal(KC.isKeyCaptured(surface), true);
    assert.equal(KC.isKeyCaptured(inner), true);
    assert.equal(KC.isKeyCaptured(el({ attrs: { 'data-kriya-keys': 'other' } })), false);
    assert.equal(KC.isKeyCaptured(el()), false);
    assert.equal(KC.isKeyCaptured(null), false);
  });

  test('matches .xterm as defense in depth', () => {
    const xterm = el({ classes: ['xterm'] });
    const ta = el({ classes: ['xterm-helper-textarea'], parent: xterm });
    assert.equal(KC.isKeyCaptured(ta), true);
  });

  test('pierces open shadow roots for activeTarget and isKeyCaptured', () => {
    const surface = el({ attrs: { 'data-kriya-keys': 'capture' } });
    const inner = el({ host: surface });
    const host = el({ parent: surface, shadowRoot: { activeElement: inner } });
    assert.equal(KC.activeTarget({ activeElement: host }), inner);
    assert.equal(KC.isKeyCaptured(inner), true);
    assert.equal(KC.keyCaptured(null, { activeElement: host }), true);
  });

  test('keyCaptured checks target first, then document.activeElement', () => {
    const cap = el({ attrs: { 'data-kriya-keys': 'capture' } });
    const plain = el();
    assert.equal(KC.keyCaptured(cap, { activeElement: plain }), true);
    assert.equal(KC.keyCaptured(plain, { activeElement: cap }), true);
    assert.equal(KC.keyCaptured(plain, { activeElement: plain }), false);
  });

  test('isKeyCaptureExit matches Ctrl+Shift+Esc only (no Alt/Meta, not plain Esc)', () => {
    assert.equal(KC.isKeyCaptureExit({ type: 'keydown', key: 'Escape', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }), true);
    assert.equal(KC.isKeyCaptureExit({ type: 'keydown', key: 'Escape', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }), false);
    assert.equal(KC.isKeyCaptureExit({ type: 'keydown', key: 'Escape', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }), false);
    assert.equal(KC.isKeyCaptureExit({ type: 'keydown', key: 'Escape', ctrlKey: true, shiftKey: true, altKey: true, metaKey: false }), false);
    assert.equal(KC.isKeyCaptureExit({ type: 'keyup', key: 'Escape', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }), false);
  });

  test('exitKeyCapture focuses the paired [data-kriya-keys-exit] button when present, else blurs and focuses #btn-talk', () => {
    let focusedExit = 0;
    const exitBtn = { focus: () => focusedExit++ };
    const view = { querySelector: (s: string) => (s === '[data-kriya-keys-exit]' ? exitBtn : null) };
    const surface = { ...el({ attrs: { 'data-kriya-keys': 'capture' } }), closest: (s: string) => (s.includes('.view') ? view : surface) };
    assert.equal(KC.exitKeyCapture(surface, { activeElement: surface }), true);
    assert.equal(focusedExit, 1);

    let blurred = 0;
    let focusedTalk = 0;
    const bare = { ...el({ attrs: { 'data-kriya-keys': 'capture' } }), blur: () => blurred++ };
    const doc = { activeElement: bare, querySelector: () => null, getElementById: (id: string) => (id === 'btn-talk' ? { focus: () => focusedTalk++ } : null) };
    assert.equal(KC.exitKeyCapture(bare, doc), true);
    assert.equal(blurred, 1);
    assert.equal(focusedTalk, 1);
  });
});

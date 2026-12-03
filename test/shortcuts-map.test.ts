import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

// web/shortcuts-map.js (0.4.11 KB1–KB3): the keyboard shortcuts' defaults, matching, the conflict checks, the saved map
// and the shortcut nudge's rule. Pure, so it runs here; test/shortcuts-browser.test.ts drives the real panel.
const M = await import(path.join(import.meta.dirname, '..', 'web', 'shortcuts-map.js'));
const CM = await import(path.join(import.meta.dirname, '..', 'web', 'clicker-map.js'));

const ev = (key: string, mods: Record<string, unknown> = {}) => ({ key, code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });
function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

describe('the defaults', () => {
  test('the founder\'s keys: F8 talks and sends, Esc cancels, Ctrl + ← / → switch tabs, Alt + R review mode', () => {
    const map = M.resolve(null);
    assert.equal(M.actionFor(map, ev('F8')), 'talk');
    assert.equal(M.actionFor(map, ev('F8', { shiftKey: true })), 'answer');
    assert.equal(M.actionFor(map, ev('Escape')), 'cancel');
    assert.equal(M.actionFor(map, ev('ArrowLeft', { ctrlKey: true })), 'prev');
    assert.equal(M.actionFor(map, ev('ArrowRight', { ctrlKey: true })), 'next');
    assert.equal(M.actionFor(map, ev('r', { altKey: true, code: 'KeyR' })), 'reviewmode');
    assert.equal(map.repeat, null);
  });
  test('Tab is not a default: it moves the focus', () => {
    const map = M.resolve(null);
    assert.equal(M.actionFor(map, ev('Tab')), null);
    assert.ok(M.check({ key: 'Tab' }, 'talk', map).warn.some((w: string) => /focus/.test(w)));
  });
  test('every action is a clicker action too (one table, KB2)', () => {
    for (const a of M.ACTION_IDS) assert.ok(CM.ACTION_IDS.includes(a), a);
  });
  test('no two defaults share a key, and none is one the browser keeps', () => {
    const ids = Object.values(M.DEFAULTS).filter(Boolean).map((c: any) => M.comboId(c));
    assert.equal(new Set(ids).size, ids.length);
    for (const [a, c] of Object.entries(M.DEFAULTS)) if (c) assert.equal(M.check(c, a, M.resolve(null)).block, undefined, a);
  });
});

describe('matching', () => {
  test('modifiers exactly: plain ← and Ctrl + Shift + ← are not Ctrl + ←', () => {
    const map = M.resolve(null);
    assert.equal(M.actionFor(map, ev('ArrowLeft')), null);
    assert.equal(M.actionFor(map, ev('ArrowLeft', { ctrlKey: true, shiftKey: true })), null);
    assert.equal(M.actionFor(map, ev('F8', { ctrlKey: true })), null);
  });
  test('Option + R on a Mac (key "®") is Alt + R by its place', () => {
    assert.equal(M.actionFor(M.resolve(null), ev('®', { altKey: true, code: 'KeyR' })), 'reviewmode');
  });
  test('an F-key an input method reports as "Process" is still F8', () => {
    assert.equal(M.actionFor(M.resolve(null), ev('Process', { code: 'F8' })), 'talk');
  });
  test('comboOf: a lone modifier is nothing; Shift + letter keeps Shift; Alt + letter by its place', () => {
    assert.equal(M.comboOf(ev('Control', { ctrlKey: true })), null);
    assert.deepEqual(M.comboOf(ev('R', { shiftKey: true, ctrlKey: true })), { key: 'r', ctrl: true, shift: true });
    assert.deepEqual(M.comboOf(ev('®', { altKey: true, code: 'KeyR' })), { key: 'r', alt: true });
    assert.deepEqual(M.comboOf(ev('F9')), { key: 'F9' });
  });
  test('labels and aria-keyshortcuts', () => {
    assert.equal(M.comboLabel({ key: 'ArrowLeft', ctrl: true }), 'Ctrl + ←');
    assert.equal(M.comboLabel({ key: 'r', alt: true }, { mac: true }), 'Option + R');
    assert.equal(M.ariaKeys({ key: 'ArrowLeft', ctrl: true }), 'Control+ArrowLeft');
    assert.equal(M.ariaKeys({ key: 'r', alt: true }), 'Alt+R');
    assert.equal(M.ariaKeys({ key: 'F8' }), 'F8');
  });
  test('only F-keys (and Esc for cancel) act from a text box', () => {
    assert.ok(M.worksInText({ key: 'F8' }, 'talk'));
    assert.ok(M.worksInText({ key: 'Escape' }, 'cancel'));
    assert.ok(!M.worksInText({ key: 'Escape' }, 'reviewmode'));
    assert.ok(!M.worksInText({ key: 'ArrowLeft', ctrl: true }, 'prev'));
    assert.ok(!M.worksInText({ key: 'r', alt: true }, 'reviewmode'));
    assert.ok(!M.worksInText({ key: 'Tab' }, 'talk'));
  });
});

describe('conflicts', () => {
  const map = M.resolve(null);
  test('a key another action has: the clash names it', () => {
    assert.equal(M.check({ key: 'F8' }, 'repeat', map).clash, 'talk');
    assert.equal(M.check({ key: 'F8' }, 'talk', map).clash, undefined);
  });
  test('keys the browser never hands over are refused; ones it uses are warned about', () => {
    assert.match(M.check({ key: 'w', ctrl: true }, 'talk', map).block, /closes the tab/);
    assert.match(M.check({ key: '3', alt: true }, 'talk', map).block, /switches agents/);
    assert.equal(M.check({ key: 'F5' }, 'repeat', map).block, undefined);
    assert.ok(M.check({ key: 'F5' }, 'repeat', map).warn.some((w: string) => /reloads/.test(w)));
    assert.ok(M.check({ key: 'F12' }, 'repeat', map).warn.length);
  });
  test('a plain letter: only outside text boxes', () => {
    assert.ok(M.check({ key: 'j' }, 'repeat', map).warn.some((w: string) => /text box/.test(w)));
    assert.deepEqual(M.check({ key: 'F2' }, 'repeat', map), { warn: [] });
  });
  test('the clicker\'s keys: the keyboard wins, and says so', () => {
    const clickerKeys = CM.DEFAULT_BINDINGS.filter((b: any) => b.input.type === 'key').map((b: any) => b.input);
    assert.ok(M.check({ key: 'PageDown' }, 'next', map, { clickerKeys }).warn.some((w: string) => /clicker/.test(w)));
  });
  test('Ctrl + ← on a Mac: Mission Control', () => {
    assert.ok(M.check({ key: 'ArrowLeft', ctrl: true }, 'prev', map, { mac: true }).warn.some((w: string) => /Mission Control/.test(w)));
    assert.ok(!M.check({ key: 'ArrowLeft', ctrl: true }, 'prev', map).warn.length);
  });
});

describe('the saved map', () => {
  test('only the changes are saved; reset is the defaults; a later default still reaches everyone', () => {
    const s = mem();
    const map = M.resolve(null);
    assert.deepEqual(M.save(s, map), M.resolve(null));
    assert.equal(s.m.size, 0, 'the defaults save nothing');
    const mine = { ...map, talk: { key: 'F2' }, repeat: { key: 'F4' }, point: null };
    M.save(s, mine);
    assert.deepEqual(JSON.parse(s.m.get(M.MAP_KEY)!), { v: 1, overrides: { talk: { key: 'F2' }, repeat: { key: 'F4' } } });
    const back = M.load(s);
    assert.deepEqual(back.talk, { key: 'F2' });
    assert.deepEqual(back.cancel, { key: 'Escape' });
    assert.equal(M.actionFor(back, ev('F8')), null);
  });
  test('an unset default is saved as null', () => {
    const s = mem();
    M.save(s, { ...M.resolve(null), prev: null });
    assert.equal(M.load(s).prev, null);
  });
  test('a hand-edited or synced map is cleaned: unknown actions, bad keys, two actions on one key', () => {
    assert.equal(M.cleanSaved({ overrides: [] }), null);
    assert.equal(M.cleanSaved('x'), null);
    const c = M.cleanSaved({ overrides: { talk: { key: 'F2', ctrl: 'yes' }, evil: { key: 'x' }, repeat: { key: 'Shift' }, point: { key: 'F2' } } });
    assert.deepEqual(c, { v: 1, overrides: { talk: { key: 'F2' }, point: { key: 'F2' } } });
    const map = M.resolve(c.overrides);
    assert.deepEqual(map.talk, { key: 'F2' });
    assert.equal(map.point, null, 'the later action loses the key');
  });
  test('broken JSON in storage: the defaults', () => {
    const s = mem();
    s.setItem(M.MAP_KEY, '{nope');
    assert.deepEqual(M.load(s), M.resolve(null));
  });
});

describe('the nudge (KB3)', () => {
  const env = { day: '2026-12-03', desktop: true, hasKey: true };
  test('the third voice message started with the mouse in a day shows it, once', () => {
    let st: any = null;
    const shown: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      const r = M.nudgeAfterMouse(st, env);
      st = r.state;
      shown.push(r.show);
    }
    assert.deepEqual(shown, [false, false, true, false, false]);
    // The next day: again after three.
    const next = { ...env, day: '2026-12-04' };
    const r = [1, 2, 3].map(() => ((st = M.nudgeAfterMouse(st, next).state), st.shownDay === next.day));
    assert.deepEqual(r, [false, false, true]);
  });
  test('never on a phone or a touch-only screen, never after "Don\'t show again", never without a talk key', () => {
    for (const e of [{ ...env, desktop: false }, { ...env, hasKey: false }]) {
      let st: any = null;
      for (let i = 0; i < 6; i++) {
        const r = M.nudgeAfterMouse(st, e);
        assert.equal(r.show, false);
        st = r.state;
      }
    }
    let st: any = { never: true };
    for (let i = 0; i < 6; i++) {
      const r = M.nudgeAfterMouse(st, env);
      assert.equal(r.show, false);
      st = r.state;
    }
  });
  test('using the talk key starts the count again', () => {
    let st = M.nudgeAfterMouse(M.nudgeAfterMouse(null, env).state, env).state;
    st = M.nudgeAfterKey(st, env.day);
    assert.equal(M.nudgeAfterMouse(st, env).show, false);
  });
});

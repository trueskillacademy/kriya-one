import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

// web/shortcuts-map.js (0.4.11 KB1–KB3, KB5): the keyboard shortcuts' defaults, matching, the conflict checks, the saved map
// and the shortcut nudge's rule. Pure, so it runs here; test/shortcuts-browser.test.ts drives the real panel.
const M = await import(path.join(import.meta.dirname, '..', 'web', 'shortcuts-map.js'));
const CM = await import(path.join(import.meta.dirname, '..', 'web', 'clicker-map.js'));

const ev = (key: string, mods: Record<string, unknown> = {}) => ({ key, code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });
function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

describe('the defaults', () => {
  test('the founder\'s keys: Tab (and F8) talk and send, Esc cancels, Ctrl + ← / → switch tabs, Alt + R review mode', () => {
    const map = M.resolve(null);
    assert.equal(M.actionFor(map, ev('Tab')), 'talk');
    assert.equal(M.actionFor(map, ev('F8')), 'talk2');
    assert.equal(M.runsAs('talk2'), 'talk');
    assert.equal(M.runsAs('answer'), 'answer');
    assert.equal(M.actionFor(map, ev('F8', { shiftKey: true })), 'answer');
    assert.equal(M.actionFor(map, ev('Escape')), 'cancel');
    assert.equal(M.actionFor(map, ev('ArrowLeft', { ctrlKey: true })), 'prev');
    assert.equal(M.actionFor(map, ev('ArrowRight', { ctrlKey: true })), 'next');
    assert.equal(M.actionFor(map, ev('r', { altKey: true, code: 'KeyR' })), 'reviewmode');
    assert.equal(map.repeat, null);
  });
  test('Tab talks (KB5), but Shift + Tab and Tab with Ctrl / Alt / Meta never do: they move the focus', () => {
    const map = M.resolve(null);
    assert.equal(M.actionFor(map, ev('Tab', { shiftKey: true })), null);
    assert.equal(M.actionFor(map, ev('Tab', { ctrlKey: true })), null);
    assert.equal(M.actionFor(map, ev('Tab', { altKey: true })), null);
    assert.equal(M.actionFor(map, ev('Tab', { metaKey: true })), null);
    assert.ok(M.isFocusKey(map.talk));
    assert.ok(!M.isFocusKey({ key: 'Tab', shift: true }));
    assert.ok(!M.isFocusKey(map.talk2));
    assert.ok(M.check({ key: 'Tab' }, 'talk', map).warn.some((w: string) => /focus/.test(w) && /F8 only/.test(w)));
  });
  test('where Tab may talk: the page, the panel\'s buttons, the composer; nowhere focus navigation is needed', () => {
    for (const p of ['page', 'chrome', 'composer']) assert.ok(M.focusKeyOk(p), p);
    for (const p of ['text', 'dialog', 'form', 'menu', 'frame', undefined]) assert.ok(!M.focusKeyOk(p), String(p));
  });
  test('every action is a clicker action too (one table, KB2); Talk / send\'s second key runs Talk / send', () => {
    for (const a of M.ACTION_IDS) assert.ok(CM.ACTION_IDS.includes(M.runsAs(a)), a);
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
    assert.equal(M.actionFor(M.resolve(null), ev('Process', { code: 'F8' })), 'talk2');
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

describe('keys from the chat composer (KB5)', () => {
  test('Tab, F-keys and Ctrl / Alt / Meta combinations that type and edit nothing act there', () => {
    assert.ok(M.worksInComposer({ key: 'Tab' }, 'talk'));
    assert.ok(M.worksInComposer({ key: 'F8' }, 'talk2'));
    assert.ok(M.worksInComposer({ key: ' ', ctrl: true }, 'talk'));
    assert.ok(M.worksInComposer({ key: 'm', ctrl: true, shift: true }, 'talk'));
    assert.ok(M.worksInComposer({ key: 'Insert' , ctrl: true }, 'talk'));
  });
  test('keys that type or edit stay the composer\'s: letters, Space, Enter, arrows, Ctrl + ←, Ctrl + V, Option + R', () => {
    for (const c of [{ key: 'j' }, { key: ' ' }, { key: 'Enter' }, { key: 'ArrowLeft' }, { key: 'Tab', shift: true }, { key: 'ArrowLeft', ctrl: true }, { key: 'v', ctrl: true }, { key: 'z', meta: true }, { key: 'r', alt: true }, { key: 'Backspace', alt: true }])
      assert.ok(!M.worksInComposer(c, 'talk'), JSON.stringify(c));
    assert.ok(!M.worksInComposer(null, 'talk'));
  });
});

describe('conflicts', () => {
  const map = M.resolve(null);
  test('a key another action has: the clash names it', () => {
    assert.equal(M.check({ key: 'F8' }, 'repeat', map).clash, 'talk2');
    assert.equal(M.check({ key: 'Tab' }, 'repeat', map).clash, 'talk');
    assert.equal(M.check({ key: 'F8' }, 'talk', map).clash, undefined, 'Talk / send\'s two rows are one action');
    assert.equal(M.check({ key: 'F8' }, 'talk2', map).clash, undefined);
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
    assert.deepEqual(JSON.parse(s.m.get(M.MAP_KEY)!), { v: 2, overrides: { talk: { key: 'F2' }, repeat: { key: 'F4' } } });
    const back = M.load(s);
    assert.deepEqual(back.talk, { key: 'F2' });
    assert.deepEqual(back.cancel, { key: 'Escape' });
    assert.equal(M.actionFor(back, ev('Tab')), null);
    assert.equal(M.actionFor(back, ev('F8')), 'talk2', 'v2: the second key stays unless cleared');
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
    assert.deepEqual(c, { v: 2, overrides: { talk: { key: 'F2' }, point: { key: 'F2' } } });
    const map = M.resolve(c.overrides);
    assert.deepEqual(map.talk, { key: 'F2' });
    assert.equal(map.point, null, 'the later action loses the key');
  });
  test('"F8 only" (accessibility): Talk / send F8, no second key; Tab is nothing again', () => {
    const s = mem();
    const map = M.save(s, { ...M.resolve(null), talk: M.DEFAULTS.talk2, talk2: null });
    assert.equal(M.actionFor(map, ev('Tab')), null);
    assert.equal(M.actionFor(map, ev('F8')), 'talk');
    assert.deepEqual(M.load(s), map);
  });
  test('broken JSON in storage: the defaults', () => {
    const s = mem();
    s.setItem(M.MAP_KEY, '{nope');
    assert.deepEqual(M.load(s), M.resolve(null));
  });
});

describe('migration from v1 (0.4.10-dev.4: F8 the only talk key; KB5)', () => {
  const v1 = (overrides: Record<string, unknown>) => {
    const s = mem();
    s.setItem(M.MAP_KEY, JSON.stringify({ v: 1, overrides }));
    return M.load(s);
  };
  test('the old default F8 (nothing saved for talk): Tab added, F8 kept as the second key', () => {
    const map = v1({ repeat: { key: 'F4' } });
    assert.equal(M.actionFor(map, ev('Tab')), 'talk');
    assert.equal(M.actionFor(map, ev('F8')), 'talk2');
    assert.deepEqual(map.repeat, { key: 'F4' });
  });
  test('a custom talk key stays the only one: no Tab, no F8 added', () => {
    const map = v1({ talk: { key: 'F2' }, repeat: { key: 'F8' } });
    assert.deepEqual(map.talk, { key: 'F2' });
    assert.equal(map.talk2, null);
    assert.equal(M.actionFor(map, ev('F8')), 'repeat', 'an action that had F8 keeps it');
    assert.equal(M.actionFor(map, ev('Tab')), null);
    assert.equal(v1({ talk: null }).talk, null, 'no talk key stays none');
    assert.equal(v1({ talk: null }).talk2, null);
  });
  test('Tab given to another action in v1: it keeps it; talk stays F8 only', () => {
    const map = v1({ point: { key: 'Tab' } });
    assert.equal(M.actionFor(map, ev('Tab')), 'point');
    assert.equal(M.actionFor(map, ev('F8')), 'talk');
    assert.equal(map.talk2, null);
  });
  test('a synced copy without a version is current (the panel\'s own PUT), not migrated', () => {
    assert.deepEqual(M.cleanSaved({ overrides: { talk: { key: 'F2' } } }), { v: 2, overrides: { talk: { key: 'F2' } } });
    assert.deepEqual(M.cleanSaved({ v: 1, overrides: { talk: { key: 'F2' } } }), { v: 2, overrides: { talk: { key: 'F2' }, talk2: null } });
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

// 0.4.12 upgrade: what a 0.4.11 panel saved (byte for byte, as its save() / saveBindings() / the nudge wrote it) loads
// unchanged and is written back unchanged: nothing is migrated, nothing reset.
describe('upgrade from 0.4.11: saved maps load unchanged', () => {
  const SHORTCUTS_0411 = '{"v":2,"overrides":{"talk":{"key":"F2"},"talk2":null,"reviewmode":{"key":"m","alt":true},"repeat":{"key":"F4"}}}'; // 0.4.11's save()
  const SERVER_0411 = { overrides: { talk: { key: 'F2' }, talk2: null, repeat: { key: 'F4' } } }; // $UPA_HOME/state/shortcuts.json
  const CLICKER_0411 = '{"v":3,"bindings":[{"input":{"type":"key","key":"PageUp"},"gesture":"press","action":"prev"},{"input":{"type":"key","key":"PageDown"},"gesture":"double","action":"answer"},{"input":{"type":"key","key":"b"},"gesture":"press","action":"reviewmode","layer":"review"},{"input":{"type":"mouse","button":1},"gesture":"press","action":"talk"}]}';
  test('a 0.4.11 shortcuts map (localStorage upa.shortcuts.map): the same keys, saved back byte for byte', () => {
    const s = mem();
    s.setItem(M.MAP_KEY, SHORTCUTS_0411);
    const map = M.load(s);
    assert.equal(map.talk.key, 'F2');
    assert.equal(map.talk2, null);
    assert.equal(map.repeat.key, 'F4');
    assert.deepEqual(map.reviewmode, { key: 'm', alt: true });
    assert.equal(map.cancel.key, 'Escape', 'untouched actions keep the default');
    M.save(s, map);
    assert.equal(s.getItem(M.MAP_KEY), SHORTCUTS_0411);
  });
  test('a 0.4.11 synced copy (/api/shortcuts) is current, not migrated', () => {
    assert.deepEqual(M.cleanSaved(structuredClone(SERVER_0411)), { v: 2, overrides: SERVER_0411.overrides });
  });
  test('a 0.4.11 clicker map (localStorage upa.clicker.map): the same buttons, saved back byte for byte', () => {
    const s = mem();
    s.setItem(CM.MAP_KEY, CLICKER_0411);
    const b = CM.loadBindings(s);
    assert.equal(b.length, 4);
    CM.saveBindings(s, b);
    assert.equal(s.getItem(CM.MAP_KEY), CLICKER_0411);
  });
  test('a 0.4.11 nudge state ("Don\'t show again", shown today) is kept', () => {
    const st = { day: '2026-12-04', mouse: 5, shownDay: '2026-12-04', never: true };
    const r = M.nudgeAfterMouse(structuredClone(st), { day: '2026-12-05', desktop: true, hasKey: true });
    assert.equal(r.show, false);
    assert.equal(r.state.never, true);
  });
});

// KB2 (0.4.12): the bindings view's clicker column opens Settings → Clicker at that action's buttons.
describe('the clicker rows for an action (KB2)', () => {
  test('the learned buttons that run it, in either layer; F8 (global) is the keyboard\'s; Talk\'s second key is Talk', () => {
    const b = CM.loadBindings(null);
    const ids = (a: string) => CM.clickerRowsFor(a, b).map((i: number) => `${b[i].input.key ?? b[i].input.button}:${b[i].gesture}${b[i].layer ? `:${b[i].layer}` : ''}`);
    assert.ok(ids('prev').includes('PageUp:press'));
    assert.ok(ids('talk').includes('Tab:press'));
    assert.deepEqual(ids('talk2'), ids('talk'));
    assert.ok(!CM.clickerRowsFor('talk', b).some((i: number) => b[i].global), 'never the global F8');
    assert.deepEqual(CM.clickerRowsFor('nope', b), []);
  });
});

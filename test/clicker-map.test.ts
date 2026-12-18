import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';

// web/clicker-map.js: the clicker's button mapping, its press / double / long press engine and the learn screen's
// capture. Pure, so it runs here; the browser tests (panel-browser.test.ts) drive the real panel.
const M = await import(path.join(import.meta.dirname, '..', 'web', 'clicker-map.js'));

const key = (k: string, mods: Record<string, boolean> = {}) => ({ type: 'keydown', key: k, code: '', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods });

/** Fake timers: run() advances time and fires what is due. */
function clock() {
  let t = 0;
  let next = 1;
  const timers = new Map<number, { at: number; f: () => void }>();
  return {
    now: () => t,
    wait: (f: () => void, ms: number) => (timers.set(next, { at: t + ms, f }), next++),
    clear: (id: number) => void timers.delete(id),
    run(ms: number) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = due[1].at;
        due[1].f();
      }
      t = end;
    },
  };
}

function engine() {
  const c = clock();
  const fired: string[] = [];
  const g = M.createGestures({ fire: (a: string, i: any) => fired.push(`${a}:${i.gesture}${i.held ? ':held' : ''}`), wait: c.wait, clear: c.clear, now: c.now });
  return { c, g, fired };
}

describe('default mapping = the USB clicker as it always worked', () => {
  // The hard-coded table clicker.js had before the mapping, and what each of its codes means as a mapped action.
  const OLD_KEYS: Record<string, string> = { PageUp: 'prev', PageDown: 'next', Tab: 'press', Enter: 'enter', F5: 'hold-up', Escape: 'hold-up', '.': 'hold-down', b: 'hold-down', B: 'hold-down' };
  const AS_ACTION: Record<string, string> = { prev: 'prev', next: 'next', press: 'talk', enter: 'answer', 'hold-up': 'repeat', 'hold-down': 'cancel' };

  test('every old key maps to the same action, and nothing else is bound but F8', () => {
    const b = M.loadBindings(null);
    for (const [k, old] of Object.entries(OLD_KEYS)) {
      const m = M.matchKey(b, key(k, k === 'B' ? { shiftKey: true } : {}));
      assert.ok(m, k);
      assert.equal(m.set.press, AS_ACTION[old], k);
      assert.equal(m.global, false, k);
    }
    assert.equal(M.matchKey(b, key('Tab')).set.double, 'answer', 'Tab twice answers the item');
    assert.deepEqual(M.matchKey(b, key('F8')), { id: 'k:F8', input: { type: 'key', key: 'F8' }, set: { press: 'talk' }, global: true });
    // F8 through an input method (IBus on GNOME) that reports it as "Process": its code still says F8 (item U6).
    assert.equal(M.matchKey(b, { ...key('Process'), code: 'F8' })?.set.press, 'talk');
    assert.equal(M.matchKey(b, { ...key('Process'), code: 'KeyA' }), null);
    for (const k of ['a', 'ArrowDown', 'F6', ' ', 'Backspace']) assert.equal(M.matchKey(b, key(k)), null, k);
    assert.equal(b.filter((x: any) => x.gesture === 'long' && !x.layer).length, 0, 'no long presses in the global layer by default (the USB clicker sends other keys when held)');
  });

  test('Ctrl / Alt / Meta keep their meaning; Shift does not matter unless a binding asks for it', () => {
    const b = M.loadBindings(null);
    for (const mod of ['ctrlKey', 'altKey', 'metaKey']) assert.equal(M.matchKey(b, key('PageDown', { [mod]: true })), null, mod);
    assert.equal(M.matchKey(b, key('PageDown', { shiftKey: true })).set.press, 'next');
    const learned = [...b, { input: { type: 'key', key: 'F5', shift: true }, gesture: 'press', action: 'point' }];
    assert.equal(M.matchKey(learned, key('F5', { shiftKey: true })).set.press, 'point', 'Shift + F5 is its own button');
    assert.equal(M.matchKey(learned, key('F5')).set.press, 'repeat');
  });

  test('a key with no name is matched by its code', () => {
    const b = [{ input: { type: 'key', key: 'Unidentified', code: 'MediaPlayPause' }, gesture: 'press', action: 'talk' }];
    assert.equal(M.matchKey(b, { ...key('Unidentified'), code: 'MediaPlayPause' }).set.press, 'talk');
    assert.equal(M.matchKey(b, { ...key('Unidentified'), code: 'Other' }), null);
  });
});

describe('press, double press, long press', () => {
  const b = M.loadBindings(null);
  const tab = () => M.matchKey(b, key('Tab'));
  const enter = () => M.matchKey(b, key('Enter'));

  test('Tab once talks after the double-press window; still held, it is push-to-talk', () => {
    const { c, g, fired } = engine();
    g.down(tab());
    g.up(tab().id);
    assert.deepEqual(fired, []);
    c.run(M.DOUBLE_MS);
    assert.deepEqual(fired, ['talk:press']);
    g.down(tab());
    c.run(M.DOUBLE_MS);
    assert.deepEqual(fired, ['talk:press', 'talk:press:held']);
  });

  test('Tab Tab and Tab Enter answer the item; a lone Enter answers at once', () => {
    let e = engine();
    e.g.down(tab());
    e.g.up(tab().id);
    e.c.run(100);
    e.g.down(tab());
    assert.deepEqual(e.fired, ['answer:double']);
    e.c.run(1000);
    assert.deepEqual(e.fired, ['answer:double'], 'the first press does not also talk');
    e = engine();
    e.g.down(tab());
    e.c.run(80);
    e.g.down(enter());
    e.c.run(1000);
    assert.deepEqual(e.fired, ['answer:double']);
    e = engine();
    e.g.down(enter());
    assert.deepEqual(e.fired, ['answer:press:held'], 'fires on the key going down (held: the release may send it)');
  });

  test('another key during the double-press window does not swallow the first press', () => {
    const { c, g, fired } = engine();
    g.down(tab());
    g.up(tab().id);
    g.down(M.matchKey(b, key('PageDown')));
    c.run(M.DOUBLE_MS);
    assert.deepEqual(fired, ['next:press:held', 'talk:press']);
  });

  test('a learned long press: a tap is the press, holding is the long press; no release events = press', () => {
    const learned = [{ input: { type: 'key', key: 'b' }, gesture: 'press', action: 'pin' }, { input: { type: 'key', key: 'b' }, gesture: 'long', action: 'point' }];
    const m = M.matchKey(learned, key('b'));
    let e = engine();
    e.g.down(m);
    e.c.run(120);
    e.g.up(m.id);
    assert.deepEqual(e.fired, ['pin:press']);
    e = engine();
    e.g.down(m);
    e.c.run(M.LONG_MS + 10);
    assert.deepEqual(e.fired, ['point:long:held']);
    e.g.up(m.id);
    assert.deepEqual(e.fired, ['point:long:held']);
    e = engine();
    e.g.down(m, false);
    assert.deepEqual(e.fired, ['pin:press']);
  });

  test('mouse buttons: right, middle, back and forward can be bound, the left one cannot', () => {
    const list = M.cleanBindings([
      { input: { type: 'mouse', button: 2 }, gesture: 'press', action: 'pin' },
      { input: { type: 'mouse', button: 0 }, gesture: 'press', action: 'talk' },
    ]);
    assert.equal(list.length, 1);
    assert.equal(M.matchMouse(list, 2).set.press, 'pin');
    assert.equal(M.matchMouse(list, 0), null);
    assert.equal(M.inputLabel({ type: 'mouse', button: 2 }), 'Right button (mouse)');
  });
});

describe('learn capture', () => {
  const capture = () => {
    const c = clock();
    const got: any[] = [];
    const cap = M.createCapture({ done: (r: any) => got.push(r), wait: c.wait, clear: c.clear });
    return { c, cap, got };
  };
  const pd = { type: 'key', key: 'PageDown', code: 'PageDown' };

  test('a press, a double press and a long press are told apart', () => {
    let x = capture();
    x.cap.down(pd);
    x.c.run(90);
    x.cap.up(pd);
    assert.deepEqual(x.got, []);
    x.c.run(M.DOUBLE_MS + 100);
    assert.deepEqual(x.got, [{ input: pd, gesture: 'press' }]);

    x = capture();
    x.cap.down(pd);
    x.cap.up(pd);
    x.c.run(120);
    x.cap.down(pd);
    assert.deepEqual(x.got, [{ input: pd, gesture: 'double' }]);

    x = capture();
    x.cap.down(pd);
    x.c.run(M.LONG_MS + 50);
    x.cap.up(pd);
    assert.deepEqual(x.got, [{ input: pd, gesture: 'long' }]);
  });

  test('Shift + F5 is captured as one input with its modifier', () => {
    const x = capture();
    const f5 = { type: 'key', key: 'F5', code: 'F5', shift: true };
    x.cap.down(f5);
    x.cap.up(f5);
    x.c.run(1000);
    assert.equal(M.inputLabel(x.got[0].input), 'Shift + F5');
    assert.equal(M.inputId(x.got[0].input), 'k:F5+shift');
  });
});

describe('saved per browser', () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
  };

  test('nothing saved is the defaults; a saved map is used; reset goes back', () => {
    const s = store();
    assert.deepEqual(M.loadBindings(s), M.DEFAULT_BINDINGS);
    const mine = [{ input: { type: 'key', key: 'PageDown', code: 'PageDown' }, gesture: 'long', action: 'point' }, ...M.DEFAULT_BINDINGS];
    M.saveBindings(s, mine);
    assert.equal(JSON.parse(s.m.get(M.MAP_KEY)!).v, M.MAP_VERSION);
    assert.equal(M.matchKey(M.loadBindings(s), key('PageDown')).set.long, 'point');
    assert.deepEqual(M.resetBindings(s), M.DEFAULT_BINDINGS);
    assert.equal(s.m.has(M.MAP_KEY), false);
  });

  test('malformed entries are dropped, a broken store gives the defaults, one action per input and gesture', () => {
    const s = store();
    s.setItem(M.MAP_KEY, '{nope');
    assert.deepEqual(M.loadBindings(s), M.DEFAULT_BINDINGS);
    const clean = M.cleanBindings([
      { input: { type: 'key', key: 'x' }, gesture: 'press', action: 'launch-missiles' },
      { input: { type: 'key' }, gesture: 'press', action: 'talk' },
      { input: { type: 'key', key: 'x' }, gesture: 'sideways', action: 'talk' },
      { input: { type: 'key', key: 'x' }, gesture: 'press', action: 'talk' },
      { input: { type: 'key', key: 'X' }, gesture: 'press', action: 'pin' },
    ]);
    assert.deepEqual(clean, [{ input: { type: 'key', key: 'X' }, gesture: 'press', action: 'pin' }]);
    assert.deepEqual(M.boundKeys(M.DEFAULT_BINDINGS), ['PageUp', 'PageDown', 'Tab', 'Enter', 'F5', 'Escape', '.', 'b', 'F8', 'AudioVolumeUp', 'AudioVolumeDown']);
  });

  test('UPA Desk\'s panel actions: approve, changes, play-updates (learnable, no default binding); desk.* / agent.* / glasses.* are not the panel\'s', () => {
    for (const a of ['approve', 'changes', 'play-updates']) {
      assert.ok(M.ACTION_IDS.includes(a), a);
      assert.notEqual(M.actionLabel(a), a, `${a} has a label for the learn screen`);
      assert.ok(!M.DEFAULT_BINDINGS.some((b: any) => b.action === a), `${a}: no default binding`);
      assert.deepEqual(M.cleanBindings([{ input: { type: 'key', key: 'F9' }, gesture: 'press', action: a }]), [{ input: { type: 'key', key: 'F9' }, gesture: 'press', action: a }]);
    }
    for (const a of ['agent.next', 'glasses.photo', 'desk.reload']) assert.ok(!M.ACTION_IDS.includes(a), a);
  });
});

describe('layers: Global, and Review mode on top of it', () => {
  const ev = key;
  test('by default, in review mode a double or long press of ▼ / ▲ scrolls half a page; a single press is unchanged', () => {
    const b = M.loadBindings(null);
    const g = M.layered(b, false);
    const r = M.layered(b, true);
    assert.deepEqual(M.matchKey(g, ev('PageDown')).set, { press: 'next', long: 'cancel' }, 'outside review mode: no wait for a double press; held, it cancels (0.4.8)');
    assert.deepEqual(M.matchKey(g, ev('PageUp')).set, { press: 'prev', long: 'repeat' });
    assert.deepEqual(M.matchKey(r, ev('PageDown')).set, { press: 'next', double: 'scroll-down', long: 'scroll-down' });
    assert.deepEqual(M.matchKey(r, ev('PageUp')).set, { press: 'prev', double: 'scroll-up', long: 'scroll-up' });
    assert.deepEqual(M.matchKey(r, ev('Tab')).set, M.matchKey(g, ev('Tab')).set, 'the other buttons keep their global meaning');
    assert.deepEqual(M.matchKey(b, ev('PageDown')).set, { press: 'next' }, 'the raw map matches as the global layer');
  });

  test('a review binding overrides the global one for the same button and gesture only', () => {
    const b = M.cleanBindings([
      { input: { type: 'key', key: 'F9' }, gesture: 'press', action: 'talk' },
      { input: { type: 'key', key: 'F9' }, gesture: 'double', action: 'answer' },
      { input: { type: 'key', key: 'F9' }, gesture: 'press', action: 'pin', layer: 'review' },
    ]);
    assert.equal(b.length, 3, 'the same button and gesture once per layer');
    assert.deepEqual(M.matchKey(M.layered(b, true), ev('F9')).set, { press: 'pin', double: 'answer' });
    assert.deepEqual(M.matchKey(M.layered(b, false), ev('F9')).set, { press: 'talk', double: 'answer' });
  });

  test('a review-only button does nothing outside review mode', () => {
    const b = M.cleanBindings([{ input: { type: 'key', key: 'F10' }, gesture: 'press', action: 'scroll-down', layer: 'review' }]);
    assert.equal(M.matchKey(M.layered(b, false), ev('F10')), null);
    assert.equal(M.matchKey(M.layered(b, true), ev('F10')).set.press, 'scroll-down');
  });

  test('the scroll actions are learnable and labelled; unknown layers are dropped', () => {
    for (const a of ['scroll-down', 'scroll-up']) {
      assert.ok(M.ACTION_IDS.includes(a));
      assert.match(M.actionLabel(a), /half a page/);
    }
    assert.deepEqual(M.LAYERS, ['global', 'review']);
    assert.deepEqual(M.cleanBindings([{ input: { type: 'key', key: 'x' }, gesture: 'press', action: 'talk', layer: 'sofa' }]), []);
  });

  test('a map saved before layers existed gets the review defaults; one saved after keeps what it says', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    s.setItem(M.MAP_KEY, JSON.stringify({ v: 1, bindings: [{ input: { type: 'key', key: 'PageDown' }, gesture: 'press', action: 'next' }] }));
    assert.equal(M.matchKey(M.layered(M.loadBindings(s), true), ev('PageDown')).set.double, 'scroll-down');
    M.saveBindings(s, [{ input: { type: 'key', key: 'PageDown' }, gesture: 'press', action: 'next' }]);
    assert.equal(JSON.parse(m.get(M.MAP_KEY)!).v, M.MAP_VERSION);
    assert.equal(M.matchKey(M.layered(M.loadBindings(s), true), ev('PageDown')).set.double, undefined, 'removed on purpose: stays removed');
  });

  test('only a mapped double press waits: single-only buttons fire at once', () => {
    const { c, g, fired } = engine();
    const r = M.layered(M.loadBindings(null), false);
    g.down(M.matchKey(r, ev('F5')));
    assert.deepEqual(fired, ['repeat:press:held'], 'fires on the press, no double-press wait');
    g.up('k:F5');
    c.run(1000);
    assert.deepEqual(fired, ['repeat:press:held']);
    // ▼ has a hold now (0.4.8): its press fires on the release, at once, with no double-press wait either.
    const e = engine();
    e.g.down(M.matchKey(r, ev('PageDown')));
    e.c.run(80);
    assert.deepEqual(e.fired, []);
    e.g.up('k:PageDown');
    assert.deepEqual(e.fired, ['next:press']);
  });

  test('review mode: press, double and long press of ▼', () => {
    const r = M.layered(M.loadBindings(null), true);
    const m = M.matchKey(r, ev('PageDown'));
    let e = engine();
    e.g.down(m);
    e.g.up(m.id);
    e.c.run(M.DOUBLE_MS + 10);
    assert.deepEqual(e.fired, ['next:press']);
    e = engine();
    e.g.down(m);
    e.g.up(m.id);
    e.c.run(100);
    e.g.down(m);
    e.g.up(m.id);
    e.c.run(1000);
    assert.deepEqual(e.fired, ['scroll-down:double']);
    e = engine();
    e.g.down(m);
    e.c.run(M.LONG_MS + 10);
    e.g.up(m.id);
    e.c.run(1000);
    assert.deepEqual(e.fired, ['scroll-down:long:held']);
  });
});

describe('the volume buttons (a Norwii N9S\'s volume up / down)', () => {
  const ev = key;
  test('outside review mode they move the music player\'s volume; in review mode they scroll a page, as before', () => {
    const b = M.loadBindings(null);
    assert.deepEqual(M.matchKey(M.layered(b, false), ev('AudioVolumeUp')).set, { press: 'volume-up', double: 'canvas-fullscreen' });
    assert.deepEqual(M.matchKey(M.layered(b, false), ev('AudioVolumeDown')).set, { press: 'volume-down', double: 'chat-fullscreen' });
    assert.deepEqual(M.matchKey(M.layered(b, true), ev('AudioVolumeUp')).set, { press: 'page-up', double: 'canvas-fullscreen' });
    assert.deepEqual(M.matchKey(M.layered(b, true), ev('AudioVolumeDown')).set, { press: 'page-down', double: 'chat-fullscreen' });
    assert.ok(M.boundKeys(b).includes('AudioVolumeUp') && M.boundKeys(b).includes('AudioVolumeDown'), 'the launchpad hands them over');
    for (const a of ['volume-up', 'volume-down', 'page-up', 'page-down']) {
      assert.ok(M.ACTION_IDS.includes(a), a);
      assert.notEqual(M.actionLabel(a), a);
    }
    assert.match(M.actionLabel('volume-up'), /music/i);
    assert.equal(M.inputLabel({ type: 'key', key: 'AudioVolumeUp' }), 'Volume +');
    assert.equal(M.inputLabel({ type: 'key', key: 'AudioVolumeDown' }), 'Volume −');
  });

  test('a map saved before them (v 2, the launchpad\'s too) gets them, unless the button is already used there', () => {
    const mine = [
      { input: { type: 'key', key: 'PageDown' }, gesture: 'press', action: 'next' },
      { input: { type: 'key', key: 'AudioVolumeDown' }, gesture: 'press', action: 'cancel' },
    ];
    const got = M.migrate(M.cleanBindings(mine), 2);
    assert.equal(M.matchKey(M.layered(got, false), ev('AudioVolumeUp')).set.press, 'volume-up');
    assert.equal(M.matchKey(M.layered(got, false), ev('AudioVolumeDown')).set.press, 'cancel', 'kept as learned');
    assert.equal(M.matchKey(M.layered(got, true), ev('AudioVolumeUp')).set.press, 'page-up');
    assert.equal(M.matchKey(M.layered(got, true), ev('AudioVolumeDown')).set.press, 'page-down');
    assert.equal(M.matchKey(M.layered(got, false), ev('AudioVolumeUp')).set.double, 'canvas-fullscreen');
    assert.equal(M.matchKey(M.layered(got, false), ev('AudioVolumeDown')).set.double, 'chat-fullscreen');
    assert.equal(M.migrate(M.cleanBindings(mine), M.MAP_VERSION).length, 2, 'saved after: kept as it is (removed on purpose stays removed)');
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    M.saveBindings(s, mine);
    assert.equal(JSON.parse(m.get(M.MAP_KEY)!).v, M.MAP_VERSION);
    assert.equal(M.MAP_VERSION, 4);
    assert.equal(M.loadBindings(s).length, 2);
  });
});

describe('the playground\'s lookup: what a button and press would do, in each layer', () => {
  test('describe() gives the action per layer without running anything', () => {
    const b = M.loadBindings(null);
    const pd = { type: 'key', key: 'PageDown' };
    assert.deepEqual(M.describe(b, pd, 'press'), { global: 'next', review: 'next' });
    assert.deepEqual(M.describe(b, pd, 'double'), { global: null, review: 'scroll-down' });
    assert.deepEqual(M.describe(b, { type: 'key', key: 'AudioVolumeUp' }, 'press'), { global: 'volume-up', review: 'page-up' });
    assert.deepEqual(M.describe(b, { type: 'key', key: 'F12' }, 'press'), { global: null, review: null });
    assert.deepEqual(M.describe(b, { type: 'key', key: 'b' }, 'press'), { global: 'cancel', review: 'cancel' });
  });
  test('gesturesOf() lists the presses a button has in either layer (a double is only told apart where one is mapped)', () => {
    const b = M.loadBindings(null);
    assert.deepEqual(M.gesturesOf(b, 'k:PageDown'), ['press', 'double', 'long']);
    assert.deepEqual(M.gesturesOf(b, 'k:Tab'), ['press', 'double']);
    assert.deepEqual(M.gesturesOf(b, 'k:F12'), []);
  });
});

// 0.4.5 N1: the listening overlay's cancel line: Esc always; a clicker button only when the user mapped cancel to one.
describe('cancelHintText', () => {
  test('the default map: Esc only (not "." / "b" / ▼)', () => {
    assert.equal(M.cancelHintText(M.DEFAULT_BINDINGS), 'Press Esc to cancel');
    assert.equal(M.cancelHintText([]), 'Press Esc to cancel');
    assert.equal(M.cancelHintText(undefined), 'Press Esc to cancel');
  });
  test('a button the user mapped to cancel is named', () => {
    const mine = [...M.DEFAULT_BINDINGS, { input: { type: 'key', key: 'F9' }, gesture: 'press', action: 'cancel' }];
    assert.equal(M.cancelHintText(mine), 'Press Esc or F9 to cancel');
    const two = [...mine, { input: { type: 'mouse', button: 2 }, gesture: 'long', action: 'cancel' }];
    assert.equal(M.cancelHintText(two), 'Press Esc or F9 or Right button (mouse) held to cancel');
    // Remapped "." (a double press now) is the user's own; review-layer bindings and Esc itself aren't named.
    assert.equal(M.cancelHintText([{ input: { type: 'key', key: '.' }, gesture: 'double', action: 'cancel' }]), 'Press Esc or . (period) twice to cancel');
    assert.equal(M.cancelHintText([{ input: { type: 'key', key: 'F7' }, gesture: 'press', action: 'cancel', layer: 'review' }]), 'Press Esc to cancel');
    assert.equal(M.cancelHintText([{ input: { type: 'key', key: 'Escape' }, gesture: 'long', action: 'cancel' }]), 'Press Esc to cancel');
  });
});

// 0.4.8: a presenter that sends its own key while a button is held (a Norwii in arrow mode: → / ← through Kriya Host,
// a key down, the OS's autorepeat, the release) instead of "." / "b" or F5 / Esc for the hold.
describe('hold ▼ / ▲ when the presenter sends the same key held', () => {
  const ev = key;
  // A map like the founder's: → next, ← prev, learned as single presses (and a double for ←).
  const learned = [
    { input: { type: 'key', key: 'ArrowRight' }, gesture: 'press', action: 'next' },
    { input: { type: 'key', key: 'ArrowLeft' }, gesture: 'press', action: 'prev' },
    { input: { type: 'key', key: 'ArrowLeft' }, gesture: 'double', action: 'answer' },
  ];
  /** Feed a key the way web/clicker.js onKey does: repeats (autorepeat) never reach the engine; ups do. */
  function feed(e: ReturnType<typeof engine>, list: any[], k: string, seq: Array<'down' | 'repeat' | 'up' | number>) {
    const m = M.matchKey(list, ev(k));
    assert.ok(m, k);
    for (const s of seq) {
      if (typeof s === 'number') e.c.run(s);
      else if (s === 'down') e.g.down(m, true);
      else if (s === 'up') e.g.up(m.id);
    }
  }
  const AUTOREPEAT = (ms: number) => {
    // Linux: value 1, then value 2 every 33 ms after 250 ms, then value 0.
    const seq: Array<'down' | 'repeat' | 'up' | number> = ['down', 250];
    for (let t = 250; t < ms; t += 33) seq.push('repeat', 33);
    seq.push('up');
    return seq;
  };

  test('a learned next / prev key gets the hold (cancel / repeat); a learned long press wins', () => {
    const g = M.layered(learned, false);
    assert.deepEqual(M.matchKey(g, ev('ArrowRight')).set, { press: 'next', long: 'cancel' });
    assert.deepEqual(M.matchKey(g, ev('ArrowLeft')).set, { press: 'prev', double: 'answer', long: 'repeat' });
    const r = M.layered(learned, true);
    assert.deepEqual(M.matchKey(r, ev('ArrowRight')).set, { press: 'next', long: 'scroll-down' }, 'review mode: half a page, as ▼ there');
    assert.deepEqual(M.matchKey(r, ev('ArrowLeft')).set, { press: 'prev', double: 'answer', long: 'scroll-up' });
    const own = M.layered([...learned, { input: { type: 'key', key: 'ArrowRight' }, gesture: 'long', action: 'talk' }], false);
    assert.deepEqual(M.matchKey(own, ev('ArrowRight')).set, { press: 'next', long: 'talk' });
    assert.equal(M.matchKey(M.layered([{ input: { type: 'key', key: 'ArrowRight' }, gesture: 'press', action: 'talk' }], false), ev('ArrowRight')).set.long, undefined, 'only next / prev');
    assert.deepEqual(M.describe(learned, { type: 'key', key: 'ArrowRight' }, 'long'), { global: 'cancel', review: 'scroll-down' }, 'the playground says so');
    assert.deepEqual(M.gesturesOf(learned, 'k:ArrowRight'), ['press', 'long']);
  });

  for (const [k, press, long] of [['ArrowRight', 'next', 'cancel'], ['ArrowLeft', 'prev', 'repeat'], ['PageDown', 'next', 'cancel'], ['PageUp', 'prev', 'repeat']] as const) {
    const list = M.layered(k.startsWith('Arrow') ? learned : M.loadBindings(null), false);
    const dbl = !!M.matchKey(list, ev(k)).set.double;
    test(`${k}: single press = ${press}`, () => {
      const e = engine();
      feed(e, list, k, ['down', 90, 'up', 1000]);
      assert.deepEqual(e.fired, [`${press}:press`]);
    });
    test(`${k}: double press = ${dbl ? 'its double' : `${press} twice`}`, () => {
      const e = engine();
      feed(e, list, k, ['down', 80, 'up', 120, 'down', 80, 'up', 1000]);
      assert.deepEqual(e.fired, dbl ? ['answer:double'] : [`${press}:press`, `${press}:press`]);
    });
    test(`${k}: held with autorepeat = ${long}, once, and no ${press}`, () => {
      const e = engine();
      feed(e, list, k, [...AUTOREPEAT(1500), 1000]);
      assert.deepEqual(e.fired, [`${long}:long:held`]);
    });
    test(`${k}: held without autorepeat (a node with no EV_REP) = ${long}`, () => {
      const e = engine();
      feed(e, list, k, ['down', 900, 'up', 1000]);
      assert.deepEqual(e.fired, [`${long}:long:held`]);
    });
  }
});

// The Keyboard shortcuts dialog's Clicker column and the Norwii's ▼ hold (0.4.11; host/clicker_norwii.go R5d: Kriya
// Host sends it as the reviewmode action).
describe('clickerButtons / downHoldModel: the Norwii\'s ▼ hold is Review mode', () => {
  const host = (devices: any[], extra: any = {}) => ({ machine: 'desk', label: 'desk', online: true, info: { devices, configured: true, enabled: true }, ...extra });
  const norwii = { name: 'BLE Presenter Dongle Keyboard', vid: '3243', pid: '03f2', grabbed: true };
  const usb = { name: 'USB Presenter', vid: '1d57', pid: 'ad03', grabbed: true };
  const labels = (a: string, model?: string): string[] => M.clickerButtons(a, M.loadBindings(null), model).map((x: any) => `${x.label}${x.review ? ' [review]' : ''}`);

  test('downHoldModel: what the panel can tell', () => {
    assert.equal(M.downHoldModel([]), 'unknown');
    assert.equal(M.downHoldModel([host([norwii])]), 'norwii');
    assert.equal(M.downHoldModel([host([{ ...norwii, grabbed: false }])]), 'unknown', 'not grabbed: Kriya Host leaves its keys alone');
    assert.equal(M.downHoldModel([host([norwii], { online: false })]), 'unknown', 'offline');
    assert.equal(M.downHoldModel([host([{ ...norwii, error: 'permission denied' }])]), 'unknown');
    assert.equal(M.downHoldModel([host([usb])]), 'other');
    assert.equal(M.downHoldModel([host([norwii, usb])]), 'mixed');
    assert.equal(M.downHoldModel([host([norwii])], true), 'mixed', 'the clicker bridge is another clicker');
    assert.equal(M.downHoldModel([], true), 'other');
  });

  test('other clickers (and unknown): as mapped, ▼ held under Cancel, nothing under Review mode', () => {
    for (const m of ['other', 'unknown', undefined]) {
      assert.ok(labels('cancel', m).includes('PageDown ▼ held'), `${m}: the implied hold`);
      assert.deepEqual(labels('reviewmode', m), [], `${m}`);
    }
  });

  test('a Norwii: "▼ held (Norwii)" under Review mode, not under Cancel; ▲ held stays Repeat', () => {
    assert.deepEqual(labels('reviewmode', 'norwii'), ['▼ held (Norwii)']);
    const cancel = labels('cancel', 'norwii');
    assert.ok(!cancel.some((l: string) => /held/.test(l)), `no hold under Cancel: ${cancel}`);
    assert.ok(cancel.includes('. (period)') && cancel.includes('B'), 'the USB clicker\'s own keys stay');
    assert.ok(labels('repeat', 'norwii').includes('PageUp ▲ held'), 'the ▲ hold');
    // An arrow-mode Norwii learned as → / ←: its implied ▼ hold leaves Cancel too.
    const learned = [{ input: { type: 'key', key: 'ArrowRight' }, gesture: 'press', action: 'next' }, { input: { type: 'key', key: 'ArrowLeft' }, gesture: 'press', action: 'prev' }];
    assert.deepEqual(M.clickerButtons('cancel', learned, 'norwii'), []);
    assert.deepEqual(M.clickerButtons('cancel', learned, 'other').map((x: any) => x.label), ['→ held']);
    assert.deepEqual(M.clickerButtons('repeat', learned, 'norwii').map((x: any) => x.label), ['← held']);
  });

  test('a Norwii and another clicker: both, each named', () => {
    assert.deepEqual(labels('reviewmode', 'mixed'), ['▼ held (Norwii)']);
    assert.ok(labels('cancel', 'mixed').includes('PageDown ▼ held (not Norwii)'));
  });
});

// NAT-CHATFS2: chat-fullscreen and canvas-fullscreen clicker actions, Norwii defaults, v3→v4 migration, shortcuts dialog labels.
describe('NAT-CHATFS2: chat-fullscreen and canvas-fullscreen clicker actions', () => {
  const ev = key;
  test('ACTIONS includes chat-fullscreen and canvas-fullscreen with plain labels', () => {
    for (const a of ['chat-fullscreen', 'canvas-fullscreen']) {
      assert.ok(M.ACTION_IDS.includes(a), a);
      assert.notEqual(M.actionLabel(a), a);
      assert.match(M.actionLabel(a), /full screen/i);
    }
  });

  test('default bindings map Volume − twice to chat-fullscreen and Volume + twice to canvas-fullscreen', () => {
    const b = M.loadBindings(null);
    assert.deepEqual(M.describe(b, { type: 'key', key: 'AudioVolumeDown' }, 'double'), { global: 'chat-fullscreen', review: 'chat-fullscreen' });
    assert.deepEqual(M.describe(b, { type: 'key', key: 'AudioVolumeUp' }, 'double'), { global: 'canvas-fullscreen', review: 'canvas-fullscreen' });
    assert.deepEqual(M.clickerButtons('chat-fullscreen', b, 'norwii').map((x: any) => x.label), ['Volume − twice']);
    assert.deepEqual(M.clickerButtons('canvas-fullscreen', b, 'norwii').map((x: any) => x.label), ['Volume + twice']);
    // Double press fires the toggle; single press still adjusts volume after DOUBLE_MS.
    const e = engine();
    const g = M.layered(b, false);
    const volDown = M.matchKey(g, ev('AudioVolumeDown'));
    e.g.down(volDown);
    e.g.up(volDown.id);
    e.c.run(100);
    e.g.down(volDown);
    e.g.up(volDown.id);
    e.c.run(1000);
    assert.deepEqual(e.fired, ['chat-fullscreen:double']);
  });

  test('a v3 saved map migrates to add chat-fullscreen and canvas-fullscreen without overwriting existing double bindings', () => {
    const v3 = [
      { input: { type: 'key', key: 'PageDown' }, gesture: 'press', action: 'next' },
      { input: { type: 'key', key: 'AudioVolumeUp' }, gesture: 'double', action: 'repeat' },
    ];
    const got = M.migrate(M.cleanBindings(v3), 3);
    assert.equal(M.matchKey(M.layered(got, false), ev('AudioVolumeDown')).set.double, 'chat-fullscreen');
    assert.equal(M.matchKey(M.layered(got, false), ev('AudioVolumeUp')).set.double, 'repeat', 'kept existing double binding');
    assert.equal(M.matchKey(M.layered(got, false), ev('AudioVolumeUp')).set.press, undefined, 'v3 volume removals stay removed');
  });
});

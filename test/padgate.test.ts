import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

// web/padgate.js (item 99): when the gamepad may read the pad at all. Only while the panel is really in use: enabled,
// the panel on screen, the page visible, the window focused and, inside Kriya Desktop, its window focused and not
// minimised, hidden into the dot / the top bar, or in game mode. Pure, so every case runs here with mocked inputs.
const G = await import(path.join(import.meta.dirname, '..', 'web', 'padgate.js'));

const IN_USE = { enabled: true, shown: true, visibility: 'visible', hasFocus: true, desk: null };
const DESK_UP = { focused: true, visible: true, minimized: false, dot: false, game: false, paused: false };

test('in use: a visible, focused, shown panel with the pad on', () => {
  assert.deepEqual(G.padActive(IN_USE), { on: true, why: '' });
  assert.deepEqual(G.padActive({ ...IN_USE, desk: DESK_UP }), { on: true, why: '' });
});

test('the Gamepad control setting off: never', () => {
  const g = G.padActive({ ...IN_USE, enabled: false, desk: DESK_UP });
  assert.equal(g.on, false);
  assert.match(g.why, /turned off/);
});

test('a hidden panel (another agent on screen) or a hidden page: never', () => {
  assert.equal(G.padActive({ ...IN_USE, shown: false }).on, false);
  assert.equal(G.padActive({ ...IN_USE, visibility: 'hidden' }).on, false);
  assert.equal(G.padActive({ ...IN_USE, visibility: 'prerender' }).on, false);
});

test('the window not focused (another app, e.g. a game in Chrome, has the focus): never, inside an iframe too', () => {
  // b23 let an iframe or Kriya Desktop act without the focus: that is item 99.
  const g = G.padActive({ ...IN_USE, hasFocus: false });
  assert.equal(g.on, false);
  assert.match(g.why, /focus/);
  assert.equal(G.padActive({ ...IN_USE, hasFocus: false, desk: DESK_UP }).on, false);
});

test('Kriya Desktop minimised, in the dot / top bar, in game mode, paused, hidden or unfocused: never', () => {
  // backgroundThrottling is off there, so the page stays 'visible' and may keep its focus: only the desktop knows.
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ minimized: true }, /minimised/],
    [{ dot: true }, /minimised/],
    [{ dot: true, game: true }, /game/],
    [{ game: true }, /game/],
    [{ paused: true }, /paused/],
    [{ visible: false }, /hidden/],
    [{ focused: false }, /focus/],
  ];
  for (const [patch, why] of cases) {
    const g = G.padActive({ ...IN_USE, desk: { ...DESK_UP, ...patch } });
    assert.equal(g.on, false, JSON.stringify(patch));
    assert.match(g.why, why, JSON.stringify(patch));
  }
});

test('game mode wins over every other reason (it is what the user asked for)', () => {
  assert.match(G.padActive({ ...IN_USE, desk: { ...DESK_UP, dot: true, game: true, focused: false, visible: false } }).why, /game/);
});

test('deskInputAllowed: missing fields count as fine (an older desktop says less), anything else is a no', () => {
  assert.equal(G.deskInputAllowed(DESK_UP), true);
  assert.equal(G.deskInputAllowed({}), true);
  assert.equal(G.deskInputAllowed(null), true);
  assert.equal(G.deskInputAllowed({ focused: false }), false);
  assert.equal(G.deskInputAllowed({ minimized: true }), false);
});

test('padWake (item 101): kept by cleanDeskWindow, never part of the gate; deskOwnsGuide only when true', () => {
  assert.deepEqual(G.cleanDeskWindow({ ...DESK_UP, padWake: true }), { ...DESK_UP, padWake: true });
  assert.equal(G.deskInputAllowed({ ...DESK_UP, padWake: true }), true);
  assert.equal(G.deskInputAllowed({ ...DESK_UP, padWake: false }), true);
  assert.equal(G.padActive({ ...IN_USE, desk: { ...DESK_UP, padWake: true } }).on, true);
  assert.equal(G.deskOwnsGuide({ padWake: true }), true);
  for (const w of [{ padWake: false }, {}, null, undefined]) assert.equal(G.deskOwnsGuide(w), false, JSON.stringify(w));
  assert.equal(G.GUIDE, 16);
});

test('cleanDeskWindow: only booleans of the known fields, from anything', () => {
  assert.deepEqual(G.cleanDeskWindow({ focused: true, dot: 1, game: 'yes', minimized: false, extra: true }), { focused: true, minimized: false });
  assert.equal(G.cleanDeskWindow(null), null);
  assert.equal(G.cleanDeskWindow('dot'), null);
});

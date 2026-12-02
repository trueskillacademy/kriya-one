import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

// web/desk.js and desktop_window {gamepad} (item 99): the desk panel applies "gamepad off / on" itself (Gamepad control
// is the panel's setting) and passes only the window state, if any, to Kriya Desktop (whose desk.dot knows no
// gamepad argument).
const w = globalThis as any;
const calls: [string, unknown][] = [];
w.window = { UPADesk: { run: async (action: string, args: unknown) => (calls.push([action, args]), { ok: true, result: { dot: true, game: true } }) } };
const D = await import(path.join(import.meta.dirname, '..', 'web', 'desk.js'));

test('gamepad alone: applied in the panel, Kriya Desktop is not called', async () => {
  calls.length = 0;
  const set: boolean[] = [];
  const posted: any[] = [];
  const body = await D.onDeskAction({ id: 'd1', action: 'desk.dot', args: { gamepad: 'off' } }, { post: (b: any) => posted.push(b), gamepad: (on: boolean) => (set.push(on), on) });
  assert.deepEqual(set, [false]);
  assert.deepEqual(calls, []);
  assert.deepEqual(body, { id: 'd1', ok: true, result: { gamepad: 'off' } });
  assert.deepEqual(posted, [body]);
});

test('gamepad with a state: the state goes to Kriya Desktop, without gamepad; both in the answer', async () => {
  calls.length = 0;
  const set: boolean[] = [];
  const body = await D.onDeskAction({ id: 'd2', action: 'desk.dot', args: { state: 'game', gamepad: 'on' } }, { gamepad: (on: boolean) => (set.push(on), on) });
  assert.deepEqual(set, [true]);
  assert.deepEqual(calls, [['desk.dot', { state: 'game' }]]);
  assert.deepEqual(body, { id: 'd2', ok: true, result: { dot: true, game: true, gamepad: 'on' } });
});

test('no gamepad handler (an old panel build path) or a bad value: nothing is set, an error says so', async () => {
  calls.length = 0;
  const body = await D.onDeskAction({ id: 'd3', action: 'desk.dot', args: { gamepad: 'maybe' } }, { gamepad: () => true });
  assert.equal(body.ok, false);
  assert.match(body.error, /gamepad: on or off/);
  const body2 = await D.onDeskAction({ id: 'd4', action: 'desk.dot', args: { gamepad: 'off' } }, {});
  assert.equal(body2.ok, false);
  assert.deepEqual(calls, []);
});

test('other actions are untouched', async () => {
  calls.length = 0;
  await D.onDeskAction({ id: 'd5', action: 'desk.dot', args: { state: 'dot' } }, {});
  assert.deepEqual(calls, [['desk.dot', { state: 'dot' }]]);
});

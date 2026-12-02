import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

// web/launchpad.js: the panel shows the launchpad's ⋯ menu only after a hello from its parent window, and then talks
// only to that origin.
const modPath: string = path.join(import.meta.dirname, '..', 'web', 'launchpad.js');
const { helloFrom } = await import(modPath);

const parent = { name: 'parent' };
const me = { name: 'me' };
const LP = 'https://box.ts.net:17900';
const data = { type: 'upa:lp-hello', agents: [{ id: 'alpha', name: 'Alpha', status: 'running' }, { id: 'beta', name: 'Beta', status: 'stopped', extra: 1 }], self: { id: 'alpha', pendingRestart: ['tools'] } };

test('a hello from the parent window is accepted and pins its origin', () => {
  assert.deepEqual(helloFrom({ source: parent, origin: LP, data }, parent, me, null), {
    origin: LP,
    agents: [
      { id: 'alpha', name: 'Alpha', status: 'running' },
      { id: 'beta', name: 'Beta', status: 'stopped' },
    ],
    self: { id: 'alpha', pendingRestart: ['tools'] },
  });
  assert.ok(helloFrom({ source: parent, origin: LP, data }, parent, me, LP));
});

test('not embedded: nothing counts', () => {
  assert.equal(helloFrom({ source: me, origin: LP, data }, me, me, null), null);
});

test('a hello from another window or, once pinned, another origin is ignored', () => {
  assert.equal(helloFrom({ source: { name: 'canvas page' }, origin: LP, data }, parent, me, null), null);
  assert.equal(helloFrom({ source: null, origin: LP, data }, parent, me, null), null);
  assert.equal(helloFrom({ source: parent, origin: 'https://evil.example', data }, parent, me, LP), null);
});

test('malformed hellos are ignored', () => {
  for (const d of [null, { type: 'upa:activate' }, { ...data, agents: 'x' }, { ...data, self: null }, { ...data, self: { id: 3 } }])
    assert.equal(helloFrom({ source: parent, origin: LP, data: d }, parent, me, null), null, JSON.stringify(d));
});

test('the launchpad’s TV layout setting comes along in the hello', () => {
  assert.equal(helloFrom({ source: parent, origin: LP, data: { ...data, tv: true } }, parent, me, null)?.tv, true);
  assert.equal(helloFrom({ source: parent, origin: LP, data: { ...data, tv: 'yes' } }, parent, me, null)?.tv, undefined);
});

test('the TV kiosk’s clicker bridge token comes along in the hello (well-formed only)', () => {
  assert.equal(helloFrom({ source: parent, origin: LP, data: { ...data, clickerToken: 'fake-clicker-token-0000' } }, parent, me, null)?.clickerToken, 'fake-clicker-token-0000');
  for (const t of ['short', '<script>alert(1)</script>', 42]) assert.equal(helloFrom({ source: parent, origin: LP, data: { ...data, clickerToken: t } }, parent, me, null)?.clickerToken, undefined, String(t));
});

test('UPA Desk’s flag comes along in the hello (true only)', () => {
  assert.equal(helloFrom({ source: parent, origin: LP, data: { ...data, desk: true } }, parent, me, null)?.desk, true);
  for (const d of ['yes', 1, false]) assert.equal(helloFrom({ source: parent, origin: LP, data: { ...data, desk: d } }, parent, me, null)?.desk, undefined, String(d));
});

test('shown (item 54): the launchpad says whether this panel is on screen; only a boolean counts', () => {
  assert.equal(helloFrom({ source: parent, origin: LP, data: { ...data, self: { ...data.self, shown: false } } }, parent, me, null)?.shown, false);
  assert.equal(helloFrom({ source: parent, origin: LP, data: { ...data, self: { ...data.self, shown: true } } }, parent, me, null)?.shown, true);
  for (const v of ['no', 0, null]) assert.equal('shown' in helloFrom({ source: parent, origin: LP, data: { ...data, self: { ...data.self, shown: v } } }, parent, me, null)!, false, String(v));
  assert.equal('shown' in helloFrom({ source: parent, origin: LP, data }, parent, me, null)!, false, 'an older launchpad: not said');
});

test('item 78: an agent\'s held-reply count comes along for the Switch to badge (a positive whole number only)', () => {
  const agents = (list: unknown[]) => helloFrom({ source: parent, origin: LP, data: { ...data, agents: list } }, parent, me, null)?.agents;
  assert.deepEqual(agents([{ id: 'w', name: 'Work', status: 'running', unheard: 2 }]), [{ id: 'w', name: 'Work', status: 'running', unheard: 2 }]);
  for (const bad of [0, -1, 1.5, '3', null]) assert.equal(agents([{ id: 'w', name: 'Work', status: 'running', unheard: bad }])![0].unheard, undefined, String(bad));
});

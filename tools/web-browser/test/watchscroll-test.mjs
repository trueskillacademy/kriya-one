// Scroll while watching (item 104), pure: in the live view without Take control, the clicker's scroll is the ONLY input
// that passes (clicks, keys, the mouse wheel, drags and paste still need control); the backend's gate for api/scroll;
// the agent's step marker that user scrolls wait for (choice (b): a user scroll never lands in the middle of a step), and
// the note the agent's next result carries after a user scroll. The real panel, view and page: scroll.browser.mjs.
//   node tools/web-browser/test/watchscroll-test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.WEB_BROWSER_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-watchscroll-'));
const V = await import('../app/watchscroll.js');
const W = await import('../lib/watchscroll.mjs');

test('the view: watching (no control), the clicker scroll passes and nothing else does', () => {
  const watching = { ctl: false, watch: true };
  assert.equal(V.passes('scroll', watching), true, 'the clicker scroll passes');
  for (const k of ['mouse', 'click', 'key', 'wheel', 'drag', 'text', 'paste', 'contextmenu', 'anything']) assert.equal(V.passes(k, watching), false, `${k} needs control`);
});

test('the view: the setting off (b26), only control passes, the scroll too', () => {
  const off = { ctl: false, watch: false };
  for (const k of ['scroll', 'mouse', 'key', 'wheel']) assert.equal(V.passes(k, off), false, k);
});

test('the view: in control, everything passes, whatever the setting', () => {
  for (const watch of [true, false]) for (const k of ['scroll', 'mouse', 'key', 'wheel', 'text']) assert.equal(V.passes(k, { ctl: true, watch }), true, `${k} watch=${watch}`);
});

test('the view: the scroll mode and its status line', () => {
  assert.equal(V.scrollMode({ ctl: true, watch: true }), 'control');
  assert.equal(V.scrollMode({ ctl: false, watch: true }), 'watch');
  assert.equal(V.scrollMode({ ctl: false, watch: false }), null);
  assert.equal(V.scrollMode({ ctl: false }), null, 'no watch flag (an older panel): b26');
});

test('the backend: the gate for api/scroll', () => {
  assert.equal(W.scrollGate({ control: true, watch: false }), 'control', 'in control: as b26');
  assert.equal(W.scrollGate({ control: true, watch: true }), 'control');
  assert.equal(W.scrollGate({ control: false, watch: true }), 'watch');
  assert.equal(W.scrollGate({ control: false, watch: false }), null, 'neither: 409');
  assert.equal(W.scrollGate({ control: false, watch: 'yes' }), null, 'only a real true');
});

test('the agent\'s step: marked while it runs, stale after a while, cleared at the end', () => {
  assert.equal(W.stepBusy('main'), false);
  W.markStep('main');
  assert.equal(W.stepBusy('main'), true);
  assert.equal(W.stepBusy('other'), false, 'per session');
  assert.equal(W.stepBusy('main', Date.now() + W.STEP_STALE_MS + 1), false, 'a crashed step does not block scrolling forever');
  W.clearStep('main');
  assert.equal(W.stepBusy('main'), false);
});

test('a user scroll waits for the step to end (b), then goes; too long: busy', async () => {
  let busy = true;
  setTimeout(() => (busy = false), 250);
  const r = await W.waitForStep(() => busy, { timeout: 2000, every: 20 });
  assert.equal(r.busy, false);
  assert.ok(r.waited >= 200 && r.waited < 1500, `waited ${r.waited}`);
  const n = await W.waitForStep(() => false, { timeout: 2000, every: 20 });
  assert.deepEqual(n, { busy: false, waited: 0 }, 'no step: at once');
  const t = await W.waitForStep(() => true, { timeout: 120, every: 20 });
  assert.equal(t.busy, true, 'still busy after the timeout: refused, not scrolled mid-step');
});

test('user scrolls go one after another, in order', async () => {
  const order = [];
  const q = W.queue();
  await Promise.all([q('main', async () => { await new Promise((r) => setTimeout(r, 60)); order.push(1); }), q('main', async () => order.push(2)), q('main', async () => order.push(3))]);
  assert.deepEqual(order, [1, 2, 3]);
});

test('the agent\'s next result says the user scrolled since its last step', () => {
  const since = Date.now() - 10;
  assert.equal(W.userScrollNote('main', since), '');
  W.recordUserScroll('main');
  W.recordUserScroll('main');
  const note = W.userScrollNote('main', since);
  assert.match(note, /the user scrolled the live view 2× since your last step/);
  assert.match(note, /browser_read/);
  assert.equal(W.userScrollNote('main', Date.now() + 5), '', 'nothing new since then');
  assert.equal(W.userScrollNote('other', since), '');
});

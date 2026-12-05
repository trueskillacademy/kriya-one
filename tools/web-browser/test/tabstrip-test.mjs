// BR2, unit: which pop-up the session follows, the live view's tab strip, the way back (lib/popups.mjs adopt,
// family, openersOf).   node --test test/tabstrip-test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.WEB_BROWSER_STATE = (await import('node:fs')).mkdtempSync('/tmp/wb-tabstrip-');
const { adopt, family, openersOf } = await import('../lib/popups.mjs');

const page = (targetId, openerId, title = targetId) => ({ targetId, type: 'page', openerId, title, url: `https://${title}.test/` });
const T = [page('A'), page('B', 'A', 'oauth'), page('C', 'B', 'consent'), page('X'), page('D', 'A', 'pay'), { targetId: 'W', type: 'service_worker', openerId: 'A' }];

test('adopt: the newest unseen pop-up of the current tab, its opener on the stack', () => {
  assert.deepEqual(adopt({ id: 'A' }, T), { id: 'D', openers: ['A'], seen: ['B', 'D'] });
  assert.equal(adopt({ id: 'A', seen: ['B', 'D'] }, T), null, 'seen ones are not followed again');
  assert.deepEqual(adopt({ id: 'B', openers: ['A'], seen: ['B', 'D'] }, T), { id: 'C', openers: ['A', 'B'], seen: ['B', 'D', 'C'] }, 'a pop-up of a pop-up');
  assert.equal(adopt({ id: 'X' }, T), null, 'another tab opened nothing');
  assert.equal(adopt(null, T), null);
});

test('family: the session\'s first tab, then its pop-ups in the order followed; others left out', () => {
  const f = family({ id: 'C', openers: ['A', 'B'], seen: ['D', 'B', 'C'] }, T);
  assert.deepEqual(f.map((t) => t.id), ['A', 'D', 'B', 'C']);
  assert.deepEqual(f.map((t) => t.active), [false, false, false, true]);
  assert.deepEqual(f.map((t) => t.popup), [false, true, true, true]);
  assert.ok(!f.some((t) => t.id === 'X' || t.id === 'W'));
  // the first tab closed: the strip starts at the next opener still open
  assert.deepEqual(family({ id: 'C', openers: ['gone', 'B'] }, T).map((t) => t.id), ['B', 'C']);
  // one tab: one entry (the view hides the strip)
  assert.equal(family({ id: 'X' }, T).length, 1);
});

test('openersOf: the way back from a tab picked in the strip', () => {
  const rec = { id: 'A', openers: [] };
  assert.deepEqual(openersOf(rec, T, 'C'), ['A', 'B']);
  assert.deepEqual(openersOf(rec, T, 'D'), ['A']);
  assert.deepEqual(openersOf(rec, T, 'A'), []);
});

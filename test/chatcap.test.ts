import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

const { capChat, CHAT_KEEP, CHAT_MAX } = await import(path.join(import.meta.dirname, '..', 'web', 'chatcap.js'));

// Item 105 (web/chatcap.js): the panel loads the newest 400 messages, but the live stream only ever appended, so a
// panel left open on Kriya Desktop for days kept every message in S.chat and in the DOM (one node tree each, never
// freed). Past CHAT_MAX it drops back to the newest CHAT_KEEP; not while the user is reading back up the list (until
// it is far over), and never a message still being written.

const msgs = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `m${from + i}`, role: 'assistant', text: 'x' }));

test('under the limit: nothing dropped', () => {
  const l = msgs(CHAT_MAX);
  assert.equal(capChat(l), 0);
  assert.equal(l.length, CHAT_MAX);
});

test('past the limit: back to the newest CHAT_KEEP, oldest first out, in place', () => {
  const l = msgs(CHAT_MAX + 1);
  const same = l;
  assert.equal(capChat(l), CHAT_MAX + 1 - CHAT_KEEP);
  assert.equal(l, same);
  assert.equal(l.length, CHAT_KEEP);
  assert.equal((l[0] as { id: string }).id, `m${CHAT_MAX + 1 - CHAT_KEEP}`);
  assert.equal((l.at(-1) as { id: string }).id, `m${CHAT_MAX}`);
});

test('reading back up the list: kept until four times the limit', () => {
  const l = msgs(CHAT_MAX * 2);
  assert.equal(capChat(l, { reading: true }), 0);
  const big = msgs(CHAT_MAX * 4 + 1);
  assert.equal(capChat(big, { reading: true }), CHAT_MAX * 4 + 1 - CHAT_KEEP);
});

test('a long day on the desk: 20 000 messages arrive one by one, the list never passes CHAT_MAX', () => {
  const l: { id: string }[] = [];
  let maxSeen = 0;
  for (let i = 0; i < 20_000; i++) {
    l.push({ id: `m${i}` });
    capChat(l);
    maxSeen = Math.max(maxSeen, l.length);
  }
  assert.ok(maxSeen <= CHAT_MAX);
  assert.equal((l.at(-1) as { id: string }).id, 'm19999');
});

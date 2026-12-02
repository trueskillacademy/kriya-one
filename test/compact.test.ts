import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatMessage } from '../server/bus.ts';
import { carryOverText, keptMessages } from '../server/compact.ts';

let n = 0;
const msg = (role: ChatMessage['role'], text: string, meta?: Record<string, unknown>): ChatMessage => ({ id: `m${++n}`, ts: `2026-10-17T10:${String(n).padStart(2, '0')}:00.000Z`, role, text, ...(meta ? { meta } : {}) });

test('compaction keeps the last three exchanges and pending approval cards, in order', () => {
  const pending = msg('event', 'Publish post', { kind: 'approval', approval: { id: 'a1', title: 'Publish post', itemId: 'c1', version: 2, status: 'pending' } });
  const chat = [
    msg('user', 'first'),
    msg('assistant', 'first reply'),
    msg('event', 'Old', { kind: 'approval', approval: { id: 'a0', status: 'approved' } }),
    pending,
    msg('user', 'second'),
    msg('activity', '', { steps: [] }),
    msg('assistant', 'working on it', { progress: true }),
    msg('assistant', 'second reply'),
    msg('user', 'third'),
  ];
  assert.deepEqual(keptMessages(chat).map((m) => m.text), ['Publish post', 'second', 'second reply', 'third']);
});

test('the carry-over quotes the summary and the kept messages', () => {
  const kept = [
    msg('event', 'Publish post', { kind: 'approval', approval: { id: 'a1', title: 'Publish post', itemId: 'c1', version: 2, status: 'pending' } }),
    msg('user', 'make it blue', { kind: 'canvas', title: 'Post' }),
    msg('assistant', 'Done, v3 is up.'),
  ];
  const t = carryOverText('The user is preparing a post.', kept);
  assert.match(t, /The user is preparing a post\./);
  assert.match(t, /\[pending approval a1\] Publish post \(canvas item c1 v2\)/);
  assert.match(t, /\[you, from the canvas "Post" · \d\d:\d\d\]\nmake it blue/);
  assert.match(t, /\[assistant · \d\d:\d\d\]\nDone, v3 is up\./);
});

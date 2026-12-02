import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { classify, type Activity } from '../server/inbox.ts';
import type { InboxItem } from '../server/store.ts';
import { gistLine, makeUpdate, sourceLine } from '../server/updates.ts';
const { autoRead, updatesText } = await import(path.join(import.meta.dirname, '..', 'web', 'speakrule.js'));

// Background updates (docs/voice-session.md): which turns are part of the conversation and which are spoken later,
// on a fake clock.

const T0 = Date.parse('2026-10-24T12:00:00Z');
const item = (from: string, origin?: string): InboxItem => ({ id: `i${from.length}`, ts: new Date(T0).toISOString(), from, text: 'x', ...(origin ? { origin } : {}) });
const worker = item('worker "seo" (wab12) finished: done');
const talked = (secondsAgo: number, origin: string | null = 'voice:vs1', windowMs = 60_000): Activity => ({ at: T0 - secondsAgo * 1000, origin, windowMs });

test('a worker-finished turn 2 minutes after the user last talked is a background update', () => {
  const c = classify([worker], T0, talked(120));
  assert.equal(c.background, true);
  assert.match(c.update!, /^u/);
  assert.equal(c.origin, undefined);
  // Nobody ever talked: background too.
  assert.equal(classify([worker], T0, null).background, true);
});

test('within the window (30 s) the client the user talked on speaks it', () => {
  assert.deepEqual(classify([worker], T0, talked(30)), { origin: ['voice:vs1'] });
  assert.deepEqual(classify([worker], T0, talked(30, 'panel:tabA')), { origin: ['panel:tabA'] });
  // Exactly at the edge still counts; one ms after does not.
  assert.deepEqual(classify([worker], T0, talked(60)), { origin: ['voice:vs1'] });
  assert.equal(classify([worker], T0 + 1, talked(60)).background, true);
  // A client's own window (the app's setting) is the one that applies.
  assert.equal(classify([worker], T0, talked(30, 'voice:vs1', 10_000)).background, true);
  assert.deepEqual(classify([worker], T0, talked(90, 'voice:vs1', 120_000)), { origin: ['voice:vs1'] });
  // Active from somewhere without a name, or a device that has gone: nobody in particular (as before).
  assert.deepEqual(classify([worker], T0, talked(30, null)), {});
  assert.deepEqual(classify([worker], T0, talked(30), () => false), {});
});

test('a turn carrying what a live client asked is theirs however long it took; a gone client\'s falls back to the window', () => {
  const asked = item('you (spoken)', 'voice:vs2');
  assert.deepEqual(classify([asked, worker], T0, talked(3600)), { origin: ['voice:vs2'] });
  assert.equal(classify([asked], T0, talked(3600), (o) => o !== 'voice:vs2').background, true);
  // The user's own items without an origin (a canvas page, an old client): never background.
  assert.deepEqual(classify([item('canvas c3 "Post" v2')], T0, talked(3600)), {});
  assert.deepEqual(classify([item('approval')], T0, null), {});
  // Agent-initiated items: handoffs in, stalled workers, tools.
  for (const from of ['handoff from "Work"', 'worker "a" (wx) stalled', 'tool "mail" · inbox', 'host worker "b" finished: done']) assert.equal(classify([item(from)], T0, talked(61)).background, true, from);
});

test('an update: the SAY line, else the first sentence; the agent as title; the kind', () => {
  const end = (text: string, from = worker.from) => ({ items: [item(from)], sent: true, ok: true, text });
  const u = makeUpdate('u1', end('SAY: The SEO report is ready.\n\nIt has **three** sections.'), [], '2026-10-24T12:00:00.000Z');
  assert.deepEqual({ ...u, title: 'x' }, { id: 'u1', ts: '2026-10-24T12:00:00.000Z', title: 'x', text: 'The SEO report is ready.', detail: 'It has **three** sections.', kind: 'worker', source: 'Worker "seo" finished: done', approvals: [] });
  assert.equal(makeUpdate('u2', end('The draft is on the canvas. It needs a look.', 'handoff from "Work"'), []).kind, 'info');
  const a = makeUpdate('u3', end('Ready to publish.'), [{ id: 'a1', title: 'Publish the post', status: 'pending' } as any]);
  assert.equal(a.kind, 'approval');
  assert.deepEqual(a.approvals, [{ id: 'a1', title: 'Publish the post' }]);
  assert.equal(gistLine('## Done\n\nThe **site** is live. More later.'), 'The site is live.');
  assert.ok(gistLine('word '.repeat(80)).length <= 160);
  assert.equal(sourceLine([item('worker "a" (wq1) asks'), worker]), 'Worker "a" asks (+1)');
});

test('the panel never reads a background update by itself; unclassified messages only within its window', () => {
  const ctx = { origin: 'tabA', speakOn: true, voiceTurn: true, hidden: false, lastSent: T0 - 120_000, now: T0, windowMs: 60_000 };
  assert.equal(autoRead({ role: 'assistant', meta: { background: true, update: 'u1', say: 'Done.' } }, ctx), false);
  assert.equal(autoRead({ role: 'assistant', meta: { origin: ['panel:tabA'] } }, ctx), true);
  assert.equal(autoRead({ role: 'assistant', meta: { origin: ['voice:vs1'] } }, ctx), false);
  // An origin-less turn (as from an older server): 2 minutes after this tab's last message, not read; 30 s after, read.
  assert.equal(autoRead({ role: 'assistant', meta: {} }, ctx), false);
  assert.equal(autoRead({ role: 'assistant', meta: {} }, { ...ctx, lastSent: T0 - 30_000 }), true);
  assert.equal(autoRead({ role: 'assistant', meta: { origin: ['panel:tabA'] } }, { ...ctx, speakOn: false }), false);
  assert.equal(updatesText([{ text: 'One' }, { text: 'Two!' }]), 'One. Two!');
});

test('a spoken result the user waited for is read by the tab it is sent to, in a voice conversation or not', () => {
  // A tab just reloaded: not in a voice conversation; the server sent the result here in place of the tab that asked.
  const ctx = { origin: 'tabNew', speakOn: true, voiceTurn: false, hidden: false, lastSent: 0, now: T0, windowMs: 60_000 };
  const m = { role: 'assistant', meta: { origin: ['panel:tabNew'], awaited: 'spoken', say: 'Prod is live.' } };
  assert.equal(autoRead(m, ctx), true);
  assert.equal(autoRead(m, { ...ctx, origin: 'tabOther' }), false, 'only there');
  assert.equal(autoRead(m, { ...ctx, hidden: true }), false);
  assert.equal(autoRead(m, { ...ctx, speakOn: false }), false, 'spoken replies off');
  // Typed (no awaited: 'spoken'): only in a voice conversation, as any reply.
  assert.equal(autoRead({ role: 'assistant', meta: { origin: ['panel:tabNew'] } }, ctx), false);
});

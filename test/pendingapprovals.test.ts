import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
// @ts-expect-error: plain JS module of the panel
import { applyApproval, collectPending, decidedView, denyBody, pickForReview } from '../web/pendingapprovals.js';

// Item 96: the panel's list of approvals still waiting (the review-mode bar, the voice approvals, the status dot).
// The server's pending list is the truth; chat cards and canvas items only add what it doesn't know yet.

const card = (a: any) => ({ id: `m-${a.id}`, role: 'event', meta: { kind: 'approval', approval: a } });
const stale = { id: 'a8f4ftf', title: 'Reply to Krishanth', itemId: null, status: 'pending', createdAt: '2026-11-15T11:19:04Z' };
const approved = { id: 'agl7h21', title: 'Reply to Krishanth as Krishi', itemId: null, status: 'approved', createdAt: '2026-11-15T11:19:33Z' };
const onItem = { id: 'ai1', title: 'Publish v2', itemId: 'c1', status: 'pending', createdAt: '2026-11-17T08:00:00Z' };
const loose = { id: 'al1', title: 'Install the app', itemId: null, status: 'pending', createdAt: '2026-11-17T09:00:00Z' };

describe('collectPending', () => {
  test('a chat card that still says pending is dropped when the server pending list does not have it', () => {
    const got = collectPending({ items: [], chat: [card(stale), card(approved)], host: [], server: new Map([[loose.id, loose]]) });
    assert.deepEqual(got.map((a: any) => a.id), ['al1'], 'only the server-known one (shown even without its chat card)');
  });

  test('before the server list is known (null), pending chat cards and items count, decided ones never', () => {
    const got = collectPending({ items: [{ id: 'c1', approval: onItem }], chat: [card(stale), card(approved)], host: [], server: null });
    assert.deepEqual(got.map((a: any) => a.id), ['ai1', 'a8f4ftf'], 'newest first');
  });

  test('an item approval the server no longer has pending is dropped, host-worker approvals always count, no duplicates', () => {
    const host = [{ id: 'h1', title: 'Run host worker', createdAt: '2026-11-17T10:00:00Z' }];
    const got = collectPending({ items: [{ id: 'c1', approval: onItem }], chat: [card(loose), card(loose)], host, server: new Map([[loose.id, loose]]) });
    assert.deepEqual(got.map((a: any) => a.id), ['h1', 'al1']);
    assert.equal(got[0].status, 'pending');
  });
});

describe('applyApproval (the approval event)', () => {
  test('a decided or cancelled approval leaves the list at once; a new pending one joins', () => {
    const server = new Map([[loose.id, loose]]);
    applyApproval(server, { ...loose, status: 'approved' });
    assert.equal(server.size, 0);
    applyApproval(server, onItem);
    assert.deepEqual([...server.keys()], ['ai1']);
    applyApproval(server, { ...onItem, status: 'cancelled' });
    assert.equal(server.size, 0);
    assert.doesNotThrow(() => applyApproval(null, onItem), 'before the first load: ignored');
    assert.doesNotThrow(() => applyApproval(server, null));
  });
});

describe('pickForReview (the review-mode bar)', () => {
  test("the reviewed item's approval first, else the newest pending one; nothing when none", () => {
    const other = { ...onItem, id: 'ai2', itemId: 'c2', createdAt: '2026-11-17T11:00:00Z' };
    assert.equal(pickForReview([other, loose, onItem], 'c1').id, 'ai1');
    assert.equal(pickForReview([other, loose], 'c9').id, 'ai2');
    assert.equal(pickForReview([], 'c1'), null);
  });
});

describe('AP1: Deny', () => {
  test('a decline like any other for the server; the comment says it was a plain no, with the reason if there is one', () => {
    assert.deepEqual(denyBody(), { decision: 'changes', comment: 'Denied' });
    assert.deepEqual(denyBody('  '), { decision: 'changes', comment: 'Denied' });
    assert.deepEqual(denyBody(' too dear '), { decision: 'changes', comment: 'Denied: too dear' });
  });
  test('how a decided card reads', () => {
    const v = (comment: string | null, more = {}) => decidedView({ status: 'changes', comment, ...more });
    assert.deepEqual(v('Denied'), { word: 'denied', said: '' });
    assert.deepEqual(v('Denied: too dear\nreally'), { word: 'denied', said: 'too dear\nreally' });
    assert.deepEqual(v('make it shorter'), { word: 'changes requested', said: 'make it shorter' });
    assert.deepEqual(v(null), { word: 'changes requested', said: '' });
    assert.deepEqual(v(null, { list: [{ label: 'a' }] }), { word: 'denied', said: '' });
    assert.deepEqual(decidedView({ status: 'approved', comment: 'go' }), { word: 'approved', said: 'go' });
  });
});

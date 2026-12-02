import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, test } from 'node:test';

// Item 96: an approval without a canvas item that the agent asked again (the same outward action, e.g. a WhatsApp send
// to the same person) was never cancelled: it stayed "pending" for ever, compaction kept its card, and the panel's
// review-mode bar offered it days after the newer request was approved. The newer request now supersedes it, and a
// boot pass cleans up the ones already stranded.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-apsuper-'));
process.env.UPA_HOME = HOME;
const { store } = await import('../server/store.ts');
const canvas = await import('../server/canvas.ts');
const { outwardKey, supersededIds } = await import('../server/approvalsupersede.ts');
const { bus } = await import('../server/bus.ts');
store.load();

const send = (to: string[], target = 'com.whatsapp') => ({ action: 'android-device.send', target, recipients: to });
const card = (id: string) => store.chatMessages(4000).find((m) => (m.meta?.approval as any)?.id === id)?.meta?.approval as any;

describe('outwardKey / supersededIds (pure)', () => {
  test('the key ignores recipient order and case; no outward, no key', () => {
    assert.equal(outwardKey({ action: 'a', target: 't', recipients: ['Bob', 'al'] }), outwardKey({ action: 'a', target: 't', recipients: ['AL', 'bob'] }));
    assert.notEqual(outwardKey({ action: 'a', target: 't', recipients: ['al'] }), outwardKey({ action: 'a', target: 'u', recipients: ['al'] }));
    assert.equal(outwardKey(undefined), null);
  });

  test('an older pending item-less approval with the same outward key as a newer one (any status) is superseded', () => {
    const o = send(['krishanth r bibdu']);
    const list = [
      { id: 'a8f4ftf', itemId: null, status: 'pending', createdAt: '2026-11-15T11:19:04.426Z', outward: o },
      { id: 'agl7h21', itemId: null, status: 'approved', createdAt: '2026-11-15T11:19:33.495Z', outward: o },
      { id: 'other', itemId: null, status: 'pending', createdAt: '2026-11-15T11:10:00.000Z', outward: send(['someone else']) },
      { id: 'noout', itemId: null, status: 'pending', createdAt: '2026-11-15T11:00:00.000Z' },
      { id: 'noout2', itemId: null, status: 'pending', createdAt: '2026-11-15T11:30:00.000Z' },
      { id: 'item', itemId: 'c1', status: 'pending', createdAt: '2026-11-15T11:00:00.000Z', outward: o },
    ] as any[];
    assert.deepEqual(supersededIds(list), ['a8f4ftf']);
  });

  test('the newest of several pending ones stays', () => {
    const o = send(['x']);
    const list = [1, 2, 3].map((n) => ({ id: `p${n}`, itemId: null, status: 'pending', createdAt: `2026-11-15T11:0${n}:00Z`, outward: o })) as any[];
    assert.deepEqual(supersededIds(list).sort(), ['p1', 'p2']);
  });
});

describe('requestApproval supersedes; the boot pass cleans up', () => {
  beforeEach(() => {
    for (const a of store.state.approvals) if (a.status === 'pending') a.status = 'cancelled';
  });

  test('asking again for the same send cancels the older request, its chat card says so, and an approval event goes out', () => {
    const events: any[] = [];
    const on = (e: any) => e.type === 'approval' && events.push(e.approval);
    bus.on('event', on);
    try {
      const first = canvas.requestApproval({ title: 'Reply to Krishanth', outward: send(['krishanth r bibdu']) }).approval_id;
      const second = canvas.requestApproval({ title: 'Reply to Krishanth as Krishi', outward: send(['krishanth r bibdu']) }).approval_id;
      assert.equal(canvas.getApproval(first).status, 'cancelled');
      assert.equal(canvas.getApproval(second).status, 'pending');
      assert.equal(card(first).status, 'cancelled', 'the chat card is updated (the panel reads pending ones from it)');
      assert.ok(events.some((a) => a.id === first && a.status === 'cancelled'), 'the panel hears the cancellation');
    } finally {
      bus.off('event', on);
    }
  });

  test('different sends, or approvals without an outward action, are left alone', () => {
    const a = canvas.requestApproval({ title: 'Reply to A', outward: send(['a']) }).approval_id;
    const b = canvas.requestApproval({ title: 'Reply to B', outward: send(['b']) }).approval_id;
    const c = canvas.requestApproval({ title: 'Install the app' }).approval_id;
    const d = canvas.requestApproval({ title: 'Install the other app' }).approval_id;
    for (const id of [a, b, c, d]) assert.equal(canvas.getApproval(id).status, 'pending');
  });

  test('cancelStaleApprovals: a request stranded before this fix (pending, older than an approved repeat) is cancelled at boot', () => {
    const old = canvas.requestApproval({ title: 'Reply to Krishanth', outward: send(['k']) }).approval_id;
    // As it was in the 15 Nov state: the repeat existed but did not supersede.
    const now = canvas.requestApproval({ title: 'Reply again', outward: send(['k']) }).approval_id;
    canvas.getApproval(old).status = 'pending';
    store.updateChat(canvas.getApproval(old).chatId!, { meta: { kind: 'approval', approval: { ...canvas.getApproval(old) } } });
    canvas.decide(now, 'approve', null, true, 'voice');
    assert.equal(card(old).status, 'pending');
    assert.deepEqual(canvas.cancelStaleApprovals(), [old]);
    assert.equal(canvas.getApproval(old).status, 'cancelled');
    assert.equal(card(old).status, 'cancelled');
    assert.deepEqual(canvas.cancelStaleApprovals(), [], 'idempotent');
  });

  test('a superseded item request also gets its chat card updated', () => {
    const item = canvas.showPage({ title: 'Draft', html: '<p>x</p>' } as any);
    const id = (item as any).item_id ?? (item as any).id;
    const first = canvas.requestApproval({ title: 'Approve v1', item_id: id }).approval_id;
    canvas.requestApproval({ title: 'Approve again', item_id: id });
    assert.equal(canvas.getApproval(first).status, 'cancelled');
    assert.equal(card(first).status, 'cancelled');
  });
});

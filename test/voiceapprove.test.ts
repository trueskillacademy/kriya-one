import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
// @ts-expect-error: plain JS module of the panel
import { parseSpoken, resolveApproval, titleScore } from '../web/voiceapprove.js';

// Approvals by voice (the panel's pure part): which spoken lines are a decision, and which pending approval they decide.

const a1 = { id: 'a1', title: 'Run host worker "kriya-desktop" on this machine', itemId: null, createdAt: '2026-10-30T10:00:00Z' };
const a2 = { id: 'a2', title: 'Publish post v2 to Instagram', itemId: 'c1', createdAt: '2026-10-30T09:00:00Z' };

describe('parseSpoken', () => {
  test('approvals, with and without a lead word or a comment', () => {
    for (const t of ['approve', 'Approve.', 'approved', 'Yes, go ahead.', 'yes approve it', 'okay, looks good', 'ship it', 'LGTM', 'accept'])
      assert.deepEqual(parseSpoken(t), { decision: 'approve', comment: null, ref: null }, t);
    assert.deepEqual(parseSpoken('approve, but make the title bigger'), { decision: 'approve', comment: 'make the title bigger', ref: null });
    assert.deepEqual(parseSpoken('Approve: nice work.'), { decision: 'approve', comment: 'nice work', ref: null });
    assert.deepEqual(parseSpoken('approve kriya desktop installation'), { decision: 'approve', comment: null, ref: 'kriya desktop installation' });
  });

  test('request changes, with what to change', () => {
    assert.deepEqual(parseSpoken('request changes: make the logo smaller'), { decision: 'changes', comment: 'make the logo smaller', ref: null });
    assert.deepEqual(parseSpoken('Changes, use the blue one.'), { decision: 'changes', comment: 'use the blue one', ref: null });
    assert.deepEqual(parseSpoken('No, request changes. Shorter please.'), { decision: 'changes', comment: 'Shorter please', ref: null });
    assert.deepEqual(parseSpoken('request changes'), { decision: 'changes', comment: null, ref: null });
  });

  test('ordinary talk is not a decision', () => {
    for (const t of ['yes', 'ok', 'change the title to Hello', 'changes to the plan are needed', 'what do you think of the approval?', 'I approve of the colours but not the font', ''])
      assert.equal(parseSpoken(t), null, t);
  });
});

describe('resolveApproval', () => {
  test('nothing pending: not a decision', () => {
    assert.deepEqual(resolveApproval(parseSpoken('approve'), [], null), { none: true });
  });
  test('the single pending one', () => {
    assert.equal(resolveApproval(parseSpoken('yes, go ahead'), [a1], null).approval, a1);
  });
  test('the one on screen (the focused item\'s) wins over the others', () => {
    const r = resolveApproval(parseSpoken('approve'), [a1, a2], 'c1');
    assert.equal(r.approval, a2);
    assert.equal(r.onScreen, true);
  });
  test('several and none on screen: ask which', () => {
    assert.deepEqual(resolveApproval(parseSpoken('approve'), [a1, a2], null).ask, [a1, a2]);
  });
  test('named by its title: that one, even with others on screen', () => {
    const r = resolveApproval(parseSpoken('approve the kriya desktop worker'), [a1, a2], 'c1');
    assert.equal(r.approval, a1);
    assert.equal(r.named, true);
  });
  test('words after "approve" that name no approval: not a decision (an ordinary message)', () => {
    assert.equal(resolveApproval(parseSpoken('go ahead with the research'), [a1, a2], null), null);
  });
  test('titleScore', () => {
    assert.ok(titleScore('kriya desktop installation', a1.title) >= 0.6);
    assert.ok(titleScore('instagram post', a2.title) >= 0.6);
    assert.ok(titleScore('the research', a1.title) < 0.6);
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, test } from 'node:test';

// The agent marks an approval decided for the user when their SPOKEN chat message clearly decides it
// (decide_approval_by_voice), and auto-play claims one device at a time. In process, on a temp home.

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'upa-apvoice-'));
process.env.UPA_HOME = HOME;
const { store } = await import('../server/store.ts');
const { callVerb } = await import('../server/verbs.ts');
const canvas = await import('../server/canvas.ts');
const { addUpdate, claimUpdates, clearUpdates } = await import('../server/updates.ts');
store.load();

const master = { session: 'master', role: 'master', workerId: null } as const;
const verb = (args: Record<string, unknown>) => callVerb('decide_approval_by_voice', args, master as any, 'rest') as Promise<any>;
const ask = (title: string) => canvas.requestApproval({ title }).approval_id;

describe('decide_approval_by_voice', () => {
  beforeEach(() => {
    store.state.inbox = [];
    for (const a of store.state.approvals) if (a.status === 'pending') a.status = 'cancelled';
  });

  test('a spoken message that names the title: decided, logged as approved by voice in chat, no inbox echo', async () => {
    const id = ask('Install the Kriya desktop app');
    ask('Publish the newsletter');
    store.postChat('user', 'Approve the Kriya desktop installation please', { voice: true });
    const r = await verb({ approval_id: id, decision: 'approve', quote: 'approve the kriya desktop installation' });
    assert.equal(r.status, 'approved');
    const a = canvas.getApproval(id);
    assert.equal(a.status, 'approved');
    assert.equal(a.via, 'voice-chat');
    const log = store.chatMessages(5).find((m) => m.role === 'event' && /approved by voice in chat/i.test(m.text));
    assert.ok(log, 'a chat line says so');
    assert.match(log!.text, /Install the Kriya desktop app/);
    assert.ok(!store.state.inbox.some((i: any) => String(i.text).includes(id)), 'the agent decided it: no decision message back to it');
  });

  test('refused: a typed message, words the user didn\'t say, a title they didn\'t name with several pending, already decided', async () => {
    const id = ask('Install the Kriya desktop app');
    const other = ask('Publish the newsletter');
    store.postChat('user', 'approve the kriya desktop app', {});
    await assert.rejects(verb({ approval_id: id, decision: 'approve', quote: 'approve the kriya desktop app' }), /spoken/);
    store.postChat('user', 'approve the kriya desktop app', { voice: true });
    await assert.rejects(verb({ approval_id: id, decision: 'approve', quote: 'yes publish everything' }), /didn't say/);
    await assert.rejects(verb({ approval_id: other, decision: 'approve', quote: 'approve the kriya desktop app' }), /title/);
    assert.equal(canvas.getApproval(other).status, 'pending');
    await verb({ approval_id: id, decision: 'approve', quote: 'approve the kriya desktop app' });
    await assert.rejects(verb({ approval_id: id, decision: 'approve', quote: 'approve the kriya desktop app' }), /already/);
  });

  test('the only pending one needs no title; changes keep the comment', async () => {
    const id = ask('Order the new laptop');
    store.postChat('user', 'No, request changes: pick the cheaper one.', { voice: true });
    const r = await verb({ approval_id: id, decision: 'changes', comment: 'pick the cheaper one', quote: 'request changes: pick the cheaper one' });
    assert.equal(r.status, 'changes');
    assert.equal(canvas.getApproval(id).comment, 'pick the cheaper one');
    assert.ok(store.chatMessages(3).some((m) => /changes requested by voice in chat/i.test(m.text)));
  });
});

test('auto-play claims are one device at a time (exclusive): another client gets nothing while one holds a live claim', () => {
  clearUpdates('all');
  const u = (id: string) => addUpdate({ id, ts: new Date().toISOString(), text: id, source: 'test' } as any);
  u('u1');
  u('u2');
  assert.deepEqual(claimUpdates(['u1'], 'desk', Date.now(), 60_000, true), ['u1']);
  assert.deepEqual(claimUpdates(['u2'], 'phone-tab', Date.now(), 60_000, true), [], 'another update, but the desk is reading');
  assert.deepEqual(claimUpdates(['u2'], 'phone-tab', Date.now(), 60_000), ['u2'], 'not exclusive: as before');
  clearUpdates(['u1', 'u2']);
  u('u3');
  assert.deepEqual(claimUpdates(['u3'], 'phone-tab', Date.now(), 60_000, true), ['u3'], 'free again');
  clearUpdates('all');
});

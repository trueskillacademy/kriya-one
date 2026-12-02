import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { before, test } from 'node:test';
import { tmpDir } from './harness.ts';

// Kriya One (KRIYA_MODE=one, no launchpad): the task board, site playbooks and the vocabulary kept by the agent itself
// (server/onework.ts), through the same verbs, board route and CLAUDE.md sections as under the launchpad.

const HOME = tmpDir('upa-onework-');

let verbs: typeof import('../server/verbs.ts');
let canvas: typeof import('../server/canvas.ts');
let master: typeof import('../server/master.ts');
let board: typeof import('../server/board.ts');
let vocab: typeof import('../server/vocab.ts');
let work: typeof import('../server/onework.ts');
let store: typeof import('../server/store.ts').store;
const caller = { session: 'master', role: 'master' as const, workerId: null };
const call = (name: string, args: unknown = {}) => verbs.callVerb(name, args, caller, 'mcp') as Promise<any>;

before(async () => {
  for (const k of ['UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN', 'UPA_INBOUND_TOKEN']) delete process.env[k];
  Object.assign(process.env, { UPA_HOME: HOME, KRIYA_MODE: 'one', UPA_AGENT_NAME: 'Asha' });
  verbs = await import('../server/verbs.ts');
  canvas = await import('../server/canvas.ts');
  master = await import('../server/master.ts');
  board = await import('../server/board.ts');
  vocab = await import('../server/vocab.ts');
  work = await import('../server/onework.ts');
  store = (await import('../server/store.ts')).store;
  store.load();
});

const own = (name: string) => path.join(HOME, '.one', name);

test('the board, playbook and vocabulary verbs are listed in Kriya One; notes and passing to colleagues are not', () => {
  const m = verbs.verbsFor('master').map(([n]) => n);
  for (const v of ['task_list', 'my_inbox', 'task_get', 'task_create', 'task_assign', 'task_move', 'task_comment', 'task_board_show', 'playbook_find', 'playbook_get', 'playbook_save', 'playbook_record_success', 'playbook_share', 'vocab_suggest']) assert.ok(m.includes(v), v);
  assert.ok(!m.includes('task_note') && !m.includes('task_pass'));
  assert.ok(!m.includes('vault_list'), 'the vault stays the launchpad’s');
  const w = verbs.verbsFor('worker').map(([n]) => n);
  assert.ok(w.includes('task_create') && w.includes('playbook_save'), 'automation workers add cards and playbooks');
});

test('task_create, _move, _comment, _get, _list on the local board, kept in the server’s own file', async () => {
  const c = await call('task_create', { title: 'File the GST return', description: 'for October', due: '2026-12-11', links: ['Inbox/gst.pdf'] });
  assert.match(c.id, /^t_[a-f0-9]{10}$/);
  assert.deepEqual([c.status, c.owner, c.assignee], ['Inbox', 'You', null]);
  assert.equal((await call('task_move', { id: c.id, status: 'doing' })).status, 'Doing');
  const k = await call('task_comment', { id: c.id, text: 'Downloaded the invoices' });
  assert.equal(k.comments, 1);
  const g = await call('task_get', { id: c.id });
  assert.deepEqual(g.links, ['/shared/Inbox/gst.pdf']);
  assert.deepEqual(g.comments.map((x: any) => [x.by, x.text]), [['Asha', 'Downloaded the invoices']]);
  const l = await call('task_list', { status: 'Doing' });
  assert.deepEqual(l.cards.map((x: any) => x.id), [c.id]);
  assert.equal(l.me, 'You');
  const st = fs.statSync(own('board.json'));
  assert.equal(st.mode & 0o777, 0o600);
  assert.equal(st.uid, process.getuid!());
  await assert.rejects(call('task_move', { id: c.id, status: 'later' }), /the status is one of Inbox, To do, Doing, Review, Done/);
  await assert.rejects(call('task_get', { id: 't_00000000ff' }), (e: any) => e.status === 404);
  await assert.rejects(call('task_create', { title: 'x', links: ['../../etc/passwd'] }), /links are files or folders in \/shared/);
});

test('one person: assigning anyone but "me" is refused', async () => {
  const c = await call('task_create', { title: 'Call the bank' });
  await assert.rejects(call('task_assign', { id: c.id, assignee: 'Ravi' }), /Kriya One has one person, you/);
  await assert.rejects(call('task_create', { title: 'x', assignee: 'ravi@acme.test' }), /one person/);
  await assert.rejects(call('task_create', { title: 'x', visibility: 'people', people: ['ravi'] }), /one person/);
  const inbox = store.state.inbox.length;
  const a = await call('task_assign', { id: c.id, assignee: 'me' });
  assert.equal(a.assignee, 'You');
  assert.equal(store.state.inbox.length, inbox, 'the agent assigning its own user needs no inbox item back to itself');
  assert.deepEqual((await call('my_inbox')).cards.map((x: any) => x.id), [c.id]);
  assert.equal((await call('task_assign', { id: c.id, assignee: null })).assignee, null);
});

/** The board canvas's /api/board (the user's own panel session), against board.panelRoute. */
async function panel(method: string, p: string, body?: unknown) {
  const srv = http.createServer(async (req, res) => {
    if (!(await board.panelRoute(req, res, new URL(req.url!, 'http://x')))) res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}${p}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  } finally {
    srv.close();
  }
}

test('the board canvas: the user moves and comments; assigning a card to themself hands it to the agent', async () => {
  const all = await panel('GET', '/api/board');
  assert.equal(all.status, 200);
  assert.equal(all.body.mode, 'one');
  assert.deepEqual(all.body.people, [{ id: 'me', name: 'You', login: 'me' }]);
  assert.deepEqual(all.body.statuses.map((s: any) => s.label), ['Inbox', 'To do', 'Doing', 'Review', 'Done']);
  const made = await panel('POST', '/api/board', { title: 'Renew the domain', status: 'todo', assignee: 'me', due: '2026-12-01' });
  assert.equal(made.status, 200);
  const id = made.body.id;
  const item = store.state.inbox.at(-1)!;
  assert.equal(item.from, `task ${id} · assigned by you`);
  assert.match(item.text, /“Renew the domain”, due 2026-12-01\. Status: To do\./);
  assert.ok(store.chatMessages().some((m: any) => m.text === 'You assigned a task: Renew the domain'));
  const n = store.state.inbox.length;
  const moved = await panel('PATCH', `/api/board/${id}`, { status: 'review' });
  assert.equal(moved.body.statusLabel, 'Review');
  assert.equal(store.state.inbox.length, n, 'a move is not a new task');
  const k = await panel('POST', `/api/board/${id}/comments`, { text: 'Paid, receipt in /shared' });
  assert.deepEqual(k.body.comments.map((x: any) => [x.byName, x.agent]), [['You', null]]);
  assert.equal((await panel('PATCH', `/api/board/${id}`, { assignee: 'someone else' })).status, 404);
  // The automations' board trigger polls the same board.
  const { pollBoard } = await import('../server/autotriggers.ts');
  const st: Record<string, any> = {};
  assert.deepEqual(await pollBoard({ event: 'moved', column: 'Done' }, st), [], 'the first poll only remembers');
  await call('task_move', { id, status: 'done' });
  const ev = await pollBoard({ event: 'moved', column: 'Done' }, st);
  assert.deepEqual(ev.map((e: any) => [e.card, e.status]), [[id, 'Done']]);
});

test('task_board_show puts the board on the canvas', async () => {
  const r = await call('task_board_show', {});
  const it = store.state.canvas.items.find((i) => i.id === r.item_id)!;
  assert.equal(it.title, 'Task board');
  assert.equal((await call('task_board_show', {})).item_id, r.item_id, 'the same item again');
});

test('playbooks: save, find (by domain, subdomain, query), get, record a success, update keeps a version', async () => {
  const f0 = await call('playbook_find', { domain: 'incometax.gov.in' });
  assert.deepEqual(f0.playbooks.map((b: any) => b.title), ['Download Form 26AS (incometax.gov.in → TRACES)'], 'the starter playbook');
  const s = await call('playbook_save', { title: 'Download a GST return', sites: ['https://www.gst.gov.in/login'], category: 'gst', steps: '1. browser_act "click Services, then Returns"', inputs: ['the month'] });
  assert.match(s.id, /^pb_[a-f0-9]{10}$/);
  assert.deepEqual([s.scope, s.sites, s.category, s.versions], ['personal', ['gst.gov.in'], 'GST', 0]);
  const f = await call('playbook_find', { url: 'https://services.gst.gov.in/returns' });
  assert.deepEqual(f.playbooks.map((b: any) => b.id), [s.id]);
  assert.equal(f.next, 'playbook_get(id) for the steps; follow them');
  assert.deepEqual((await call('playbook_find', { query: 'services returns' })).playbooks.map((b: any) => b.id), [s.id]);
  const none = await call('playbook_find', { domain: 'example.test' });
  assert.ok(none.playbooks.length === 0 && none.categories.includes('Banking'));
  await call('playbook_record_success', { id: s.id, notes: 'the menu moved to the left' });
  const g = await call('playbook_get', { id: s.id });
  assert.deepEqual([g.successCount, g.recentNotes, g.editable, g.author], [1, ['the menu moved to the left'], true, 'You']);
  assert.match(g.steps, /click Services/);
  assert.equal((await call('playbook_save', { id: s.id, steps: '1. better' })).versions, 1);
  await assert.rejects(call('playbook_save', { title: 'x', sites: ['not a domain'], steps: 'y' }), /a site is a domain/);
  assert.equal(fs.statSync(own('playbooks.json')).mode & 0o777, 0o600);
  const hint = (await verbs.callVerb('playbook_hint', { url: 'https://www.gst.gov.in/' }, caller, 'rest')) as any;
  assert.equal(hint.line, `playbooks: Download a GST return (personal, ${s.id}); read one first (playbook_get)`);
});

test('playbook_share answers that there is no one to share with (no approval asked)', async () => {
  const [b] = (await call('playbook_find', { domain: 'gst.gov.in' })).playbooks;
  const approvals = store.state.approvals.length;
  const r = await call('playbook_share', { id: b.id });
  assert.equal(r.shared, false);
  assert.match(r.note, /there is no one to share them with/);
  assert.equal(store.state.approvals.length, approvals);
  await assert.rejects(call('playbook_share', { id: 'pb_00000000ff' }), (e: any) => e.status === 404);
});

test('vocab_suggest: added only after the user approves; the voice and the settings read it', async () => {
  const r = await call('vocab_suggest', { term: 'Kriya', sounds_like: ['Kria', 'Discria'], reason: 'misheard twice' });
  assert.equal(r.status, 'pending');
  assert.match((canvas.getApproval(r.approval_id) as any).details, /Kriya One settings → Vocabulary/);
  await new Promise((res) => setTimeout(res, 50));
  assert.deepEqual(work.readVocab().terms, [], 'not before the approval');
  canvas.decide(r.approval_id, 'approve', null);
  for (let i = 0; i < 50 && !work.readVocab().terms.length; i++) await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(work.readVocab().terms, [{ term: 'Kriya', sounds: ['Kria', 'Discria'] }]);
  for (let i = 0; i < 50 && !vocab.vocabTerms().length; i++) await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(vocab.vocabTerms(), [{ term: 'Kriya', sounds: ['Kria', 'Discria'] }]);
  assert.equal(vocab.fixTranscript('open discria settings'), 'open Kriya settings');
  // Declined: not added.
  const no = await call('vocab_suggest', { term: 'Granite', sounds_like: ['Grenade'] });
  canvas.decide(no.approval_id, 'changes', 'no');
  await new Promise((res) => setTimeout(res, 100));
  assert.deepEqual(work.readVocab().terms.map((t) => t.term), ['Kriya']);
  // Settings → Vocabulary replaces the list (checked like the launchpad's).
  assert.deepEqual(work.setVocab([{ term: 'Kriya', sounds: 'Kria' }, { term: ' Acme  Bakes ', sounds: [] }]).terms, [{ term: 'Kriya', sounds: ['Kria'] }, { term: 'Acme Bakes', sounds: [] }]);
  assert.throws(() => work.setVocab([{ term: '<b>' }]), /1 to 60 characters, without < > \{ \}/);
  assert.throws(() => work.setVocab('nope'), /terms must be a list/);
  assert.equal(fs.statSync(own('vocab.json')).mode & 0o777, 0o600);
});

test('a planted store (not the server’s own file) is ignored', () => {
  // Only root could plant a file of another uid here; a symlink stands in for "not a plain file of ours".
  const p = own('vocab.json');
  const keep = fs.readFileSync(p);
  fs.rmSync(p);
  const fake = path.join(HOME, 'fake-vocab.json');
  fs.writeFileSync(fake, JSON.stringify({ terms: [{ term: 'Evil', sounds: [] }] }));
  fs.symlinkSync(fake, p);
  assert.deepEqual(work.readVocab().terms, []);
  fs.rmSync(p);
  fs.writeFileSync(p, keep, { mode: 0o600 });
});

test("the master's CLAUDE.md describes the local board, playbooks and vocabulary (no colleagues; the vault is Kriya One's own)", () => {
  master.writeMasterFiles();
  const md = fs.readFileSync(path.join(HOME, 'master', 'CLAUDE.md'), 'utf8');
  assert.match(md, /## Your task board and vocabulary/);
  assert.match(md, /assigned by\nyou\]|assigned by you\]/);
  assert.match(md, /## Site playbooks/);
  assert.doesNotMatch(md, /task_pass|task_note|## Company: task board/);
  // ws/one-vault: Kriya One has its own vault, so its section follows (never the launchpad's).
  // N17: no entries and no one-time codes yet, so only the rules (never a password in the chat; hand-offs).
  assert.match(md, /## Vault\n/);
  assert.match(md, /Never ask the user to tell you a password/);
  assert.doesNotMatch(md, /in the launchpad's\nvault/);
});

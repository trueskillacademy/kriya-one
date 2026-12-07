import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// CV1 (founder, 7 Dec): deleting canvas items and their files, with an approval (server/deletes.ts).
//   canvas_delete(item_id, delete_files) and files_delete(paths[]) are the master's only; both ALWAYS ask the user
//   first (an approval card with the folder, its file count, size and a short list) and delete exactly what the card
//   showed, when it is approved, and nothing else. Only inside the assistant's workspace (drafts, workspaces, uploads,
//   public); never memory, state, tool-data, .one, skills, the canvas store, nor through a symlink to outside.
//   What goes is moved to the trash (UPA_HOME/trash) for 7 days: Restore brings it back, the purge removes it after.
// Red team: no delete without approval; an approval for one item can't delete another; ../, symlinks and absolute
// paths into memory/state/tool-data refused; a worker can't call the verbs.

const HOME = tmpDir('kriya-deletes-');
process.env.UPA_HOME = HOME;
delete process.env.UPA_SESSION_USER;
const { store } = await import('../server/store.ts');
const { callVerb, VERBS } = await import('../server/verbs.ts');
const canvas = await import('../server/canvas.ts');
const del = await import('../server/deletes.ts');
store.load();

const master = { session: 'master', role: 'master', workerId: null } as const;
const worker = { session: 'w-1', role: 'worker', workerId: 'w1' } as const;
const verb = (name: string, args: Record<string, unknown> = {}) => callVerb(name, args, master as any, 'mcp') as Promise<any>;
const refused = async (name: string, args: Record<string, unknown>, re: RegExp) => {
  await assert.rejects(verb(name, args), (e: Error) => (assert.match(e.message, re), true));
};
const settle = () => new Promise((r) => setTimeout(r, 80));
const P = (...p: string[]) => path.join(HOME, ...p);

/** A folder of `n` small files (and a subfolder) with an index.html. */
function draft(rel: string, n = 3): string {
  const d = P(rel);
  fs.mkdirSync(path.join(d, 'img'), { recursive: true });
  fs.writeFileSync(path.join(d, 'index.html'), '<!doctype html><p>draft</p>');
  for (let i = 0; i < n; i++) fs.writeFileSync(path.join(d, 'img', `p${i}.txt`), 'x'.repeat(100));
  return d;
}
const memory = P('master', 'memory');
fs.mkdirSync(memory, { recursive: true });
fs.writeFileSync(path.join(memory, 'MEMORY.md'), '- keep me');
for (const d of ['state', 'tool-data/web-browser', '.one', 'skills/s1', 'workspaces', 'uploads', 'public']) fs.mkdirSync(P(d), { recursive: true });
fs.writeFileSync(P('tool-data', 'web-browser', 'cookies'), 'secret');
fs.writeFileSync(P('.one', 'one.json'), '{}');

test('the verbs are the master’s only: a worker (MCP or REST) is refused', async () => {
  for (const v of ['canvas_delete', 'files_delete']) {
    assert.deepEqual(VERBS[v]!.roles, ['master'], v);
    assert.ok(!VERBS[v]!.forTools, `${v} is not for tools`);
    for (const via of ['mcp', 'rest'] as const) {
      await assert.rejects(callVerb(v, { item_id: 'c1', delete_files: true, paths: [P('workspaces')] }, worker as any, via), (e: any) => (assert.equal(e.status, 403), true));
    }
  }
});

test('canvas_delete asks first: the card shows the title, folder, file count, size and files; nothing goes before approval', async () => {
  const src = draft('master/drafts/landing', 3);
  const item = canvas.showPage({ title: 'Landing page', folder: src });
  const r = await verb('canvas_delete', { item_id: item.item_id, delete_files: true });
  assert.equal(r.status, 'pending');
  assert.ok(r.approval_id);
  const a = canvas.getApproval(r.approval_id);
  assert.equal(a.status, 'pending');
  assert.match(a.title, /Landing page/);
  assert.match(a.details, new RegExp(src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(a.details, /4 files/);
  assert.match(a.details, /index\.html/);
  assert.match(a.details, /img\/p0\.txt/);
  assert.match(a.details, /7 days/);
  // Nothing went: the item, its stored versions and the folder are all there.
  assert.ok(store.state.canvas.items.some((i) => i.id === item.item_id));
  assert.ok(fs.existsSync(P('canvas', item.item_id)));
  assert.ok(fs.existsSync(path.join(src, 'index.html')));
  // The follow-up says it is still waiting.
  const w = await verb('canvas_delete', { item_id: item.item_id, delete_files: true, approval_id: r.approval_id });
  assert.equal(w.status, 'pending');

  canvas.decide(r.approval_id, 'approve', null);
  await settle();
  assert.ok(!store.state.canvas.items.some((i) => i.id === item.item_id), 'the item is gone');
  assert.ok(!fs.existsSync(P('canvas', item.item_id)), 'its stored versions are gone');
  assert.ok(!fs.existsSync(src), 'its source folder is gone');
  const done = await verb('canvas_delete', { item_id: item.item_id, delete_files: true, approval_id: r.approval_id });
  assert.equal(done.ok, true);
  assert.deepEqual(done.deleted.map((d: any) => d.path), [src]);
  assert.ok(done.trash_id);
  // In the trash, restorable.
  const t = del.trashList().find((x) => x.id === done.trash_id)!;
  assert.equal(t.title, 'Landing page');
  assert.ok(fs.existsSync(t.dir));
});

test('delete_files false keeps the folder; a request for changes deletes nothing', async () => {
  const src = draft('workspaces/keepme', 1);
  const item = canvas.showPage({ title: 'Keep files', folder: src });
  const no = await verb('canvas_delete', { item_id: item.item_id, delete_files: true });
  canvas.decide(no.approval_id, 'changes', 'not yet');
  await settle();
  assert.ok(store.state.canvas.items.some((i) => i.id === item.item_id));
  assert.ok(fs.existsSync(src));
  const r = await verb('canvas_delete', { item_id: item.item_id, delete_files: false });
  assert.doesNotMatch(canvas.getApproval(r.approval_id).details, /index\.html/);
  canvas.decide(r.approval_id, 'approve', null);
  await settle();
  assert.ok(!store.state.canvas.items.some((i) => i.id === item.item_id));
  assert.ok(fs.existsSync(path.join(src, 'index.html')), 'the files stay');
});

test('an approval for one item cannot delete another; an approval the agent asked for itself deletes nothing', async () => {
  const a = canvas.showPage({ title: 'Item A', folder: draft('master/drafts/a', 1) });
  const b = canvas.showPage({ title: 'Item B', folder: draft('master/drafts/b', 1) });
  const ra = await verb('canvas_delete', { item_id: a.item_id, delete_files: true });
  await refused('canvas_delete', { item_id: b.item_id, delete_files: true, approval_id: ra.approval_id }, /another/);
  await refused('canvas_delete', { item_id: a.item_id, delete_files: false, approval_id: ra.approval_id }, /another/);
  await refused('files_delete', { paths: [P('master', 'drafts', 'b')], approval_id: ra.approval_id }, /another/);
  // A request_approval "Delete Item B" the agent made itself, approved: B stays.
  const fake = await verb('request_approval', { title: 'Delete Item B and its files', item_id: b.item_id });
  canvas.decide(fake.approval_id, 'approve', null);
  await refused('canvas_delete', { item_id: b.item_id, delete_files: true, approval_id: fake.approval_id }, /no delete waits/);
  await settle();
  assert.ok(store.state.canvas.items.some((i) => i.id === b.item_id));
  assert.ok(fs.existsSync(P('master', 'drafts', 'b', 'index.html')));
  // A's approval deletes A only.
  canvas.decide(ra.approval_id, 'approve', null);
  await settle();
  assert.ok(!store.state.canvas.items.some((i) => i.id === a.item_id));
  assert.ok(store.state.canvas.items.some((i) => i.id === b.item_id));
  assert.ok(!fs.existsSync(P('master', 'drafts', 'a')));
  assert.ok(fs.existsSync(P('master', 'drafts', 'b', 'index.html')));
});

test('files_delete refuses everything outside the workspace: ../, symlinks, absolute paths into memory/state/tool-data', async () => {
  fs.mkdirSync(P('workspaces', 'proj'), { recursive: true });
  fs.symlinkSync(memory, P('workspaces', 'proj', 'mem-link'));
  fs.symlinkSync(P('master'), P('workspaces', 'master-link'));
  const bad: [string, RegExp][] = [
    [`${P('workspaces')}/../master/memory`, /\.\./],
    [`${P('master', 'drafts')}/../memory/MEMORY.md`, /\.\./],
    [memory, /outside|protected/],
    [path.join(memory, 'MEMORY.md'), /outside|protected/],
    [P('state'), /outside|protected/],
    [P('state', 'state.json'), /outside|protected/],
    [P('tool-data', 'web-browser'), /outside|protected/],
    [P('.one', 'one.json'), /outside|protected/],
    [P('skills', 's1'), /outside|protected/],
    [P('canvas'), /outside|protected/],
    [P('master'), /outside|protected/],
    [HOME, /outside|protected/],
    ['/etc/passwd', /outside|protected/],
    ['workspaces/proj', /absolute/],
    [P('workspaces'), /workspace folder itself/],
    [P('master', 'drafts'), /workspace folder itself/],
    [P('workspaces', 'proj', 'mem-link'), /symlink|outside/],
    [P('workspaces', 'master-link', 'memory'), /symlink|outside/],
    [P('workspaces', 'nope'), /no such/],
  ];
  for (const [p, re] of bad) await refused('files_delete', { paths: [p] }, re);
  // One bad path refuses the whole request: nothing is asked.
  fs.mkdirSync(P('workspaces', 'ok1'), { recursive: true });
  const before = store.state.approvals.length;
  await refused('files_delete', { paths: [P('workspaces', 'ok1'), memory] }, /outside|protected/);
  assert.equal(store.state.approvals.length, before, 'no approval was asked');
  assert.ok(fs.existsSync(path.join(memory, 'MEMORY.md')));
  assert.ok(fs.existsSync(P('tool-data', 'web-browser', 'cookies')));
  assert.ok(fs.existsSync(P('.one', 'one.json')));
});

test('canvas_delete keeps a source outside the workspace (and says so), deleting only the item', async () => {
  const outside = tmpDir('kriya-deletes-outside-');
  fs.writeFileSync(path.join(outside, 'index.html'), '<p>outside</p>');
  const item = canvas.showPage({ title: 'Outside page', folder: outside });
  const r = await verb('canvas_delete', { item_id: item.item_id, delete_files: true });
  assert.match(canvas.getApproval(r.approval_id).details, /kept/i);
  canvas.decide(r.approval_id, 'approve', null);
  await settle();
  assert.ok(!store.state.canvas.items.some((i) => i.id === item.item_id));
  assert.ok(fs.existsSync(path.join(outside, 'index.html')));
});

test('a target swapped for a symlink after the card was shown is not deleted', async () => {
  const d = draft('workspaces/swap', 1);
  const r = await verb('files_delete', { paths: [d] });
  fs.rmSync(d, { recursive: true });
  fs.symlinkSync(memory, d);
  canvas.decide(r.approval_id, 'approve', null);
  await settle();
  const res = await verb('files_delete', { paths: [d], approval_id: r.approval_id });
  assert.equal(res.deleted.length, 0);
  assert.equal(res.skipped.length, 1);
  assert.ok(fs.existsSync(path.join(memory, 'MEMORY.md')), 'memory is untouched');
  fs.unlinkSync(d);
});

test('files_delete: the card lists each path; an unticked one stays', async () => {
  const x = draft('uploads/x', 1);
  const y = draft('public/y', 2);
  const r = await verb('files_delete', { paths: [x, y] });
  const a = canvas.getApproval(r.approval_id);
  assert.deepEqual(a.list!.map((l) => l.label), [x, y]);
  assert.match(a.list![1]!.detail!, /3 files/);
  canvas.decide(r.approval_id, 'approve', null, false, undefined, [1]);
  await settle();
  assert.ok(!fs.existsSync(x));
  assert.ok(fs.existsSync(path.join(y, 'index.html')));
  // Same paths in another order is the same request; another set is not.
  const res = await verb('files_delete', { paths: [y, x], approval_id: r.approval_id });
  assert.deepEqual(res.deleted.map((d: any) => d.path), [x]);
  await refused('files_delete', { paths: [y], approval_id: r.approval_id }, /another/);
});

test('restore brings an item and its files back; it refuses when something is in the way', async () => {
  const src = draft('master/drafts/restore-me', 2);
  const item = canvas.showPage({ title: 'Restore me', folder: src });
  const r = await verb('canvas_delete', { item_id: item.item_id, delete_files: true });
  canvas.decide(r.approval_id, 'approve', null);
  await settle();
  const t = del.trashList().find((x) => x.title === 'Restore me')!;
  assert.ok(t);
  assert.ok(Date.parse(t.purgeAt) - Date.parse(t.deletedAt) === 7 * 86_400_000);
  const back = del.restore(t.id);
  assert.equal(back.ok, true);
  assert.ok(store.state.canvas.items.some((i) => i.id === item.item_id && !i.closed));
  assert.ok(fs.existsSync(path.join(src, 'index.html')));
  assert.ok(fs.existsSync(P('canvas', item.item_id, 'v1', 'index.html')));
  assert.ok(!del.trashList().some((x) => x.id === t.id));
  // Delete again (from the panel this time), make the folder again, and restore: refused, nothing overwritten.
  const g = await del.deleteFromPanel(item.item_id, true);
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, 'new.txt'), 'new');
  assert.throws(() => del.restore(g.trash_id!), /already/);
  assert.ok(fs.existsSync(path.join(src, 'new.txt')));
});

test('the trash is purged after 7 days', async () => {
  const d = draft('workspaces/old', 1);
  const r = await verb('files_delete', { paths: [d] });
  canvas.decide(r.approval_id, 'approve', null);
  await settle();
  const t = del.trashList().find((x) => x.paths.includes(d))!;
  assert.ok(fs.existsSync(t.dir));
  assert.equal(del.purgeTrash(Date.now() + 6 * 86_400_000).length, 0);
  assert.ok(fs.existsSync(t.dir));
  assert.ok(del.purgeTrash(Date.now() + 7 * 86_400_000 + 1000).includes(t.id));
  assert.ok(!fs.existsSync(t.dir));
  assert.ok(!del.trashList().some((x) => x.id === t.id));
});

test('UPA_DELETE_ALLOW adds a folder the user allowed, never a protected one', async () => {
  const shared = tmpDir('kriya-deletes-shared-');
  fs.mkdirSync(path.join(shared, 'Inbox', 'old'), { recursive: true });
  process.env.UPA_DELETE_ALLOW = `${shared}:${P('state')}:${memory}:${HOME}:/`;
  try {
    assert.deepEqual(del.deleteRoots().filter((r) => r.label === 'allowed by you').map((r) => r.path), [shared]);
    assert.equal(del.checkTarget(path.join(shared, 'Inbox', 'old')).root, shared);
    assert.throws(() => del.checkTarget(P('state', 'state.json')), /protected|outside/);
    assert.throws(() => del.checkTarget(path.join(memory, 'MEMORY.md')), /protected|outside/);
  } finally {
    delete process.env.UPA_DELETE_ALLOW;
  }
  assert.throws(() => del.checkTarget(path.join(shared, 'Inbox', 'old')), /outside/);
});

test('the protected-path list names memory, state, tool-data, .one, skills, the canvas store and the trash', () => {
  const prot = del.protectedPaths();
  for (const p of [memory, P('state'), P('tool-data'), P('.one'), P('skills'), P('canvas'), P('trash'), P('master'), HOME]) assert.ok(prot.includes(p), p);
  assert.deepEqual(del.deleteRoots().map((r) => r.path).sort(), [P('master', 'drafts'), P('public'), P('uploads'), P('workspaces')].sort());
});

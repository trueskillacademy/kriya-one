import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmpDir } from './harness.ts';

// HY1, Kriya One's side: the owner approves lines of the list they were shown, once; what goes to the machine is what
// it said for that list; and which workers may still need their files. (What the machine refuses: host/leftovers_test.go.)

const root = tmpDir('kriya-hy1-');
process.env.HOSTS_ROOT = root;
const state = path.join(root, '_launchpad');
const shared = path.join(root, 'shared');
fs.mkdirSync(state, { recursive: true });
const mk = (id: string) => ({ id, label: id, owner: 'u1', users: [], keyHash: 'sha256:x', createdAt: '2026-12-01T10:00:00.000Z', revokedAt: null, sudo: false, info: { version: '0.5.11', hostname: id, os: 'linux', arch: 'arm64', user: 'a', home: '/home/a', exe: '', root: '/home/a/k', stateRoot: '/home/a/.kriya-host/jobs', url: 'https://kriya.example/' }, caps: { jobs: ['claude', 'task'] }, lastSeen: null });
fs.writeFileSync(path.join(state, 'host-machines.json'), JSON.stringify({ machines: [mk('box'), mk('two')], codes: [] }));

const { paths } = await import('../server/hosts/config.ts');
const w = (id: string, o: Record<string, unknown>) => {
  const folder = path.join(shared, id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'REPORT.md'), 'x');
  return { id, agent: 'a', approvalId: '', name: `job ${id}`, machine: 'box', folder, remoteFolder: `/home/a/k/${id}`, status: 'done', progress: [], pending: [], briefSent: true, finishedAt: '2026-12-01T10:00:00.000Z', createdAt: '2026-12-01T09:00:00.000Z', ...o };
};
const workers = [
  w('hwdone1', {}), w('hwfail1', { status: 'failed' }), w('hwstall', { status: 'stalled' }), w('hwwork1', { status: 'working', finishedAt: null }), w('hwidle1', { status: 'idle', finishedAt: null }), w('hwqueue', { status: 'queued', finishedAt: null }),
  w('hwstop1', { status: 'stopped' }), w('hwstop2', { status: 'stopped', pending: ['a message it never got'] }), w('hwtask1', { kind: 'task' }), w('hwtask2', { kind: 'task', reportDue: { status: 'done', text: 'x', at: 'x' } }), w('hwtask3', { kind: 'task' }), w('hwtask4', { kind: 'task' }),
  w('hwother', { machine: 'two' }),
];
fs.rmSync(path.join(shared, 'hwtask4'), { recursive: true });
fs.writeFileSync(paths.hostWorkers, JSON.stringify({ workers, relays: [{ id: 'e_1', agent: 'a', worker: 'hwtask3', status: 'done', from: '', text: '', ts: '', tries: 0, next: Date.now() + 1e9 }], usedApprovals: [] }));
const hw = await import('../server/hosts/hostworkers.ts');
hw.load();
const left = await import('../server/hosts/leftovers.ts');

const item = (n: number, o: Record<string, unknown> = {}) => ({ id: `folder-${String(n).repeat(16)}`, kind: 'folder', path: `/home/a/k/old${n}`, name: 'old', bytes: 5, files: 1, lastUsed: '2026-12-01T10:00:00Z', why: 'ended', print: String(n).repeat(32), ...o });
let answer: any = { items: [item(1), item(2)], kept: [], trash: [], disk: { total: 10, avail: 5 } };
let clock = Date.now();
const calls: any[] = [];
left.configure({ now: () => clock, call: async (id, op, args: any) => {
  calls.push({ id, op, args });
  if (answer instanceof Error) throw answer;
  return args.action === 'list' ? answer : { results: (args.items ?? args.ids).map((x: any) => ({ id: x.id ?? x, ok: true })), trash: [] };
} });

test('which workers still need their files', () => {
  assert.deepEqual(Object.fromEntries(hw.leftoverWorkers('box').map((x) => [x.job, x.state])), {
    hwdone1: 'resumable', hwfail1: 'resumable', hwstall: 'resumable', hwwork1: 'running', hwidle1: 'running', hwqueue: 'running',
    hwstop1: 'ended', hwstop2: 'resumable', hwtask1: 'ended', hwtask2: 'due', hwtask3: 'due', hwtask4: 'nocopy',
  });
  assert.deepEqual(hw.leftoverWorkers('two').map((x) => x.job), ['hwother']);
});

test('looking changes nothing and shows no fingerprint; the machine is told about the workers', async () => {
  const l = await left.list('box');
  assert.deepEqual(calls.map((c) => c.args.action), ['list']);
  assert.equal(calls[0].args.workers.length, 12);
  assert.equal(l.items.length, 2);
  assert.ok(!JSON.stringify(l).includes('1'.repeat(32)));
});

test('only lines of the list that was shown, once, in time, for that machine; nothing else from the request is used', async () => {
  const no = async (b: any, id = 'box') => {
    const n = calls.length;
    await assert.rejects(left.remove('cli', id, b), (e: any) => e.status === 409 || e.status === 400);
    assert.equal(calls.length, n, 'the machine was asked');
  };
  let l = await left.list('box');
  const id = l.items[0]!.id;
  for (const b of [null, {}, { items: [id] }, { list: 'x', items: [id] }, { list: l.list }, { list: l.list, items: [] }, { list: l.list, items: [id, id] }, { list: l.list, items: [`folder-${'9'.repeat(16)}`] }, { list: l.list, items: [{ id, path: '/' }] }]) await no(b);
  await no({ list: l.list, items: [id] }, 'two');
  await left.remove('cli', 'box', { list: l.list, items: [id], path: '/home/a', workers: [] } as any);
  const c = calls.at(-1);
  assert.deepEqual(c.args.items, [{ id, path: '/home/a/k/old1', print: '1'.repeat(32) }]);
  assert.equal(c.args.workers.length, 12, 'the workers as they are now');
  await no({ list: l.list, items: [l.items[1]!.id] }); // used up
  l = await left.list('box');
  const newer = await left.list('box');
  await no({ list: l.list, items: [id] }); // a newer list was shown
  clock += 31 * 60_000;
  await no({ list: newer.list, items: [id] }); // too old
});

test('what a machine sends is cleaned: an odd path is not offered; a kept worker that can be continued is named', async () => {
  answer = { items: [item(1, { path: '/home/a/k/x\n/home' }), item(2, { kind: 'root' }), item(3, { print: 'x' }), item(4, { id: '../x' }), item(5)], kept: [item(6, { path: '/home/a/k/hwdone1', why: 'the worker x can still be continued' }), item(7, { path: '/home/a/.kriya-host/jobs/hwfail1', why: 'the worker y can still be continued' }), item(8, { path: '/home/a/k/hwwork1', why: 'the worker z is running' })], trash: [{ id: '../../x', kind: 'folder' }] };
  const l = await left.list('box');
  assert.deepEqual(l.items.map((x) => x.path), ['/home/a/k/old5']);
  assert.deepEqual(l.kept.map((x) => x.worker), ['hwdone1', 'hwfail1', undefined]);
  assert.deepEqual(l.trash, []);
});

test('the trash: only its own ids; an older Kriya Host says to update; an unknown machine', async () => {
  await assert.rejects(left.trash('cli', 'box', 'purge', { items: ['../x'] }));
  await left.trash('cli', 'box', 'restore', { items: ['a'.repeat(24)] });
  assert.deepEqual(calls.at(-1).args, { action: 'restore', ids: ['a'.repeat(24)] });
  answer = new Error('unknown call "leftovers"');
  await assert.rejects(left.list('box'), (e: any) => e.status === 409 && /older Kriya Host/.test(e.message));
  await assert.rejects(left.list('nope'), (e: any) => e.status === 404);
});

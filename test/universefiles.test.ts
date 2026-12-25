import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// The files of Kriya Universe's apps (server/universefiles.ts) over real HTTP.
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upa-unifiles-')));
const SHARED = path.join(HOME, 'person');
const OUT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upa-unifiles-out-')));
Object.assign(process.env, { UPA_HOME: path.join(HOME, 'upa'), UPA_FILE_ROOTS: SHARED });
fs.mkdirSync(path.join(SHARED, 'deep', 'er'), { recursive: true });
const { route, resolve, opensOf } = await import('../server/universefiles.ts');

let base = '';
const server = http.createServer((req, res) => void route(req, res, new URL(req.url!, 'http://x'), new URL(req.url!, 'http://x').searchParams.get('app')!));
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/universe/files/`;
});
after(() => {
  server.close();
  for (const d of [HOME, OUT]) fs.rmSync(d, { recursive: true, force: true });
});
async function call(what: string, q: Record<string, string>, body?: string) {
  const r = await fetch(`${base}${what}?${new URLSearchParams({ app: 'sheet', ...q })}`, { method: 'POST', body: body ?? null });
  const text = await r.text();
  return { status: r.status, text, meta: JSON.parse(decodeURIComponent(r.headers.get('x-universe-meta') ?? '%7B%7D')), code: r.ok ? '' : JSON.parse(text).code };
}
const put = (name: string, text: string, dir = SHARED) => (fs.writeFileSync(path.join(dir, name), text), path.join(dir, name));

test('read, write with the stamp, first copy kept once', async () => {
  assert.deepEqual(opensOf('sheet'), ['xlsx', 'csv']);
  const f = put('a.csv', 'one');
  fs.chmodSync(f, 0o640);
  const r = await call('read', { path: f });
  assert.equal(r.text, 'one');
  assert.deepEqual([r.meta.name, r.meta.first], ['a.csv', false]);
  const w = await call('write', { path: f, stamp: r.meta.stamp }, 'two');
  assert.equal(w.status, 200);
  assert.equal((await call('write', { path: f, stamp: w.meta.stamp }, 'three')).status, 200);
  assert.equal(fs.readFileSync(f, 'utf8'), 'three');
  assert.equal(fs.statSync(f).mode & 0o777, 0o640);
  const first = await call('first', { path: f });
  assert.equal(first.text, 'one');
  assert.equal(first.meta.stamp, (await call('read', { path: f })).meta.stamp);
  assert.deepEqual(fs.readdirSync(SHARED).filter((n) => n.endsWith('.part')), []);
});

test('changed by another program: nothing is written', async () => {
  const f = put('b.csv', 'one');
  const { meta } = await call('read', { path: f });
  put('b.csv', 'theirs');
  const w = await call('write', { path: f, stamp: meta.stamp }, 'mine');
  assert.deepEqual([w.status, w.code], [409, 'changed']);
  assert.equal(fs.readFileSync(f, 'utf8'), 'theirs');
  fs.rmSync(f);
  assert.notEqual((await call('write', { path: f, stamp: meta.stamp }, 'mine')).status, 200);
  assert.ok(!fs.existsSync(f));
  // Two at once from the same version: one wins.
  const g = put('c.csv', 'one');
  const { stamp } = (await call('read', { path: g })).meta;
  const both = await Promise.all(['x', 'y'].map((t) => call('write', { path: g, stamp }, t)));
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
});

test('only allowed files, of the app’s kinds, that were read before', async () => {
  const outside = put('secret.csv', 's', OUT);
  assert.equal((await call('read', { path: outside })).code, 'not_allowed');
  fs.symlinkSync(outside, path.join(SHARED, 'link.csv'));
  assert.equal((await call('read', { path: path.join(SHARED, 'link.csv') })).code, 'not_allowed');
  assert.equal((await call('read', { path: `${SHARED}/../../${path.basename(OUT)}/secret.csv` })).code, 'not_allowed');
  assert.equal((await call('read', { path: put('notes.txt', 'x') })).code, 'kind');
  fs.mkdirSync(path.join(process.env.UPA_HOME!, 'state'), { recursive: true });
  assert.equal((await call('read', { path: put('t.csv', 'x', path.join(process.env.UPA_HOME!, 'state')) })).code, 'not_allowed');
  assert.equal((await call('read', { path: 'a.csv' })).code, 'bad_request');
  assert.equal((await call('read', { path: path.join(SHARED, 'none.csv') })).code, 'no_file');
  const f = put('unread.csv', 'x');
  assert.equal((await call('write', { path: f, stamp: 'x' }, 'y')).code, 'not_open');
  assert.equal((await call('first', { path: f })).code, 'not_open');
  assert.equal((await call('read', { path: f, app: '../sheet' })).code, 'kind');
  const { meta } = await call('read', { path: f });
  assert.equal((await call('write', { path: f, stamp: meta.stamp }, '')).code, 'bad_request');
  assert.equal(fs.readFileSync(f, 'utf8'), 'x');
});

test('create never writes over a file and stays in its folder', async () => {
  const a = await call('create', { name: '../../x/Plan.csv' }, '1');
  const b = await call('create', { name: 'Plan.csv' }, '2');
  assert.deepEqual([a.meta.name, b.meta.name], ['Plan.csv', 'Plan 2.csv']);
  assert.equal(path.dirname(a.meta.path), path.dirname(b.meta.path));
  assert.equal(fs.readFileSync(a.meta.path, 'utf8'), '1');
  assert.equal((await call('write', { path: b.meta.path, stamp: b.meta.stamp }, '3')).status, 200);
  assert.equal((await call('create', { name: 'Plan.pdf' }, '%PDF-')).status, 200);
  assert.equal((await call('create', { name: 'run.sh' }, 'x')).code, 'kind');
});

test('bytes that are not what the name says are never written', async () => {
  const f = put('book.xlsx', 'PK\x03\x04old');
  const { meta } = await call('read', { path: f });
  assert.equal((await call('write', { path: f, stamp: meta.stamp }, 'a,b\n1,2\n')).code, 'kind');
  assert.equal(fs.readFileSync(f, 'latin1'), 'PK\x03\x04old');
  assert.equal((await call('create', { name: 'x.pdf' }, 'nope')).code, 'kind');
});

test('resolve: a path or a name, the newest one, nothing outside', async () => {
  const deep = put('Budget 2026.xlsx', 'x', path.join(SHARED, 'deep', 'er'));
  assert.deepEqual(await resolve('budget 2026.xlsx'), { path: deep, name: 'Budget 2026.xlsx' });
  assert.equal((await resolve('Budget 2026'))?.path, deep);
  assert.equal((await resolve(deep))?.path, deep);
  const newer = put('Budget 2026.xlsx', 'y');
  fs.utimesSync(deep, 1, 1);
  assert.equal((await resolve('Budget 2026.xlsx'))?.path, newer);
  for (const no of ['', 'link.csv', 'secret.csv', path.join(OUT, 'secret.csv'), 'notes.txt', '../a\0.csv']) assert.equal(await resolve(no), null, no);
});

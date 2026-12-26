import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// The OS view's Files on the server (server/osfiles.ts) over real HTTP: places, lists, search, bytes, and linking a
// folder through the same shares as Settings. Hostile paths and names; the Windows and Mac rules as pure functions.
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'upa-osfiles-')));
const HOME = path.join(T, 'me');
const OTHER = path.join(T, 'other');
const UPA = path.join(HOME, 'Kriya', 'agent');
const SHARED = path.join(HOME, 'Kriya', 'shared');
for (const d of [HOME, OTHER, UPA, SHARED, path.join(UPA, 'state'), path.join(HOME, '.ssh'), path.join(HOME, 'Projects', 'deep'), path.join(HOME, 'Photos'), path.join(OTHER, 'secret')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(HOME, '.ssh', 'id_ed25519'), 'KEY');
fs.writeFileSync(path.join(UPA, 'state', 'state.json'), '{"token":"x"}');
fs.writeFileSync(path.join(OTHER, 'secret', 'diary.txt'), 'theirs');
Object.assign(process.env, { HOME, USERPROFILE: HOME, UPA_HOME: UPA, UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, KRIYA_RUNTIME: 'native', KRIYA_DIR: path.join(HOME, 'Kriya') });
const { route, linkRefusal, within, badName, mayWrite, kindOf } = await import('../server/osfiles.ts');
const shares = await import('../server/oneshares.ts');
const { config } = await import('../server/config.ts');
let saved: any[] = [];
shares.init({ readShares: () => saved, writeShares: (l) => void (saved = l) });

const json = (res: http.ServerResponse, status: number, body: unknown) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
const readJson = (req: http.IncomingMessage) => new Promise<any>((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b ? JSON.parse(b) : {})); });
const server = http.createServer((req, res) => void route(req, res, new URL(req.url!, 'http://x'), null, json, readJson));
let base = '';
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/os/files/`;
});
after(() => {
  server.close();
  fs.rmSync(T, { recursive: true, force: true });
});
async function get(what: string, q: Record<string, unknown> = {}) {
  const u = new URLSearchParams(Object.fromEntries(Object.entries(q).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])));
  const r = await fetch(`${base}${what}?${u}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const body = r.headers.get('content-type')?.includes('json') ? JSON.parse(buf.toString()) : buf;
  return { status: r.status, body, headers: r.headers };
}
async function post(what: string, b: unknown) {
  const r = await fetch(base + what, { method: 'POST', body: JSON.stringify(b) });
  return { status: r.status, body: await r.json() };
}
const put = (p: string, t = 'x') => (fs.mkdirSync(path.dirname(p), { recursive: true }), fs.writeFileSync(p, t), p);

test('places: the shared folder; lists without hidden files; kinds', async () => {
  put(path.join(SHARED, 'Plan.docx'));
  put(path.join(SHARED, 'b.csv'));
  put(path.join(SHARED, '.hidden'));
  fs.mkdirSync(path.join(SHARED, 'Folder 2'), { recursive: true });
  const p = await get('places');
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.places.map((x: any) => x.id), ['shared']);
  assert.equal(p.body.link.can, true);
  const l = await get('list', { place: 'shared' });
  assert.deepEqual(l.body.items.map((x: any) => [x.name, x.kind]), [['Folder 2', 'folder'], ['b.csv', 'sheets'], ['Plan.docx', 'document']]);
  assert.deepEqual(['a.PPTX', 'x.svg', 'y.html', 'z.mp4', 'w.weird'].map(kindOf), ['presentation', 'picture', 'text', 'video', 'other']);
});

test('hostile names never leave the place', async () => {
  put(path.join(SHARED, 'ok.txt'), 'fine');
  for (const name of ['..', '.', '../me/.ssh/id_ed25519', '/etc/passwd', 'a/b', 'a\\b', 'x\0y', '', '%2e%2e', 'ok.txt/..']) {
    const r = await get('raw', { place: 'shared', dir: [], name });
    assert.ok(r.status >= 400, `${JSON.stringify(name)} → ${r.status}`);
  }
  for (const dir of [['..'], ['..', '..'], ['/'], 'not json', { a: 1 }, Array(100).fill('a')]) {
    const r = await get('list', { place: 'shared', dir });
    assert.ok(r.status >= 400, `${JSON.stringify(dir)} → ${r.status}`);
  }
  // A place the page made up, or a share that went.
  assert.equal((await get('list', { place: 's:nope' })).status, 404);
  assert.equal((await get('list', { place: '/' })).status, 404);
  assert.equal((await get('raw', { place: 'shared', dir: [], name: 'ok.txt' })).body.toString(), 'fine');
});

test('a symlink out of the place is shown as such and never followed; a symlink inside is fine', async () => {
  put(path.join(SHARED, 'ok.txt'), 'fine');
  fs.symlinkSync(path.join(HOME, '.ssh'), path.join(SHARED, 'keys'));
  fs.symlinkSync(path.join(OTHER, 'secret', 'diary.txt'), path.join(SHARED, 'diary.txt'));
  fs.symlinkSync(path.join(SHARED, 'ok.txt'), path.join(SHARED, 'same.txt'));
  const l = await get('list', { place: 'shared' });
  const kinds = Object.fromEntries(l.body.items.map((x: any) => [x.name, x.kind]));
  assert.equal(kinds.keys, 'outside');
  assert.equal(kinds['diary.txt'], 'outside');
  assert.equal(kinds['same.txt'], 'text');
  assert.equal((await get('list', { place: 'shared', dir: ['keys'] })).body.code, 'outside');
  assert.equal((await get('raw', { place: 'shared', dir: ['keys'], name: 'id_ed25519' })).body.code, 'outside');
  assert.equal((await get('raw', { place: 'shared', dir: [], name: 'diary.txt' })).body.code, 'outside');
  assert.equal((await get('raw', { place: 'shared', dir: [], name: 'same.txt' })).body.toString(), 'fine');
  const f = await get('find', { place: 'shared', q: 'diary' });
  assert.deepEqual(f.body.hits, []);
});

test('raw: bytes only, never a page: an HTML or SVG file runs nothing even opened directly', async () => {
  put(path.join(SHARED, 'evil.html'), '<script>parent.alert(1)</script>');
  put(path.join(SHARED, 'evil.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  for (const name of ['evil.html', 'evil.svg']) {
    const r = await get('raw', { place: 'shared', name });
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assert.equal(r.headers.get('content-disposition'), 'attachment');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(r.headers.get('content-security-policy')!, /^sandbox/);
    assert.equal(JSON.parse(decodeURIComponent(r.headers.get('x-os-meta')!)).name, name);
  }
});

test('a file that vanishes: a plain answer, and the list goes on', async () => {
  const f = put(path.join(SHARED, 'soon gone.txt'));
  fs.rmSync(f);
  const r = await get('raw', { place: 'shared', name: 'soon gone.txt' });
  assert.deepEqual([r.status, r.body.code], [404, 'gone']);
  assert.match(r.body.error, /not there any more/);
});

test('a folder with 5,000 files: in pages of 500, in name order; search is bounded', async () => {
  const big = path.join(SHARED, 'big');
  fs.mkdirSync(big);
  for (let i = 0; i < 5000; i++) fs.writeFileSync(path.join(big, `file ${i}.txt`), '');
  const t0 = Date.now();
  const a = await get('list', { place: 'shared', dir: ['big'] });
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  assert.equal(a.body.total, 5000);
  assert.equal(a.body.items.length, 500);
  assert.equal(a.body.more, true);
  assert.deepEqual(a.body.items.slice(0, 3).map((x: any) => x.name), ['file 0.txt', 'file 1.txt', 'file 2.txt']);
  const last = await get('list', { place: 'shared', dir: ['big'], from: '4500' });
  assert.equal(last.body.items.at(-1).name, 'file 4999.txt');
  assert.equal(last.body.more, false);
  const f = await get('find', { place: 'shared', q: 'FILE 49' });
  assert.ok(f.body.hits.length >= 100);
  assert.ok(f.body.hits.length <= 200);
  assert.deepEqual(f.body.hits[0].dir, ['big']);
  const accent = put(path.join(SHARED, 'Café menü.pdf'));
  assert.deepEqual((await get('find', { place: 'shared', q: 'cafe MENU' })).body.hits.map((x: any) => x.name), [path.basename(accent)]);
});

test('link a folder in two steps through the same shares as Settings; badge; unlink', async () => {
  const b = await get('browse');
  const names = b.body.folders.map((x: any) => x.name);
  assert.ok(names.includes('Projects') && names.includes('Photos'), names.join());
  assert.ok(!names.includes('.ssh') && !names.includes('Kriya'), names.join());
  const proj = b.body.folders.find((x: any) => x.name === 'Projects');
  assert.equal(proj.why, null);
  // Step 2 with a made-up ticket or a free path: refused.
  assert.equal((await post('link', { ticket: 'made-up', mode: 'ro' })).status, 410);
  assert.equal((await post('link', { path: HOME, mode: 'ro' })).status, 410);
  assert.equal((await post('link', { ticket: proj.ticket, mode: 'all' })).status, 400);
  const l = await post('link', { ticket: proj.ticket, mode: 'ro' });
  assert.equal(l.status, 200, JSON.stringify(l.body));
  // Today's Settings card reads the same list (GET /api/one/shares → listShares) and the same file roots.
  assert.deepEqual(shares.listShares().map((s) => [s.name, s.mode, s.host]), [['Projects', 'ro', path.join(HOME, 'Projects')]]);
  assert.ok(config.fileRoots.includes(path.join(HOME, 'Projects')));
  const p = await get('places');
  assert.deepEqual(p.body.places.map((x: any) => [x.id, x.kind, x.mode]), [['shared', 'here', 'rw'], ['s:Projects', 'linked', 'ro']]);
  assert.equal((await get('browse')).body.folders.find((x: any) => x.name === 'Projects').linked, 'Projects');
  assert.equal((await post('link', { ticket: (await get('browse')).body.folders.find((x: any) => x.name === 'Projects').ticket, mode: 'rw' })).status, 409);
  put(path.join(HOME, 'Projects', 'deep', 'notes.md'), '# hi');
  assert.deepEqual((await get('list', { place: 's:Projects', dir: ['deep'] })).body.items.map((x: any) => x.name), ['notes.md']);
  // Unlinked here: gone from Settings too, and nothing in it can be read any more.
  assert.equal((await post('unlink', { place: 's:Projects' })).status, 200);
  assert.deepEqual(shares.listShares(), []);
  assert.ok(!config.fileRoots.includes(path.join(HOME, 'Projects')));
  assert.equal((await get('list', { place: 's:Projects' })).status, 404);
  assert.equal((await post('unlink', { place: 'shared' })).status, 400);
});

test('what the system dialog gave: every check before a ticket; protected folders refused in a plain sentence', async () => {
  const c = await post('check', { path: path.join(HOME, 'Photos', '..', 'Photos') });
  assert.equal(c.body.folder.why, null);
  assert.equal(c.body.folder.path, path.join(HOME, 'Photos'));
  fs.symlinkSync(path.join(HOME, '.ssh'), path.join(HOME, 'innocent'));
  const cases: [string, RegExp][] = [
    [path.join(HOME, 'innocent'), /sign-ins or keys/],
    [path.join(HOME, '.ssh'), /sign-ins or keys/],
    [HOME, /whole home folder/],
    [UPA, /Kriya’s own/],
    [path.join(UPA, 'state'), /Kriya’s own/],
    [path.join(HOME, 'Kriya'), /Kriya’s own/],
    ['/etc', /system folders/],
    ['/', /whole drive/],
    [OTHER, /system folders|another person/],
  ];
  for (const [p, why] of cases) {
    const r = await post('check', { path: p });
    assert.match(r.body.folder.why, why, p);
    const l = await post('link', { ticket: r.body.folder.ticket, mode: 'ro' });
    assert.equal(l.status, 403, p);
    assert.match(l.body.error, why);
  }
  assert.deepEqual(shares.listShares(), []);
  for (const bad of ['relative/path', '', 42, 'x\0y', path.join(HOME, 'nope')]) assert.ok((await post('check', { path: bad })).status >= 400, String(bad));
  // Browsing into a protected folder is refused too.
  const other = await post('check', { path: OTHER });
  assert.equal((await get('browse', { at: other.body.folder.ticket })).status, 403);
});

test('Files writes nothing: no route for it, and a Look only share refuses every write after .. and symlinks', async () => {
  for (const w of ['write', 'save', 'delete', 'rename', 'create']) assert.equal((await post(w, { place: 'shared', name: 'x' })).status, 404);
  const proj = (await get('browse')).body.folders.find((x: any) => x.name === 'Projects');
  await post('link', { ticket: proj.ticket, mode: 'ro' });
  const inRo = path.join(HOME, 'Projects', 'deep', 'notes.md');
  assert.equal(mayWrite(inRo).ok, false);
  assert.equal(mayWrite(path.join(HOME, 'Projects', 'new', 'file.txt')).ok, false);
  assert.equal(mayWrite(path.join(SHARED, '..', '..', 'Projects', 'deep', 'notes.md')).ok, false);
  fs.symlinkSync(path.join(HOME, 'Projects'), path.join(SHARED, 'via'));
  assert.equal(mayWrite(path.join(SHARED, 'via', 'deep', 'notes.md')).ok, false);
  assert.equal(mayWrite(path.join(SHARED, 'via', 'brand new.txt')).ok, false);
  assert.equal(mayWrite(path.join(SHARED, 'ok.txt')).ok, true);
  assert.equal(mayWrite(path.join(HOME, '.ssh', 'id_ed25519')).ok, false);
  // VS Code would edit it: such a folder is not among its folders, nor what is in it; one that may be changed is.
  const vscode = await import('../server/vscode.ts');
  const photos = (await get('browse')).body.folders.find((x: any) => x.name === 'Photos');
  await post('link', { ticket: photos.ticket, mode: 'rw' });
  assert.ok(vscode.roots().some((r) => r.path === path.join(HOME, 'Photos')));
  assert.ok(!vscode.roots().some((r) => r.path.startsWith(path.join(HOME, 'Projects'))));
  assert.equal(vscode.allowedFolder(path.join(HOME, 'Projects', 'deep')), null);
  assert.equal(vscode.allowedFolder(path.join(SHARED, 'via')), null);
  await post('unlink', { place: 's:Photos' });
  await post('unlink', { place: 's:Projects' });
  assert.equal(mayWrite(inRo).ok, false); // no longer linked at all: not a file Kriya may touch
});

test('not native: linking says plainly why, and nothing changes', async () => {
  process.env.KRIYA_RUNTIME = 'container';
  try {
    const p = await get('places');
    assert.equal(p.body.link.can, false);
    assert.match(p.body.link.why, /installed on a computer/);
    const proj = (await get('browse')).body.folders.find((x: any) => x.name === 'Projects');
    assert.equal((await post('link', { ticket: proj.ticket, mode: 'rw' })).status, 409);
  } finally {
    process.env.KRIYA_RUNTIME = 'native';
  }
});

test('names: what the page may send', () => {
  for (const n of ['..', '.', '', 'a/b', 'a\\b', 'x\0', 'a'.repeat(256), 1, null]) assert.equal(badName(n), true, String(n));
  for (const n of ['a.txt', 'Q3 sales (final).xlsx', 'ünïcødé', '…', '%2e%2e', 'con']) assert.equal(badName(n), false, n);
  for (const n of ['a:stream', 'trail.', 'trail ', 'q?.txt']) assert.equal(badName(n, 'win32'), true, n);
});

test('the Windows rules (pure)', () => {
  const ctx = { platform: 'win32' as const, home: 'C:\\Users\\Me', kriya: ['C:\\Users\\Me\\Kriya', 'C:\\Program Files\\Kriya'], homes: ['C:\\Users'] };
  const r = (p: string) => linkRefusal(p, ctx);
  assert.equal(r('C:\\Users\\Me\\Documents'), null);
  assert.equal(r('c:\\users\\me\\documents'), null); // case
  assert.equal(r('D:\\Photos'), null);
  assert.match(r('C:\\')!, /whole drive/);
  assert.match(r('D:\\')!, /whole drive/);
  assert.match(r('C:\\Users\\Me')!, /whole home/);
  assert.match(r('c:\\USERS\\ME')!, /whole home/);
  assert.match(r('C:\\Users\\Me\\AppData\\Roaming')!, /settings and sign-ins/);
  assert.match(r('C:\\Users\\Me\\.ssh')!, /sign-ins or keys/);
  assert.match(r('C:\\Users\\Me\\Kriya\\agent')!, /Kriya’s own/);
  assert.match(r('C:\\Users\\Other\\Documents')!, /another person/);
  assert.match(r('C:\\Users')!, /whole home/);
  assert.match(r('C:\\Windows\\System32')!, /system folders/);
  assert.match(r('c:\\program files\\Something')!, /system folders/);
  assert.match(r('C:\\ProgramData\\x')!, /system folders/);
  assert.match(r('\\\\?\\C:\\Users\\Me\\Documents')!, /device path/);
  assert.match(r('\\\\.\\PhysicalDrive0')!, /device path/);
  assert.match(r('\\\\server\\share\\docs')!, /network/);
  assert.match(r('C:\\Users\\Me\\DOCUME~1')!, /full name/);
  assert.match(r('C:\\Users\\Me\\Docs.')!, /can’t be used/);
  assert.match(r('C:\\Users\\Me\\Docs:hidden')!, /can’t be used/);
  assert.equal(within('C:\\Users\\Me\\A', 'c:\\users\\me', 'win32'), true);
  assert.equal(within('C:\\Users\\Mean', 'C:\\Users\\Me', 'win32'), false);
});

test('the Mac rules (pure)', () => {
  const ctx = { platform: 'darwin' as const, home: '/Users/me', kriya: ['/Users/me/Kriya', '/Applications/Kriya.app'], homes: ['/Users'] };
  const r = (p: string) => linkRefusal(p, ctx);
  assert.equal(r('/Users/me/Documents'), null);
  assert.equal(r('/users/ME/documents'), null);
  assert.equal(r('/Volumes/USB Stick'), null);
  assert.match(r('/Users/me')!, /whole home/);
  assert.match(r('/Users/me/Library/Keychains')!, /sign-ins or keys/);
  assert.match(r('/Users/me/Library')!, /settings and sign-ins/);
  assert.match(r('/Users/other/Desktop')!, /another person/);
  assert.match(r('/Users/Shared')!, /another person/);
  assert.match(r('/System/Library')!, /system folders/);
  assert.match(r('/private/var/folders')!, /system folders/);
  assert.match(r('/Applications/Kriya.app/Contents')!, /Kriya’s own/);
  assert.match(r('/Volumes')!, /system folders/);
  assert.match(r('/')!, /whole drive/);
});

test('the Linux rules (pure)', () => {
  const ctx = { platform: 'linux' as const, home: '/home/me', kriya: ['/home/me/Kriya'], homes: ['/home'] };
  const r = (p: string) => linkRefusal(p, ctx);
  assert.equal(r('/home/me/Documents'), null);
  assert.equal(r('/media/me/USB'), null);
  assert.equal(r('/mnt/data'), null);
  assert.equal(r('/shared'), null);
  assert.match(r('/home/Me/Documents')!, /another person/); // Linux cares about case
  assert.match(r('/home/me/.config/gh')!, /hidden folders/i);
  assert.match(r('/home/me/.local/share/keyrings')!, /sign-ins or keys/);
  assert.match(r('/home/other')!, /another person/);
  assert.match(r('/media/other/USB')!, /another person/);
  assert.match(r('/media')!, /system folders/);
  assert.match(r('/root')!, /system folders/);
  for (const p of ['/etc/ssl', '/usr/share', '/var/lib', '/proc/1', '/sys', '/dev', '/boot', '/tmp/x', '/opt/thing']) assert.match(r(p)!, /system folders/, p);
  assert.match(r('/home')!, /whole home/);
  assert.match(r('/')!, /whole drive/);
});

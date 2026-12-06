import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { fakeEmbed } from '../tools/file-search/test/fake-embed.mjs';
import { tmpDir } from './harness.ts';

// Kriya One's file search in the server (server/onefilesearch.ts; the index in the jobs process, jobsworker.ts) with
// a fixture services file whose `embedding` service is a fake /v1/embeddings. 0.4.14 (FS1): nothing is indexed until
// the user picks folders (any folder inside the mapped folders), documents only (no code), .gitignore honoured, a
// folder left out stays out inside a picked parent, a big folder waits for an OK after a dry run, an upgrade from
// 0.4.13 (all of /shared) has no folders picked and its old index cleared; the first pass waits for the boot gate
// whatever the order the services file is set in (0.4.13's on: null never got one); dims and prompt style, the
// routes, the settings registry, and no embedding service → a clear error.

const ROOT = tmpDir('kriya-filesearch-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
const OTHER = path.join(ROOT, 'other');
const INV = path.join(SHARED, 'Invoices');
const SERVICES = path.join(ROOT, 'services.json');
process.env.UPA_HOME = HOME;
process.env.UPA_FILE_ROOTS = `${SHARED}:${OTHER}`;
process.env.UPA_SERVICES_FILE = SERVICES;
process.env.UPA_JOBS_BOOT_DELAY_MS = '300';
process.env.UPA_FILESEARCH_CONFIRM_ABOVE = '6';

fs.mkdirSync(INV, { recursive: true });
fs.mkdirSync(OTHER, { recursive: true });
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June'];
MONTHS.forEach((m, i) => fs.writeFileSync(path.join(INV, `inv-${i + 1}.txt`), `Invoice ${i + 1}\nFrom: ${['Acme Plumbing', 'City Power', 'Green Grocers', 'Bike Shop', 'Dental Care', 'Book Store'][i]}\nMonth: ${m} 2026\nTotal: ${100 + i} EUR\n`));
fs.writeFileSync(path.join(SHARED, 'trip.md'), '# Trip to Kerala\n\nBackwaters houseboat, spices, Kochi fort.\n');
// Not documents, or left out: code, a build folder, what .gitignore names.
fs.writeFileSync(path.join(SHARED, 'invoice-tool.ts'), 'export const invoice = "March invoice parser";\n');
fs.mkdirSync(path.join(SHARED, 'node_modules', 'pkg'), { recursive: true });
fs.writeFileSync(path.join(SHARED, 'node_modules', 'pkg', 'README.md'), 'invoice March package readme');
fs.mkdirSync(path.join(SHARED, 'drafts'), { recursive: true });
fs.writeFileSync(path.join(SHARED, 'drafts', 'secret.md'), 'Draft invoice for March, not to be indexed');
fs.writeFileSync(path.join(SHARED, '.gitignore'), 'drafts/\n');
fs.writeFileSync(path.join(OTHER, 'recipe.txt'), 'Recipe: lentil soup with cumin and garlic.');

const fake = await fakeEmbed();
const writeServices = (services: Record<string, unknown>) => {
  fs.writeFileSync(`${SERVICES}.tmp`, JSON.stringify({ services }));
  fs.renameSync(`${SERVICES}.tmp`, SERVICES); // a new inode, as the launchpad / Kriya One write it
};
writeServices({ emb: { kind: 'embedding', url: fake.url, model: 'embeddinggemma-2', default: true, token: 'emb-secret' } });

const fsx = await import('../server/onefilesearch.ts');
const reg = await import('../server/onesettingsreg.ts');
const jobs = await import('../server/jobs.ts');
const { resetServices } = await import('../server/services.ts');
const files = new Map<string, unknown>();
const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };
const DB = path.join(HOME, '.one', 'file-search', 'index.sqlite');
after(async () => (fsx._reset(), jobs.stop(), await fake.close()));

const until = async (what: string, fn: () => unknown, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('nothing is indexed by default: on once an embedding service exists, but no folders picked, no pass, no index file', async () => {
  fsx.init(store);
  const s = fsx.status();
  assert.equal(s.on, true);
  assert.equal(s.choice, null, 'no choice made yet');
  assert.deepEqual(s.service, { id: 'emb', label: 'emb', url: fake.url, model: 'embeddinggemma-2' });
  assert.ok(!JSON.stringify(s).includes('emb-secret'), 'never the token');
  assert.deepEqual(s.folders, []);
  assert.deepEqual(s.roots, [SHARED, OTHER]);
  assert.equal(s.note, null, 'a new install has no upgrade note');
  assert.equal(fsx.startPass(), null);
  await new Promise((r) => setTimeout(r, 700)); // past the boot gate
  assert.equal(fs.existsSync(DB), false, 'no index was made');
  await assert.rejects(fsx.query({ query: 'invoice' }), /No folders are picked/);
  assert.throws(() => fsx.reindex(), /No folders are picked/);
  assert.deepEqual(fsx.view(), { on: true, service: true, files: null, folders: 0 });
});

test('a picked folder: documents only (no code, no node_modules, not what .gitignore leaves out); a big one waits for an OK', async () => {
  // SHARED has 7 documents: over the (test) confirm threshold of 6, so it waits; Invoices (6) does not.
  const r = await fsx.setFolders({ [SHARED]: true });
  assert.match(r.note, /has 7 documents .* indexed after you confirm/);
  assert.deepEqual(fsx.status().folders, [{ path: SHARED, on: true, pending: fsx.status().folders[0].pending }]);
  assert.equal(fsx.status().folders[0].pending!.files, 7);
  assert.equal(fsx.startPass(), null, 'nothing to index until it is confirmed');
  await assert.rejects(fsx.setFolders({ '/etc': true }), /not inside a folder this assistant can see/);
  await assert.rejects(fsx.setFolders({ [path.join(SHARED, 'nope')]: true }), /is not a folder/);
  assert.throws(() => fsx.confirm('/etc'), /not waiting for an OK/);
  fsx.confirm(SHARED);
  await fsx.startPass();
  const s = fsx.status();
  assert.equal(s.index.files, 7, JSON.stringify(s.index));
  assert.equal(s.index.dims, 768);
  assert.equal(s.index.promptStyle, 'embeddinggemma');
  assert.equal(fake.state.token, 'Bearer emb-secret');
  const q = await fsx.query({ query: 'invoice from March' });
  assert.equal(path.basename(q.results[0]!.path), 'inv-3.txt', JSON.stringify(q.results.slice(0, 3)));
  assert.ok(!q.results.some((h: any) => /invoice-tool|node_modules|drafts/.test(h.path)), JSON.stringify(q.results.map((h: any) => h.path)));
  assert.ok(fake.state.inputs.includes('task: search result | query: invoice from March'));
  await assert.rejects(fsx.query({ query: 'lentil soup', folder: OTHER }), /not in a folder file search indexes/);
  await assert.rejects(fsx.query({ query: 'x', kind: 'code' }), /kind is one of/);
});

test('a folder left out inside a picked one stays out; another mapped folder picked; forgetting a folder', async () => {
  const r = await fsx.setFolders({ [INV]: false, [OTHER]: true });
  assert.match(r.note, /left out/);
  await fsx.startPass();
  assert.equal(fsx.status().index.files, 2, 'trip.md and recipe.txt');
  // Picking the parent again does not bring the left-out folder back.
  await fsx.setFolders({ [SHARED]: true });
  await fsx.startPass();
  assert.equal(fsx.status().index.files, 2);
  assert.equal(path.basename((await fsx.query({ query: 'lentil soup', folder: OTHER })).results[0]!.path), 'recipe.txt');
  await fsx.setFolders({ [INV]: null, [OTHER]: null });
  await fsx.startPass();
  assert.equal(fsx.status().index.files, 7, 'Invoices is back with its parent; OTHER left');
  assert.deepEqual(fsx.status().folders.map((f: any) => [f.path, f.on]), [[SHARED, true]]);
});

test('dims and prompt style rebuild the index', async () => {
  fsx.setDims(256);
  await fsx.startPass();
  assert.equal(fsx.status().index.dims, 256);
  assert.equal(fsx.status().index.files, 7);
  assert.equal(path.basename((await fsx.query({ query: 'invoice from March' })).results[0]!.path), 'inv-3.txt');
  assert.throws(() => fsx.setDims(100), /auto, 512, 256 or 128/);
  assert.throws(() => fsx.setPromptStyle('fancy'), /auto, embeddinggemma, none/);
  fsx.setPromptStyle('none');
  await fsx.startPass();
  assert.equal(fsx.status().index.promptStyle, 'none');
  fsx.setPromptStyle('auto');
  fsx.setDims('auto');
  await fsx.startPass();
});

test('the routes: GET, POST settings, browse, reindex; a bad value is a 400', async () => {
  const out: { status: number; body: any }[] = [];
  const ctx = { json: (_r: unknown, status: number, body: unknown) => void out.push({ status, body }), readJson: async (req: any) => req.body ?? {} };
  const res = {} as http.ServerResponse;
  assert.equal(await fsx.route({} as http.IncomingMessage, res, '/api/one/files', 'GET', ctx), true);
  assert.equal(out.at(-1)!.body.index.files, 7);
  await fsx.route({ body: { folders: { [OTHER]: true } } } as any, res, '/api/one/files', 'POST', ctx);
  assert.equal(out.at(-1)!.status, 200);
  assert.match(out.at(-1)!.body.saved, /1 documents, indexing now/);
  await fsx.route({ url: `/api/one/files/browse?path=${encodeURIComponent(SHARED)}` } as any, res, '/api/one/files/browse', 'GET', ctx);
  assert.deepEqual(out.at(-1)!.body.folders, [path.join(SHARED, 'Invoices'), path.join(SHARED, 'drafts')], 'no dot or build folders');
  await fsx.route({ url: '/api/one/files/browse?path=%2Fetc' } as any, res, '/api/one/files/browse', 'GET', ctx);
  assert.equal(out.at(-1)!.status, 400);
  await fsx.route({ body: {} } as any, res, '/api/one/files/reindex', 'POST', ctx);
  assert.equal(out.at(-1)!.body.running, true);
  await fsx.startPass();
  assert.equal(fsx.status().index.files, 8);
  await fsx.route({ body: { dims: 'lots' } } as any, res, '/api/one/files', 'POST', ctx);
  assert.equal(out.at(-1)!.status, 400);
  assert.equal(await fsx.route({} as any, res, '/api/one/filesx', 'GET', ctx), false);
});

test('the settings registry; off closes the index (Settings still shows its last counts) and stops the verbs', async () => {
  const s = reg.oneSetting('files.search')!;
  assert.equal(s.approval, 'ask');
  assert.equal(reg.oneSetting('files.folders')!.approval, 'ask');
  assert.equal(reg.oneSetting('files.promptStyle')!.approval, 'none');
  assert.equal(reg.oneSetting('files.dims')!.approval, 'none');
  assert.deepEqual(reg.oneSetting('files.folders')!.get(), { [SHARED]: true, [OTHER]: true });
  await s.set!('off');
  assert.equal(s.get(), false);
  await until('the index closed', () => !fsx.status().index.open);
  assert.equal(fsx.status().index.files, 8, 'the last counts');
  assert.equal(fsx.view().files, 8);
  await assert.rejects(fsx.query({ query: 'invoice' }), /File search is off: the user turns it on in Settings → Code & files/);
  await s.set!(true);
  assert.equal(path.basename((await fsx.query({ query: 'invoice from March' })).results[0]!.path), 'inv-3.txt');
});

test('upgrade from 0.4.13 (File search on over every mapped folder): no folders picked, the old index cleared, a note; nothing indexes', async () => {
  fsx._reset();
  assert.ok(fs.existsSync(DB));
  files.set('filesearch.json', { on: true, folders: { [OTHER]: false }, promptStyle: 'auto', dims: 'auto' });
  fsx.init(store);
  const s = fsx.status();
  assert.equal(s.on, true, 'still on');
  assert.deepEqual(s.folders, [], 'no folders picked');
  assert.match(s.note!, /only the folders you pick .* old index .* cleared/);
  assert.equal((files.get('filesearch.json') as any).v, 2, 'saved in the new shape');
  await until('the old index is gone', () => !fs.existsSync(DB));
  await new Promise((r) => setTimeout(r, 700)); // past the boot gate: still nothing
  assert.equal(fs.existsSync(DB), false, 'no pass started');
  assert.equal(fsx.startPass(), null);
  // Picking a folder clears the note.
  await fsx.setFolders({ [OTHER]: true });
  assert.equal(fsx.status().note, null);
  await fsx.startPass();
  assert.equal(fsx.status().index.files, 1);
});

test('on: null with the services file set after init (as one.ts does): the boot gate still starts the first pass', async () => {
  fsx._reset();
  fs.rmSync(DB, { force: true });
  delete process.env.UPA_SERVICES_FILE;
  resetServices();
  files.set('filesearch.json', { v: 2, on: null, folders: { [OTHER]: true }, promptStyle: 'auto', dims: 'auto' });
  fsx.init(store);
  assert.equal(fsx.enabled(), false, 'no service yet at init');
  process.env.UPA_SERVICES_FILE = SERVICES;
  resetServices();
  await until('the boot pass ran', () => fsx.status().index.files === 1, 30_000);
});

test('no embedding service: off by default, and a clear error', async () => {
  fsx._reset();
  writeServices({});
  resetServices();
  files.delete('filesearch.json');
  fsx.init(store);
  assert.equal(fsx.status().on, false);
  assert.equal(fsx.status().service, null);
  await assert.rejects(fsx.query({ query: 'invoice' }), /No embedding service: add one in Settings → Models & services/);
  assert.throws(() => fsx.reindex(), /No embedding service/);
  // Turned on by hand without one: still the same clear error.
  fsx.setOn(true);
  await assert.rejects(fsx.query({ query: 'invoice' }), /No embedding service/);
});

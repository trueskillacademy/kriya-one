import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';
import { fakeEmbed } from '../tools/file-search/test/fake-embed.mjs';
import { tmpDir } from './harness.ts';

// Kriya One's file search in the server (server/onefilesearch.ts) with a fixture services file whose `embedding`
// service is a fake /v1/embeddings (until workstream A's registry writes it): on by default once a service exists,
// a pass over the folders (UPA_FILE_ROOTS, each on or off), file_search finds the right file, EmbeddingGemma prefixes
// in auto for embeddinggemma-2, a folder turned off leaves the index, dims and prompt style, the routes, the settings
// registry, and no embedding service → a clear error.

const ROOT = tmpDir('kriya-filesearch-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
const OTHER = path.join(ROOT, 'other');
const SERVICES = path.join(ROOT, 'services.json');
process.env.UPA_HOME = HOME;
process.env.UPA_FILE_ROOTS = `${SHARED}:${OTHER}`;
process.env.UPA_SERVICES_FILE = SERVICES;

fs.mkdirSync(path.join(SHARED, 'Invoices'), { recursive: true });
fs.mkdirSync(OTHER, { recursive: true });
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June'];
MONTHS.forEach((m, i) => fs.writeFileSync(path.join(SHARED, 'Invoices', `inv-${i + 1}.txt`), `Invoice ${i + 1}\nFrom: ${['Acme Plumbing', 'City Power', 'Green Grocers', 'Bike Shop', 'Dental Care', 'Book Store'][i]}\nMonth: ${m} 2026\nTotal: ${100 + i} EUR\n`));
fs.writeFileSync(path.join(SHARED, 'trip.md'), '# Trip to Kerala\n\nBackwaters houseboat, spices, Kochi fort.\n');
fs.writeFileSync(path.join(OTHER, 'recipe.txt'), 'Recipe: lentil soup with cumin and garlic.');

const fake = await fakeEmbed();
const writeServices = (services: Record<string, unknown>) => {
  fs.writeFileSync(`${SERVICES}.tmp`, JSON.stringify({ services }));
  fs.renameSync(`${SERVICES}.tmp`, SERVICES); // a new inode, as the launchpad / Kriya One write it
};
writeServices({ emb: { kind: 'embedding', url: fake.url, model: 'embeddinggemma-2', default: true, token: 'emb-secret' } });

const fsx = await import('../server/onefilesearch.ts');
const reg = await import('../server/onesettingsreg.ts');
const { resetServices } = await import('../server/services.ts');
const files = new Map<string, unknown>();
const store = { read: <T>(n: string) => (files.get(n) as T) ?? null, write: (n: string, d: unknown) => void files.set(n, JSON.parse(JSON.stringify(d))) };
after(async () => (fsx._reset(), await fake.close()));

test('on by default once an embedding service exists; the folders from UPA_FILE_ROOTS', () => {
  fsx.init(store);
  const s = fsx.status();
  assert.equal(s.on, true);
  assert.equal(s.choice, null, 'no choice made yet');
  assert.deepEqual(s.service, { id: 'emb', label: 'emb', url: fake.url, model: 'embeddinggemma-2' });
  assert.ok(!JSON.stringify(s).includes('emb-secret'), 'never the token');
  assert.deepEqual(s.folders, [{ path: SHARED, on: true }, { path: OTHER, on: true }]);
});

test('a pass, then file_search("invoice from March") finds the March invoice first; the token goes to the service', async () => {
  await fsx.startPass();
  const s = fsx.status();
  assert.equal(s.index.files, 8);
  assert.equal(s.index.dims, 768);
  assert.equal(s.index.promptStyle, 'embeddinggemma');
  assert.equal(fake.state.token, 'Bearer emb-secret');
  const r = await fsx.query({ query: 'invoice from March' });
  assert.equal(path.basename(r.results[0]!.path), 'inv-3.txt', JSON.stringify(r.results.slice(0, 3)));
  assert.equal(r.results[0]!.line, 1);
  assert.ok(fake.state.inputs.includes('task: search result | query: invoice from March'));
  assert.ok(fake.state.inputs.some((t) => t.startsWith('title: inv-3.txt | text: Invoice 3')));
  assert.equal(path.basename((await fsx.query({ query: 'lentil soup', folder: OTHER })).results[0]!.path), 'recipe.txt');
  await assert.rejects(fsx.query({ query: 'x', folder: '/etc' }), /not in a folder file search indexes/);
  await assert.rejects(fsx.query({ query: 'x', kind: 'exe' }), /kind is one of/);
});

test('a folder turned off leaves the index; dims 256 rebuilds it with vectors of 256', async () => {
  fsx.setFolders({ [OTHER]: false });
  await fsx.startPass();
  assert.equal(fsx.status().index.files, 7);
  assert.deepEqual(fsx.status().folders, [{ path: SHARED, on: true }, { path: OTHER, on: false }]);
  assert.throws(() => fsx.setFolders({ '/etc': true }), /not one of the folders/);
  fsx.setDims(256);
  await fsx.startPass();
  assert.equal(fsx.status().index.dims, 256);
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

test('the routes: GET, POST settings, reindex; a bad value is a 400', async () => {
  const out: { status: number; body: any }[] = [];
  const ctx = { json: (_r: unknown, status: number, body: unknown) => void out.push({ status, body }), readJson: async (req: any) => req.body ?? {} };
  const res = {} as http.ServerResponse;
  assert.equal(await fsx.route({} as http.IncomingMessage, res, '/api/one/files', 'GET', ctx), true);
  assert.equal(out.at(-1)!.body.index.files, 7);
  await fsx.route({ body: { folders: { [OTHER]: true } } } as any, res, '/api/one/files', 'POST', ctx);
  assert.equal(out.at(-1)!.status, 200);
  await fsx.route({ body: {} } as any, res, '/api/one/files/reindex', 'POST', ctx);
  assert.equal(out.at(-1)!.body.running, true);
  await fsx.startPass();
  assert.equal(fsx.status().index.files, 8);
  await fsx.route({ body: { dims: 'lots' } } as any, res, '/api/one/files', 'POST', ctx);
  assert.equal(out.at(-1)!.status, 400);
  assert.equal(await fsx.route({} as any, res, '/api/one/filesx', 'GET', ctx), false);
});

test('the settings registry: files.* with the right approvals; files.search off stops the verbs', async () => {
  const s = reg.oneSetting('files.search')!;
  assert.equal(s.approval, 'ask');
  assert.equal(reg.oneSetting('files.folders')!.approval, 'ask');
  assert.equal(reg.oneSetting('files.promptStyle')!.approval, 'none');
  assert.equal(reg.oneSetting('files.dims')!.approval, 'none');
  assert.deepEqual(reg.oneSetting('files.folders')!.get(), { [SHARED]: true, [OTHER]: true });
  await s.set!('off');
  assert.equal(s.get(), false);
  await assert.rejects(fsx.query({ query: 'invoice' }), /File search is off: the user turns it on in Settings → Code & files/);
  await s.set!(true);
  assert.equal(path.basename((await fsx.query({ query: 'invoice from March' })).results[0]!.path), 'inv-3.txt');
});

test('no embedding service: off by default, and a clear error', async () => {
  fsx._reset();
  writeServices({});
  resetServices();
  fsx.init(store);
  files.delete('filesearch.json');
  fsx._reset();
  fsx.init(store);
  assert.equal(fsx.status().on, false);
  assert.equal(fsx.status().service, null);
  await assert.rejects(fsx.query({ query: 'invoice' }), /No embedding service: add one in Settings → Models & services/);
  assert.throws(() => fsx.reindex(), /No embedding service/);
  // Turned on by hand without one: still the same clear error.
  fsx.setOn(true);
  await assert.rejects(fsx.query({ query: 'invoice' }), /No embedding service/);
});

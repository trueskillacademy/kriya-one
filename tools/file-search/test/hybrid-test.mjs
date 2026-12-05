// File search's hybrid ranking (0.4.12, MEM1): SQLite FTS5 keyword ranking merged with the vectors (reciprocal rank
// fusion), keyword-only without an embedding service (or with one that is down), vectors filled in later where the
// pass stopped, the 250-character query cap, a chunk whose text didn't change keeping its vector, and an index made
// by 0.4.11 (no keyword index) getting one in the background without a row of it rewritten.
//   node --test tools/file-search/test/hybrid-test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { capQuery, FileIndex, ftsQuery, MAX_QUERY } from '../lib/index.mjs';
import { fakeEmbed } from './fake-embed.mjs';

const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'file-search-hybrid-'));
const ROOT = path.join(TMP, 'docs');
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
fs.mkdirSync(ROOT, { recursive: true });
fs.writeFileSync(path.join(ROOT, 'plumber.md'), '# Bill\n\nAcme Plumbing billed us for the pipe repair. Reference INV-77341, due in March.\n');
fs.writeFileSync(path.join(ROOT, 'garden.md'), '# Garden\n\nTomatoes and compost in the raised beds; water every morning.\n');
fs.writeFileSync(path.join(ROOT, 'bike.md'), '# Bicycle\n\nThe chain needs oil and the brakes squeak.\n');
fs.writeFileSync(path.join(ROOT, 'lease.md'), '# Lease\n\nThe apartment lease renews in September; the deposit is two months of rent.\n');

// A "semantic" fake: a vector per concept, from words that mean it. Ids and codes mean nothing to it, as to a real model.
const CONCEPTS = [
  ['money', 'billed', 'bill', 'invoice', 'owed', 'due', 'pay', 'paid', 'deposit', 'rent', 'cost'],
  ['plumber', 'plumbing', 'pipe', 'leak', 'tap'],
  ['garden', 'tomatoes', 'compost', 'plants', 'beds', 'vegetables'],
  ['bicycle', 'bike', 'chain', 'brakes', 'cycling'],
  ['apartment', 'lease', 'flat', 'landlord', 'home'],
];
function meaning(text) {
  const words = String(text).toLowerCase().match(/[a-z]+/g) ?? [];
  const v = CONCEPTS.map((ws) => words.filter((w) => ws.includes(w)).length);
  v.push(0.05);
  return v;
}
const inputs = [];
let down = false;
const semanticFetch = async (_url, init) => {
  if (down) throw new TypeError('fetch failed');
  const { input } = JSON.parse(init.body);
  inputs.push(...input);
  return new Response(JSON.stringify({ data: input.map((t, index) => ({ index, embedding: meaning(t) })) }), { status: 200, headers: { 'content-type': 'application/json' } });
};

test('hybrid: an exact id is found by its keyword, a paraphrase by its meaning, and each says how', async () => {
  const idx = new FileIndex({ db: path.join(TMP, 'h.sqlite'), roots: [ROOT], service: { url: 'http://fake', model: 'm' }, promptStyle: 'none', fetchImpl: semanticFetch });
  const s = await idx.pass();
  assert.equal(s.files, 4);
  assert.ok(s.vectors >= 4, `vectors embedded: ${s.vectors}`);
  const byId = await idx.search('INV-77341');
  assert.equal(path.basename(byId[0].path), 'plumber.md', JSON.stringify(byId));
  assert.ok(['keyword', 'both'].includes(byId[0].match));
  const byMeaning = await idx.search('money owed to the plumber');
  assert.equal(path.basename(byMeaning[0].path), 'plumber.md');
  const cycling = await idx.search('cycling');
  assert.equal(path.basename(cycling[0].path), 'bike.md');
  assert.equal(cycling[0].match, 'meaning', 'no shared word: found by meaning alone');
  // Both agree: ranked above what only one side found.
  const both = await idx.search('lease deposit landlord');
  assert.equal(path.basename(both[0].path), 'lease.md');
  assert.equal(both[0].match, 'both');
  idx.close();
});

test('keyword-only: no embedding service at all, then a service that is down; the vectors come later, where they stopped', async () => {
  const db = path.join(TMP, 'k.sqlite');
  const kw = new FileIndex({ db, roots: [ROOT], service: null, keywordOnly: true });
  const s = await kw.pass();
  assert.equal(s.files, 4);
  assert.equal(s.vectors, 0);
  const hits = await kw.search('the brakes squeak');
  assert.equal(path.basename(hits[0].path), 'bike.md');
  assert.equal(hits[0].match, 'keyword');
  assert.ok(kw.status().pendingVectors > 0);
  kw.close();

  // A service now, but down: the pass doesn't fail, search still answers by keyword.
  down = true;
  const dn = new FileIndex({ db: path.join(TMP, 'd.sqlite'), roots: [ROOT], service: { url: 'http://fake', model: 'm' }, keywordOnly: true, fetchImpl: semanticFetch });
  dn.embedder = (await import('../lib/embed.mjs')).embedder({ url: 'http://fake', model: 'm', retries: 0, fetchImpl: semanticFetch });
  const r = await dn.pass();
  assert.match(r.error, /not reachable/);
  assert.equal(path.basename((await dn.search('tomatoes'))[0].path), 'garden.md');
  const pending = dn.status().pendingVectors;
  assert.ok(pending > 0);
  // Up again: the next pass embeds only what was pending (nothing re-read), and meaning search works.
  down = false;
  const before = inputs.length;
  const r2 = await dn.pass();
  assert.equal(r2.embedded, 0, 'no file read again');
  assert.equal(r2.vectors, pending);
  assert.equal(inputs.length - before, pending);
  assert.equal(dn.status().pendingVectors, 0);
  assert.equal(path.basename((await dn.search('cycling'))[0].path), 'bike.md');
  dn.close();
});

test('the query is cut to 250 characters (a pasted prompt as a query), and an empty one finds nothing', async () => {
  assert.equal(MAX_QUERY, 250);
  const long = 'pipe repair '.repeat(200);
  const c = capQuery(long);
  assert.ok(c.length <= 250 && c.length > 200, `${c.length}`);
  assert.ok(!c.endsWith(' ') && c.endsWith('repair') || c.endsWith('pipe'));
  assert.equal(capQuery('  a   b  '), 'a b');
  assert.equal(ftsQuery('"; DROP TABLE x; -- NEAR(a b)'), '"drop" OR "table" OR "near"');
  assert.equal(ftsQuery('?!'), null);
  const idx = new FileIndex({ db: path.join(TMP, 'h.sqlite'), roots: [ROOT], service: { url: 'http://fake', model: 'm' }, promptStyle: 'none', fetchImpl: semanticFetch });
  const before = inputs.length;
  const hits = await idx.search(long);
  assert.equal(path.basename(hits[0].path), 'plumber.md');
  assert.ok(inputs.slice(before).every((t) => t.length <= 250), 'the embedding service got the cut query');
  assert.deepEqual(await idx.search('   '), []);
  idx.close();
});

test('a chunk whose text did not change keeps its vector: only the changed section is embedded again', async () => {
  const fake = await fakeEmbed();
  after(() => fake.close());
  const dir = path.join(TMP, 'reuse');
  fs.mkdirSync(dir);
  const f = path.join(dir, 'notes.md');
  fs.writeFileSync(f, '# One\n\nAlpha section text.\n\n# Two\n\nBeta section text.\n\n# Three\n\nGamma section text.\n');
  const idx = new FileIndex({ db: path.join(TMP, 'r.sqlite'), roots: [dir], service: { url: fake.url, model: 'm' } });
  await idx.pass();
  const n = fake.state.inputs.length;
  assert.equal(n, 3);
  fs.writeFileSync(f, '# One\n\nAlpha section text.\n\n# Two\n\nBeta section CHANGED.\n\n# Three\n\nGamma section text.\n');
  fs.utimesSync(f, new Date(), new Date(Date.now() + 5000));
  const s = await idx.pass();
  assert.equal(s.embedded, 1);
  assert.equal(s.vectors, 1, 'one chunk embedded again');
  assert.equal(fake.state.inputs.length - n, 1);
  idx.close();
});

test('upgrade: a 0.4.11 index (no keyword index, no dates) gets its keyword index in the background, rows untouched', async () => {
  const fake = await fakeEmbed({ dims: 4 });
  after(() => fake.close());
  const db = path.join(TMP, 'old.sqlite');
  // The 0.4.11 schema, with 1,200 chunks (more than one batch).
  const old = new DatabaseSync(db);
  old.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE files (path TEXT PRIMARY KEY, root TEXT, kind TEXT, mtime REAL, size INTEGER, chunks INTEGER, error TEXT, indexed_at INTEGER);
    CREATE TABLE chunks (id INTEGER PRIMARY KEY, path TEXT, ord INTEGER, line INTEGER, text TEXT, vec BLOB);
    CREATE INDEX chunks_path ON chunks(path);`);
  const tmp = new FileIndex({ db: path.join(TMP, 'sig.sqlite'), roots: [], service: { url: fake.url, model: 'm' } });
  const sig = tmp.signature();
  tmp.close();
  old.prepare('INSERT INTO meta VALUES (?, ?)').run('signature', sig);
  old.prepare('INSERT INTO meta VALUES (?, ?)').run('dims', '4');
  const ins = old.prepare('INSERT INTO chunks(path, ord, line, text, vec) VALUES (?, ?, 1, ?, ?)');
  old.exec('BEGIN');
  for (let i = 0; i < 1200; i++) {
    if (i % 4 === 0) old.prepare('INSERT INTO files VALUES (?, ?, ?, 1, 1, 4, NULL, 1)').run(`/old/f${i}.txt`, '/old', 'text');
    ins.run(`/old/f${i - (i % 4)}.txt`, i % 4, i === 1100 ? 'the zanzibar ledger entry' : `filler chunk ${i}`, new Uint8Array(new Float32Array([1, 0, 0, 0]).buffer));
  }
  old.exec('COMMIT');
  const sum = () => old.prepare("SELECT COUNT(*) AS n, SUM(LENGTH(text)) AS t, group_concat(hex(vec), '') AS v FROM chunks").get();
  const was = sum();
  old.close();

  const idx = new FileIndex({ db, roots: [], service: { url: fake.url, model: 'm' } });
  assert.equal(idx.status().keywordIndex, 'filling');
  assert.equal(idx.meta('fts_upto'), '0');
  // Resumable: one batch, then a "restart" (a new FileIndex on the same file) carries on from there.
  const one = idx.db.prepare('SELECT id, text FROM chunks WHERE id > 0 ORDER BY id LIMIT 500').all();
  idx.db.exec('BEGIN');
  for (const r of one) idx.db.prepare('INSERT INTO chunks_fts(rowid, text) VALUES (?, ?)').run(r.id, r.text);
  idx.setMeta('fts_upto', one[one.length - 1].id);
  idx.db.exec('COMMIT');
  idx.close();
  const again = new FileIndex({ db, roots: [], service: { url: fake.url, model: 'm' } });
  assert.equal(again.meta('fts_upto'), '500', 'carries on from where it was');
  await again.backfill();
  assert.equal(again.status().keywordIndex, 'ready');
  assert.equal(again.db.prepare('SELECT COUNT(*) AS n FROM chunks_fts').get().n, 1200);
  const hits = await again.search('zanzibar ledger');
  assert.equal(hits[0].path, '/old/f1100.txt');
  again.close();
  const now = new DatabaseSync(db);
  const is = now.prepare("SELECT COUNT(*) AS n, SUM(LENGTH(text)) AS t, group_concat(hex(vec), '') AS v FROM chunks").get();
  assert.deepEqual(is, was, 'no chunk rewritten');
  now.close();
});

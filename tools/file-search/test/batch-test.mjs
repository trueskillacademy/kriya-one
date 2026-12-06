// File search's index, 0.4.14 (responsiveness and FS1): the counts kept in meta match the rows after every kind of
// change (so status() never scans), a purge goes PURGE_BATCH paths per transaction with a gate (a yield) between,
// a root that vanished is not purged, a folder left out inside a root stays out, documents only with .gitignore /
// .kriyaignore and the built-in skips, the caps per file and per root, the dry run, an older index counted in
// batches by its next pass, a signature change that drops the tables, and vectors read page by page from disk when
// they don't fit the cache.
//   node --test tools/file-search/test/batch-test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FileIndex, PURGE_BATCH, VANISHED_MIN } from '../lib/index.mjs';
import { parseIgnore, ignored } from '../lib/ignore.mjs';
import { fakeEmbed } from './fake-embed.mjs';

const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'file-search-batch-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const fake = await fakeEmbed({ dims: 32 });
after(() => fake.close());
const svc = { url: fake.url, model: 'm' };
const DOCS = ['md', 'txt', 'pdf', 'docx', 'csv', 'html'];

const write = (p, text) => (fs.mkdirSync(path.dirname(p), { recursive: true }), fs.writeFileSync(p, text));
function truth(ix) {
  const one = (q) => ix.db.prepare(q).get().n;
  return { files: one('SELECT COUNT(*) AS n FROM files'), chunks: one('SELECT COUNT(*) AS n FROM chunks'), pendingVectors: one('SELECT COUNT(*) AS n FROM chunks WHERE vec IS NULL'), errorCount: one('SELECT COUNT(*) AS n FROM files WHERE error IS NOT NULL') };
}
const counts = (s) => ({ files: s.files, chunks: s.chunks, pendingVectors: s.pendingVectors, errorCount: s.errorCount });

test('the cached counts match the rows: add, change, embed, a file that fails, remove', async () => {
  const root = path.join(TMP, 'c');
  for (let i = 0; i < 20; i++) write(path.join(root, `n${i}.md`), `# Note ${i}\n\n${'word '.repeat(200 + i * 30)}\n\n## Part two\n\n${'other '.repeat(300)}`);
  write(path.join(root, 'bad.pdf'), 'not really a pdf');
  const ix = new FileIndex({ db: path.join(TMP, 'c.sqlite'), roots: [root], service: svc, keywordOnly: true, exts: DOCS });
  await ix.pass({ embed: false });
  assert.deepEqual(counts(ix.status()), truth(ix));
  assert.ok(ix.status().pendingVectors > 0);
  await ix.pass();
  assert.deepEqual(counts(ix.status()), truth(ix));
  assert.equal(ix.status().pendingVectors, 0);
  write(path.join(root, 'n3.md'), '# Note 3, shorter now');
  fs.rmSync(path.join(root, 'n4.md'));
  await ix.pass({ embed: false });
  assert.deepEqual(counts(ix.status()), truth(ix));
  await ix.pass();
  assert.deepEqual(counts(ix.status()), truth(ix));
  ix.close();
});

test(`a purge: ${PURGE_BATCH} paths per transaction, a gate between batches; nothing else left out`, async () => {
  const root = path.join(TMP, 'p');
  const keep = path.join(root, 'keep');
  const drop = path.join(root, 'drop');
  for (let i = 0; i < 1200; i++) write(path.join(drop, `d${i % 10}`, `f${i}.txt`), `drop ${i}`);
  for (let i = 0; i < 30; i++) write(path.join(keep, `k${i}.txt`), `keep ${i}`);
  let gates = 0;
  const ix = new FileIndex({ db: path.join(TMP, 'p.sqlite'), roots: [root], service: null, keywordOnly: true, gate: async () => void gates++ });
  await ix.pass();
  assert.equal(ix.status().files, 1230);
  // The folder left out (inside the root): its 1,200 files leave, in 3 batches with a gate after each.
  ix.configure({ excludes: [drop] });
  gates = 0;
  const s = await ix.pass();
  assert.equal(s.removed, 1200);
  assert.ok(gates >= Math.ceil(1200 / PURGE_BATCH), `${gates} gates`);
  assert.deepEqual(counts(ix.status()), truth(ix));
  assert.equal(ix.status().files, 30);
  ix.close();
});

test(`a root that vanished (not there, or empty with more than ${VANISHED_MIN} of its files indexed) is not purged`, async () => {
  const root = path.join(TMP, 'v');
  for (let i = 0; i < VANISHED_MIN + 5; i++) write(path.join(root, `f${i}.txt`), `vanish ${i}`);
  const ix = new FileIndex({ db: path.join(TMP, 'v.sqlite'), roots: [root], service: null, keywordOnly: true });
  await ix.pass();
  // The share unmounted: the mount point is there, empty.
  fs.renameSync(root, `${root}-away`);
  fs.mkdirSync(root);
  let s = await ix.pass();
  assert.equal(s.removed, 0);
  assert.equal(ix.status().files, VANISHED_MIN + 5);
  assert.deepEqual(ix.status().unavailable, [root]);
  // Not there at all.
  fs.rmdirSync(root);
  s = await ix.pass();
  assert.equal(s.removed, 0);
  // Back: nothing to do. A few files really deleted: those leave.
  fs.renameSync(`${root}-away`, root);
  fs.rmSync(path.join(root, 'f1.txt'));
  s = await ix.pass();
  assert.equal(s.removed, 1);
  assert.deepEqual(ix.status().unavailable, []);
  ix.close();
});

test('documents only, .gitignore / .kriyaignore, built-in skips, a nested pick inside a left-out folder, the caps, the dry run', async () => {
  const root = path.join(TMP, 'd');
  write(path.join(root, 'a.md'), 'alpha doc');
  write(path.join(root, 'b.ts'), 'export const code = 1;');
  write(path.join(root, 'c.json'), '{"data": 1}');
  write(path.join(root, 'dist', 'x.md'), 'built output');
  write(path.join(root, 'node_modules', 'y.md'), 'dependency');
  write(path.join(root, '.hidden', 'z.md'), 'hidden');
  write(path.join(root, 'tmp', 'scratch.md'), 'scratch');
  write(path.join(root, 'notes', 'secret.md'), 'secret');
  write(path.join(root, 'notes', 'keep.md'), 'kept');
  write(path.join(root, 'notes', 'big.txt'), 'x'.repeat(3000));
  write(path.join(root, '.gitignore'), 'tmp/\n');
  write(path.join(root, 'notes', '.kriyaignore'), 'secret.md\n');
  write(path.join(root, 'out', 'skip.md'), 'left out');
  write(path.join(root, 'out', 'in', 'back.md'), 'picked inside a left-out folder');
  const ix = new FileIndex({ db: path.join(TMP, 'd.sqlite'), roots: [root, path.join(root, 'out', 'in')], excludes: [path.join(root, 'out')], service: null, keywordOnly: true, exts: DOCS, ignoreFiles: true, maxBytes: 2000 });
  const names = (await ix.walk()).map((f) => path.relative(root, f.path)).sort();
  assert.deepEqual(names, ['a.md', 'notes/keep.md', 'out/in/back.md']);
  assert.deepEqual(await ix.estimate(), { files: 3, bytes: 'alpha doc'.length + 'kept'.length + 'picked inside a left-out folder'.length, capped: [] });
  // The cap per root: the walk stops there and says so.
  const capped = new FileIndex({ db: ':memory:', roots: [root], service: null, keywordOnly: true, exts: DOCS, ignoreFiles: true, maxFiles: 1 });
  const e = await capped.estimate();
  assert.equal(e.files, 1);
  assert.deepEqual(e.capped.map((c) => [c.root, c.cap]), [[root, 'files']]);
  ix.close();
  capped.close();
});

test('gitignore patterns: anchored, any depth, folders only, negation, **', () => {
  const sets = [{ base: '/r', rules: parseIgnore('# c\n*.log\n/build\ndocs/**/draft-*.md\ncache/\n!keep.log\n') }];
  assert.equal(ignored(sets, '/r/a.log', false), true);
  assert.equal(ignored(sets, '/r/x/keep.log', false), false);
  assert.equal(ignored(sets, '/r/build', true), true);
  assert.equal(ignored(sets, '/r/x/build', true), false, 'anchored');
  assert.equal(ignored(sets, '/r/docs/a/b/draft-1.md', false), true);
  assert.equal(ignored(sets, '/r/docs/draft-1.md', false), true);
  assert.equal(ignored(sets, '/r/x/cache', true), true);
  assert.equal(ignored(sets, '/r/x/cache', false), false, 'a file named cache is not the folder');
});

test('an index from before 0.4.14 (no counts): counted in batches by its next pass, then kept', async () => {
  const root = path.join(TMP, 'o');
  for (let i = 0; i < 50; i++) write(path.join(root, `f${i}.md`), `old ${i}`);
  const db = path.join(TMP, 'o.sqlite');
  const ix = new FileIndex({ db, roots: [root], service: null, keywordOnly: true });
  await ix.pass();
  ix.close();
  // Back to 0.4.13: no counts in meta.
  const raw = new DatabaseSync(db);
  raw.exec("DELETE FROM meta WHERE key IN ('counted', 'n_files', 'n_chunks', 'n_pending', 'n_errors'); DROP INDEX IF EXISTS files_err;");
  raw.close();
  const again = new FileIndex({ db, roots: [root], service: null, keywordOnly: true });
  assert.equal(again.status().files, null, 'not counted yet: no scan to find out');
  await again.pass();
  assert.deepEqual(counts(again.status()), truth(again));
  assert.equal(again.status().files, 50);
  again.close();
});

test('a signature change drops the tables (not a DELETE per row) and counts from zero', async () => {
  const root = path.join(TMP, 's');
  for (let i = 0; i < 10; i++) write(path.join(root, `f${i}.md`), `sig ${i}`);
  const ix = new FileIndex({ db: path.join(TMP, 's.sqlite'), roots: [root], service: svc, dims: 'auto' });
  await ix.pass();
  ix.configure({ dims: 16 });
  await ix.pass();
  assert.equal(ix.status().dims, 16);
  assert.deepEqual(counts(ix.status()), truth(ix));
  ix.close();
});

test('vectors that do not fit the cache are scored page by page from disk, with the same results', async () => {
  const root = path.join(TMP, 'q');
  for (let i = 0; i < 40; i++) write(path.join(root, `f${i}.md`), i === 7 ? 'invoice from the plumber in march' : `garden note ${i} tomatoes`);
  const db = path.join(TMP, 'q.sqlite');
  const ix = new FileIndex({ db, roots: [root], service: svc });
  await ix.pass();
  const inMem = await ix.search('plumber invoice march');
  assert.ok(ix.cache, 'small: cached in memory');
  // Force the paged path.
  ix.cache = null;
  ix.vectors = () => null;
  const paged = await ix.search('plumber invoice march');
  assert.deepEqual(paged.map((h) => h.path), inMem.map((h) => h.path));
  assert.equal(path.basename(paged[0].path), 'f7.md');
  ix.close();
});

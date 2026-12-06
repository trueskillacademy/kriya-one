// Fixtures for the responsiveness suite: an embedding service in the registry, File search's settings, and a big
// file-search index written straight into SQLite (as 0.4.13 made it: no cached counters), so a scenario starts from
// "a big index" in seconds instead of a 4-minute pass.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** The fake embedder (tools/file-search/test/fake-embed.mjs) as the registry's default embedding service. */
export function seedEmbedding(home: string, url: string, model = 'fake-embed') {
  fs.writeFileSync(path.join(home, '.one', 'registry.json'), JSON.stringify({ version: 1, migrated: true, services: [{ id: 'emb', kind: 'embedding', label: 'emb', url, typed: url, model, default: true, enabled: true, health_path: '/health', addedBy: 'user', addedAt: new Date().toISOString() }] }), { mode: 0o600 });
}

/** .one/filesearch.json (0.4.14: v 2 and the folders the user picked; 0.4.13 reads `on` and the same folders map). */
export function writeFileSearch(home: string, st: Record<string, unknown>) {
  fs.writeFileSync(path.join(home, '.one', 'filesearch.json'), JSON.stringify({ promptStyle: 'auto', dims: 'auto', ...st }), { mode: 0o600 });
}

export const indexFile = (home: string) => path.join(home, '.one', 'file-search', 'index.sqlite');

/** The signature an index made with this service has (FileIndex.signature()). */
export const signature = (url: string, model = 'fake-embed') => JSON.stringify({ url, model, dims: 'auto', style: /embedding-?gemma/i.test(model) ? 'embeddinggemma' : 'none' });

/**
 * A file-search index of these files (3 chunks each, a `dims` vector each), as 0.4.13 writes it. `root(path)` is the
 * root a file was indexed under.
 */
export function buildIndex(db: string, files: { path: string; size: number; mtime: number; text?: string }[], o: { signature: string; dims?: number; root: (p: string) => string; chunksPerFile?: number }) {
  fs.mkdirSync(path.dirname(db), { recursive: true, mode: 0o700 });
  const dims = o.dims ?? 64;
  const per = o.chunksPerFile ?? 3;
  const d = new DatabaseSync(db);
  d.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, root TEXT, kind TEXT, mtime REAL, size INTEGER, chunks INTEGER, error TEXT, indexed_at INTEGER);
    CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, path TEXT, ord INTEGER, line INTEGER, text TEXT, vec BLOB, ts TEXT);
    CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, tokenize = 'unicode61 remove_diacritics 2');`);
  const setMeta = d.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  setMeta.run('signature', o.signature);
  setMeta.run('dims', String(dims));
  setMeta.run('fts_upto', 'done');
  const insF = d.prepare('INSERT OR REPLACE INTO files(path, root, kind, mtime, size, chunks, error, indexed_at) VALUES(?, ?, ?, ?, ?, ?, NULL, ?)');
  const insC = d.prepare('INSERT INTO chunks(path, ord, line, text, vec, ts) VALUES(?, ?, ?, ?, ?, NULL)');
  const insT = d.prepare('INSERT INTO chunks_fts(rowid, text) VALUES(?, ?)');
  const vec = new Float32Array(dims);
  let n = 0;
  d.exec('BEGIN');
  for (const f of files) {
    insF.run(f.path, o.root(f.path), 'markdown', f.mtime, f.size, per, Date.now());
    for (let i = 0; i < per; i++) {
      for (let j = 0; j < dims; j++) vec[j] = Math.random() - 0.5;
      const text = (f.text ?? `${path.basename(f.path)} chunk ${i} `.repeat(40)).slice(i * 1500, i * 1500 + 1500) || `chunk ${i} of ${f.path}`;
      const r = insC.run(f.path, i, i * 13 + 1, text, new Uint8Array(vec.buffer.slice(0)));
      insT.run(Number(r.lastInsertRowid), text);
    }
    if (++n % 5000 === 0) d.exec('COMMIT; BEGIN');
  }
  d.exec('COMMIT');
  d.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  d.close();
}

/** Rows in an index (by a read-only connection; for checks after a run). */
export function countRows(db: string) {
  const d = new DatabaseSync(db, { readOnly: true });
  try {
    return { files: (d.prepare('SELECT COUNT(*) AS n FROM files').get() as any).n as number, chunks: (d.prepare('SELECT COUNT(*) AS n FROM chunks').get() as any).n as number };
  } finally {
    d.close();
  }
}

export const randomId = () => crypto.randomBytes(4).toString('hex');

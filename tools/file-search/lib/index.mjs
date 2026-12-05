// File search's index (tools/file-search, docs/kriya-one/FILE-SEARCH.md): the user's folders in chunks, each with
// its vector from the user's own embedding service, in one SQLite file (node:sqlite, no npm dependency). A pass is
// incremental (path + mtime + size), never follows a symlink out of the roots, skips .git, node_modules, dot folders,
// binaries and files over 5 MB. A model, dimension or prompt-style change empties the index (a full reindex).
//
// Search is hybrid (0.4.12, MEM1): SQLite FTS5 keyword ranking (bm25: names, ids, exact phrases) and brute-force cosine
// over the vectors (kept in memory as one Float32Array between passes), merged by reciprocal rank fusion (a keyword hit
// weighted by how many of the query's words it has). A pass first
// reads every changed file into chunks and the keyword index (a chunk whose text didn't change keeps its vector), then
// embeds the chunks that have no vector yet: so a pass the embedding service stops half way resumes where it was, and
// keyword search already finds what the vectors don't have yet. `keywordOnly: true` (the memory index) works with no
// embedding service at all, and a service that is down only delays the vectors. An index from before 0.4.12 gets its
// keyword index filled in the background, in batches (nothing in it is rewritten).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chunkText } from './chunk.mjs';
import { docText, EmbedError, embedder, queryText, resolveStyle, shape } from './embed.mjs';
import { extract, kindOf, MAX_BYTES } from './extract.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.cache']);
const SNIPPET = 300;
/** A search query is cut to this many characters (a pasted prompt as a query wrecks recall; MEM1). */
export const MAX_QUERY = 250;
/** Reciprocal rank fusion's constant (the usual 60). */
const RRF_K = 60;
const FTS_BATCH = 500;

/** The query cut to MAX_QUERY characters (at a word when there is one near the end). */
export function capQuery(q) {
  const s = String(q ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= MAX_QUERY) return s;
  const cut = s.slice(0, MAX_QUERY);
  const sp = cut.lastIndexOf(' ');
  return (sp > MAX_QUERY * 0.7 ? cut.slice(0, sp) : cut).trim();
}

// Words too common to rank by (English; the vectors carry the meaning of a question).
const STOP = new Set('a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its me my no not of on or our she so than that the their them then there these they this to us was we were what when where which who why will with would you your'.split(' '));

/** The words of a query that keyword search looks for. */
const queryWords = (q) => [...new Set((String(q).toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((w) => (w.length > 1 || /\d/.test(w)) && !STOP.has(w)))].slice(0, 16);

/** An FTS5 MATCH expression for a free-text query: its words, each quoted, any of them (bm25 ranks those with more). */
export function ftsQuery(q) {
  const words = queryWords(q);
  return words.length ? words.map((w) => `"${w}"`).join(' OR ') : null;
}

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');
const tick = () => new Promise((r) => setImmediate(r));

export class FileIndex {
  /**
   * db: the SQLite file. roots: the folders to index (absolute). service: {url, token?, model?} (null: none, then
   * every pass and search says so, unless keywordOnly). promptStyle: auto | embeddinggemma | none. dims: 'auto' or
   * 512 / 256 / 128. keywordOnly: a pass and a search work without a service (keyword ranking alone), and a service
   * that is down leaves the vectors for a later pass instead of failing it. docs(): extra documents that are not
   * files ([{path, root, kind, mtime, size, text}]). skip(path): a file not to index. dates(text, chunks, doc): a date
   * (ISO) per chunk, kept with it. mode: the SQLite file's permissions (e.g. 0o600).
   */
  constructor({ db, roots = [], service = null, promptStyle = 'auto', dims = 'auto', maxBytes = MAX_BYTES, log = () => {}, fetchImpl, keywordOnly = false, docs = null, skip = null, dates = null, mode = null }) {
    fs.mkdirSync(path.dirname(db), { recursive: true });
    this.file = db;
    this.db = new DatabaseSync(db);
    if (mode) for (const f of [db, `${db}-wal`, `${db}-shm`]) fs.existsSync(f) && fs.chmodSync(f, mode);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, root TEXT, kind TEXT, mtime REAL, size INTEGER, chunks INTEGER, error TEXT, indexed_at INTEGER);
      CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, path TEXT, ord INTEGER, line INTEGER, text TEXT, vec BLOB);
      CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);`);
    if (mode) for (const f of [db, `${db}-wal`, `${db}-shm`]) fs.existsSync(f) && fs.chmodSync(f, mode);
    // 0.4.12: a date per chunk (the memory index's chat messages) and the keyword index. Both only added to an older file.
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('chunks') WHERE name = 'ts'").get()) this.db.exec('ALTER TABLE chunks ADD COLUMN ts TEXT');
    const hadFts = !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunks_fts'").get();
    this.db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, tokenize = 'unicode61 remove_diacritics 2')");
    // A new file: nothing to fill in. An older one with chunks: filled in by backfill(), in batches, from the lowest id.
    if (!hadFts) this.setMeta('fts_upto', this.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n ? '0' : 'done');
    this.maxBytes = maxBytes;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.keywordOnly = keywordOnly;
    this.docs = docs;
    this.skip = skip;
    this.dates = dates;
    this.running = null;
    this.cache = null;
    this.configure({ roots, service, promptStyle, dims });
  }

  /** New roots, service or settings (Settings → Code & files); the next pass reindexes what they change. */
  configure({ roots, service, promptStyle, dims }) {
    if (roots) this.roots = roots.map((r) => path.resolve(r));
    if (service !== undefined) this.service = service && service.url ? service : null;
    if (promptStyle) this.promptStyle = promptStyle;
    if (dims !== undefined) this.dims = dims === 'auto' || !dims ? 'auto' : Number(dims);
    this.embedder = this.service ? embedder({ ...this.service, fetchImpl: this.fetchImpl ?? fetch }) : null;
  }

  get style() {
    return resolveStyle(this.promptStyle, this.service?.model);
  }

  meta(key) {
    return this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
  }
  setMeta(key, value) {
    this.db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value === null ? null : String(value));
  }

  /** The service's embedder, or the error a person reads. */
  need() {
    if (!this.embedder) {
      const e = new Error('No embedding service: add one in Settings → Models & services (for example EmbeddingGemma 2 on Ollama), then turn on File search in Settings → Code & files.');
      e.status = 409;
      throw e;
    }
    return this.embedder;
  }

  /** What the vectors in the index were made with; a change means a full reindex. */
  signature() {
    return JSON.stringify({ url: this.service?.url ?? null, model: this.service?.model ?? null, dims: this.dims, style: this.style });
  }

  /** An index from before 0.4.12: its chunks into the keyword index, FTS_BATCH at a time (yielding between), resumable. */
  async backfill() {
    for (;;) {
      const upto = this.meta('fts_upto');
      if (upto === null || upto === 'done') return;
      const rows = this.db.prepare('SELECT id, text FROM chunks WHERE id > ? ORDER BY id LIMIT ?').all(Number(upto), FTS_BATCH);
      if (!rows.length) return void this.setMeta('fts_upto', 'done');
      const ins = this.db.prepare('INSERT OR REPLACE INTO chunks_fts(rowid, text) VALUES(?, ?)');
      this.db.exec('BEGIN');
      try {
        for (const r of rows) ins.run(r.id, r.text);
        this.setMeta('fts_upto', rows[rows.length - 1].id);
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
      await tick();
    }
  }

  /** Every file under the roots that file search reads: [{path, root, kind, mtime, size}]. */
  walk(only = null) {
    const out = [];
    const realRoots = this.roots.map((r) => {
      try {
        return fs.realpathSync(r);
      } catch {
        return null;
      }
    });
    const inside = (real) => realRoots.some((r) => r && (real === r || real.startsWith(r + path.sep)));
    // A root inside another (UPA_FILE_ROOTS is /shared plus each shared folder under it) is walked once, by the outer one.
    const nested = (i) => realRoots.some((r, j) => r && j !== i && (realRoots[i].startsWith(r + path.sep) || (r === realRoots[i] && j < i)));
    for (let i = 0; i < this.roots.length; i++) {
      const root = realRoots[i];
      if (!root || nested(i)) continue;
      const start = only ? path.resolve(only) : root;
      if (only && !(start === root || start.startsWith(root + path.sep))) continue;
      const stack = [start];
      while (stack.length) {
        const dir = stack.pop();
        let ents;
        try {
          ents = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const e of ents) {
          if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
          const p = path.join(dir, e.name);
          let st;
          try {
            st = fs.lstatSync(p);
            if (st.isSymbolicLink()) {
              // A link is read only when it points at a file inside a root (then under its own path); never a folder.
              const real = fs.realpathSync(p);
              if (!inside(real)) continue;
              st = fs.statSync(real);
              if (!st.isFile()) continue;
            }
          } catch {
            continue;
          }
          if (st.isDirectory()) stack.push(p);
          else if (st.isFile()) {
            const kind = kindOf(p);
            if (kind && st.size <= this.maxBytes && !this.skip?.(p)) out.push({ path: p, root, kind, mtime: st.mtimeMs, size: st.size });
          }
        }
      }
    }
    return out;
  }

  /** One incremental pass (only `folder` when given). Concurrent calls share the pass that is running. */
  pass({ folder = null, embed = true } = {}) {
    if (this.running) return this.running;
    this.running = this.#pass(folder, embed).finally(() => (this.running = null));
    return this.running;
  }

  async #pass(folder, embed = true) {
    if (!this.keywordOnly) this.need();
    const t0 = Date.now();
    await this.backfill();
    const sig = this.signature();
    if (this.meta('signature') !== sig) {
      if (this.meta('signature') !== null) this.log(`file-search: the model, dimensions or prompt style changed; reindexing everything`);
      this.db.exec('DELETE FROM chunks; DELETE FROM files; DELETE FROM chunks_fts;');
      this.setMeta('signature', sig);
      this.setMeta('dims', null);
      this.cache = null;
    }
    const extra = !folder && this.docs ? this.docs() : [];
    const files = [...this.walk(folder), ...extra];
    const seen = new Set(files.map((f) => f.path));
    const known = new Map(this.db.prepare('SELECT path, mtime, size, error FROM files').all().map((r) => [r.path, r]));
    const stats = { files: files.length, embedded: 0, unchanged: 0, removed: 0, errors: 0, chunks: 0, vectors: 0, ms: 0 };
    const old = this.db.prepare('SELECT id, text, vec FROM chunks WHERE path = ?');
    const delFts = this.db.prepare('DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE path = ?)');
    const del = this.db.prepare('DELETE FROM chunks WHERE path = ?');
    const ins = this.db.prepare('INSERT INTO chunks(path, ord, line, text, vec, ts) VALUES(?, ?, ?, ?, ?, ?)');
    const insFts = this.db.prepare('INSERT INTO chunks_fts(rowid, text) VALUES(?, ?)');
    const upFile = this.db.prepare('INSERT INTO files(path, root, kind, mtime, size, chunks, error, indexed_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET root=excluded.root, kind=excluded.kind, mtime=excluded.mtime, size=excluded.size, chunks=excluded.chunks, error=excluded.error, indexed_at=excluded.indexed_at');
    // 1. Every changed file: its chunks and their keywords (a chunk whose text is the same keeps its vector).
    for (const f of files) {
      const k = known.get(f.path);
      if (k && k.mtime === f.mtime && k.size === f.size) {
        stats.unchanged++;
        continue;
      }
      let chunks = [];
      let dates = [];
      let error = null;
      try {
        const text = typeof f.text === 'string' ? f.text : await extract(f.path, f.kind);
        chunks = text ? chunkText(text, f.kind) : [];
        dates = chunks.length && this.dates ? this.dates(text, chunks, f) : [];
      } catch (e) {
        error = String(e?.message ?? e).slice(0, 200);
        stats.errors++;
      }
      const reuse = new Map();
      for (const r of old.all(f.path)) if (r.vec) reuse.set(sha(r.text), r.vec);
      this.db.exec('BEGIN');
      try {
        delFts.run(f.path);
        del.run(f.path);
        chunks.forEach((c, i) => {
          const r = ins.run(f.path, i, c.line, c.text, reuse.get(sha(c.text)) ?? null, dates[i] ?? null);
          insFts.run(Number(r.lastInsertRowid), c.text);
        });
        upFile.run(f.path, f.root, f.kind, f.mtime, f.size, chunks.length, error, Date.now());
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
      stats.embedded++;
      stats.chunks += chunks.length;
      this.cache = null;
      await tick();
    }
    // Files gone (or now outside the roots, or in a folder turned off): out of the index.
    const scope = folder ? path.resolve(folder) : null;
    for (const p of known.keys()) {
      if (seen.has(p) || (scope && !(p === scope || p.startsWith(scope + path.sep)))) continue;
      // A document that is not a file (docs()) is only looked at in a whole pass.
      if (folder && !path.isAbsolute(p)) continue;
      delFts.run(p);
      del.run(p);
      this.db.prepare('DELETE FROM files WHERE path = ?').run(p);
      stats.removed++;
      this.cache = null;
    }
    // 2. The chunks with no vector yet, in batches: a service that stops leaves the rest for the next pass.
    if (this.embedder && embed) {
      try {
        stats.vectors = await this.#embedPending();
      } catch (e) {
        if (!(e instanceof EmbedError)) throw e;
        stats.ms = Date.now() - t0;
        this.recordPass(stats, e.message);
        if (this.keywordOnly) return { ...stats, error: e.message };
        throw e;
      }
    }
    stats.ms = Date.now() - t0;
    this.recordPass(stats, null);
    return stats;
  }

  async #embedPending() {
    const emb = this.embedder;
    const style = this.style;
    const next = this.db.prepare('SELECT c.id AS id, c.path AS path, c.text AS text FROM chunks c WHERE c.vec IS NULL AND c.id > ? ORDER BY c.id LIMIT 64');
    const put = this.db.prepare('UPDATE chunks SET vec = ? WHERE id = ?');
    let n = 0;
    let after = 0;
    for (;;) {
      const rows = next.all(after);
      if (!rows.length) return n;
      after = rows[rows.length - 1].id;
      const vecs = (await emb.embed(rows.map((r) => docText(r.text, path.basename(r.path), style)))).map((v) => shape(v, this.dims === 'auto' ? 0 : this.dims));
      const dims = this.meta('dims');
      if (dims === null) this.setMeta('dims', vecs[0].length);
      else if (Number(dims) !== vecs[0].length) throw new Error(`the service gave ${vecs[0].length} dimensions, the index has ${dims}: reindex`);
      this.db.exec('BEGIN');
      try {
        rows.forEach((r, i) => put.run(new Uint8Array(vecs[i].buffer, vecs[i].byteOffset, vecs[i].byteLength), r.id));
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
      n += rows.length;
      this.cache = null;
    }
  }

  recordPass(stats, error) {
    this.setMeta('last_pass', JSON.stringify({ at: Date.now(), ...stats, error }));
  }

  /** All vectors in one Float32Array (rows × dims) with their chunk ids, loaded once per change of the index. */
  vectors() {
    if (this.cache) return this.cache;
    const dims = Number(this.meta('dims') ?? 0);
    const rows = dims ? this.db.prepare('SELECT c.id AS id, c.path AS path, f.kind AS kind, c.ts AS ts, c.vec AS vec FROM chunks c JOIN files f ON f.path = c.path WHERE c.vec IS NOT NULL').all() : [];
    const mat = new Float32Array(rows.length * dims);
    const ids = new Array(rows.length);
    const paths = new Array(rows.length);
    const kinds = new Array(rows.length);
    const tss = new Array(rows.length);
    rows.forEach((r, i) => {
      tss[i] = r.ts;
      const v = new Float32Array(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength / 4);
      mat.set(v.subarray(0, dims), i * dims);
      ids[i] = r.id;
      paths[i] = r.path;
      kinds[i] = r.kind;
    });
    this.cache = { dims, mat, ids, paths, kinds, tss, n: rows.length };
    return this.cache;
  }

  /** The vector side: path → {score, id} of each file's best chunk (filtered). Null when there is no vector search. */
  async #byMeaning(query, accept) {
    if (!this.embedder) return null;
    const V = this.vectors();
    if (!V.n) return null;
    let q;
    try {
      q = shape((await this.embedder.embed([queryText(query, this.style)]))[0], this.dims === 'auto' ? 0 : this.dims);
    } catch (e) {
      if (this.keywordOnly && e instanceof EmbedError) return null; // the service is down: keywords alone
      throw e;
    }
    if (q.length !== V.dims) throw Object.assign(new Error(`the query has ${q.length} dimensions, the index ${V.dims}: reindex`), { status: 409 });
    const best = new Map();
    for (let i = 0; i < V.n; i++) {
      if (!accept(V.paths[i], V.kinds[i], V.tss[i])) continue;
      let s = 0;
      const o = i * V.dims;
      for (let j = 0; j < V.dims; j++) s += V.mat[o + j] * q[j];
      const b = best.get(V.paths[i]);
      if (!b || s > b.score) best.set(V.paths[i], { score: s, id: V.ids[i] });
    }
    return best;
  }

  /**
   * The keyword side: path → {score (bm25, higher is better), id, cov} of each file's best chunk (filtered); cov is
   * the share of the query's words that chunk has (all of them: an exact hit, which counts more in the fusion).
   */
  #byKeyword(query, accept, limit = 2000) {
    const m = ftsQuery(query);
    if (!m) return new Map();
    const words = queryWords(query);
    let rows;
    try {
      rows = this.db.prepare('SELECT f.rowid AS id, c.path AS path, fl.kind AS kind, c.ts AS ts, c.text AS text, bm25(chunks_fts) AS rank FROM chunks_fts f JOIN chunks c ON c.id = f.rowid JOIN files fl ON fl.path = c.path WHERE chunks_fts MATCH ? ORDER BY rank LIMIT ?').all(m, limit);
    } catch {
      return new Map();
    }
    const best = new Map();
    for (const r of rows) {
      if (!accept(r.path, r.kind, r.ts)) continue;
      const s = -r.rank;
      const b = best.get(r.path);
      if (b && s <= b.score) continue;
      const lower = r.text.toLowerCase();
      best.set(r.path, { score: s, id: r.id, cov: words.filter((w) => lower.includes(w)).length / words.length });
    }
    return best;
  }

  /**
   * The best chunk of each of the k best files: [{path, score, snippet, line, ts, match}]. Keyword (bm25) and meaning
   * (cosine) ranks merged by reciprocal rank fusion; `match` says which found it (keyword, meaning or both). `filter`
   * (path, kind, the chunk's date or null) → false leaves a chunk out. The query is cut to MAX_QUERY characters.
   */
  async search(query, { k = 8, folder = null, kind = null, filter = null, snippet = SNIPPET } = {}) {
    if (!this.keywordOnly) this.need();
    if (this.embedder && this.meta('signature') !== null && this.meta('signature') !== this.signature()) {
      if (!this.keywordOnly) throw Object.assign(new Error('the index was made with another model or settings: it is being rebuilt (file_reindex), try again after'), { status: 409 });
    }
    const q = capQuery(query);
    if (!q) return [];
    const scope = folder ? path.resolve(folder) : null;
    const accept = (p, kd, ts) => (!kind || kd === kind) && (!scope || p === scope || p.startsWith(scope + path.sep)) && (!filter || filter(p, kd, ts));
    const fresh = this.meta('signature') === this.signature();
    const meaning = fresh ? await this.#byMeaning(q, accept) : null;
    const words = this.#byKeyword(q, accept);
    const rank = (m) => new Map([...(m ?? new Map()).entries()].sort((a, b) => b[1].score - a[1].score).map(([p], i) => [p, i + 1]));
    const rm = rank(meaning);
    const rw = rank(words);
    const fused = new Map();
    for (const p of new Set([...rm.keys(), ...rw.keys()])) {
      const a = rm.get(p);
      const b = rw.get(p);
      // Meaning counts 1, a keyword hit 0.5 to 1.5 by how many of the query's words it has (all: an exact hit).
      const score = (a ? 1 / (RRF_K + a) : 0) + (b ? (0.5 + words.get(p).cov) / (RRF_K + b) : 0);
      // The chunk shown: the closest by meaning when the vectors found the file, else the best keyword chunk.
      const id = (a ? meaning.get(p).id : words.get(p).id);
      fused.set(p, { score, id, match: a && b ? 'both' : a ? 'meaning' : 'keyword', cos: a ? meaning.get(p).score : null });
    }
    const top = [...fused.entries()].sort((x, y) => y[1].score - x[1].score).slice(0, Math.max(1, Math.min(50, k)));
    const get = this.db.prepare('SELECT text, line, ts FROM chunks WHERE id = ?');
    return top.map(([p, b]) => {
      const c = get.get(b.id);
      return { path: p, score: Math.round(b.score * 10000) / 10000, snippet: c.text.replace(/\s+/g, ' ').slice(0, snippet), line: c.line, ts: c.ts ?? null, match: b.match };
    });
  }

  /** Files, chunks, the last pass, the files that failed. */
  status() {
    const files = this.db.prepare('SELECT COUNT(*) AS n FROM files').get().n;
    const chunks = this.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n;
    const errors = this.db.prepare('SELECT path, error FROM files WHERE error IS NOT NULL ORDER BY indexed_at DESC LIMIT 10').all().map((r) => ({ path: r.path, error: r.error }));
    const errorCount = this.db.prepare('SELECT COUNT(*) AS n FROM files WHERE error IS NOT NULL').get().n;
    let last = null;
    try {
      last = JSON.parse(this.meta('last_pass') ?? 'null');
    } catch {}
    const dims = this.meta('dims');
    const pendingVectors = this.db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE vec IS NULL').get().n;
    const keywordIndex = this.meta('fts_upto') === 'done' || this.meta('fts_upto') === null ? 'ready' : 'filling';
    return { files, chunks, pendingVectors, keywordIndex, dims: dims === null ? null : Number(dims), model: this.service?.model ?? null, promptStyle: this.style, lastPass: last, errorCount, errors, running: !!this.running, roots: this.roots };
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }
}

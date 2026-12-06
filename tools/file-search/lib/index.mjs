// File search's index (tools/file-search, docs/kriya-one/FILE-SEARCH.md): the user's folders in chunks, each with
// its vector from the user's own embedding service, in one SQLite file (node:sqlite, no npm dependency). A pass is
// incremental (path + mtime + size), never follows a symlink out of the roots, skips .git, node_modules, dot folders,
// build output, what a .gitignore / .kriyaignore leaves out, binaries and files over the size cap. A model, dimension
// or prompt-style change empties the index (a full reindex).
//
// Search is hybrid (0.4.12, MEM1): SQLite FTS5 keyword ranking (bm25: names, ids, exact phrases) and cosine over the
// vectors, merged by reciprocal rank fusion (a keyword hit weighted by how many of the query's words it has). A pass
// first reads every changed file into chunks and the keyword index (a chunk whose text didn't change keeps its
// vector), then embeds the chunks that have no vector yet: so a pass the embedding service stops half way resumes
// where it was, and keyword search already finds what the vectors don't have yet. `keywordOnly: true` (the memory
// index) works with no embedding service at all, and a service that is down only delays the vectors.
//
// 0.4.14 (responsiveness): this runs in the server's jobs process (server/jobsworker.ts), never in its main thread,
// and every step is a bounded batch followed by `gate()` (a yield, where the jobs process can pause or cancel it):
// - the counts (files, chunks, chunks without a vector, files that failed) are kept in `meta`, changed in the same
//   transaction as the rows, so status() reads 4 rows instead of scanning the index (an older index is counted once,
//   in batches, by the next pass);
// - files that left (gone, a folder turned off) leave 500 at a time in a transaction; a root that vanished (not
//   there, or empty while the index has more than 1,000 of its files) is not purged: it is reported as unavailable;
// - changed files are written up to 32 per transaction (synchronous=NORMAL in WAL: an index can lose its last
//   commits on a power cut, never its consistency);
// - a signature change drops and recreates the tables (no row-by-row DELETE);
// - the vectors are kept in memory only up to VEC_CACHE_BYTES; a bigger index is scored page by page from disk.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chunkText } from './chunk.mjs';
import { docText, EmbedError, embedder, queryText, resolveStyle, shape } from './embed.mjs';
import { extract, kindOf, MAX_BYTES } from './extract.mjs';
import { ignored, readIgnore } from './ignore.mjs';

/** Folders never walked (dot folders aren't either). */
export const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.cache', 'dist', 'build', 'target', 'vendor', 'bower_components', 'coverage', 'site-packages', 'Pods', 'DerivedData', '.next', '.nuxt', '.terraform', '.gradle', '.idea', '.vscode', '.tox']);
const SNIPPET = 300;
/** A search query is cut to this many characters (a pasted prompt as a query wrecks recall; MEM1). */
export const MAX_QUERY = 250;
/** Reciprocal rank fusion's constant (the usual 60). */
const RRF_K = 60;
const FTS_BATCH = 500;
/** Paths removed per transaction. */
export const PURGE_BATCH = 500;
/** Changed files written per transaction (at most; fewer when ~40 ms of work is done). */
const WRITE_BATCH = 32;
/** Walk entries between two yields. */
const WALK_YIELD = 500;
/** A root that walks empty while the index has more than this many of its files is not purged (it likely vanished). */
export const VANISHED_MIN = 1000;
/** Vectors kept in memory between searches up to this size; above it a search reads them page by page. */
export const VEC_CACHE_BYTES = (Number(process.env.UPA_FILESEARCH_VEC_CACHE_MB) || 192) * 1024 * 1024;
const VEC_PAGE = 20_000;
const COUNTERS = ['n_files', 'n_chunks', 'n_pending', 'n_errors'];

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
const within = (p, dir) => p === dir || p.startsWith(dir + path.sep);
/** The upper bound of every path inside `dir` (for a range query on the path index). */
const rangeEnd = (dir) => dir + String.fromCharCode(path.sep.charCodeAt(0) + 1);

const SCHEMA = `CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, root TEXT, kind TEXT, mtime REAL, size INTEGER, chunks INTEGER, error TEXT, indexed_at INTEGER);
  CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, path TEXT, ord INTEGER, line INTEGER, text TEXT, vec BLOB, ts TEXT);
  CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);`;
const FTS_SCHEMA = "CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, tokenize = 'unicode61 remove_diacritics 2')";
const ERR_INDEX = 'CREATE INDEX IF NOT EXISTS files_err ON files(indexed_at) WHERE error IS NOT NULL';

export class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

export class FileIndex {
  /**
   * db: the SQLite file. roots: the folders to index (absolute). excludes: folders inside them left out (the deepest
   * of a root and an exclude around a path decides). service: {url, token?, model?} (null: none, then every pass and
   * search says so, unless keywordOnly). promptStyle: auto | embeddinggemma | none. dims: 'auto' or 512 / 256 / 128.
   * keywordOnly: a pass and a search work without a service (keyword ranking alone), and a service that is down
   * leaves the vectors for a later pass instead of failing it. docs(): extra documents that are not files
   * ([{path, root, kind, mtime, size, text}]; may be async). skip(path): a file not to index. dates(text, chunks, doc):
   * a date (ISO) per chunk, kept with it. mode: the SQLite file's permissions (e.g. 0o600). exts: the file extensions
   * read (null: every kind extract.mjs knows). maxBytes / maxBytesFor(kind): a file's size cap. maxFiles / maxRootBytes:
   * a root's caps (the walk stops there and says so). ignoreFiles: read .gitignore / .kriyaignore. gate(): awaited
   * between batches (pause, cancel); a yield by default.
   */
  constructor({ db, roots = [], excludes = [], service = null, promptStyle = 'auto', dims = 'auto', maxBytes = MAX_BYTES, maxBytesFor = null, maxFiles = Infinity, maxRootBytes = Infinity, exts = null, ignoreFiles = false, log = () => {}, fetchImpl, keywordOnly = false, docs = null, skip = null, dates = null, mode = null, gate = null }) {
    fs.mkdirSync(path.dirname(db), { recursive: true });
    this.file = db;
    this.db = new DatabaseSync(db);
    if (mode) for (const f of [db, `${db}-wal`, `${db}-shm`]) fs.existsSync(f) && fs.chmodSync(f, mode);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT); ${SCHEMA}`);
    if (mode) for (const f of [db, `${db}-wal`, `${db}-shm`]) fs.existsSync(f) && fs.chmodSync(f, mode);
    // 0.4.12: a date per chunk (the memory index's chat messages) and the keyword index. Both only added to an older file.
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('chunks') WHERE name = 'ts'").get()) this.db.exec('ALTER TABLE chunks ADD COLUMN ts TEXT');
    const hadFts = !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunks_fts'").get();
    this.db.exec(FTS_SCHEMA);
    // A new file: nothing to fill in or count. An older one with chunks: filled in by backfill() and counted by
    // recount(), in batches (the next pass).
    const empty = !this.db.prepare('SELECT 1 FROM chunks LIMIT 1').get() && !this.db.prepare('SELECT 1 FROM files LIMIT 1').get();
    if (!hadFts) this.setMeta('fts_upto', empty ? 'done' : '0');
    if (empty) this.db.exec(ERR_INDEX);
    if (this.meta('counted') === null) {
      if (empty) this.#zeroCounters();
      else this.setMeta('counted', '0');
    }
    this.maxBytes = maxBytes;
    this.maxBytesFor = maxBytesFor;
    this.maxFiles = maxFiles;
    this.maxRootBytes = maxRootBytes;
    this.exts = exts ? new Set(exts) : null;
    this.ignoreFiles = ignoreFiles;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.keywordOnly = keywordOnly;
    this.docs = docs;
    this.skip = skip;
    this.dates = dates;
    this.gate = gate ?? tick;
    this.running = null;
    this.cache = null;
    this.phase = null;
    this.unavailable = [];
    this.capped = [];
    this.configure({ roots, excludes, service, promptStyle, dims });
  }

  /** New roots, service or settings (Settings → Code & files); the next pass reindexes what they change. */
  configure({ roots, excludes, service, promptStyle, dims }) {
    if (roots) this.roots = [...new Set(roots.map((r) => path.resolve(r)))];
    if (excludes) this.excludes = [...new Set(excludes.map((r) => path.resolve(r)))];
    this.excludes ??= [];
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

  #zeroCounters() {
    for (const k of COUNTERS) this.setMeta(k, '0');
    this.setMeta('counted', '1');
  }

  /** Change the cached counts (inside the caller's transaction); nothing while an older index isn't counted yet. */
  #bump(files, chunks, pending, errors) {
    if (this.meta('counted') !== '1') return;
    const up = (this.bumpStmt ??= this.db.prepare('UPDATE meta SET value = CAST(value AS INTEGER) + ? WHERE key = ?'));
    if (files) up.run(files, 'n_files');
    if (chunks) up.run(chunks, 'n_chunks');
    if (pending) up.run(pending, 'n_pending');
    if (errors) up.run(errors, 'n_errors');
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

  #tx(fn) {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** An index from before 0.4.12: its chunks into the keyword index, FTS_BATCH at a time (yielding between), resumable. */
  async backfill() {
    for (;;) {
      const upto = this.meta('fts_upto');
      if (upto === null || upto === 'done') return;
      const rows = this.db.prepare('SELECT id, text FROM chunks WHERE id > ? ORDER BY id LIMIT ?').all(Number(upto), FTS_BATCH);
      if (!rows.length) return void this.setMeta('fts_upto', 'done');
      const ins = this.db.prepare('INSERT OR REPLACE INTO chunks_fts(rowid, text) VALUES(?, ?)');
      this.#tx(() => {
        for (const r of rows) ins.run(r.id, r.text);
        this.setMeta('fts_upto', rows[rows.length - 1].id);
      });
      await this.gate();
    }
  }

  /** An index from before 0.4.14: its counts, by ranges of ids (yielding between), then kept up to date. */
  async recount() {
    if (this.meta('counted') === '1') return;
    this.phase = 'counting';
    const max = this.db.prepare('SELECT MAX(id) AS m FROM chunks').get().m ?? 0;
    const range = this.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(vec IS NULL), 0) AS p FROM chunks WHERE id > ? AND id <= ?');
    let chunks = 0;
    let pending = 0;
    for (let lo = 0; lo < max; lo += 50_000) {
      const r = range.get(lo, lo + 50_000);
      chunks += r.n;
      pending += r.p;
      await this.gate();
    }
    const fr = this.db.prepare('SELECT rowid AS id, error FROM files WHERE rowid > ? ORDER BY rowid LIMIT 20000');
    let files = 0;
    let errors = 0;
    for (let after = 0; ; ) {
      const rows = fr.all(after);
      if (!rows.length) break;
      files += rows.length;
      for (const r of rows) if (r.error !== null) errors++;
      after = rows[rows.length - 1].id;
      await this.gate();
    }
    this.#tx(() => {
      this.setMeta('n_files', files);
      this.setMeta('n_chunks', chunks);
      this.setMeta('n_pending', pending);
      this.setMeta('n_errors', errors);
      this.setMeta('counted', '1');
    });
  }

  /** The root (deepest) or exclude around a path decides: true when it is indexed. */
  #wanted(p) {
    let best = -1;
    let on = false;
    for (const r of this.roots) if (within(p, r) && r.length > best) [best, on] = [r.length, true];
    for (const x of this.excludes) if (within(p, x) && x.length >= best) [best, on] = [x.length, false];
    return on;
  }

  /**
   * Every file under the roots that file search reads: [{path, root, kind, mtime, size}] (yielding every WALK_YIELD
   * entries). Also sets `rootFiles` (root → files found) and `capped` (the roots that hit a cap).
   */
  async walk(only = null) {
    const out = [];
    const seen = new Set();
    this.rootFiles = new Map();
    this.capped = [];
    const realRoots = this.roots.map((r) => {
      try {
        return fs.realpathSync(r);
      } catch {
        return null;
      }
    });
    const realExcl = new Set(this.excludes.flatMap((x) => [x, (() => { try { return fs.realpathSync(x); } catch { return x; } })()]));
    const inside = (real) => realRoots.some((r) => r && within(real, r));
    // A root inside another is walked on its own (with its own caps), and the outer one steps over it.
    const otherRoot = new Set(realRoots.filter(Boolean));
    let n = 0;
    for (let i = 0; i < this.roots.length; i++) {
      const root = realRoots[i];
      if (!root || realRoots.indexOf(root) < i) continue;
      const start = only ? path.resolve(only) : root;
      if (only && !within(start, root)) continue;
      let files = 0;
      let bytes = 0;
      let cap = null;
      const stack = [{ dir: start, ign: this.ignoreFiles ? this.#ignoresAbove(root, start) : [] }];
      while (stack.length && !cap) {
        const { dir, ign: above } = stack.pop();
        const own = this.ignoreFiles ? readIgnore(dir) : null;
        const ign = own ? [...above, own] : above;
        let ents;
        try {
          ents = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const e of ents) {
          if (++n % WALK_YIELD === 0) await this.gate();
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
          if (st.isDirectory()) {
            if (realExcl.has(p) || (otherRoot.has(p) && p !== root)) continue;
            if (ign.length && ignored(ign, p, true)) continue;
            stack.push({ dir: p, ign });
          } else if (st.isFile()) {
            const kind = kindOf(p);
            if (!kind || seen.has(p)) continue;
            if (this.exts && !this.exts.has(path.extname(p).slice(1).toLowerCase())) continue;
            if (st.size > (this.maxBytesFor?.(kind) ?? this.maxBytes) || this.skip?.(p)) continue;
            if (ign.length && ignored(ign, p, false)) continue;
            if (files + 1 > this.maxFiles) cap = 'files';
            else if (bytes + st.size > this.maxRootBytes) cap = 'bytes';
            if (cap) break;
            files++;
            bytes += st.size;
            seen.add(p);
            out.push({ path: p, root, kind, mtime: st.mtimeMs, size: st.size });
          }
        }
      }
      this.rootFiles.set(this.roots[i], files);
      if (cap) this.capped.push({ root: this.roots[i], cap, files, bytes });
    }
    return out;
  }

  /** The ignore files of the folders from a root down to (not including) a folder in it (a pass of one folder). */
  #ignoresAbove(root, dir) {
    const out = [];
    for (let d = root; d !== dir && within(dir, d); d = path.join(d, dir.slice(d.length + 1).split(path.sep)[0])) {
      const own = readIgnore(d);
      if (own) out.push(own);
    }
    return out;
  }

  /** What a pass of these roots would read: {files, bytes, capped} (a dry run: nothing is written). */
  async estimate() {
    const files = await this.walk();
    return { files: files.length, bytes: files.reduce((s, f) => s + f.size, 0), capped: this.capped };
  }

  /** One incremental pass (only `folder` when given). Concurrent calls share the pass that is running. */
  pass({ folder = null, embed = true } = {}) {
    if (this.running) return this.running;
    this.running = this.#pass(folder, embed).finally(() => ((this.running = null), (this.phase = null)));
    return this.running;
  }

  /** The tables emptied the cheap way: dropped and made again (one metadata change, not a DELETE per row). */
  #wipe() {
    this.#tx(() => {
      this.db.exec('DROP TABLE IF EXISTS chunks_fts; DROP TABLE IF EXISTS chunks; DROP TABLE IF EXISTS files;');
      this.db.exec(SCHEMA);
      this.db.exec(FTS_SCHEMA);
      this.db.exec(ERR_INDEX);
      this.setMeta('fts_upto', 'done');
      for (const k of COUNTERS) this.setMeta(k, '0');
      this.setMeta('counted', '1');
    });
  }

  async #pass(folder, embed = true) {
    if (!this.keywordOnly) this.need();
    const t0 = Date.now();
    this.setMeta('job', JSON.stringify({ kind: 'pass', folder, at: t0 }));
    this.phase = 'backfill';
    await this.backfill();
    await this.recount();
    this.db.exec(ERR_INDEX);
    const sig = this.signature();
    if (this.meta('signature') !== sig) {
      if (this.meta('signature') !== null) this.log(`file-search: the model, dimensions or prompt style changed; reindexing everything`);
      this.#wipe();
      this.setMeta('signature', sig);
      this.setMeta('dims', null);
      this.cache = null;
    }
    this.phase = 'walking';
    const extra = !folder && this.docs ? await this.docs() : [];
    const files = [...(await this.walk(folder)), ...extra];
    const seen = new Set(files.map((f) => f.path));
    const stats = { files: files.length, embedded: 0, unchanged: 0, removed: 0, errors: 0, chunks: 0, vectors: 0, ms: 0 };
    const known = this.db.prepare('SELECT mtime, size, error FROM files WHERE path = ?');
    const old = this.db.prepare('SELECT id, text, vec FROM chunks WHERE path = ?');
    const delFts = this.db.prepare('DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE path = ?)');
    const del = this.db.prepare('DELETE FROM chunks WHERE path = ?');
    const delFile = this.db.prepare('DELETE FROM files WHERE path = ?');
    const count = this.db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(vec IS NULL), 0) AS p FROM chunks WHERE path = ?');
    const ins = this.db.prepare('INSERT INTO chunks(path, ord, line, text, vec, ts) VALUES(?, ?, ?, ?, ?, ?)');
    const insFts = this.db.prepare('INSERT INTO chunks_fts(rowid, text) VALUES(?, ?)');
    const upFile = this.db.prepare('INSERT INTO files(path, root, kind, mtime, size, chunks, error, indexed_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET root=excluded.root, kind=excluded.kind, mtime=excluded.mtime, size=excluded.size, chunks=excluded.chunks, error=excluded.error, indexed_at=excluded.indexed_at');
    // 1. Every changed file: its chunks and their keywords (a chunk whose text is the same keeps its vector), up to
    //    WRITE_BATCH files per transaction.
    this.phase = 'reading';
    let batch = [];
    const write = () => {
      if (!batch.length) return;
      const items = batch;
      batch = [];
      this.#tx(() => {
        for (const { f, chunks, dates, error, k } of items) {
          const reuse = new Map();
          let oldN = 0;
          let oldP = 0;
          for (const r of old.all(f.path)) {
            oldN++;
            if (r.vec) reuse.set(sha(r.text), r.vec);
            else oldP++;
          }
          delFts.run(f.path);
          del.run(f.path);
          let newP = 0;
          chunks.forEach((c, i) => {
            const vec = reuse.get(sha(c.text)) ?? null;
            if (!vec) newP++;
            const r = ins.run(f.path, i, c.line, c.text, vec, dates[i] ?? null);
            insFts.run(Number(r.lastInsertRowid), c.text);
          });
          upFile.run(f.path, f.root, f.kind, f.mtime, f.size, chunks.length, error, Date.now());
          this.#bump(k ? 0 : 1, chunks.length - oldN, newP - oldP, (error ? 1 : 0) - (k?.error ? 1 : 0));
        }
      });
      this.cache = null;
    };
    let t = Date.now();
    for (const f of files) {
      const k = known.get(f.path);
      if (k && k.mtime === f.mtime && k.size === f.size) {
        stats.unchanged++;
        if (stats.unchanged % WALK_YIELD === 0) await this.gate();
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
      batch.push({ f, chunks, dates, error, k });
      stats.embedded++;
      stats.chunks += chunks.length;
      if (batch.length >= WRITE_BATCH || Date.now() - t > 40) {
        write();
        await this.gate();
        t = Date.now();
      }
    }
    write();
    // 2. Files gone (or now outside the roots, or in a folder turned off): out of the index, PURGE_BATCH per
    //    transaction. A root that vanished keeps its files (a disk not mounted, a share gone: not "deleted").
    this.phase = 'removing';
    const scope = folder ? path.resolve(folder) : null;
    this.unavailable = [];
    const vanished = new Set();
    for (const r of this.roots) {
      if (scope && !within(r, scope) && !within(scope, r)) continue;
      let gone = false;
      try {
        gone = !fs.statSync(r).isDirectory();
      } catch {
        gone = true;
      }
      if (!gone && (this.rootFiles?.get(r) ?? 0) === 0) {
        const n = this.db.prepare('SELECT COUNT(*) AS n FROM (SELECT 1 FROM files WHERE path > ? AND path < ? LIMIT ?)').get(r + path.sep, rangeEnd(r), VANISHED_MIN + 1).n;
        gone = n > VANISHED_MIN;
      }
      if (gone) {
        vanished.add(r);
        this.unavailable.push(r);
      }
    }
    if (vanished.size) this.log(`file-search: not there (or empty) now, so not purged: ${[...vanished].join(', ')}`);
    const page = this.db.prepare('SELECT path, error FROM files WHERE path > ? ORDER BY path LIMIT ?');
    const pageIn = this.db.prepare('SELECT path, error FROM files WHERE path > ? AND path < ? ORDER BY path LIMIT ?');
    let after = scope ? scope : '';
    for (;;) {
      const rows = scope ? pageIn.all(after, rangeEnd(scope), PURGE_BATCH * 4) : page.all(after, PURGE_BATCH * 4);
      if (!rows.length) break;
      after = rows[rows.length - 1].path;
      const drop = rows.filter((r) => {
        if (seen.has(r.path)) return false;
        // A document that is not a file (docs()) is only looked at in a whole pass.
        if (!path.isAbsolute(r.path)) return !folder;
        if (scope && !within(r.path, scope)) return false;
        // Inside a vanished root, and wanted: kept until it is back.
        for (const v of vanished) if (within(r.path, v) && this.#wanted(r.path)) return false;
        return true;
      });
      for (let i = 0; i < drop.length; i += PURGE_BATCH) {
        const part = drop.slice(i, i + PURGE_BATCH);
        this.#tx(() => {
          for (const r of part) {
            const c = count.get(r.path);
            delFts.run(r.path);
            del.run(r.path);
            delFile.run(r.path);
            this.#bump(-1, -c.n, -c.p, r.error !== null ? -1 : 0);
          }
        });
        stats.removed += part.length;
        this.cache = null;
        await this.gate();
      }
      if (!drop.length) await this.gate();
    }
    // 3. The chunks with no vector yet, in batches: a service that stops leaves the rest for the next pass.
    if (this.embedder && embed) {
      this.phase = 'embedding';
      try {
        stats.vectors = await this.#embedPending();
      } catch (e) {
        if (!(e instanceof EmbedError)) throw e;
        stats.ms = Date.now() - t0;
        this.recordPass(stats, e.message);
        this.setMeta('job', null);
        if (this.keywordOnly) return { ...stats, error: e.message };
        throw e;
      }
    }
    stats.ms = Date.now() - t0;
    this.recordPass(stats, null);
    this.setMeta('job', null);
    return stats;
  }

  async #embedPending() {
    const emb = this.embedder;
    const style = this.style;
    const next = this.db.prepare('SELECT c.id AS id, c.path AS path, c.text AS text FROM chunks c WHERE c.vec IS NULL AND c.id > ? ORDER BY c.id LIMIT 64');
    const put = this.db.prepare('UPDATE chunks SET vec = ? WHERE id = ? AND vec IS NULL');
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
      this.#tx(() => {
        let done = 0;
        rows.forEach((r, i) => (done += Number(put.run(new Uint8Array(vecs[i].buffer, vecs[i].byteOffset, vecs[i].byteLength), r.id).changes)));
        this.#bump(0, 0, -done, 0);
      });
      n += rows.length;
      this.cache = null;
      await this.gate();
    }
  }

  recordPass(stats, error) {
    this.setMeta('last_pass', JSON.stringify({ at: Date.now(), ...stats, error, unavailable: this.unavailable, capped: this.capped }));
  }

  /**
   * All vectors in one Float32Array (rows × dims) with their chunk ids, loaded once per change of the index, when
   * they fit in VEC_CACHE_BYTES; null when they don't (a search then reads them page by page).
   */
  vectors() {
    if (this.cache) return this.cache;
    const dims = Number(this.meta('dims') ?? 0);
    const n = Number(this.meta('n_chunks') ?? 0) - Number(this.meta('n_pending') ?? 0);
    // Not counted yet (an older index before its first pass) or too big: null, and a search reads them page by page.
    if (!dims || this.meta('counted') !== '1' || n * dims * 4 > VEC_CACHE_BYTES) return null;
    const rows = this.db.prepare('SELECT c.id AS id, c.path AS path, f.kind AS kind, c.ts AS ts, c.vec AS vec FROM chunks c JOIN files f ON f.path = c.path WHERE c.vec IS NOT NULL').all();
    if (rows.length * dims * 4 > VEC_CACHE_BYTES) return null;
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
    const dims = Number(this.meta('dims') ?? 0);
    if (!dims) return null;
    let q;
    try {
      q = shape((await this.embedder.embed([queryText(query, this.style)]))[0], this.dims === 'auto' ? 0 : this.dims);
    } catch (e) {
      if (this.keywordOnly && e instanceof EmbedError) return null; // the service is down: keywords alone
      throw e;
    }
    if (q.length !== dims) throw Object.assign(new Error(`the query has ${q.length} dimensions, the index ${dims}: reindex`), { status: 409 });
    const best = new Map();
    const score = (id, p, kind, ts, vec, o) => {
      if (!accept(p, kind, ts)) return;
      let s = 0;
      for (let j = 0; j < dims; j++) s += vec[o + j] * q[j];
      const b = best.get(p);
      if (!b || s > b.score) best.set(p, { score: s, id });
    };
    const V = this.vectors();
    if (V) {
      if (!V.n) return null;
      for (let i = 0; i < V.n; i++) score(V.ids[i], V.paths[i], V.kinds[i], V.tss[i], V.mat, i * dims);
      return best;
    }
    // Too big to keep in memory: page by page from disk (bounded memory; yields between pages).
    const pg = this.db.prepare('SELECT c.id AS id, c.path AS path, f.kind AS kind, c.ts AS ts, c.vec AS vec FROM chunks c JOIN files f ON f.path = c.path WHERE c.id > ? AND c.vec IS NOT NULL ORDER BY c.id LIMIT ?');
    for (let after = 0; ; ) {
      const rows = pg.all(after, VEC_PAGE);
      if (!rows.length) break;
      for (const r of rows) score(r.id, r.path, r.kind, r.ts, new Float32Array(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength / 4), 0);
      after = rows[rows.length - 1].id;
      await tick(); // a search is never paused (only background work is)
    }
    return best.size ? best : null;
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
    const accept = (p, kd, ts) => (!kind || kd === kind) && (!scope || within(p, scope)) && (!filter || filter(p, kd, ts));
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
      const id = a ? meaning.get(p).id : words.get(p).id;
      fused.set(p, { score, id, match: a && b ? 'both' : a ? 'meaning' : 'keyword', cos: a ? meaning.get(p).score : null });
    }
    const top = [...fused.entries()].sort((x, y) => y[1].score - x[1].score).slice(0, Math.max(1, Math.min(50, k)));
    const get = this.db.prepare('SELECT text, line, ts FROM chunks WHERE id = ?');
    return top.flatMap(([p, b]) => {
      const c = get.get(b.id);
      if (!c) return [];
      return [{ path: p, score: Math.round(b.score * 10000) / 10000, snippet: c.text.replace(/\s+/g, ' ').slice(0, snippet), line: c.line, ts: c.ts ?? null, match: b.match }];
    });
  }

  /**
   * Files, chunks, the last pass, the files that failed: from the cached counts (O(1); null while an older index
   * isn't counted yet), never a scan of the index.
   */
  status() {
    const counted = this.meta('counted') === '1';
    const n = (k) => (counted ? Number(this.meta(k) ?? 0) : null);
    let errors = [];
    try {
      errors = this.db.prepare('SELECT path, error FROM files INDEXED BY files_err WHERE error IS NOT NULL ORDER BY indexed_at DESC LIMIT 10').all().map((r) => ({ path: r.path, error: r.error }));
    } catch {
      /* no files_err index yet (an older file before its first pass): none listed */
    }
    let last = null;
    try {
      last = JSON.parse(this.meta('last_pass') ?? 'null');
    } catch {}
    let job = null;
    try {
      job = JSON.parse(this.meta('job') ?? 'null');
    } catch {}
    const dims = this.meta('dims');
    const keywordIndex = this.meta('fts_upto') === 'done' || this.meta('fts_upto') === null ? 'ready' : 'filling';
    return { files: n('n_files'), chunks: n('n_chunks'), pendingVectors: n('n_pending'), keywordIndex, dims: dims === null ? null : Number(dims), model: this.service?.model ?? null, promptStyle: this.style, lastPass: last, errorCount: n('n_errors'), errors, running: !!this.running, phase: this.phase, interrupted: !this.running && !!job, roots: this.roots, excludes: this.excludes, unavailable: this.running ? this.unavailable : (last?.unavailable ?? []), capped: this.running ? this.capped : (last?.capped ?? []) };
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }
}

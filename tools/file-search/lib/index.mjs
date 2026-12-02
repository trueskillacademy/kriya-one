// File search's index (tools/file-search, docs/kriya-one/FILE-SEARCH.md): the user's folders in chunks, each with
// its vector from the user's own embedding service, in one SQLite file (node:sqlite, no npm dependency). A pass is
// incremental (path + mtime + size), never follows a symlink out of the roots, skips .git, node_modules, dot folders,
// binaries and files over 5 MB. A model, dimension or prompt-style change empties the index (a full reindex). Search
// is brute-force cosine over the vectors, kept in memory as one Float32Array between passes.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chunkText } from './chunk.mjs';
import { docText, EmbedError, embedder, queryText, resolveStyle, shape } from './embed.mjs';
import { extract, kindOf, MAX_BYTES } from './extract.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.cache']);
const SNIPPET = 300;

export class FileIndex {
  /**
   * db: the SQLite file. roots: the folders to index (absolute). service: {url, token?, model?} (null: none, then
   * every pass and search says so). promptStyle: auto | embeddinggemma | none. dims: 'auto' or 512 / 256 / 128.
   */
  constructor({ db, roots = [], service = null, promptStyle = 'auto', dims = 'auto', maxBytes = MAX_BYTES, log = () => {}, fetchImpl }) {
    fs.mkdirSync(path.dirname(db), { recursive: true });
    this.file = db;
    this.db = new DatabaseSync(db);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, root TEXT, kind TEXT, mtime REAL, size INTEGER, chunks INTEGER, error TEXT, indexed_at INTEGER);
      CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, path TEXT, ord INTEGER, line INTEGER, text TEXT, vec BLOB);
      CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);`);
    this.maxBytes = maxBytes;
    this.log = log;
    this.fetchImpl = fetchImpl;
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
            if (kind && st.size <= this.maxBytes) out.push({ path: p, root, kind, mtime: st.mtimeMs, size: st.size });
          }
        }
      }
    }
    return out;
  }

  /** One incremental pass (only `folder` when given). Concurrent calls share the pass that is running. */
  pass({ folder = null } = {}) {
    if (this.running) return this.running;
    this.running = this.#pass(folder).finally(() => (this.running = null));
    return this.running;
  }

  async #pass(folder) {
    const emb = this.need();
    const t0 = Date.now();
    const sig = this.signature();
    if (this.meta('signature') !== sig) {
      if (this.meta('signature') !== null) this.log(`file-search: the model, dimensions or prompt style changed; reindexing everything`);
      this.db.exec('DELETE FROM chunks; DELETE FROM files;');
      this.setMeta('signature', sig);
      this.setMeta('dims', null);
      this.cache = null;
    }
    const files = this.walk(folder);
    const seen = new Set(files.map((f) => f.path));
    const known = new Map(this.db.prepare('SELECT path, mtime, size, error FROM files').all().map((r) => [r.path, r]));
    const stats = { files: files.length, embedded: 0, unchanged: 0, removed: 0, errors: 0, chunks: 0, ms: 0 };
    const style = this.style;
    const del = this.db.prepare('DELETE FROM chunks WHERE path = ?');
    const ins = this.db.prepare('INSERT INTO chunks(path, ord, line, text, vec) VALUES(?, ?, ?, ?, ?)');
    const upFile = this.db.prepare('INSERT INTO files(path, root, kind, mtime, size, chunks, error, indexed_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET root=excluded.root, kind=excluded.kind, mtime=excluded.mtime, size=excluded.size, chunks=excluded.chunks, error=excluded.error, indexed_at=excluded.indexed_at');
    for (const f of files) {
      const k = known.get(f.path);
      if (k && k.mtime === f.mtime && k.size === f.size) {
        stats.unchanged++;
        continue;
      }
      let chunks = [];
      let error = null;
      let vecs = [];
      try {
        const text = await extract(f.path, f.kind);
        chunks = text ? chunkText(text, f.kind) : [];
        if (chunks.length) {
          const title = path.basename(f.path);
          vecs = (await emb.embed(chunks.map((c) => docText(c.text, title, style)))).map((v) => shape(v, this.dims === 'auto' ? 0 : this.dims));
          const dims = this.meta('dims');
          if (dims === null) this.setMeta('dims', vecs[0].length);
          else if (Number(dims) !== vecs[0].length) throw new Error(`the service gave ${vecs[0].length} dimensions, the index has ${dims}: reindex`);
        }
      } catch (e) {
        // The service itself is down: stop here (nothing is marked done), the next pass carries on.
        if (e instanceof EmbedError) {
          stats.ms = Date.now() - t0;
          this.recordPass(stats, e.message);
          throw e;
        }
        error = String(e?.message ?? e).slice(0, 200);
        stats.errors++;
      }
      this.db.exec('BEGIN');
      try {
        del.run(f.path);
        chunks.forEach((c, i) => vecs[i] && ins.run(f.path, i, c.line, c.text, new Uint8Array(vecs[i].buffer, vecs[i].byteOffset, vecs[i].byteLength)));
        upFile.run(f.path, f.root, f.kind, f.mtime, f.size, vecs.length, error, Date.now());
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
      stats.embedded++;
      stats.chunks += vecs.length;
      this.cache = null;
    }
    // Files gone (or now outside the roots, or in a folder turned off): out of the index.
    const scope = folder ? path.resolve(folder) : null;
    for (const p of known.keys()) {
      if (seen.has(p) || (scope && !(p === scope || p.startsWith(scope + path.sep)))) continue;
      del.run(p);
      this.db.prepare('DELETE FROM files WHERE path = ?').run(p);
      stats.removed++;
      this.cache = null;
    }
    stats.ms = Date.now() - t0;
    this.recordPass(stats, null);
    return stats;
  }

  recordPass(stats, error) {
    this.setMeta('last_pass', JSON.stringify({ at: Date.now(), ...stats, error }));
  }

  /** All vectors in one Float32Array (rows × dims) with their chunk ids, loaded once per change of the index. */
  vectors() {
    if (this.cache) return this.cache;
    const dims = Number(this.meta('dims') ?? 0);
    const rows = this.db.prepare('SELECT c.id AS id, c.path AS path, f.kind AS kind, c.vec AS vec FROM chunks c JOIN files f ON f.path = c.path').all();
    const mat = new Float32Array(rows.length * dims);
    const ids = new Array(rows.length);
    const paths = new Array(rows.length);
    const kinds = new Array(rows.length);
    rows.forEach((r, i) => {
      const v = new Float32Array(r.vec.buffer, r.vec.byteOffset, r.vec.byteLength / 4);
      mat.set(v.subarray(0, dims), i * dims);
      ids[i] = r.id;
      paths[i] = r.path;
      kinds[i] = r.kind;
    });
    this.cache = { dims, mat, ids, paths, kinds, n: rows.length };
    return this.cache;
  }

  /** The best chunk of each of the k best files: [{path, score, snippet, line}]. */
  async search(query, { k = 8, folder = null, kind = null } = {}) {
    const emb = this.need();
    if (this.meta('signature') !== this.signature()) throw Object.assign(new Error('the index was made with another model or settings: it is being rebuilt (file_reindex), try again after'), { status: 409 });
    const V = this.vectors();
    if (!V.n) return [];
    const q = shape((await emb.embed([queryText(String(query), this.style)]))[0], this.dims === 'auto' ? 0 : this.dims);
    if (q.length !== V.dims) throw Object.assign(new Error(`the query has ${q.length} dimensions, the index ${V.dims}: reindex`), { status: 409 });
    const scope = folder ? path.resolve(folder) : null;
    const best = new Map();
    for (let i = 0; i < V.n; i++) {
      if (kind && V.kinds[i] !== kind) continue;
      const p = V.paths[i];
      if (scope && !(p === scope || p.startsWith(scope + path.sep))) continue;
      let s = 0;
      const o = i * V.dims;
      for (let j = 0; j < V.dims; j++) s += V.mat[o + j] * q[j];
      const b = best.get(p);
      if (!b || s > b.score) best.set(p, { score: s, id: V.ids[i] });
    }
    const top = [...best.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, Math.max(1, Math.min(50, k)));
    const get = this.db.prepare('SELECT text, line FROM chunks WHERE id = ?');
    return top.map(([p, b]) => {
      const c = get.get(b.id);
      const snippet = c.text.replace(/\s+/g, ' ').slice(0, SNIPPET);
      return { path: p, score: Math.round(b.score * 1000) / 1000, snippet, line: c.line };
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
    return { files, chunks, dims: dims === null ? null : Number(dims), model: this.service?.model ?? null, promptStyle: this.style, lastPass: last, errorCount, errors, running: !!this.running, roots: this.roots };
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }
}

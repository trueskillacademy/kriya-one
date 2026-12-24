// The page's side of the CAD engine: starts it on first use, only keeps the newest rebuild.
export class Engine {
  constructor(info, onProgress) { this.info = info; this.onProgress = onProgress; this.calls = new Map(); this.n = 0; this.busy = null; this.next = null; }
  start() {
    return this.started ??= new Promise(ok => {
      const got = m => { if (m.type === 'ready') return ok(); if (m.type === 'progress') return this.onProgress(m.got, m.total); const c = this.calls.get(m.id); this.calls.delete(m.id); if (c) m.error ? c.bad(new Error(m.error)) : c.ok(m); };
      const home = new URL('./cad-worker.js', import.meta.url).href;
      // 1. A normal worker. 2. In a locked-down frame (no origin of its own) a normal worker is refused, and so is a module blob,
      // but a classic blob that import()s the same file is allowed. 3. The page itself: works everywhere, typing may stutter while a shape rebuilds.
      const ways = [['worker', () => new Worker(home, { type: 'module' })],
        ['blob worker', () => { const u = URL.createObjectURL(new Blob([`import(${JSON.stringify(home)}).catch(() => postMessage({ type: 'failed' }));`], { type: 'text/javascript' })); return new Worker(u); }]];
      const next = async () => {
        const way = ways.shift(); let up = false, w;
        if (!way) { this.how = 'page'; const { handle } = await import('./cad-service.js'); this.send = m => handle(m, got); return ok(); }
        try { w = way[1](); } catch { return next(); }
        w.onmessage = e => { if (e.data.type === 'failed') { w.terminate(); return next(); } if (!up) { up = true; this.how = way[0]; this.send = m => w.postMessage(m); } got(e.data); };
        w.onerror = e => { e.preventDefault?.(); if (!up) { w.terminate(); return next(); } for (const [id, c] of this.calls) { this.calls.delete(id); c.bad(new Error('The shape engine stopped. Reload the page to start it again.')); } };
      };
      next();
    });
  }
  async call(m) { await this.start(); const id = ++this.n; return new Promise((ok, bad) => { this.calls.set(id, { ok, bad }); this.send({ ...m, id, engine: this.info.engine }); }); }
  /** Builds with these values. While one build runs, only the latest request waits; older ones answer null. */
  async build(params) {
    while (this.busy) { this.next?.(false); if (!await new Promise(ok => { this.next = ok; })) return null; }
    this.busy = this.call({ type: 'build', params }).finally(() => { this.busy = null; const n = this.next; this.next = null; n?.(true); });
    return this.busy;
  }
  exportFile(kind, ids, params, title) { return this.call({ type: 'export', kind, ids, params, title }); }
}

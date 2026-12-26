// Kriya's steps on a file that is a list of parts with their own ids (a document's paragraphs and tables, a
// presentation's slides): one `do` = one step, all or nothing; Undo of one step puts back only what that step changed
// and what nobody changed since; Stop takes the running step back whole. Used by Document and Presentation.
//
// A part is any JSON value with a string `kid` (Kriya's id for it, stable while the file is open).
//   new Steps({ parts, write, emptyStep })
//   parts(): the parts now, in order (not copied)
//   write(parts, info): makes them the file's parts, draws them (async); info = { changed: kids, step }

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const snap = (list) => {
  const m = new Map();
  list.forEach((p, i) => m.set(p.kid, { json: JSON.stringify(p), prev: i ? list[i - 1].kid : null }));
  return m;
};
const tick = () => new Promise((r) => setTimeout(r, 0));

export class Steps {
  constructor({ parts, write }) {
    Object.assign(this, { parts, write, rev: 1, steps: new Map(), n: 0, running: null });
  }

  /** Runs `apply(copy, ctx)` on a deep copy of the parts. `apply` changes the copy, may await `ctx.tick()` between
      commands (where Stop can come in) and returns { check?, ids? }. */
  async run({ rev, label }, apply) {
    if (this.running) throw new Error('Kriya is already working in this file');
    const now = { stopped: false };
    this.running = now;
    try {
      if (rev !== undefined && rev !== this.rev && this.replaced && rev < this.replaced) return { conflict: ['the file was opened again or went back to another version: look again'], rev: this.rev };
      const before = this.parts();
      const copy = structuredClone(before);
      const ctx = { tick: async () => { await tick(); if (now.stopped) throw Object.assign(new Error('stopped'), { stopped: true }); } };
      let out;
      try {
        out = (await apply(copy, ctx)) ?? {};
        await ctx.tick();
      } catch (e) {
        if (e.stopped) return { stopped: true };
        throw e;
      }
      const a = snap(before);
      const b = snap(copy);
      // Changed: what is new, gone or different, and what moved (another part before it, not counting new or gone ones).
      const kept = (m, o) => [...m.keys()].filter((k) => o.has(k));
      const prevOf = (list) => new Map(list.map((k, i) => [k, i ? list[i - 1] : null]));
      const [pa, pb] = [prevOf(kept(a, b)), prevOf(kept(b, a))];
      const changed = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k)?.json !== b.get(k)?.json || pa.get(k) !== pb.get(k));
      if (!changed.length && !out.changedFile) return { rev: this.rev, stepId: null, ...(out.check ? { check: out.check } : {}) };
      const id = `k${++this.n}`;
      const step = { id, label, before: a, after: b, changed, undone: false };
      this.rev++;
      await this.write(copy, { changed, step, marks: out.marks, show: out.show });
      if (now.stopped) {
        // Stop came while the change was being drawn: the step is taken back whole.
        await this.undo(id);
        this.steps.delete(id);
        return { stopped: true };
      }
      this.steps.set(id, step);
      return { rev: this.rev, stepId: id, ...(out.ids?.length ? { ids: out.ids } : {}), ...(out.check ? { check: String(out.check).slice(0, 600) } : {}) };
    } finally {
      this.running = null;
    }
  }

  stop() {
    if (!this.running) return { rolledBack: false };
    this.running.stopped = true;
    return { rolledBack: true };
  }

  /** Puts back what step `id` changed, where nothing changed since. `left`: parts that stayed as later steps made them. */
  async undo(id) {
    const step = this.steps.get(id);
    if (!step || step.undone) return { rev: this.rev, undone: false, left: 0 };
    const r = await this.swap(step, step.after, step.before);
    step.undone = r.done;
    return { rev: this.rev, undone: r.done, left: r.left };
  }

  async redo(id) {
    const step = this.steps.get(id);
    if (!step || !step.undone) return { rev: this.rev, done: false, left: 0 };
    const r = await this.swap(step, step.before, step.after);
    step.undone = !r.done;
    return { rev: this.rev, done: r.done, left: r.left };
  }

  /** From `from` (how the step left the parts) back to `to`, part by part, only where the part is still as `from`. */
  async swap(step, from, to) {
    let list = structuredClone(this.parts());
    const nowMap = snap(list);
    let left = 0;
    const back = [];
    // In the order the parts stand in `to`, so each finds the one before it already in place; then the ones `to` has not.
    const order = [...to.keys()];
    const kids = [...step.changed].sort((x, y) => (to.has(x) ? order.indexOf(x) : 1e9) - (to.has(y) ? order.indexOf(y) : 1e9));
    for (const kid of kids) {
      if (!same(nowMap.get(kid)?.json, from.get(kid)?.json)) left++; // changed again since: it stays as it is now
      else back.push(kid);
    }
    for (const kid of back) {
      const t = to.get(kid);
      const at = list.findIndex((p) => p.kid === kid);
      if (at >= 0) list.splice(at, 1);
      if (!t) continue;
      // After the part that stood before it then; the first one that is still there.
      let prev = t.prev;
      let place = 0;
      for (let guard = 0; prev && guard < 10000; guard++) {
        const i = list.findIndex((p) => p.kid === prev);
        if (i >= 0) {
          place = i + 1;
          break;
        }
        prev = to.get(prev)?.prev ?? null;
      }
      list.splice(place, 0, JSON.parse(t.json));
    }
    if (back.length) {
      this.rev++;
      await this.write(list, { changed: back, undo: true });
    }
    return { done: back.length > 0, left };
  }
}

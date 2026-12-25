// The open workbook as Kriya's worker sees it: versions, what the person changed, do / look / undo / redo / stop.
// Needs no window: the tests run it in Node, view.js puts the grid around the same session.
import { usedRange } from '../../../vendor/ooxml-sheet/core.js';
import { MAX_CELLS, checkLine, planAll } from './commands.js';
import { areasOf, inverse, moved, takeBack } from './history.js';
import { look, summary, valueText } from './look.js';
import { cellName, fail, one, overlaps, rangeName, resolveRef } from './refs.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

export class SheetDoc {
  /**
   * `session`: the editor's edit session. `ui`: what only a window knows, all optional: activeSheet(), selection(),
   * typingAt() → { s, row, col } while the person is typing in a cell, placeChart(), painted(), landed(plans).
   */
  constructor(session, { name = 'Book1.xlsx', docId = name, ui = {} } = {}) {
    Object.assign(this, { session, name, docId, ui, rev: 1, ledger: [], steps: new Map(), person: [], open: null });
    this.workbook = session.workbook;
    this.seq = 0;
    this.nextStep = 1;
    this.mine = 0;
    this.listeners = new Set();
    // The editor's first recalculation after opening leaves a new formula empty; one without changes gets it past that.
    try {
      session.calc.recalculateFrom([]);
    } catch {
      /* a workbook it cannot calculate: its stored results stay */
    }
    this.off = session.onChange((change) => this.changed(change));
  }

  activeSheet() {
    return this.ui.activeSheet?.() ?? this.workbook.activeSheet ?? 0;
  }
  selection() {
    return this.ui.selection?.() ?? { s: this.activeSheet(), range: one(0, 0) };
  }
  onPerson(f) {
    this.listeners.add(f);
  }
  destroy() {
    this.off();
  }

  // ---------------------------------------------------------------- changes, whoever made them

  /** Numbers each part of the step, and remembers rows and columns that moved. */
  record(step, isUndone) {
    step.kriya ??= {};
    const list = isUndone ? step.entries.toReversed() : step.entries;
    const at = [];
    for (const entry of list) {
      const seq = ++this.seq;
      at.push({ entry, seq, sheetId: this.sheetIdOf(entry) });
      if (entry.before.kind === 'shift' && !entry.before.spec.band) {
        const { spec } = entry.before;
        this.ledger.push({ seq, sheetId: this.sheetIdOf(entry), spec: isUndone ? inverse(spec) : spec });
      }
    }
    return at;
  }
  sheetIdOf({ before }) {
    const s = before.kind === 'shift' ? before.spec.sheet : before.sheet;
    return s === undefined ? null : this.workbook.sheets[s]?.sheetId ?? null;
  }

  changed(change) {
    if (change.viewOnly || change.deferredCalculation || change.settledCalculation) return;
    const { done, undone } = this.session.kriyaHistory;
    const isUndone = change.kind === 'undo';
    const step = isUndone ? undone.at(-1) : done.at(-1);
    if (!step) return;
    this.rev++;
    this.last = { step, items: this.record(step, isUndone) };
    if (this.mine) return;
    const areas = areasOf(this.workbook, step);
    if (!areas.length) return;
    this.person.push({ rev: this.rev, areas, label: step.label, kind: change.kind });
    if (this.person.length > 2000) this.person.splice(0, 1000);
    const where = areas.filter((a) => a.range).slice(0, 10).map((a) => rangeName(a.range));
    for (const f of this.listeners) f({ where: where.join(', ') || step.label, rev: this.rev });
  }

  /** Runs `f`, whose changes are Kriya's; returns the step and its parts, or null when nothing changed. */
  asKriya(f) {
    this.last = null;
    this.mine++;
    try {
      f();
    } finally {
      this.mine--;
    }
    return this.last;
  }

  // ---------------------------------------------------------------- do

  context() {
    const taken = new Set(this.workbook.sheets.flatMap((s) => s.drawings.map((d) => d.name)));
    return {
      workbook: this.workbook,
      active: this.activeSheet(),
      budget: MAX_CELLS,
      cells(n, most = MAX_CELLS) {
        if (n > most) fail(`This is ${n} cells; one command writes at most ${most}`);
        this.budget -= n;
        if (most === MAX_CELLS && this.budget < 0) fail(`One do writes at most ${MAX_CELLS} cells: send the rest in another do`);
      },
      ref: (text, what) => resolveRef(this.workbook, text, { active: this.activeSheet(), selection: () => this.selection(), what }),
      drawing: (id) => this.drawing(id),
      measure: this.ui.measure,
      placeChart: (s, w, h, area) => this.placeChart(s, w, h, area),
      newId(word) {
        let n = 1;
        while (taken.has(`${word} ${n}`)) n++;
        taken.add(`${word} ${n}`);
        return `${word} ${n}`;
      },
    };
  }

  drawingId(s, i) {
    return this.workbook.sheets[s].drawings[i].name || `#${s + 1}.${i + 1}`;
  }
  drawing(id) {
    const { sheets } = this.workbook;
    const hits = sheets.flatMap((sheet, s) => sheet.drawings.map((d, i) => ({ s, i, d }))).filter(({ s, i }) => this.drawingId(s, i) === id);
    const hit = hits.find(({ s }) => s === this.activeSheet()) ?? hits[0];
    if (!hit) fail(`There is no chart or picture "${id}". look "charts" lists them`);
    return { s: hit.s, object: hit.d, index: () => sheets[hit.s].drawings.findIndex((d, i) => (d.name ? d.name === hit.d.name : i === hit.i)) };
  }
  placeChart(s, w, h, area) {
    const got = this.ui.placeChart?.(s, w, h, area);
    if (got) return got;
    const used = usedRange(this.workbook.sheets[s]);
    return { cell: { row: 0, col: (used?.end.col ?? -1) + 2 } };
  }

  /** Where the person was since `rev`, at the places these commands write to. */
  conflicts(plans, rev) {
    const out = new Set();
    const typing = this.ui.typingAt?.();
    const hits = (p, range) => p.writes?.some((w) => overlaps(w, range));
    if (typing)
      for (const p of plans)
        if (p.s === typing.s && (p.shift || p.whole || hits(p, one(typing.row, typing.col)))) out.add(`${cellName(typing.row, typing.col)}: the person is typing there now`);
    for (const change of this.person) {
      if (change.rev <= rev) continue;
      for (const a of change.areas) {
        if (a.what === 'sheets' || a.what === 'names of sheets') {
          out.add('the person changed the sheets');
          continue;
        }
        const s = this.workbook.sheets.findIndex((x) => x.sheetId === a.sheetId);
        for (const p of plans) {
          if (p.s !== s) continue;
          if (a.what === 'shift') out.add(`the person ${a.spec.shift.count > 0 ? 'inserted' : 'deleted'} ${a.spec.shift.axis === 'row' ? 'rows' : 'columns'} on ${this.workbook.sheets[s].name}: cells have moved, look again`);
          else if (a.what === 'cells') {
            const now = a.range && this.follow(a, change.rev);
            if (now && hits(p, now)) out.add(this.told(s, now));
          } else if (a.what === 'drawings' && p.drawing) out.add(`${p.drawing}: the person changed a chart or picture`);
          else if ((a.what === 'columns' && p.part === 'widths') || (a.what === 'autoFilter' && p.part === 'filter') || (a.what === 'view' && p.part === 'freeze')) out.add(`the person changed the ${p.part}`);
        }
      }
    }
    return [...out].slice(0, 10);
  }
  follow(a) {
    return a.range;
  }
  told(s, range) {
    const { row, col } = range.start;
    if (range.end.row === row && range.end.col === col) {
      const v = valueText(this.workbook, this.workbook.sheets[s].rows.get(row)?.get(col));
      return `${cellName(row, col)}: the person ${v ? `put ${JSON.stringify(v.slice(0, 60))} there` : 'emptied it'}`;
    }
    return `${rangeName(range)}: the person changed these`;
  }

  async do({ rev, label, commands } = {}) {
    if (this.open) fail('Kriya is still working on the step before');
    if (!Number.isInteger(rev)) fail('"rev" is the version you last saw');
    if (rev > this.rev) fail(`There is no rev ${rev} yet, the file is at ${this.rev}`);
    const step = { stopped: false };
    this.open = step;
    try {
      planAll(this.context(), commands); // says what is wrong before anything waits
      await tick(); // Stop, or the person's key, can still come first
      if (step.stopped) return { stopped: true };
      const ctx = this.context();
      const plans = planAll(ctx, commands);
      const conflict = this.conflicts(plans, rev);
      if (conflict.length) return { conflict, rev: this.rev };
      const extra = [];
      const name = String(label ?? '').trim().slice(0, 80) || 'Change by Kriya';
      let made = null;
      try {
        made = this.asKriya(() => this.session.batch(name, () => {
          for (const p of plans) {
            ctx.now = p.op;
            extra.push(p.run(this.session));
          }
        }));
      } catch (e) {
        fail(plans.length > 1 && ctx.now ? `${ctx.now}: ${e.message}` : e.message); // the editor took everything back already
      }
      if (!made) return { rev: this.rev, stepId: null, check: 'nothing had to change' };
      const stepId = `s${this.nextStep++}`;
      this.steps.set(stepId, { ...made, name, undone: null });
      step.stepId = stepId;
      this.session.calculation?.finish();
      this.ui.landed?.(plans, name);
      await (this.ui.painted?.() ?? tick());
      if (step.stopped) {
        this.takeBackStep(stepId);
        this.steps.delete(stepId);
        return { stopped: true };
      }
      const ids = plans.filter((p) => p.op === 'chart').map((p) => p.id);
      return { rev: this.rev, stepId, ...(ids.length ? { ids } : {}), check: checkLine(this.workbook, plans, extra, valueText).slice(0, 1500) };
    } finally {
      this.open = null;
      step.end?.();
    }
  }

  /** The step that is under way is taken back whole. */
  async stop() {
    const step = this.open;
    if (!step) return { rolledBack: false };
    step.stopped = true;
    await new Promise((r) => (step.end = r));
    return { rolledBack: true };
  }

  // ---------------------------------------------------------------- undo of one step

  takeBackStep(stepId) {
    const x = this.steps.get(stepId);
    const { done } = this.session.kriyaHistory;
    if (done.at(-1) === x.step) {
      const made = this.asKriya(() => this.session.undo());
      x.undone = { native: true, items: made?.items ?? [] };
      return [];
    }
    if (this.session.kriyaHistory.undone.includes(x.step)) {
      x.undone = { native: true, items: [] }; // the person already took it back
      return [];
    }
    let left = [];
    const made = this.asKriya(() => {
      left = takeBack(this.session, `Undo: ${x.name}`, x.items.toReversed().map((i) => ({ ...i, to: 'before' })), this.ledger).left;
    });
    x.undone = { ...made, native: false };
    return left;
  }

  async undo(stepId) {
    const x = this.steps.get(stepId);
    if (!x || x.undone) return { rev: this.rev, undone: false, left: 0 };
    if (this.open) fail('Kriya is still working');
    this.ui.commitTyping?.();
    const left = this.takeBackStep(stepId);
    await (this.ui.painted?.() ?? tick());
    return { rev: this.rev, undone: true, left: left.length, ...(left.length ? { kept: left.slice(0, 10) } : {}) };
  }

  /** "Put it back": the same the other way round. */
  async redo(stepId) {
    const x = this.steps.get(stepId);
    if (!x?.undone) return { rev: this.rev, done: false, left: 0 };
    if (this.open) fail('Kriya is still working');
    this.ui.commitTyping?.();
    const { undone, done } = this.session.kriyaHistory;
    let left = [];
    let made;
    if (x.undone.native && undone.at(-1) === x.step) made = this.asKriya(() => this.session.redo());
    else if (!x.undone.native && x.undone.step && done.at(-1) === x.undone.step) {
      this.asKriya(() => this.session.undo());
      made = { step: x.step, items: x.items };
    } else {
      // By hand: what the undo changed is taken back the same careful way. After the editor's own undo that is this
      // step again, forwards.
      const items = x.undone.native ? x.undone.items.toReversed().map((i) => ({ ...i, to: 'after' })) : (x.undone.items ?? []).toReversed().map((i) => ({ ...i, to: 'before' }));
      made = this.asKriya(() => {
        left = takeBack(this.session, x.name, items, this.ledger).left;
      });
    }
    if (made) Object.assign(x, { step: made.step, items: made.items });
    x.undone = null;
    await (this.ui.painted?.() ?? tick());
    return { rev: this.rev, done: true, left: left.length, ...(left.length ? { kept: left.slice(0, 10) } : {}) };
  }

  // ---------------------------------------------------------------- reading

  async look(q) {
    this.session.calculation?.finish();
    return { rev: this.rev, ...look(this, typeof q === 'string' ? { what: q } : q ?? {}) };
  }
  summary() {
    return summary(this);
  }
}
export { moved };

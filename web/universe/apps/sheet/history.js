// Undo of one of Kriya's steps, also when the person went on working after it. The editor's own undo only takes back
// the last step; here each place the step changed is looked at: still as Kriya left it → put back; changed by the
// person since → left alone and counted. Rows and columns that were inserted or deleted meanwhile are followed.
import { shiftFormula } from '../../../vendor/ooxml-sheet/core.js';
import { cellName, one } from './refs.js';

const same = (a, b) => a === b || stable(a) === stable(b);
/** JSON with sorted keys, and Maps as lists: equal content gives equal text. */
export function stable(v) {
  return JSON.stringify(v, (k, x) => {
    if (x instanceof Map) return [...x];
    if (x instanceof Uint8Array) return `${x.length} bytes`;
    if (x && typeof x === 'object' && !Array.isArray(x)) return Object.fromEntries(Object.keys(x).sort().filter((n) => x[n] !== undefined).map((n) => [n, x[n]]));
    return x;
  }) ?? '';
}

const content = (c) => (c ? stable({ f: c.formula, v: c.formula === undefined ? c.value ?? null : undefined, r: c.richText, a: c.arrayRange, p: c.inCellPicture }) : stable({ v: null }));
const style = (c) => c?.styleId ?? 0;
const bare = (c) => !c || (c.formula === undefined && (c.value === null || c.value === undefined) && !c.styleId && !c.inCellPicture);

/** Where a cell is after a shift: null when it was deleted. */
export function moved(row, col, { shift, band }) {
  const i = shift.axis === 'row' ? row : col;
  const other = shift.axis === 'row' ? col : row;
  if (band && (other < band.lo || other > band.hi)) return { row, col };
  if (i < shift.at) return { row, col };
  if (shift.count < 0 && i < shift.at - shift.count) return null;
  return shift.axis === 'row' ? { row: row + shift.count, col } : { row, col: col + shift.count };
}

export const inverse = (spec) => ({ ...spec, shift: { ...spec.shift, count: -spec.shift.count } });

/**
 * Takes a finished step back. `items`: [{ entry, sheetId, seq, to }], in the order to work through; `to` is 'before'
 * (undo) or 'after' (redo). `ledger`: every insert and delete of rows and columns so far, [{ seq, sheetId, spec }].
 * Returns { left: the places left alone, changed }.
 */
export function takeBack(session, label, items, ledger) {
  const { workbook } = session;
  const left = new Set();
  let live = [...ledger];
  let changed = false;
  session.batch(label, () => {
    for (const { entry, sheetId, seq, to } of items) {
      const was = entry[to === 'before' ? 'after' : 'before'];
      const want = entry[to];
      const s = sheetId === null ? -1 : workbook.sheets.findIndex((x) => x.sheetId === sheetId);
      const sheet = workbook.sheets[s];
      if (sheetId !== null && !sheet) {
        left.add('a sheet that is gone');
        continue;
      }
      const all = live.filter((x) => x.seq > seq);
      const shifts = { all, own: all.filter((x) => x.sheetId === sheetId) };
      let did = false;
      if (was.kind === 'cells') did = cells(session, s, sheet, was, want, shifts, left);
      else if (was.kind === 'parts') did = parts(session, s, sheet, was, want, shifts, left);
      else if (was.kind === 'rowInfo') did = rowInfo(session, s, sheet, was, want, shifts, left);
      else if (was.kind === 'shift') {
        did = shift(session, s, sheet, entry, to, shifts, left);
        // Taken back with nothing after it: as if it had never been. Otherwise it is one more shift to follow.
        if (did && to === 'before' && !shifts.own.length) live = live.filter((x) => x.seq !== seq);
        else if (did) live.push({ seq: Infinity, sheetId, spec: did });
      } else if (was.kind === 'meta') did = names(session, was, want, left);
      else if (was.kind === 'refs') did = refs(session, was, want, left);
      else if (was.kind === 'sheetList') did = sheetList(session, was, want, left);
      else if (was.kind !== 'panes') left.add('a larger change');
      changed = !!did || changed;
    }
  });
  return { left: [...left], changed };
}

const place = (row, col, shifts) => {
  let at = { row, col };
  for (const x of shifts) {
    at = moved(at.row, at.col, x.spec);
    if (!at) return null;
  }
  return at;
};
/** A formula recorded before the shifts, as it reads now. */
function followed(workbook, sheet, cell, shifts) {
  if (cell?.formula === undefined || !shifts.length) return cell;
  let formula = cell.formula;
  for (const x of shifts) {
    const on = workbook.sheets.find((y) => y.sheetId === x.sheetId);
    if (on) formula = shiftFormula(formula, sheet.name, { sheet: on.name, ...x.spec.shift });
  }
  return formula === cell.formula ? cell : { ...cell, formula };
}

function cells(session, s, sheet, was, want, { own, all }, left) {
  const wasAt = new Map(was.cells.map(([r, c, x]) => [`${r},${c}`, x]));
  const wantAt = new Map(want.cells.map(([r, c, x]) => [`${r},${c}`, x]));
  const puts = [];
  for (const k of new Set([...wasAt.keys(), ...wantAt.keys()])) {
    const [r, c] = k.split(',').map(Number);
    const a = followed(session.workbook, sheet, wasAt.get(k), all);
    const b = followed(session.workbook, sheet, wantAt.get(k), all);
    const newText = content(a) !== content(b);
    const newLook = style(a) !== style(b);
    if (!newText && !newLook) continue;
    const at = place(r, c, own);
    if (!at) {
      left.add('deleted rows or columns');
      continue;
    }
    const now = sheet.rows.get(at.row)?.get(at.col);
    const textOk = !newText || content(now) === content(a);
    const lookOk = !newLook || style(now) === style(a);
    if (!textOk || !lookOk) left.add(cellName(at.row, at.col));
    if ((newText && textOk) || (newLook && lookOk)) puts.push([at.row, at.col, newText && textOk ? b ?? { value: null } : now, newLook && lookOk ? style(b) : style(now)]);
  }
  if (!puts.length) return false;
  const box = puts.map(([r, c]) => one(r, c));
  const ranges = tidy(box);
  session.kriyaRun('Undo', 'cells', [{ kind: 'cells', sheet: s, ranges }], () => {
    for (const [r, c, x, st] of puts) {
      const cell = { ...structuredClone(x ?? { value: null }) };
      if (st) cell.styleId = st;
      else delete cell.styleId;
      let line = sheet.rows.get(r);
      if (bare(cell)) {
        line?.delete(c);
        if (line && !line.size) sheet.rows.delete(r);
        continue;
      }
      if (!line) sheet.rows.set(r, (line = new Map()));
      line.set(c, cell);
    }
  }, { sheet: s, ranges });
  return true;
}

/** Single cells joined into runs along a row, then equal runs of rows below each other. */
export function tidy(list) {
  const rows = new Map();
  for (const { start } of list) (rows.get(start.row) ?? rows.set(start.row, []).get(start.row)).push(start.col);
  const done = [];
  let open = [];
  for (const row of [...rows.keys()].sort((a, b) => a - b)) {
    const runs = [];
    for (const col of rows.get(row).sort((a, b) => a - b)) {
      const last = runs.at(-1);
      if (last && last[1] >= col - 1) last[1] = col;
      else runs.push([col, col]);
    }
    const next = [];
    for (const [a, b] of runs) {
      const up = open.find((r) => r.end.row === row - 1 && r.start.col === a && r.end.col === b);
      if (up) {
        up.end.row = row;
        next.push(up);
      } else {
        const r = { start: { row, col: a }, end: { row, col: b } };
        done.push(r);
        next.push(r);
      }
    }
    open = next;
  }
  return done;
}

const PART = {
  drawings: 'a chart or picture', columns: 'column widths', merges: 'merged cells', conditionalFormats: 'colour rules', dataValidations: 'input rules',
  view: 'the frozen rows', autoFilter: 'the filter', pageSetup: 'the page setup', name: 'the sheet’s name', state: 'the hidden sheet', tables: 'a table',
};
// The person's scrolling and selecting are kept in the view too: only what was frozen counts.
const partKey = (part, v) => (part === 'view' ? stable({ f: v?.freeze, s: v?.split }) : part === 'drawings' ? undefined : stable(v));

function parts(session, s, sheet, was, want, { own }, left) {
  const todo = [];
  for (const part of was.parts) {
    if (part === 'drawings') {
      const next = drawings(sheet.drawings, was.data.drawings ?? [], want.data.drawings ?? [], own, left);
      if (next) todo.push(['drawings', next]);
      continue;
    }
    const a = was.data[part];
    const b = want.data[part];
    if (partKey(part, a) === partKey(part, b)) continue;
    if (own.length && Array.isArray(a) && a.length) {
      left.add(PART[part] ?? part); // its places moved: the editor moved them along, there is no safe comparison
      continue;
    }
    if (part === 'columns' || part === 'merges') {
      const next = byItem(sheet[part] ?? [], a ?? [], b ?? []);
      if (next.left) left.add(PART[part]);
      if (next.changed) todo.push([part, next.list]);
      continue;
    }
    if (partKey(part, sheet[part]) !== partKey(part, a)) left.add(PART[part] ?? part);
    else todo.push([part, part === 'view' ? { ...sheet.view, freeze: b?.freeze, split: b?.split } : structuredClone(b)]);
  }
  if (!todo.length) return false;
  session.kriyaRun('Undo', 'annotations', [{ kind: 'parts', sheet: s, parts: todo.map(([p]) => p) }], () => {
    for (const [p, v] of todo) {
      if (v === undefined) delete sheet[p];
      else sheet[p] = v;
      if (p === 'view') for (const k of ['freeze', 'split']) if (sheet.view[k] === undefined) delete sheet.view[k];
    }
  }, { sheet: s, structural: todo.some(([p]) => p !== 'drawings') });
  return true;
}

/** Lists of equal things without an id (widths, merges): what the step added goes, what it removed comes back. */
function byItem(now, a, b) {
  const key = (x) => stable(x);
  const inA = new Set(a.map(key));
  const inB = new Set(b.map(key));
  const added = a.filter((x) => !inB.has(key(x)));
  const removed = b.filter((x) => !inA.has(key(x)));
  const have = new Set(now.map(key));
  const gone = added.filter((x) => !have.has(key(x))).length;
  const drop = new Set(added.map(key));
  const list = [...now.filter((x) => !drop.has(key(x))), ...(gone ? [] : structuredClone(removed))];
  if (list[0]?.min !== undefined) list.sort((x, y) => x.min - y.min);
  return { list, left: gone > 0, changed: stable(list) !== stable(now) };
}

// A chart is the same chart when its name is; Kriya gives every chart it makes a name of its own.
const drawKey = (d, i) => d.name ?? `#${i}`;
// What follows the cells by itself (cached numbers) and where the sheet's shifts moved it are no change by the person.
const drawText = (d, loose) => stable({ ...d, chartSpace: undefined, sourceXml: undefined, partName: undefined, series: d.series?.map((x) => ({ n: x.nameRef ?? x.name, c: loose ? 0 : x.categoriesRef, v: loose ? 0 : x.valuesRef, d: x.drawingColor })), anchor: loose ? undefined : d.anchor });
function drawings(now, a, b, shifts, left) {
  const loose = shifts.length > 0;
  const mapA = new Map(a.map((d, i) => [drawKey(d, i), d]));
  const mapB = new Map(b.map((d, i) => [drawKey(d, i), d]));
  let list = [...now];
  let touched = false;
  for (const [k, d] of mapA) {
    const old = mapB.get(k);
    if (old && drawText(old) === drawText(d)) continue;
    const i = list.findIndex((x, n) => drawKey(x, n) === k);
    if (i < 0) {
      if (!old) continue; // the person deleted Kriya's chart: nothing is left of it
      left.add(PART.drawings);
      continue;
    }
    if (drawText(list[i], loose) !== drawText(d, loose)) {
      left.add(PART.drawings);
      continue;
    }
    list = old ? list.with(i, structuredClone(old)) : list.toSpliced(i, 1);
    touched = true;
  }
  for (const [k, d] of mapB) {
    if (mapA.has(k) || list.some((x, n) => drawKey(x, n) === k)) continue;
    list.push(structuredClone(d));
    touched = true;
  }
  return touched ? list : null;
}

function rowInfo(session, s, sheet, was, want, { own }, left) {
  const now = new Map(want.rows);
  const puts = [];
  for (const [row, a] of was.rows) {
    const b = now.get(row);
    if (same(a, b)) continue;
    const at = place(row, 0, own.filter((x) => x.spec.shift.axis === 'row'));
    if (!at) continue;
    if (same(sheet.rowInfo.get(at.row), a)) puts.push([at.row, b]);
    else if (sheet.rowInfo.get(at.row)?.customHeight) left.add(`the height of row ${at.row + 1}`);
  }
  if (!puts.length) return false;
  session.kriyaRun('Undo', 'view', [{ kind: 'rowInfo', sheet: s, rows: puts.map(([r]) => r) }], () => {
    for (const [r, info] of puts) {
      if (info) sheet.rowInfo.set(r, structuredClone(info));
      else sheet.rowInfo.delete(r);
    }
  }, { sheet: s, structural: 'layout' });
  return true;
}

function shift(session, s, sheet, entry, to, { own, all }, left) {
  const spec = entry.before.spec;
  const isRow = spec.shift.axis === 'row';
  const word = isRow ? 'row' : 'column';
  const n = Math.abs(spec.shift.count);
  const inserts = spec.shift.count > 0 === (to === 'after'); // what this has to do now
  const across = own.filter((x) => x.spec.shift.axis === spec.shift.axis);
  if (spec.band) {
    left.add('moved cells');
    return false;
  }
  if (!inserts) {
    // Take inserted rows out again: only when they are all there, side by side, and empty.
    const at = [];
    for (let i = 0; i < n; i++) at.push(place(isRow ? spec.shift.at + i : 0, isRow ? 0 : spec.shift.at + i, across));
    const start = at[0] && (isRow ? at[0].row : at[0].col);
    const whole = at.every((x, i) => x && (isRow ? x.row : x.col) === start + i);
    const used = whole && (isRow
      ? at.some((x) => [...(sheet.rows.get(x.row)?.values() ?? [])].some((c) => c.formula !== undefined || c.value !== null))
      : [...sheet.rows.values()].some((line) => at.some((x) => { const c = line.get(x.col); return c && (c.formula !== undefined || c.value !== null); })));
    if (!whole || used) {
      left.add(`the new ${word}s`);
      return false;
    }
    if (isRow) session.deleteRows(s, start, n);
    else session.deleteColumns(s, start, n);
    return { shift: { axis: spec.shift.axis, at: start, count: -n } };
  }
  // Bring deleted rows back where they were, with their cells.
  let i = spec.shift.at;
  for (const x of across) {
    const { at, count } = x.spec.shift;
    if (count > 0 ? at <= i : at < i) i = count > 0 ? i + count : Math.max(at, i + count);
  }
  if (isRow) session.insertRows(s, i, n);
  else session.insertColumns(s, i, n);
  const back = entry[to].cells.map(([r, c, x]) => (isRow ? [r - spec.shift.at + i, c, x] : [r, c - spec.shift.at + i, x]));
  const clean = !all.length;
  // Formulas elsewhere that lost their cells (#REF!, a shorter range) get their old text, where nobody touched them.
  const texts = clean ? restoredTexts(session.workbook, entry, to) : [];
  const scopes = [];
  if (back.length) scopes.push({ kind: 'cells', sheet: s, ranges: tidy(back.map(([r, c]) => one(r, c))) });
  for (const t of texts) scopes.push({ kind: 'cells', sheet: t.sheet, ranges: [one(t.row, t.col)] });
  if (scopes.length)
    session.kriyaRun('Undo', 'cells', scopes, () => {
      for (const [r, c, x] of back) {
        if (!sheet.rows.has(r)) sheet.rows.set(r, new Map());
        sheet.rows.get(r).set(c, structuredClone(x));
      }
      for (const t of texts) t.cell.formula = t.formula;
    }, { sheet: s, ranges: scopes[0].ranges });
  if (!clean) left.add(`formulas that used the deleted ${word}s: check them`);
  return { shift: { axis: spec.shift.axis, at: i, count: n } };
}

function restoredTexts(workbook, entry, to) {
  const from = to === 'before' ? 'after' : 'before';
  const spec = entry.before.spec;
  const out = [];
  const now = new Map(entry[from].data.formulas.map((f) => [`${f.sheet},${f.row},${f.col}`, f]));
  for (const f of entry[to].data.formulas) {
    if (f.formula === undefined) continue;
    const cell = workbook.sheets[f.sheet]?.rows.get(f.row)?.get(f.col); // the rows are back: old addresses hold again
    if (cell?.formula === undefined || cell.formula === f.formula) continue;
    const m = f.sheet === spec.sheet ? moved(f.row, f.col, spec) : f;
    const left = m && now.get(`${f.sheet},${m.row},${m.col}`);
    if (!left) continue;
    const name = workbook.sheets[f.sheet].name;
    const expected = shiftFormula(left.formula, name, { sheet: workbook.sheets[spec.sheet].name, ...spec.shift, count: -spec.shift.count });
    if (cell.formula === expected) out.push({ sheet: f.sheet, row: f.row, col: f.col, formula: f.formula, cell });
  }
  return out;
}

function names(session, was, want, left) {
  const key = (n) => `${n.localSheet ?? ''}!${n.name.toLowerCase()}`;
  const a = new Map(was.definedNames.map((n) => [key(n), n]));
  const b = new Map(want.definedNames.map((n) => [key(n), n]));
  let did = false;
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (same(a.get(k), b.get(k))) continue;
    const now = session.workbook.definedNames.find((n) => key(n) === k);
    if (!same(now, a.get(k))) {
      left.add(`the name ${(a.get(k) ?? b.get(k)).name}`);
      continue;
    }
    if (b.has(k)) session.setDefinedName(structuredClone(b.get(k)));
    else session.deleteDefinedName(now.name, now.localSheet);
    did = true;
  }
  return did;
}

/** A renamed sheet: the editor records it as references. Its old name comes back unless the person renamed it since. */
function refs(session, was, want, left) {
  const { workbook } = session;
  let did = false;
  for (const m of was.data.meta) {
    const b = want.data.meta.find((x) => x.sheetId === m.sheetId);
    if (!b || b.name === m.name) continue;
    const i = workbook.sheets.findIndex((x) => x.sheetId === m.sheetId);
    if (i < 0 || workbook.sheets[i].name !== m.name) left.add('the sheet’s name');
    else {
      session.renameSheet(i, b.name);
      did = true;
    }
  }
  return did;
}

/** A sheet Kriya added goes again when it is empty by now (its cells were taken back before this). */
function sheetList(session, was, want, left) {
  const { workbook } = session;
  let did = false;
  const ids = new Set(want.sheets.map((x) => x.sheetId));
  for (const x of was.sheets) {
    if (ids.has(x.sheetId)) continue;
    const i = workbook.sheets.findIndex((y) => y.sheetId === x.sheetId);
    if (i < 0) continue;
    const sh = workbook.sheets[i];
    const used = [...sh.rows.values()].some((line) => [...line.values()].some((c) => c.formula !== undefined || c.value !== null)) || sh.drawings.length;
    if (used || workbook.sheets.length < 2) left.add(`the sheet ${sh.name}`);
    else {
      session.deleteSheet(i);
      did = true;
    }
  }
  for (const x of want.sheets)
    if (!was.sheets.some((y) => y.sheetId === x.sheetId) && !workbook.sheets.some((y) => y.sheetId === x.sheetId)) left.add(`the sheet ${x.name}`);
  return did;
}

/** What a finished step changed, for "did the person touch this spot": [{ sheetId, range?, what }]. */
export function areasOf(workbook, step) {
  const out = [];
  const id = (s) => workbook.sheets[s]?.sheetId ?? null;
  for (const { before, after } of step.entries) {
    if (before.kind === 'cells') {
      const a = new Map(before.cells.map(([r, c, x]) => [`${r},${c}`, x]));
      const b = new Map(after.cells.map(([r, c, x]) => [`${r},${c}`, x]));
      const hit = [];
      for (const k of new Set([...a.keys(), ...b.keys()])) {
        const [x, y] = [a.get(k), b.get(k)];
        if (content(x) === content(y) && style(x) === style(y)) continue;
        const [row, col] = k.split(',').map(Number);
        hit.push(one(row, col));
      }
      for (const range of tidy(hit)) out.push({ sheetId: id(before.sheet), range, what: 'cells' });
    } else if (before.kind === 'shift') out.push({ sheetId: id(before.spec.sheet), what: 'shift', spec: before.spec });
    else if (before.kind === 'parts') {
      for (const p of before.parts) if (partKey(p, before.data[p]) !== partKey(p, after.data[p]) || p === 'drawings') out.push({ sheetId: id(before.sheet), what: p });
    } else if (before.kind === 'sheetList' || before.kind === 'workbook') out.push({ sheetId: null, what: 'sheets' });
    else if (before.kind === 'sheet') out.push({ sheetId: id(before.sheet), what: 'sheet' });
    else if (before.kind === 'refs' && stable(before.data.meta.map((m) => m.name)) !== stable(after.data.meta.map((m) => m.name))) out.push({ sheetId: null, what: 'names of sheets' });
  }
  return out;
}

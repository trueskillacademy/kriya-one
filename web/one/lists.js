// SET1: the lists in Settings that grow (skills, automations, words, keys, saved logins). Their card shows a count and
// a button; the list itself has a page of its own, #settings/<section>/<subsection>/all[?view=…&q=…&f=…&sort=…]. This module
// is pure (no DOM, no imports): what a query finds, the filters, the order, the address. web/one/manage.js draws it;
// test/set1-lists.test.ts runs it in node.

/** How many rows a page shows at first, and how many "Show 50 more" adds. */
export const PAGE = 50;

/** Text as the search compares it: no case, no accents. */
export const fold = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
/** Is every word of `q` somewhere in `fields` (texts; a missing one is skipped)? */
export function matches(q, fields) {
  const hay = fold(fields.filter(Boolean).join('\n'));
  return fold(q).split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const words = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
/** Sort by a text, A to Z. */
export const byText = (get) => (a, b) => words.compare(get(a) ?? '', get(b) ?? '');
const time = (v) => (Number.isNaN(Date.parse(v ?? '')) ? null : Date.parse(v));
/** Sort by a date: the newest first (or `soonest` first); what has none comes last. */
export const byDate = (get, { soonest = false } = {}) => (a, b) => {
  const x = time(get(a));
  const y = time(get(b));
  if (x === null || y === null) return Number(x === null) - Number(y === null);
  return soonest ? x - y : y - x;
};

/** What a list's address asks for: the view (a page with two lists), the query, the filter and the order ('' when it does not say). */
export function readList(hash) {
  const h = String(hash ?? '');
  const p = new URLSearchParams(h.includes('?') ? h.slice(h.indexOf('?') + 1) : '');
  return { view: p.get('view') ?? '', q: p.get('q') ?? '', f: p.get('f') ?? '', sort: p.get('sort') ?? '' };
}
/** The address of a list as it shows now. */
export function listHash(hash, { view = '', q = '', f = '', sort = '' }) {
  const p = new URLSearchParams();
  if (view) p.set('view', view);
  if (q.trim()) p.set('q', q);
  if (f) p.set('f', f);
  if (sort) p.set('sort', sort);
  const s = p.toString();
  return String(hash).split('?')[0] + (s ? `?${s}` : '');
}

/**
 * The items a list shows for { q, f, sort }, in order. `def`: text(item) → the texts the search looks in;
 * filters [{ id, test }]; sorts [{ id, cmp }], the first is the usual order. A filter or an order it does not know
 * (an old link) counts as none.
 */
export function pick(items, { q = '', f = '', sort = '' }, def) {
  const filter = def.filters?.find((x) => x.id === f);
  const order = def.sorts?.find((x) => x.id === sort) ?? def.sorts?.[0];
  const out = items.filter((x) => (!filter || filter.test(x)) && matches(q, def.text(x)));
  return order ? out.sort(order.cmp) : out;
}

/** A .csv file (a word, then what it sounds like, in one cell or several) as the table the import reads. */
export function csvTable(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const first = src.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a));
  const rows = [[]];
  let cell = '';
  let quoted = false;
  const end = () => (rows.at(-1).push(cell.replace(/[|\r\n]+/g, ' ').trim()), (cell = ''));
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') (cell += c), i++;
      else quoted = false;
    } else if (c === '"' && !cell.trim()) (quoted = true), (cell = '');
    else if (c === sep) end();
    else if (c === '\n') end(), rows.push([]);
    else cell += c;
  }
  end();
  return rows.filter((r) => r[0]).map((r) => `| ${r[0]} | ${r.slice(1).filter(Boolean).join(', ')} |`).join('\n');
}

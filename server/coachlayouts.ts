import crypto from 'node:crypto';
import path from 'node:path';
import { PackError } from './coachpacks.ts';
import { now } from './store.ts';
import { NAMED } from './enginesafety.ts';

// Meeting app (0.5.9): the cards. A layout is 3 or 4 cards, left to right (portrait: top to bottom); each has a title,
// an icon, what the user wants on it in their own words, how often it is refreshed and what it draws on. Kept in
// .one/coach-layouts.json with the window's preferences (which layout, which engine, which way round). The built-in
// "default" is always there and can't be changed or deleted. The window changes them over REST (coach.ts), the
// assistant with the coach_layout_* verbs (coachverbs.ts). Whether a path may be READ is coachsources.ts's business.

export type Every = 'update' | 2 | 5 | 10;
export type Source = { type: 'pack' } | { type: 'file'; path: string } | { type: 'folder'; path: string } | { type: 'master' };
export interface Card {
  id: string;
  title: string;
  icon: string;
  instruction: string;
  every: Every;
  sources: Source[];
}
export interface Layout {
  v: 1;
  count: 3 | 4;
  cards: Card[];
}
export interface EngineChoice {
  harness: string;
  model: string;
  effort: string;
}
export interface Prefs {
  layoutId: string;
  /** null: the same as Kriya. */
  engine: EngineChoice | null;
  orientation: 'landscape' | 'portrait' | null;
  /** Set by Start in the window: true: the next opening may start by itself; false: it waits. Missing: never started there. */
  auto?: boolean;
}
export interface SavedLayout {
  id: string;
  name: string;
  layout: Layout;
  updatedAt?: string;
}

export const LAYOUTS_MAX = 30;
export const SOURCES_MAX = 5;
export const TITLE_MAX = 40;
export const INSTRUCTION_MAX = 1000;
const PATH_MAX = 1000;
export const CARD_IDS = ['c1', 'c2', 'c3', 'c4'];
const EVERY: Every[] = ['update', 2, 5, 10];
/** The names the window draws; any other plain name is kept as it is. */
export const ICONS = ['chat', 'book', 'shield', 'list', 'question', 'idea', 'file', 'folder', 'people', 'clock', 'star', 'search', 'target', 'warning'];
const ICON = /^[a-z-]{1,24}$/;

export const FOURTH: Card = { id: 'c4', title: 'Facts and follow-ups', icon: 'list', instruction: 'Facts, numbers and dates said in the meeting, and promises made: who does what, by when.', every: 'update', sources: [] };
export const DEFAULT_LAYOUT: Layout = {
  v: 1,
  count: 3,
  cards: [
    { id: 'c1', title: 'Say or ask next', icon: 'chat', instruction: 'The best next question to ask or point to make now, from the context pack.', every: 'update', sources: [{ type: 'pack' }] },
    { id: 'c2', title: 'Terms explained', icon: 'book', instruction: 'Each new term, name of a method or abbreviation used in the meeting, with a one-line plain definition. Say "not sure" rather than inventing one.', every: 'update', sources: [] },
    { id: 'c3', title: 'Be careful', icon: 'shield', instruction: 'What to be careful about or not talk about now, from the context pack\'s things to avoid.', every: 'update', sources: [{ type: 'pack' }] },
  ],
};

const oneLine = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

function cleanSource(raw: any): Source {
  if (raw?.type === 'pack' || raw?.type === 'master') return { type: raw.type };
  if (raw?.type !== 'file' && raw?.type !== 'folder') throw new PackError('a source is the context pack, a file, a folder or a question to Kriya (type: pack, file, folder or master)');
  const p = typeof raw.path === 'string' ? raw.path.trim() : '';
  if (!p || p.length > PATH_MAX || /[\u0000-\u001f]/.test(p) || !path.isAbsolute(p)) throw new PackError(`a ${raw.type} source needs the full path of the ${raw.type}`);
  return { type: raw.type, path: path.resolve(p) };
}

/**
 * A layout as given, checked (throws PackError 400, in plain words). `tagged`: from the window's WebSocket, where a
 * hidden name is already its (maybe longer) tag, so the title and the text may be longer than what the user typed.
 */
export function cleanLayout(raw: any, o: { tagged?: boolean } = {}): Layout {
  if (!raw || typeof raw !== 'object' || (raw.v !== undefined && raw.v !== 1)) throw new PackError('a layout is { v: 1, count: 3 or 4, cards: […] }');
  if (raw.count !== 3 && raw.count !== 4) throw new PackError('a layout has 3 or 4 cards');
  if (!Array.isArray(raw.cards) || raw.cards.length !== raw.count) throw new PackError(`this layout says ${raw.count} cards: give exactly ${raw.count}`);
  const titleMax = o.tagged ? TITLE_MAX * 4 : TITLE_MAX;
  const textMax = o.tagged ? INSTRUCTION_MAX * 3 : INSTRUCTION_MAX;
  const seen = new Set<string>();
  const cards = raw.cards.map((c: any): Card => {
    const id = String(c?.id ?? '');
    if (!CARD_IDS.includes(id) || seen.has(id)) throw new PackError('each card has its own id: c1, c2, c3 or c4');
    seen.add(id);
    const title = oneLine(c.title);
    if (!title) throw new PackError('each card needs a title');
    if (title.length > titleMax) throw new PackError(`a card's title is ${TITLE_MAX} characters at most`);
    const instruction = String(c.instruction ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
    if (instruction.length > textMax) throw new PackError(`what a card shows is ${INSTRUCTION_MAX} characters at most`);
    const icon = c.icon === undefined || c.icon === null || c.icon === '' ? 'star' : String(c.icon);
    if (!ICON.test(icon)) throw new PackError(`an icon is one of ${ICONS.join(', ')}`);
    const every = (c.every ?? 'update') as Every;
    if (!EVERY.includes(every)) throw new PackError('a card is refreshed at every update, or at most every 2, 5 or 10 minutes (every: "update", 2, 5 or 10)');
    if (c.sources !== undefined && !Array.isArray(c.sources)) throw new PackError('sources is a list');
    const sources = ((c.sources ?? []) as unknown[]).map(cleanSource);
    const uniq = sources.filter((s, i) => sources.findIndex((x) => JSON.stringify(x) === JSON.stringify(s)) === i);
    if (uniq.length > SOURCES_MAX) throw new PackError(`a card draws on ${SOURCES_MAX} sources at most`);
    return { id, title, icon, instruction, every, sources: uniq };
  });
  return { v: 1, count: raw.count, cards };
}

export const pathsOf = (l: Layout) => l.cards.flatMap((c) => c.sources.flatMap((s) => (s.type === 'file' || s.type === 'folder' ? [{ card: c.id, type: s.type, path: s.path }] : [])));

// ---------------------------------------------------------------- the store

type Io = { read: <T>(name: string) => T | null; write: (name: string, data: unknown) => void };
type File = { v: 1; prefs: Prefs; layouts: SavedLayout[] };
const NAME = 'coach-layouts.json';
const ID = /^y[a-f0-9]{8}$/;
let io: Io | null = null;
let file: File | null = null;

export function init(o: Io) {
  io = o;
  file = null;
}

const cleanEngine = (e: any): EngineChoice | null => {
  if (e === null || e === undefined) return null;
  const word = (v: unknown, re: RegExp) => typeof v === 'string' && re.test(v);
  if (typeof e !== 'object' || !word(e.harness, /^[a-z][a-z0-9-]{0,31}$/)) throw new PackError('engine is { harness, model, effort }, or null for the same as Kriya');
  if (e.model !== undefined && e.model !== '' && !word(e.model, /^[A-Za-z0-9][A-Za-z0-9 ._:/()@[\]+-]{0,119}$/)) throw new PackError('that is not a model name');
  if (e.effort !== undefined && e.effort !== '' && !word(e.effort, /^[a-z]{1,12}$/)) throw new PackError('that is not an effort');
  return { harness: e.harness, model: e.model ?? '', effort: e.effort ?? '' };
};
export { cleanEngine };

function load(): File {
  if (!io) throw new Error('coachlayouts: init() first');
  if (file) return file;
  const raw = io.read<any>(NAME);
  const layouts: SavedLayout[] = [];
  for (const l of Array.isArray(raw?.layouts) ? raw.layouts : []) {
    try {
      if (ID.test(l?.id)) layouts.push({ id: l.id, name: cleanName(l.name), layout: cleanLayout(l.layout), updatedAt: String(l.updatedAt ?? '') });
    } catch {
      /* one spoiled layout never takes the others with it */
    }
  }
  let engine: EngineChoice | null = null;
  try {
    engine = cleanEngine(raw?.prefs?.engine);
    // One that can never run a meeting: the same as Kriya. One that can't just now stays, and the window says why.
    if (engine && !NAMED.includes(engine.harness)) engine = null;
  } catch {}
  const o = raw?.prefs?.orientation;
  const id = raw?.prefs?.layoutId;
  file = { v: 1, layouts, prefs: { layoutId: layouts.some((l) => l.id === id) ? id : 'default', engine, orientation: o === 'landscape' || o === 'portrait' ? o : null, ...(typeof raw?.prefs?.auto === 'boolean' ? { auto: raw.prefs.auto } : {}) } };
  return file;
}
const save = () => io!.write(NAME, load());
const cleanName = (v: unknown) => {
  const n = oneLine(v);
  if (!n || n.length > 60) throw new PackError('give the layout a name (60 characters at most)');
  return n;
};

const DEFAULT = (): SavedLayout => ({ id: 'default', name: 'Default', layout: structuredClone(DEFAULT_LAYOUT) });
export const prefs = (): Prefs => structuredClone(load().prefs);
export const list = () => ({ current: load().prefs.layoutId, layouts: [DEFAULT(), ...structuredClone(load().layouts)], fourth: structuredClone(FOURTH), icons: ICONS });

/** One layout, by id or (one only) by name. */
export function get(ref: string): SavedLayout {
  const key = String(ref ?? '').trim();
  const all = list().layouts;
  const hit = all.find((l) => l.id === key);
  if (hit) return hit;
  const named = all.filter((l) => l.name.toLowerCase() === key.toLowerCase());
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw new PackError(`${named.length} layouts have that name: use the id (${named.map((l) => l.id).join(', ')})`, 409);
  throw new PackError(`no such layout. The layouts here: ${all.slice(0, 20).map((l) => `“${l.name}” (${l.id})`).join(', ')}`, 404);
}
export const current = (): SavedLayout => get(load().prefs.layoutId);

/** A new layout (id "new") or a new version of a saved one. */
export function put(id: string, b: { name?: unknown; layout?: unknown }): SavedLayout {
  const f = load();
  if (id === 'default') throw new PackError('the default layout stays as it is: save yours under a name of its own');
  const old = id === 'new' ? null : f.layouts.find((l) => l.id === id);
  if (old === undefined) throw new PackError('no such layout', 404);
  if (!old && f.layouts.length >= LAYOUTS_MAX) throw new PackError(`at most ${LAYOUTS_MAX} saved layouts: delete one first`);
  const next: SavedLayout = { id: old?.id ?? 'y' + crypto.randomBytes(4).toString('hex'), name: b.name === undefined && old ? old.name : cleanName(b.name), layout: cleanLayout(b.layout ?? old?.layout), updatedAt: now() };
  if (old) f.layouts[f.layouts.indexOf(old)] = next;
  else f.layouts.push(next);
  save();
  return structuredClone(next);
}

export function remove(id: string) {
  const f = load();
  if (id === 'default') throw new PackError('the default layout is always there');
  if (!f.layouts.some((l) => l.id === id)) throw new PackError('no such layout', 404);
  f.layouts = f.layouts.filter((l) => l.id !== id);
  if (f.prefs.layoutId === id) f.prefs.layoutId = 'default';
  save();
  return { ok: true as const, current: f.prefs.layoutId };
}

/** Only the fields given change. `engine` was checked against the live lists by the caller (coach.ts). */
export function setPrefs(b: { layoutId?: unknown; engine?: unknown; orientation?: unknown; auto?: unknown }): Prefs {
  const f = load();
  const next = { ...f.prefs };
  if (b.layoutId !== undefined) next.layoutId = get(String(b.layoutId)).id;
  if (b.engine !== undefined) next.engine = cleanEngine(b.engine);
  if (b.orientation !== undefined) {
    if (b.orientation !== 'landscape' && b.orientation !== 'portrait') throw new PackError('orientation is landscape or portrait');
    next.orientation = b.orientation;
  }
  if (b.auto !== undefined) {
    if (typeof b.auto !== 'boolean') throw new PackError('auto is true or false');
    next.auto = b.auto;
  }
  f.prefs = next;
  save();
  return prefs();
}

// The assistant changed or chose a layout (the verbs): coach.ts brings a running meeting up to date. A hook, not an
// import: coachverbs.ts is loaded while verbs.ts is still being built.
type Change = (saved: SavedLayout, chosen: boolean) => boolean;
let onAssistant: Change = () => false;
export const setAssistantHook = (f: Change) => void (onAssistant = f);
export const assistantChanged = (saved: SavedLayout, chosen: boolean) => onAssistant(saved, chosen);

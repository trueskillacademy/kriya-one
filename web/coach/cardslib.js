// MEET-CARDS1 · the Meeting Coach's cards, without a DOM (node --test runs it: test/coachwindow.test.ts).
//   ICONS / iconFor                    the icon names both sides know, and the icons.js icon each is drawn with
//   defaultLayout / cleanLayout        the built-in cards; any layout brought within the contract's limits
//   moveCard / setCount / checkLayout  what the editor does to a draft, and what is still missing in it
//   eachText / changedCards            what is sent (names as tags); which cards start again after an edit
//   applyCards                         a `cards` message on the cards on screen
//   ageText / popupSize / baseName     small words and sizes
// The layout and the messages: docs/kriya-one/MEETING-COACH.md.

export const TITLE_MAX = 40;
export const INSTRUCTION_MAX = 1000;
export const SOURCES_MAX = 5;

/** The card icons: the name in a layout, what it is called here, the icon of web/icons.js. */
export const ICONS = [
  ['chat', 'Speech bubble', 'message-circle'],
  ['question', 'Question', 'circle-help'],
  ['idea', 'Idea', 'lightbulb'],
  ['book', 'Book', 'book-open'],
  ['shield', 'Shield', 'shield-check'],
  ['warning', 'Warning', 'triangle-alert'],
  ['list', 'List', 'list'],
  ['file', 'File', 'file-text'],
  ['folder', 'Folder', 'folder'],
  ['people', 'People', 'users'],
  ['clock', 'Clock', 'clock'],
  ['target', 'Target', 'target'],
  ['star', 'Star', 'star'],
  ['search', 'Search', 'search'],
].map(([name, label, icon]) => ({ name, label, icon }));
export const iconFor = (name) => (ICONS.find((i) => i.name === name) ?? ICONS.find((i) => i.name === 'list')).icon;

export const EVERY = [
  { value: 'update', label: 'Every update' },
  { value: 2, label: '2 min' },
  { value: 5, label: '5 min' },
  { value: 10, label: '10 min' },
];

// Word for word the server's (server/coachlayouts.ts), whose list wins when it answers.
const BUILT_IN = [
  { id: 'c1', title: 'Say or ask next', icon: 'chat', instruction: 'The best next question to ask or point to make now, from the context pack.', every: 'update', sources: [{ type: 'pack' }] },
  { id: 'c2', title: 'Terms explained', icon: 'book', instruction: 'Each new term, name of a method or abbreviation used in the meeting, with a one-line plain definition. Say "not sure" rather than inventing one.', every: 'update', sources: [] },
  { id: 'c3', title: 'Be careful', icon: 'shield', instruction: 'What to be careful about or not talk about now, from the context pack\'s things to avoid.', every: 'update', sources: [{ type: 'pack' }] },
  { id: 'c4', title: 'Facts and follow-ups', icon: 'list', instruction: 'Facts, numbers and dates said in the meeting, and promises made: who does what, by when.', every: 'update', sources: [] },
];

/** Tappable examples for "What should this card show?"; `needs`: the kind of source it is made for. */
export const EXAMPLES = [
  { label: 'Details from my file', text: 'From the file I picked, show the details that fit what is being discussed now.', needs: 'file' },
  { label: 'New terms', text: 'Any new term that comes up in the meeting, with a short definition.' },
  { label: 'Be careful', text: 'Things to be careful about and not talk about.', needs: 'pack' },
  { label: 'Next question', text: 'The best next question to ask, in words I can say as they are.', needs: 'pack' },
  { label: 'Promises', text: 'What was promised, by whom and by when.' },
];

const copy = (x) => JSON.parse(JSON.stringify(x));
export const defaultLayout = (count = 3) => ({ v: 1, count, cards: copy(BUILT_IN.slice(0, count)) });

const freeId = (cards) => ['c1', 'c2', 'c3', 'c4'].find((id) => !cards.some((c) => c.id === id));
/** A card to fill a gap: the first built-in one whose id is free, under that id. */
const spare = (cards) => copy(BUILT_IN.find((c) => c.id === freeId(cards)));

function cleanSources(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    const at = s?.type === 'file' || s?.type === 'folder';
    if (!at && s?.type !== 'pack' && s?.type !== 'master') continue;
    if (at && !String(s.path ?? '').trim()) continue;
    const one = at ? { type: s.type, path: String(s.path).trim() } : { type: s.type };
    if (!out.some((o) => o.type === one.type && o.path === one.path)) out.push(one);
  }
  return out.slice(0, SOURCES_MAX);
}

/** Any layout (saved by another version, half-filled) as a valid one: 3 or 4 cards, own ids, the limits. */
export function cleanLayout(l) {
  if (!l || !Array.isArray(l.cards) || !l.cards.length) return defaultLayout();
  const count = Number(l.count) === 4 || (l.count === undefined && l.cards.length >= 4) ? 4 : 3;
  const cards = [];
  for (const c of l.cards.slice(0, count)) {
    const id = /^c[1-4]$/.test(c?.id) && !cards.some((o) => o.id === c.id) ? c.id : freeId(cards);
    cards.push({
      id,
      title: String(c?.title ?? '').slice(0, TITLE_MAX),
      icon: /^[a-z-]{1,24}$/.test(c?.icon ?? '') ? c.icon : 'list',
      instruction: String(c?.instruction ?? '').slice(0, INSTRUCTION_MAX),
      every: EVERY.some((e) => e.value === c?.every) ? c.every : 'update',
      sources: cleanSources(c?.sources),
    });
  }
  while (cards.length < count) cards.push(spare(cards));
  return { v: 1, count, cards };
}

/** The card at `i` moved by `by` places (never past the ends). */
export function moveCard(layout, i, by) {
  const cards = [...layout.cards];
  const to = Math.max(0, Math.min(cards.length - 1, i + by));
  cards.splice(to, 0, ...cards.splice(i, 1));
  return { ...layout, cards };
}

export function setCount(layout, count) {
  const cards = layout.cards.slice(0, count);
  while (cards.length < count) cards.push(spare(cards));
  return { ...layout, count, cards };
}

/** What stops a draft from being used: [{ id, field, text }], in card order. */
export function checkLayout(layout) {
  const out = [];
  for (const c of layout.cards) {
    if (!c.title.trim()) out.push({ id: c.id, field: 'title', text: 'Give this card a title.' });
    if (!c.instruction.trim()) out.push({ id: c.id, field: 'instruction', text: 'Say what this card should show.' });
    else if (c.instruction.length > INSTRUCTION_MAX) out.push({ id: c.id, field: 'instruction', text: `Too long: at most ${INSTRUCTION_MAX} characters.` });
  }
  return out;
}

/** A layout with fn on its titles and instructions: listed names as tags when it is sent, back when it comes. Paths stay. */
export const eachText = (layout, fn) => ({ ...layout, cards: layout.cards.map((c) => ({ ...c, title: fn(c.title), instruction: fn(c.instruction) })) });

/** The ids whose content no longer answers what the card asks for (a move, an icon or a pace change nothing). */
export function changedCards(before, after) {
  const what = (c) => JSON.stringify([c.title, c.instruction, c.sources]);
  return after.cards.filter((c) => {
    const old = before.cards.find((o) => o.id === c.id);
    return !old || what(old) !== what(c);
  }).map((c) => c.id);
}

/**
 * The cards after a `cards` message: { [id]: { state, items: [{ text, note, fresh }], detail, why, from, at } }. Cards
 * the message doesn't name stay the same objects. fresh: not on this card before. An error keeps the last good content.
 */
export function applyCards(cards, m, { now = Date.now(), restore = (s) => s } = {}) {
  const out = { ...cards };
  for (const c of m.cards ?? []) {
    if (!c?.id) continue;
    const old = out[c.id];
    const t = new Date(c.updatedAt ?? NaN).getTime();
    const at = Number.isFinite(t) ? Math.min(t, now) : now;
    if (old && at < (old.seen ?? old.at)) continue;
    const state = c.state === 'error' || c.state === 'nothing' ? c.state : 'ok';
    const why = c.why ? restore(c.why) : '';
    if (state === 'error' && old?.items.length && !c.items?.length) {
      out[c.id] = { ...old, state, why, seen: at, items: old.items.map((i) => ({ ...i, fresh: false })) };
      continue;
    }
    const had = new Set((old?.items ?? []).map((i) => i.text));
    out[c.id] = {
      state,
      why,
      items: (c.items ?? []).slice(0, 4).map((i) => ({ text: restore(i.text), note: i.note ? restore(i.note) : '' })).map((i) => ({ ...i, fresh: !had.has(i.text) })),
      detail: c.detail ? restore(c.detail) : '',
      from: (c.from ?? []).map((f) => restore(f)),
      at,
      seen: at,
    };
  }
  return out;
}

export function ageText(at, now = Date.now()) {
  const min = Math.floor((now - at) / 60_000);
  return min < 1 ? 'Updated just now' : min < 60 ? `Updated ${min} min ago` : `Updated ${Math.floor(min / 60)} h ago`;
}

/** The browser pop-up's size for a shape, on this screen. */
export function popupSize(orientation, scr = globalThis.screen) {
  const w = scr?.availWidth || 1280;
  const h = scr?.availHeight || 800;
  return orientation === 'landscape' ? { width: Math.min(1280, w - 32), height: Math.min(400, h - 80) } : { width: Math.min(420, w), height: Math.min(760, h - 80) };
}

export const baseName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);

// Kriya One's help, the parts the page and the server share (web/help/help.js draws it; server/help.ts serves the
// agent's help_lookup verb and the "seen" flag). No DOM here: plain functions over the bundled content, so the tests
// and the server import this file as it is.
//   web/help/steps.js   the 10 "Getting started" steps (title, text, screenshot, an example prompt)
//   web/help/guide.md   "All features": the detailed guide, one ## section per feature, ### for its parts

import { OFFERED } from '../universe/newapp/agents.js';

/** What stands between these marks in guide.md is there only while AI agents are offered. */
const AGENTS = /<!-- agents -->([\s\S]*?)<!-- \/agents -->/g;

/** A heading's anchor: "Talk and voice" → "talk-and-voice". The same in the page, the server and the links. */
export function slug(s) {
  return String(s)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * The guide's sections, in order: { id, title, level (2 or 3), parent (the ## section's id), body (its Markdown,
 * without the heading) }. The text before the first ## is the intro (id "intro"). A ## section owns its slug: a ###
 * part with the same title gets -2 (so /help#devices is the Devices section, not Settings → Devices), as does a
 * repeated heading.
 */
export function parseGuide(md, offered = OFFERED) {
  const raw = [];
  let cur = { title: 'About this guide', level: 2, intro: true, lines: [] };
  let fence = false;
  for (const line of String(md).replace(AGENTS, offered ? '$1' : '').split('\n')) {
    if (/^```/.test(line)) fence = !fence;
    const m = !fence && line.match(/^(#{2,3})\s+(.+?)\s*$/);
    if (!m) {
      cur.lines.push(line);
      continue;
    }
    raw.push(cur);
    cur = { title: m[2].replace(/\s+#+$/, ''), level: m[1].length, lines: [] };
  }
  raw.push(cur);
  // Ids: the ## sections first, then the ### parts.
  const taken = new Set(['intro']);
  const claim = (title) => {
    const base = slug(title) || 'section';
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    return id;
  };
  for (const r of raw) if (r.level === 2 && !r.intro) r.id = claim(r.title);
  for (const r of raw) if (r.level === 3) r.id = claim(r.title);
  const out = [];
  let parent = 'intro';
  for (const r of raw) {
    const id = r.intro ? 'intro' : r.id;
    if (r.level === 2) parent = id;
    const body = r.lines.join('\n').trim();
    if (!r.intro || body) out.push({ id, title: r.title, level: r.level, parent, body });
  }
  return out;
}

/** The table of contents: the ## sections, each with its ### parts. */
export function tocOf(sections) {
  const toc = [];
  for (const s of sections) {
    if (s.id === 'intro') continue;
    if (s.level === 2) toc.push({ id: s.id, title: s.title, parts: [] });
    else toc.at(-1)?.parts.push({ id: s.id, title: s.title });
  }
  return toc;
}

/** Markdown to plain words (for search and excerpts). */
export function plain(md) {
  return String(md)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_>#|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const words = (q) => String(q).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));
const STOP = new Set(['how', 'do', 'does', 'can', 'the', 'a', 'an', 'to', 'of', 'in', 'on', 'is', 'it', 'my', 'me', 'and', 'or', 'what', 'where', 'which', 'with', 'for', 'from', 'i', 'you', 'kriya', 'one', 'use', 'using', 'get', 'see', 'there', 'this', 'that', 'be', 'are', 'its']);

/**
 * Search the steps and the guide. Every entry is { kind: 'step' | 'guide', id, title, text }; a query's words score
 * in the title (×5), the step's prompt or the section's parent title (×2) and the text (×1; a word's prefix counts
 * too, "approv" finds "approvals"). Best first, at most `limit`, only those that match every word if any do.
 */
export function searchHelp(entries, q, limit = 8) {
  const ws = words(q);
  if (!ws.length) return [];
  const hits = [];
  for (const e of entries) {
    const title = e.title.toLowerCase();
    const extra = (e.extra ?? '').toLowerCase();
    const text = e.text.toLowerCase();
    let score = 0;
    let all = true;
    for (const w of ws) {
      const re = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g');
      const t = (title.match(re) ?? []).length;
      const x = (extra.match(re) ?? []).length;
      const b = Math.min(5, (text.match(re) ?? []).length);
      if (!t && !x && !b) all = false;
      score += t * 5 + x * 2 + b;
    }
    if (score) hits.push({ ...e, score, all });
  }
  const strict = hits.filter((h) => h.all);
  return (strict.length ? strict : hits).sort((a, b) => b.score - a.score || (a.kind === 'step' ? -1 : 1)).slice(0, limit);
}

/** The search entries for the steps and the guide's sections. */
export function helpEntries(steps, sections) {
  return [
    ...steps.map((s, i) => ({ kind: 'step', id: `step-${s.id}`, n: i + 1, title: s.title, extra: s.prompt, text: `${s.text} ${s.more ?? ''}` })),
    ...sections.filter((s) => s.id !== 'intro').map((s) => ({ kind: 'guide', id: s.id, title: s.title, extra: s.level === 3 ? (sections.find((p) => p.id === s.parent)?.title ?? '') : '', text: plain(s.body) })),
  ];
}

/** A short excerpt of `text` around the first query word (for search results and the agent). */
export function excerpt(text, q, n = 160) {
  const t = plain(text);
  const w = words(q).find((x) => t.toLowerCase().includes(x));
  const at = w ? Math.max(0, t.toLowerCase().indexOf(w) - 40) : 0;
  const s = t.slice(at, at + n);
  return `${at ? '…' : ''}${s}${at + n < t.length ? '…' : ''}`;
}

/**
 * Where a help link goes: "/help" → the steps; "/help#step-talk" → step "talk"; "/help#guide" → the guide's top;
 * "/help#memory" → the guide's section "memory". Also "#help/…". Anything else: null (not a help link).
 */
export function parseHelpHref(href) {
  const m = String(href ?? '').match(/^(?:\/help\/?(?:#([a-z0-9-]*))?|#help(?:\/([a-z0-9-]*))?)$/);
  if (!m) return null;
  const id = m[1] || m[2] || '';
  if (!id || id === 'start' || id === 'getting-started') return { view: 'steps', id: '' };
  if (id === 'guide' || id === 'all') return { view: 'guide', id: '' };
  if (id.startsWith('step-')) return { view: 'steps', id: id.slice(5) };
  return { view: 'guide', id };
}

// ---------------------------------------------------------------- the first-run highlight

/**
 * The Help button's highlight: on until this user has opened Help once. `book` is the server's record
 * ({ [user]: ISO time first opened }); a user missing from it has not opened Help yet.
 */
export const helpHighlighted = (book, user) => !(book && typeof book === 'object' && typeof book[user] === 'string');

/** The record after `user` opens Help (the first time is kept: opening it again changes nothing). */
export function markHelpSeen(book, user, now = new Date()) {
  const b = book && typeof book === 'object' && !Array.isArray(book) ? { ...book } : {};
  if (typeof b[user] !== 'string') b[user] = now.toISOString();
  return b;
}

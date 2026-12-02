import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The correction pass every transcript gets (custom vocabulary: the launchpad's Settings → Vocabulary). Pure functions,
// no I/O, so the server, the tests and anything else can use them.
//
//   1. explicit "sounds like" variants: each, as a whole word (or words), becomes its term (Discria → Kriya);
//   2. near misses of multi-word terms: a run of words whose letters are within a small edit distance of a known
//      multi-word term, starting with the same letter, becomes that term ("green leaf bakeri" → Green Leaf Bakery).
//   3. what it sounds like (phonetic): a word, or a run of up to a few words, whose letters joined are the term's
//      ("post gres" → Postgres, "T S V" → TSV, "tsv" → TSV), or whose sound key (phoneticKey) is the term's and whose
//      letters differ by at most 2 (or a third) ("Kreeya" → Kriya, "Maneesh" → Manish, "granit" → Granite). Never a
//      common English word (vocab-common-words.txt: 13.7k words, the Whisper vocabulary's whole words that are in the
//      dictionary), never the term with an ending ("Kriyas"), and never a run the term isn't the same length as, ±2.

export type Term = { term: string; sounds?: string[] };

/** Levenshtein distance (insert, delete, substitute; all cost 1). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** Company words first, then personal ones; the same term (any case) once, with all its variants. */
export function mergeTerms(...lists: Term[][]): Required<Term>[] {
  const out = new Map<string, Required<Term>>();
  for (const list of lists) {
    for (const t of list ?? []) {
      const term = clean(t?.term);
      if (!term) continue;
      const key = term.toLowerCase();
      const row = out.get(key) ?? out.set(key, { term, sounds: [] }).get(key)!;
      for (const s of t.sounds ?? []) {
        const v = clean(s);
        if (v && v.toLowerCase() !== key && !row.sounds.some((x) => x.toLowerCase() === v.toLowerCase())) row.sounds.push(v);
      }
    }
  }
  return [...out.values()];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Letters and digits only, lower case: what the fuzzy match compares. */
const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function explicit(text: string, terms: Required<Term>[]) {
  const pairs = terms.flatMap((t) => t.sounds.map((v) => ({ v, term: t.term }))).sort((a, b) => b.v.length - a.v.length);
  for (const { v, term } of pairs) {
    const body = v.split(' ').map(escape).join('\\s+');
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'giu'), term);
  }
  return text;
}

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

function fuzzy(text: string, terms: Required<Term>[]) {
  const multi = terms.map((t) => ({ term: t.term, words: t.term.split(' ').length, key: letters(t.term) })).filter((t) => t.words >= 2 && t.key.length >= 6);
  if (!multi.length) return text;
  const words = [...text.matchAll(WORD)].map((m) => ({ s: m.index!, e: m.index! + m[0].length, w: m[0] }));
  const edits: { s: number; e: number; term: string }[] = [];
  for (let i = 0; i < words.length; ) {
    let best: { size: number; d: number; term: string; exact: boolean } | null = null;
    for (const t of multi) {
      const allowed = Math.min(3, Math.max(1, Math.floor(t.key.length * 0.2)));
      for (const size of [t.words, t.words - 1, t.words + 1]) {
        if (size < 2 || i + size > words.length) continue;
        const span = text.slice(words[i]!.s, words[i + size - 1]!.e);
        const key = letters(span);
        if (key[0] !== t.key[0]) continue;
        const d = editDistance(key, t.key);
        if (d > allowed || (best && (d > best.d || (d === best.d && size !== t.words)))) continue;
        best = { size, d, term: t.term, exact: span === t.term };
      }
    }
    if (best) {
      if (!best.exact) edits.push({ s: words[i]!.s, e: words[i + best.size - 1]!.e, term: best.term });
      i += best.size;
    } else i++;
  }
  for (const x of edits.reverse()) text = text.slice(0, x.s) + x.term + text.slice(x.e);
  return text;
}

let common: Set<string> | null = null;
/** Common English words, which the phonetic pass never turns into a term. */
export function commonWords(): Set<string> {
  if (!common) {
    try {
      common = new Set(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'vocab-common-words.txt'), 'utf8').split('\n').filter(Boolean));
    } catch {
      common = new Set();
    }
  }
  return common;
}

/**
 * A rough English sound key: letters only, the spellings that sound alike made one (ph/f, c/k/q, z/s, sh/s, v/w…),
 * every run of vowels (y too) one "a", silent h and a final e dropped, doubles single. "Kriya", "Kreeya", "Kria" → kra.
 */
export function phoneticKey(s: string): string {
  let k = letters(s).replace(/[^a-z]/g, '');
  if (!k) return '';
  k = k
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/ch/g, 'X')
    .replace(/c/g, 'k')
    .replace(/sh/g, 's')
    .replace(/z/g, 's')
    .replace(/th/g, 't')
    .replace(/dg/g, 'j')
    .replace(/w/g, 'v')
    .replace(/(?<=[^aeiouy])e$/, '')
    .replace(/(?<!^)h/g, '')
    .replace(/[aeiouy]+/g, 'a')
    .replace(/(.)\1+/g, '$1');
  return k;
}

function phonetic(text: string, terms: Required<Term>[]) {
  const words = [...text.matchAll(WORD)].map((m) => ({ s: m.index!, e: m.index! + m[0].length, w: m[0] }));
  if (!words.length) return text;
  const common = commonWords();
  const list = terms
    .map((t) => ({ term: t.term, words: t.term.split(' ').length, key: letters(t.term), sound: phoneticKey(t.term) }))
    .filter((t) => t.key.length >= 3 && !(t.words === 1 && common.has(t.key)));
  const edits: { s: number; e: number; term: string }[] = [];
  for (let i = 0; i < words.length; ) {
    let best: { size: number; term: string; score: number } | null = null;
    for (const t of list) {
      for (let size = 1; size <= Math.min(t.words + 2, 4, words.length - i); size++) {
        const run = words.slice(i, i + size);
        const span = text.slice(run[0]!.s, run.at(-1)!.e);
        const key = letters(span);
        if (Math.abs(key.length - t.key.length) > 2 || (key[0] !== t.key[0] && phoneticKey(span)[0] !== t.sound[0])) continue;
        let score = -1;
        if (key === t.key) score = 0; // the same letters: only the spacing or the case differ
        else if (size === 1 && common.has(key)) continue; // a real word stays itself
        else if (key.startsWith(t.key) || (size > 1 && run.every((x) => common.has(letters(x.w))) && t.words === 1)) continue; // Kriyas; "in to"
        else if (t.key.length >= 5 && phoneticKey(span) === t.sound && editDistance(key, t.key) <= Math.max(2, Math.floor(t.key.length / 3))) score = 1 + editDistance(key, t.key);
        if (score < 0) continue;
        if (!best || score < best.score || (score === best.score && size > best.size)) best = { size, term: t.term, score };
      }
    }
    if (best) {
      const span = text.slice(words[i]!.s, words[i + best.size - 1]!.e);
      if (span !== best.term) edits.push({ s: words[i]!.s, e: words[i + best.size - 1]!.e, term: best.term });
      i += best.size;
    } else i++;
  }
  for (const x of edits.reverse()) text = text.slice(0, x.s) + x.term + text.slice(x.e);
  return text;
}

/** The transcript with the vocabulary applied. */
export function correct(text: string, terms: Term[]): string {
  if (!text || !terms?.length) return text;
  const list = mergeTerms(terms);
  return phonetic(fuzzy(explicit(text, list), list), list);
}
